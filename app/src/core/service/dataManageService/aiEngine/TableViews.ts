import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import {
  createDashboardWidgetId,
  createDefaultChartConfig,
  VIRTUAL_NODE_KIND_COLUMN_ID,
  type DashboardWidgetSchema,
} from "@/types/dashboard";
import {
  getColumnFilterKind,
  isFilterConditionActive,
  operatorRequiresValue,
  type TableViewSchema,
} from "@/types/table";
import {
  computeDashboardChartData,
  isDateLikeColumn,
  isNumericMetricColumn,
  readDashboardRows,
} from "../stageTableService/dashboardEngine";
import type { TableDataSource } from "../stageTableService/TableDataSource";
import { tableSignature } from "../stageTableService/TablePanelContext";
import type { Review } from "./FastEdits";
import z from "zod/v4";

const id = z.string().trim().min(1).max(256);
const flag = z.boolean().optional();
const column = id.nullable().optional();
const fit = z.enum(["cover", "contain"]).optional();
const condition = z
  .object({
    columnId: id,
    operator: z.enum(["contains", "not_contains", "eq", "neq", "gt", "gte", "lt", "lte", "is_empty", "is_not_empty"]),
    value: z.string().max(4096).optional(),
    values: z.array(id).max(100).optional(),
    datePreset: z
      .enum(["today", "yesterday", "tomorrow", "past_7_days", "past_30_days", "this_week", "this_month", "this_year"])
      .optional(),
  })
  .strict();
const widgetSchema = z
  .object({
    title: id,
    type: z.enum(["bar", "line", "pie", "horizontal_bar", "combo", "summary_table", "wordcloud", "metric", "text"]),
    sourceViewId: id.optional(),
    categoryColumnId: id.optional(),
    columnId: id.optional(),
    aggregation: z.enum(["count", "count_non_empty", "count_unique", "sum", "avg", "min", "max"]).default("count"),
    dateGranularity: z.enum(["day", "week", "month", "quarter", "year"]).optional(),
    text: z.string().max(4000).optional(),
  })
  .strict();
export const viewSchema = z
  .object({
    ticket: id.optional(),
    addSharedColumn: z
      .object({
        name: id,
        type: z.enum(["text", "number", "date", "select", "multi_select"]),
        options: z.array(id).max(100).optional(),
      })
      .strict()
      .optional()
      .describe("仅在整个工作空间单独建共享字段，返回正式列 ID。随后用 columns 显示该列。"),
    create: z
      .object({
        name: id,
        type: z.enum(["table", "kanban", "gantt", "gallery", "calendar", "spaced_repetition", "dashboard"]),
      })
      .strict()
      .optional(),
    activate: id.optional(),
    deleteView: id.optional(),
    rename: id.optional(),
    config: z
      .object({
        kanban: z
          .object({
            groupByColumnId: column,
            showCover: flag,
            coverFit: fit,
            showFieldNames: flag,
            hideEmptyGroups: flag,
          })
          .strict()
          .optional(),
        gantt: z
          .object({
            startDateColumnId: column,
            endDateColumnId: column,
            groupByColumnId: column,
            colorColumnId: column,
            timeScale: z.enum(["week", "month", "quarter", "year"]).optional(),
            showLeftTable: flag,
            showDuration: flag,
            showBarLabel: flag,
            highlightWeekends: flag,
          })
          .strict()
          .optional(),
        calendar: z
          .object({
            dateColumnId: column,
            endDateColumnId: column,
            colorColumnId: column,
            displayMode: z.enum(["day", "week", "month"]).optional(),
            showFieldNames: flag,
          })
          .strict()
          .optional(),
        gallery: z
          .object({
            cardSize: z.enum(["small", "medium", "large"]).optional(),
            coverMode: z.enum(["images", "none"]).optional(),
            coverFit: fit,
            showFieldNames: flag,
          })
          .strict()
          .optional(),
        spacedRepetition: z
          .object({
            columns: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
            queueTab: z.enum(["due", "all", "upcoming", "archived"]).optional(),
            imageFit: fit,
            frontFieldIds: z.array(id).max(40).optional(),
            backFieldIds: z.array(id).max(40).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
    conditions: z.array(condition).max(30).optional().describe("替换当前视图筛选，空数组清除。选择列使用选项 ID。"),
    conjunction: z.enum(["and", "or"]).optional(),
    sort: z
      .object({ columnId: id, direction: z.enum(["asc", "desc"]) })
      .strict()
      .nullable()
      .optional(),
    columns: z
      .array(z.object({ id, visible: flag, width: z.number().int().min(80).max(600).optional() }).strict())
      .min(1)
      .max(100)
      .optional(),
    freeze: column,
    widgets: z
      .array(widgetSchema)
      .min(1)
      .max(20)
      .optional()
      .describe("追加图表。指标卡 type=metric，求和用 aggregation=sum 和 columnId。"),
  })
  .strict();
const tickets = new WeakMap<object, { id: string; until: number; signature: string }>();

async function statistics(source: TableDataSource, view: TableViewSchema, check: () => void) {
  if (view.type !== "dashboard") return;
  const views = source.getViews(),
    columns = source.getColumns();
  const signature = tableSignature([columns, views, view.id]);
  check();
  const rows = await readDashboardRows(source, () => {
    check();
    return true;
  });
  check();
  if (signature !== tableSignature([source.getColumns(), source.getViews(), source.getActiveView().id]))
    throw new Error("统计期间视图或字段发生变化，请重读。");
  const map = new Map(columns.map((c) => [c.id, c]));
  const widgets = (view.dashboard?.widgets ?? []).map(({ id, title, config }) => {
    if (config.sourceViewId && config.sourceViewId !== "all" && !views.some((v) => v.id === config.sourceViewId))
      throw new Error("图表来源视图不存在，请重新配置。");
    const data = computeDashboardChartData({
      config,
      allRows: rows,
      columns,
      views,
      customColumnMap: map,
      getColumnLabel: (key) => map.get(key)?.name ?? key,
      globalFilterGroup: view.dashboard?.globalFilterGroup,
    });
    return {
      id,
      title,
      type: config.chartType,
      sourceViewId: config.sourceViewId,
      matched: data.filteredRows.length,
      metric: data.metricResult?.value,
      categoryCount: data.categories.length,
      categories: data.categories.slice(0, 100).map((c, i) => [c.label, data.categoryTotals[i]]),
      words: data.wordCloudItems.slice(0, 50).map((w) => [w.word, w.count]),
    };
  });
  return { sourceRows: rows.length, widgets };
}

export async function manageViews(
  source: TableDataSource,
  owner: object,
  input: unknown,
  review: Review,
  check: () => void,
  accept: () => void,
  project?: Project,
) {
  const { ticket, ...args } = viewSchema.parse(input);
  const views = source.getViews(),
    active = source.getActiveView(),
    columns = source.getColumns();
  const snapshot = () =>
    tableSignature([
      source.getDocId(),
      source.getScope?.(),
      source.getActiveView().id,
      source.getViews(),
      source.getColumns(),
    ]);
  const signature = snapshot();
  const keys = Object.keys(args);
  if (!keys.length && !ticket) {
    const stats = await statistics(source, active, check);
    check();
    if (snapshot() !== signature) throw new Error("视图已变化，请重新读取。");
    const token = crypto.randomUUID();
    tickets.set(owner, { id: token, until: Date.now() + 120000, signature });
    return {
      ticket: token,
      scope: source.getScope?.(),
      active,
      systemColumns: source.getSystemColumnIds(),
      columns,
      views: views.map((v) => ({
        id: v.id,
        name: v.name,
        type: v.type,
        deletable: v.deletable,
        scope: "scope" in v ? v.scope : undefined,
      })),
      stats,
    };
  }
  const validate = () => {
    check();
    if (Settings.viewerMode) throw new Error("Read-only");
    const saved = tickets.get(owner);
    if (!keys.length || !saved || saved.id !== ticket || saved.until < Date.now() || snapshot() !== saved.signature)
      throw new Error("视图、列或凭据已变化，请重新调用 manage_views({})。");
  };
  validate();
  if (args.addSharedColumn) {
    const field = args.addSharedColumn;
    if (keys.length !== 1 || !source.createSharedField || source.getScope?.().kind !== "all")
      throw new Error("请在整个工作空间表格单独新建共享字段。");
    if (columns.some((c) => c.name.trim().toLowerCase() === field.name.toLowerCase()))
      throw new Error("共享字段名称重复。");
    if (
      field.options?.length &&
      (!["select", "multi_select"].includes(field.type) ||
        new Set(field.options.map((v) => v.toLowerCase())).size !== field.options.length)
    )
      throw new Error("选项重复或字段不支持选项。");
    if (!(await review("manage_views", JSON.stringify({ scope: "all", addSharedColumn: field }, null, 2))))
      throw new Error("Cancelled by user");
    validate();
    tickets.delete(owner);
    const created = await source.createSharedField(field, check);
    return { success: true, updated: 1, column: created, active };
  }
  const { create, activate, deleteView, rename, sort, conditions, config, freeze } = args;
  const type = create?.type ?? active.type;
  const byId = new Map(columns.map((c) => [c.id, c]));
  const known = new Set<string>([...source.getSystemColumnIds(), ...byId.keys()]);
  const requireColumn = (key: string) => {
    if (!known.has(key)) throw new Error("未知列 ID：" + key);
    return byId.get(key);
  };
  if (activate || deleteView) {
    const target = views.find((v) => v.id === (activate ?? deleteView));
    if (keys.length !== 1 || !target) throw new Error("切换或删除视图请单独传有效 ID。");
    if (
      deleteView &&
      (!target.deletable ||
        views.length === 1 ||
        views.some((v) => v.dashboard?.widgets?.some((w) => w.config.sourceViewId === deleteView)))
    )
      throw new Error("该视图受保护或被图表引用。");
    if (
      source.scopeKind === "workspace" &&
      "scope" in target &&
      JSON.stringify(target.scope) !== JSON.stringify(source.getScope?.())
    )
      throw new Error("目标视图范围不同，请手动切换后重新发送。");
  }
  if ((create && rename) || views.some((v) => v.name === (create?.name ?? rename)))
    throw new Error("视图名称重复或指令冲突。");
  if (config && (!Object.keys(config).length || Object.values(config).some((p) => !Object.keys(p).length)))
    throw new Error("视图配置不能为空。");
  if (type === "dashboard" && (conditions || sort !== undefined || args.columns || freeze !== undefined))
    throw new Error("仪表盘请通过来源视图设置筛选。");
  if (config) {
    for (const [key, patch] of Object.entries(config)) {
      if (key !== (type === "spaced_repetition" ? "spacedRepetition" : type)) throw new Error("配置与视图类型不符。");
      for (const [field, value] of Object.entries(patch)) {
        if (Array.isArray(value)) value.forEach(requireColumn);
        if (!field.endsWith("ColumnId") || typeof value !== "string") continue;
        const col = requireColumn(value);
        if (/date/i.test(field) && !isDateLikeColumn(value, col) && col?.type !== "formula")
          throw new Error("请指定日期列。");
        if (field === "colorColumnId" && col?.type !== "select" && col?.type !== "multi_select")
          throw new Error("颜色需要选择列。");
      }
    }
  }
  if (sort) requireColumn(sort.columnId);
  if (args.conjunction && !conditions) throw new Error("请同时提供 conditions。");
  for (const cond of conditions ?? []) {
    const col = requireColumn(cond.columnId);
    const kind = getColumnFilterKind(cond.columnId, col);
    const { operator, values, datePreset } = cond;
    if (!isFilterConditionActive({ ...cond, id: "check" }, col) || (datePreset && kind !== "date"))
      throw new Error("无效的筛选条件，请核对列类型、运算符和筛选值。日期使用 YYYY-MM-DD。");
    if (!operatorRequiresValue(operator)) continue;
    if (kind === "select") {
      if (
        !values?.length ||
        values.some((v) => !col?.options?.some((o) => o.id === v)) ||
        (col?.type === "select" && ["eq", "neq"].includes(operator) && values.length > 1)
      )
        throw new Error("请指定有效选项 ID 数组 values。");
    }
  }
  const seen = new Set<string>();
  for (const col of args.columns ?? []) {
    requireColumn(col.id);
    if (seen.has(col.id) || (col.id === "name" && col.visible === false) || (col.visible === undefined && !col.width))
      throw new Error("列配置为空、重复或主列不可隐藏。");
    seen.add(col.id);
  }
  if (freeze) {
    requireColumn(freeze);
    const visible =
      args.columns?.find((c) => c.id === freeze)?.visible ??
      (create && source.scopeKind === "workspace"
        ? ["name", "sourceFile", "updatedAt"].includes(freeze)
        : source.isColumnVisible(freeze));
    if (!visible) throw new Error("冻结前请显示该列。");
  }
  const prior = create ? [] : (active.dashboard?.widgets ?? []);
  let y = Math.max(0, ...prior.map((w) => w.layout.y + w.layout.h));
  const widgets: DashboardWidgetSchema[] = (args.widgets ?? []).map((w) => {
    if (type !== "dashboard") throw new Error("只有仪表盘可以添加图表。");
    const cfg = createDefaultChartConfig(w.type, columns);
    cfg.sourceViewId = w.sourceViewId ?? (active.type === "dashboard" ? "all" : active.id);
    if ((w.type === "text" || w.type === "wordcloud") && w.aggregation !== "count")
      throw new Error("文本和词云组件不支持数值聚合。");
    if (
      cfg.sourceViewId !== "all" &&
      !views.some((v) => v.id === cfg.sourceViewId && v.type !== "dashboard" && v.type !== "spaced_repetition")
    )
      throw new Error("请指定非仪表盘、非间隔重复的来源视图或 all。");
    if (w.categoryColumnId) {
      if (w.categoryColumnId !== VIRTUAL_NODE_KIND_COLUMN_ID) requireColumn(w.categoryColumnId);
      cfg.categoryColumnId = w.categoryColumnId;
    }
    if (w.dateGranularity) cfg.dateGranularity = w.dateGranularity;
    if (w.type === "wordcloud" && w.columnId) {
      requireColumn(w.columnId);
      cfg.keywordColumnId = w.columnId;
    }
    if (w.type === "text") cfg.textContent = w.text ?? w.title;
    if (w.aggregation !== "count") {
      if (!w.columnId) throw new Error("缺少指标列 ID。");
      const col = requireColumn(w.columnId);
      if (!w.aggregation.startsWith("count_") && !isNumericMetricColumn(w.columnId, col))
        throw new Error("该指标需要数值列。");
      cfg.metrics = [{ ...cfg.metrics[0], kind: "field", columnId: w.columnId, aggregation: w.aggregation }];
    }
    const layout = { x: 0, y, w: create ? 24 : (active.dashboard?.gridCols ?? 24), h: w.type === "metric" ? 5 : 10 };
    y += layout.h;
    return { id: createDashboardWidgetId(), title: w.title, layout, config: cfg };
  });
  if (
    !(await review("manage_views", JSON.stringify({ scope: source.getScope?.(), view: active.name, ...args }, null, 2)))
  )
    throw new Error("Cancelled by user");
  validate();
  const apply = () => {
    if (deleteView) source.deleteView(deleteView);
    if (activate) source.setActiveView(activate);
    if (create) {
      const created = source.createView({ ...create, scope: source.getScope?.() });
      if (!created || source.getActiveView().id !== created.id) throw new Error("创建视图失败，请检查当前视图。");
    }
    if (rename) source.renameView(active.id, rename);
    if (config) source.updateActiveViewConfig(config);
    if (widgets.length) source.updateActiveViewConfig({ dashboard: { widgets: [...prior, ...widgets] } });
    if (conditions) {
      source.clearAllFilters();
      source.setFilterConjunction(args.conjunction ?? "and");
      for (const cond of conditions) {
        const added = source.addFilterCondition(cond.columnId);
        if (!added) throw new Error("筛选设置未完成，请重新读取视图。");
        source.updateFilterCondition(added.id, cond);
      }
    }
    if (sort !== undefined) source.setSort(sort);
    for (const col of args.columns ?? []) {
      if (col.visible !== undefined) source.setColumnVisible(col.id, col.visible);
      if (col.width) source.setColumnWidth(col.id, col.width);
    }
    if (freeze !== undefined && freeze !== source.getFrozenColumnId()) {
      const target = freeze ?? source.getFrozenColumnId();
      if (target) source.toggleFreezeColumn(target);
    }
    const result = source.getActiveView();
    if (
      (activate && result.id !== activate) ||
      (deleteView && source.getViews().some((v) => v.id === deleteView)) ||
      (rename && result.name !== rename) ||
      (freeze !== undefined && source.getFrozenColumnId() !== freeze) ||
      (create && (result.name !== create.name || result.type !== create.type)) ||
      (sort !== undefined &&
        (sort?.columnId !== source.getSort()?.columnId || sort?.direction !== source.getSort()?.direction)) ||
      args.columns?.some(
        (c) =>
          (c.visible !== undefined && source.isColumnVisible(c.id) !== c.visible) ||
          (c.width !== undefined && result.columnWidths?.[c.id] !== c.width),
      ) ||
      (conditions &&
        (conditions.length !== source.getFilterGroup().conditions.length ||
          (conditions.length > 0 && source.getFilterGroup().conjunction !== (args.conjunction ?? "and")))) ||
      widgets.some((w) => !result.dashboard?.widgets?.some((saved) => saved.id === w.id))
    )
      throw new Error("视图修改未全部生效，请重新读取。");
  };
  if (source.commitViewChange) await source.commitViewChange(apply, validate);
  else apply();
  tickets.delete(owner);
  const result = source.getActiveView();
  accept();
  await project?.docCommandBus?.flush();
  check();
  const stats = await statistics(source, result, check);
  return { success: true, updated: 1, active: result, stats, deleted: deleteView };
}
