import {
  getDashboardPalette,
  VIRTUAL_NODE_KIND_COLUMN_ID,
  type DashboardChartConfig,
  type DashboardComparisonPeriod,
  type DashboardDateGranularity,
  type DashboardValueAggregation,
  type DashboardValueMetric,
  type DashboardWordCloudShape,
} from "@/types/dashboard";
import {
  applyTableFiltersAndSort,
  parseLocalDateKey,
  toLocalDateKey,
  type TableColumnSchema,
  type TableFilterGroup,
  type TableViewSchema,
} from "@/types/table";
import type { StageTableRow, StageTableRowKind } from "./StageTableService";
import type { TableDataSource } from "./TableDataSource";

export async function readDashboardRows(source: TableDataSource, valid: () => boolean) {
  if (source.scopeKind === "single_doc") return source.getAllRowsSync();
  const scope = JSON.stringify(source.getScope?.());
  const rows: StageTableRow[] = [];
  const seen = new Set<string>();
  let total: number | undefined;
  do {
    if (!valid()) throw new Error("仪表盘已切换。");
    const page = await source.queryPage({
      offset: rows.length,
      limit: 500,
      filters: [],
      filterGroup: null,
      sort: null,
    });
    if (
      !valid() ||
      JSON.stringify(source.getScope?.()) !== scope ||
      (total !== undefined && total !== page.totalCount) ||
      page.offset !== rows.length ||
      (!page.rows.length && rows.length < page.totalCount)
    )
      throw new Error("仪表盘来源在读取期间变化，请刷新。");
    total = page.totalCount;
    for (const row of page.rows) {
      const key = JSON.stringify([row.docId, row.uuid]);
      if (!row.docId || seen.has(key)) throw new Error("仪表盘来源缺失或重复，请刷新工作空间。");
      seen.add(key);
      rows.push(row);
    }
  } while (rows.length < total);
  if (rows.length !== total) throw new Error("仪表盘行数与数据源不一致。");
  return rows;
}

export interface DashboardCategoryBucket {
  key: string;
  label: string;
  orderHint: number;
  optionColor?: string;
}

export interface DashboardSeriesData {
  key: string;
  label: string;
  color: string;
  seriesType: "bar" | "line";
  values: number[];
  /** 百分比堆积模式下对应的 0..100 百分比值 */
  percentValues: number[];
  /** 每个类别桶对应的源行 UUID 列表（用于点击图表高亮定位画布节点） */
  rowUuidsByCategory: string[][];
}

export interface DashboardWordCloudItem {
  word: string;
  count: number;
  weight: number;
  color: string;
  rowUuids: string[];
}

export interface DashboardMetricComparisonResult {
  currentValue: number;
  previousValue: number;
  diff: number;
  percentChange: number | null;
  trend: "up" | "down" | "flat";
  periodLabel: string;
}

export interface DashboardMetricResult {
  value: number;
  formattedValue: string;
  metricLabel: string;
  matchedRowCount: number;
  comparison?: DashboardMetricComparisonResult;
}

export interface DashboardComputedResult {
  totalSourceRows: number;
  filteredRows: StageTableRow[];
  categories: DashboardCategoryBucket[];
  series: DashboardSeriesData[];
  /** 每个类别下的所有系列合计值 */
  categoryTotals: number[];
  /** 所有数据点最大值与最小值（已考虑堆积模式） */
  maxValue: number;
  minValue: number;
  grandTotal: number;
  wordCloudItems: DashboardWordCloudItem[];
  metricResult?: DashboardMetricResult;
}

const NODE_KIND_LABELS: Record<StageTableRowKind, string> = {
  text: "文本节点",
  section: "分组框",
  media: "媒体节点",
  latex: "公式节点",
  reference: "引用块",
  image: "图片节点",
  svg: "SVG 节点",
  extension: "扩展节点",
};

const NODE_KIND_ORDER: readonly StageTableRowKind[] = [
  "text",
  "section",
  "latex",
  "media",
  "reference",
  "svg",
  "extension",
  "image",
];

const SELECT_COLOR_HEX: Record<string, string> = {
  blue: "#267EF0",
  green: "#38C976",
  amber: "#F59E0B",
  orange: "#FF7D34",
  purple: "#9E5CF6",
  rose: "#F0568C",
  cyan: "#06B6D4",
  gray: "#64748B",
};

const COMMON_STOP_WORDS = new Set([
  // Chinese common function words
  "的",
  "了",
  "和",
  "是",
  "在",
  "我",
  "有",
  "就",
  "不",
  "人",
  "都",
  "一",
  "一个",
  "上",
  "也",
  "很",
  "到",
  "说",
  "要",
  "去",
  "你",
  "会",
  "着",
  "没有",
  "看",
  "好",
  "自己",
  "这",
  "那",
  "个",
  "与",
  "及",
  "或",
  "为",
  "以",
  "把",
  "被",
  "从",
  "对",
  "中",
  "等",
  "可以",
  "进行",
  "使用",
  "通过",
  "以及",
  "如果",
  "但是",
  "因为",
  "所以",
  "什么",
  "怎么",
  "如何",
  "这个",
  "那个",
  "我们",
  "他们",
  "它们",
  // English common stop words
  "the",
  "be",
  "to",
  "of",
  "and",
  "a",
  "in",
  "that",
  "have",
  "i",
  "it",
  "for",
  "not",
  "on",
  "with",
  "he",
  "as",
  "you",
  "do",
  "at",
  "this",
  "but",
  "his",
  "by",
  "from",
  "they",
  "we",
  "say",
  "her",
  "she",
  "or",
  "an",
  "will",
  "my",
  "one",
  "all",
  "would",
  "there",
  "their",
  "is",
  "are",
  "was",
  "were",
  "been",
  "has",
  "had",
  "can",
  "into",
  "out",
  "no",
  "yes",
  "if",
  "so",
]);

const naturalCollator = new Intl.Collator("zh-Hans-CN", {
  numeric: true,
  sensitivity: "base",
});

export function isDateLikeColumn(columnId: string, customCol?: TableColumnSchema): boolean {
  if (columnId === "createdAt" || columnId === "updatedAt") return true;
  if (customCol?.type === "date") return true;
  return false;
}

export function isNumericMetricColumn(columnId: string, customCol?: TableColumnSchema): boolean {
  if (
    columnId === "images" ||
    columnId === "parents" ||
    columnId === "children" ||
    columnId === "roots" ||
    columnId === "inner"
  ) {
    return true;
  }
  if (!customCol) return false;
  return customCol.type === "number" || customCol.type === "formula";
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim()) {
    const trimmed = raw.trim();
    const localDate = parseLocalDateKey(trimmed);
    if (localDate) return localDate.getTime();
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function formatDateByGranularity(ms: number, granularity: DashboardDateGranularity): { key: string; label: string } {
  const date = new Date(ms);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const pad = (n: number) => String(n).padStart(2, "0");

  switch (granularity) {
    case "year":
      return { key: `${year}`, label: `${year}年` };
    case "quarter": {
      const q = Math.floor((month - 1) / 3) + 1;
      return { key: `${year}-Q${q}`, label: `${year} Q${q}` };
    }
    case "month":
      return { key: `${year}-${pad(month)}`, label: `${year}-${pad(month)}` };
    case "week": {
      // ISO week start (Monday)
      const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
      const dayOfWeek = (d.getDay() + 6) % 7;
      d.setDate(d.getDate() - dayOfWeek);
      const startKey = toLocalDateKey(d);
      return { key: startKey, label: `${startKey} 周` };
    }
    case "day":
    default: {
      const key = toLocalDateKey(date);
      return { key, label: key };
    }
  }
}

function extractRowCategoryTokens(
  row: StageTableRow,
  columnId: string,
  customCol: TableColumnSchema | undefined,
  dateGranularity: DashboardDateGranularity,
  emptyLabel: string,
): { key: string; label: string; orderHint: number; optionColor?: string; isEmpty?: boolean }[] {
  if (columnId === VIRTUAL_NODE_KIND_COLUMN_ID) {
    const idx = NODE_KIND_ORDER.indexOf(row.kind);
    return [
      {
        key: row.kind,
        label: NODE_KIND_LABELS[row.kind] ?? row.kind,
        orderHint: idx >= 0 ? idx : 999,
      },
    ];
  }

  if (columnId === "name") {
    const text = row.primaryText.trim();
    if (!text) return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    return [{ key: text, label: text, orderHint: 0 }];
  }
  if (columnId === "sourceFile") {
    const text = (row.sourceFile ?? "").trim();
    if (!text) return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    return [{ key: text, label: text, orderHint: 0 }];
  }
  if (columnId === "sourceFolder") {
    const text = (row.sourceFolder ?? "").trim();
    if (!text) return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    return [{ key: text, label: text, orderHint: 0 }];
  }
  if (columnId === "isRoot") {
    return row.isRoot
      ? [{ key: "true", label: "是根节点", orderHint: 0, optionColor: "#38C976" }]
      : [{ key: "false", label: "非根节点", orderHint: 1, optionColor: "#64748B" }];
  }
  if (columnId === "images") {
    const count = row.images.length;
    return count > 0
      ? [{ key: "has_images", label: "含图片", orderHint: 0, optionColor: "#267EF0" }]
      : [{ key: "no_images", label: "无图片", orderHint: 1, optionColor: "#94A3B8" }];
  }
  if (columnId === "createdAt" || columnId === "updatedAt") {
    const ts = columnId === "createdAt" ? row.createdAt : row.updatedAt;
    if (!ts || !Number.isFinite(ts)) {
      return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    }
    const bucket = formatDateByGranularity(ts, dateGranularity);
    return [{ key: bucket.key, label: bucket.label, orderHint: 0 }];
  }
  if (columnId === "outer") {
    if (!row.outer) {
      return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    }
    const label = row.outer.label.trim() || "未命名分组框";
    return [{ key: row.outer.uuid, label, orderHint: 0 }];
  }
  if (columnId === "parents" || columnId === "children" || columnId === "roots" || columnId === "inner") {
    const items =
      columnId === "parents"
        ? row.parents
        : columnId === "children"
          ? row.children
          : columnId === "roots"
            ? (row.roots ?? [])
            : row.inner;
    if (items.length === 0) {
      return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    }
    return items.map((item) => ({
      key: item.uuid,
      label: item.label.trim() || "未命名节点",
      orderHint: 0,
    }));
  }

  // Custom column
  if (!customCol) {
    return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
  }

  if (customCol.type === "formula") {
    const evaluated = row.formulaValues[customCol.id];
    if (!evaluated || evaluated.kind === "empty" || !evaluated.displayText.trim()) {
      return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    }
    if (evaluated.kind === "date" && typeof evaluated.dateMs === "number") {
      const bucket = formatDateByGranularity(evaluated.dateMs, dateGranularity);
      return [{ key: bucket.key, label: bucket.label, orderHint: 0 }];
    }
    const text = evaluated.displayText.trim();
    return [{ key: text, label: text, orderHint: 0 }];
  }

  const rawVal = row.tableFields[customCol.id];
  if (rawVal === null || rawVal === undefined) {
    return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
  }

  if (customCol.type === "select") {
    if (typeof rawVal !== "string" || !rawVal.trim()) {
      return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    }
    const options = customCol.options ?? [];
    const optIndex = options.findIndex((o) => o.id === rawVal || o.name === rawVal);
    if (optIndex >= 0) {
      const opt = options[optIndex];
      return [
        {
          key: opt.id,
          label: opt.name,
          orderHint: optIndex,
          optionColor: SELECT_COLOR_HEX[opt.color] ?? undefined,
        },
      ];
    }
    return [{ key: rawVal, label: rawVal, orderHint: options.length + 1 }];
  }

  if (customCol.type === "multi_select") {
    const arr = Array.isArray(rawVal) ? rawVal : typeof rawVal === "string" && rawVal ? [rawVal] : [];
    if (arr.length === 0) {
      return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    }
    const options = customCol.options ?? [];
    const tokens = arr
      .map((id) => {
        const optIndex = options.findIndex((o) => o.id === id || o.name === id);
        if (optIndex >= 0) {
          const opt = options[optIndex];
          return {
            key: opt.id,
            label: opt.name,
            orderHint: optIndex,
            optionColor: SELECT_COLOR_HEX[opt.color] ?? undefined,
          };
        }
        return id.trim() ? { key: id, label: id, orderHint: options.length + 1 } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return tokens.length > 0
      ? tokens
      : [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
  }

  if (customCol.type === "date") {
    const ms = parseTimestampMs(rawVal);
    if (ms === null) {
      return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    }
    const bucket = formatDateByGranularity(ms, dateGranularity);
    return [{ key: bucket.key, label: bucket.label, orderHint: 0 }];
  }

  if (customCol.type === "number") {
    const num = typeof rawVal === "number" ? rawVal : Number(rawVal);
    if (!Number.isFinite(num)) {
      return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
    }
    const label = formatNumberCompact(num);
    return [{ key: String(num), label, orderHint: num }];
  }

  const text = String(rawVal).trim();
  if (!text) {
    return [{ key: "__empty__", label: emptyLabel, orderHint: Number.MAX_SAFE_INTEGER, isEmpty: true }];
  }
  return [{ key: text, label: text, orderHint: 0 }];
}

function extractRowNumericValue(
  row: StageTableRow,
  columnId: string,
  customCol: TableColumnSchema | undefined,
): number | null {
  if (columnId === "images") return row.images.length;
  if (columnId === "parents") return row.parents.length;
  if (columnId === "children") return row.children.length;
  if (columnId === "roots") return (row.roots ?? []).length;
  if (columnId === "inner") return row.inner.length;
  if (columnId === "isRoot") return row.isRoot ? 1 : 0;
  if (columnId === "createdAt") return row.createdAt || null;
  if (columnId === "updatedAt") return row.updatedAt || null;

  if (!customCol) return null;
  if (customCol.type === "formula") {
    const ev = row.formulaValues[customCol.id];
    if (!ev) return null;
    if (typeof ev.numericValue === "number" && Number.isFinite(ev.numericValue)) return ev.numericValue;
    if (ev.kind === "boolean") return ev.displayText === "true" || ev.displayText === "TRUE" ? 1 : 0;
    const parsed = Number(ev.displayText);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const raw = row.tableFields[customCol.id];
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string" && raw.trim() !== "") {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function extractRowTextForWordCloud(
  row: StageTableRow,
  columnId: string,
  customCol: TableColumnSchema | undefined,
): string {
  if (columnId === "name") return row.primaryText;
  if (columnId === "sourceFile") return row.sourceFile ?? "";
  if (columnId === "sourceFolder") return row.sourceFolder ?? "";
  if (columnId === VIRTUAL_NODE_KIND_COLUMN_ID) return NODE_KIND_LABELS[row.kind] ?? row.kind;
  if (columnId === "outer") return row.outer?.label ?? "";
  if (columnId === "parents") return row.parents.map((x) => x.label).join(" ");
  if (columnId === "children") return row.children.map((x) => x.label).join(" ");
  if (columnId === "roots") return (row.roots ?? []).map((x) => x.label).join(" ");
  if (columnId === "inner") return row.inner.map((x) => x.label).join(" ");
  if (!customCol) return row.primaryText;

  if (customCol.type === "formula") {
    return row.formulaValues[customCol.id]?.displayText ?? "";
  }
  const raw = row.tableFields[customCol.id];
  if (raw === null || raw === undefined) return "";
  if (customCol.type === "select" && typeof raw === "string") {
    const opt = customCol.options?.find((o) => o.id === raw || o.name === raw);
    return opt?.name ?? raw;
  }
  if (customCol.type === "multi_select" && Array.isArray(raw)) {
    return raw.map((id) => customCol.options?.find((o) => o.id === id || o.name === id)?.name ?? id).join(" ");
  }
  return Array.isArray(raw) ? raw.join(" ") : String(raw);
}

function extractRowRawDisplayKey(
  row: StageTableRow,
  columnId: string,
  customCol: TableColumnSchema | undefined,
): string | null {
  const txt = extractRowTextForWordCloud(row, columnId, customCol).trim();
  return txt.length > 0 ? txt : null;
}

function aggregateRowsForMetric(
  rows: readonly StageTableRow[],
  metric: DashboardValueMetric,
  customColumnMap: ReadonlyMap<string, TableColumnSchema>,
): number {
  if (metric.kind === "count" || !metric.columnId) {
    return rows.length;
  }
  const colId = metric.columnId;
  const customCol = customColumnMap.get(colId);

  if (metric.aggregation === "count") {
    return rows.length;
  }
  if (metric.aggregation === "count_non_empty") {
    let n = 0;
    for (const row of rows) {
      if (extractRowRawDisplayKey(row, colId, customCol) !== null) n++;
    }
    return n;
  }
  if (metric.aggregation === "count_unique") {
    const set = new Set<string>();
    for (const row of rows) {
      const k = extractRowRawDisplayKey(row, colId, customCol);
      if (k !== null) set.add(k);
    }
    return set.size;
  }

  let count = 0;
  let value = metric.aggregation === "min" ? Infinity : metric.aggregation === "max" ? -Infinity : 0;
  for (const row of rows) {
    const v = extractRowNumericValue(row, colId, customCol);
    if (v === null) continue;
    count++;
    if (metric.aggregation === "min") value = Math.min(value, v);
    else if (metric.aggregation === "max") value = Math.max(value, v);
    else if (metric.aggregation === "sum" || metric.aggregation === "avg") value += v;
    else value = count;
  }
  if (count === 0) return 0;
  return metric.aggregation === "avg" ? value / count : value;
}

export function getAggregationLabel(agg: DashboardValueAggregation): string {
  switch (agg) {
    case "sum":
      return "求和";
    case "avg":
      return "平均值";
    case "max":
      return "最大值";
    case "min":
      return "最小值";
    case "count":
      return "计数";
    case "count_non_empty":
      return "非空数";
    case "count_unique":
      return "去重计数";
  }
}

export function getMetricDisplayLabel(metric: DashboardValueMetric, getColumnLabel: (colId: string) => string): string {
  if (metric.kind === "count" || !metric.columnId) {
    return "记录数";
  }
  const colLabel = metric.columnId === VIRTUAL_NODE_KIND_COLUMN_ID ? "节点类型" : getColumnLabel(metric.columnId);
  return `${colLabel}(${getAggregationLabel(metric.aggregation)})`;
}

export function formatNumberCompact(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (Number.isInteger(value)) {
    return value.toLocaleString("zh-CN");
  }
  return Number(value.toFixed(2)).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}

export function computeNiceScale(
  rawMin: number,
  rawMax: number,
  userMin: number | null,
  userMax: number | null,
  userStep: number | null,
  logScale: boolean,
  isPercent: boolean,
): { min: number; max: number; ticks: number[] } {
  if (isPercent) {
    return { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] };
  }
  if (logScale) {
    const safeMax = Math.max(10, userMax ?? rawMax);
    const maxExp = Math.max(1, Math.ceil(Math.log10(safeMax)));
    const minExp = userMin !== null && userMin > 0 ? Math.floor(Math.log10(userMin)) : 0;
    const ticks: number[] = [];
    for (let e = minExp; e <= maxExp; e++) {
      ticks.push(Math.pow(10, e));
    }
    return { min: Math.pow(10, minExp), max: Math.pow(10, maxExp), ticks };
  }

  const min = userMin !== null ? userMin : Math.min(0, rawMin);
  let max = userMax !== null ? userMax : Math.max(rawMax, 1);
  if (max <= min) max = min + 1;

  if (userStep !== null && userStep > 0) {
    const step = userStep;
    const ticks: number[] = [];
    const start = userMin !== null ? min : Math.floor(min / step) * step;
    const end = userMax !== null ? max : Math.ceil(max / step) * step;
    const maxTicks = 24;
    const actualStep = (end - start) / step > maxTicks ? (end - start) / 5 : step;
    for (let v = start; v <= end + actualStep * 1e-6 && ticks.length < 30; v += actualStep) {
      ticks.push(Number(v.toFixed(6)));
    }
    return { min: ticks[0] ?? start, max: ticks[ticks.length - 1] ?? end, ticks };
  }

  const range = max - min;
  const roughStep = range / 5;
  const pow10 = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / pow10;
  let niceStep: number;
  if (norm <= 1) niceStep = 1 * pow10;
  else if (norm <= 2) niceStep = 2 * pow10;
  else if (norm <= 2.5) niceStep = 2.5 * pow10;
  else if (norm <= 5) niceStep = 5 * pow10;
  else niceStep = 10 * pow10;

  if (Number.isInteger(rawMax) && rawMax <= 5 && userMax === null && userMin === null && rawMin >= 0) {
    niceStep = 1;
  }

  const niceMin = userMin !== null ? userMin : Math.floor(min / niceStep) * niceStep;
  const niceMax = userMax !== null ? userMax : Math.max(niceStep, Math.ceil(max / niceStep) * niceStep);
  const ticks: number[] = [];
  for (let v = niceMin; v <= niceMax + niceStep * 1e-6 && ticks.length < 20; v += niceStep) {
    ticks.push(Number(v.toFixed(6)));
  }
  return { min: niceMin, max: niceMax, ticks };
}

export function projectScaleValue(value: number, min: number, max: number, logScale: boolean): number {
  if (logScale) {
    const safeMin = Math.max(1e-6, min);
    const safeMax = Math.max(safeMin * 10, max);
    const safeVal = Math.max(safeMin, value);
    return (Math.log10(safeVal) - Math.log10(safeMin)) / (Math.log10(safeMax) - Math.log10(safeMin));
  }
  if (max === min) return 0;
  return (value - min) / (max - min);
}

export function isPointInWordCloudShape(nx: number, ny: number, shape: DashboardWordCloudShape): boolean {
  switch (shape) {
    case "circle":
      return nx * nx + ny * ny <= 0.92;
    case "diamond":
      return Math.abs(nx) + Math.abs(ny) <= 1.05;
    case "rect":
      return Math.abs(nx) <= 0.95 && Math.abs(ny) <= 0.9;
    case "heart": {
      const x = nx * 1.15;
      const y = -ny * 1.15 + 0.15;
      const a = x * x + y * y - 0.65;
      return a * a * a - x * x * y * y * y <= 0;
    }
    case "star": {
      const r = Math.hypot(nx, ny);
      const theta = Math.atan2(ny, nx);
      const maxR = 0.62 + 0.36 * Math.cos(5 * theta - Math.PI / 2);
      return r <= maxR;
    }
    case "cloud":
    default: {
      const c1 = (nx + 0.35) ** 2 / 0.25 + (ny - 0.08) ** 2 / 0.22 <= 1;
      const c2 = (nx - 0.35) ** 2 / 0.25 + (ny - 0.08) ** 2 / 0.22 <= 1;
      const c3 = nx ** 2 / 0.32 + (ny + 0.14) ** 2 / 0.28 <= 1;
      const c4 = Math.abs(nx) <= 0.72 && ny >= -0.05 && ny <= 0.42;
      return c1 || c2 || c3 || c4;
    }
  }
}

function getRowDateMs(
  row: StageTableRow,
  dateColumnId: string,
  customColumnMap: ReadonlyMap<string, TableColumnSchema>,
): number | null {
  if (dateColumnId === "createdAt") return row.createdAt || null;
  if (dateColumnId === "updatedAt") return row.updatedAt || null;
  const col = customColumnMap.get(dateColumnId);
  if (!col) return null;
  if (col.type === "formula") {
    const ev = row.formulaValues[col.id];
    return typeof ev?.dateMs === "number" ? ev.dateMs : null;
  }
  return parseTimestampMs(row.tableFields[col.id]);
}

function computeComparisonBounds(
  period: DashboardComparisonPeriod,
  now: Date,
): { currentStart: number; currentEnd: number; prevStart: number; prevEnd: number; label: string } {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY = 86_400_000;
  switch (period) {
    case "day": {
      // 昨天对比前天（对齐腾讯文档默认同环比）
      return {
        currentStart: startOfToday - DAY,
        currentEnd: startOfToday,
        prevStart: startOfToday - 2 * DAY,
        prevEnd: startOfToday - DAY,
        label: "较前日",
      };
    }
    case "week": {
      const dayOfWeek = (now.getDay() + 6) % 7;
      const startOfThisWeek = startOfToday - dayOfWeek * DAY;
      return {
        currentStart: startOfThisWeek,
        currentEnd: startOfThisWeek + 7 * DAY,
        prevStart: startOfThisWeek - 7 * DAY,
        prevEnd: startOfThisWeek,
        label: "较上周",
      };
    }
    case "month": {
      const curStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
      const nextStart = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
      const prevStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
      return {
        currentStart: curStart,
        currentEnd: nextStart,
        prevStart,
        prevEnd: curStart,
        label: "较上月",
      };
    }
    case "year": {
      const curStart = new Date(now.getFullYear(), 0, 1).getTime();
      const nextStart = new Date(now.getFullYear() + 1, 0, 1).getTime();
      const prevStart = new Date(now.getFullYear() - 1, 0, 1).getTime();
      return {
        currentStart: curStart,
        currentEnd: nextStart,
        prevStart,
        prevEnd: curStart,
        label: "较去年",
      };
    }
  }
}

function tokenizeTextForWordCloud(text: string): string[] {
  const tokens: string[] = [];
  // Extract English/alphanumeric words (>= 2 chars)
  const latinMatches = text.match(/[A-Za-z][A-Za-z0-9_-]{1,24}/g);
  if (latinMatches) {
    for (const w of latinMatches) {
      tokens.push(w.toLowerCase());
    }
  }
  // Extract Chinese phrases separated by punctuation/spaces
  const cjkSegments = text.match(/[\u4e00-\u9fff]{2,}/g);
  if (cjkSegments) {
    for (const seg of cjkSegments) {
      if (seg.length <= 6) {
        tokens.push(seg);
      } else {
        // Use Intl.Segmenter when available for accurate Chinese word segmentation
        const SegmenterCtor = (
          Intl as unknown as {
            Segmenter?: new (
              locale: string,
              opts: { granularity: "word" },
            ) => { segment(input: string): Iterable<{ segment: string; isWordLike?: boolean }> };
          }
        ).Segmenter;
        if (SegmenterCtor) {
          const segmenter = new SegmenterCtor("zh-CN", { granularity: "word" });
          for (const part of segmenter.segment(seg)) {
            if (part.isWordLike && part.segment.length >= 2) {
              tokens.push(part.segment);
            }
          }
        } else {
          // Fallback 2-gram window
          for (let i = 0; i <= seg.length - 2; i += 2) {
            tokens.push(seg.slice(i, i + 2));
          }
        }
      }
    }
  }
  return tokens;
}

export function computeDashboardChartData(options: {
  config: DashboardChartConfig;
  allRows: readonly StageTableRow[];
  columns: readonly TableColumnSchema[];
  customColumnMap: ReadonlyMap<string, TableColumnSchema>;
  views: readonly TableViewSchema[];
  getColumnLabel: (colId: string) => string;
  globalFilterGroup?: TableFilterGroup | null;
  emptyLabel?: string;
  now?: Date;
}): DashboardComputedResult {
  const {
    config,
    allRows,
    columns,
    customColumnMap,
    views,
    getColumnLabel,
    globalFilterGroup,
    emptyLabel = "(空)",
    now = new Date(),
  } = options;

  // 1. Resolve source rows (view filter -> chart filter -> dashboard global filter)
  let filteredRows: StageTableRow[] = [...allRows];
  if (config.sourceViewId && config.sourceViewId !== "all") {
    const sourceView = views.find((v) => v.id === config.sourceViewId);
    if (sourceView) {
      filteredRows = applyTableFiltersAndSort(
        filteredRows,
        columns,
        sourceView.filters ?? [],
        null,
        sourceView.filterGroup,
        now,
      );
    }
  }
  if (config.filterGroup && config.filterGroup.conditions.length > 0) {
    filteredRows = applyTableFiltersAndSort(filteredRows, columns, [], null, config.filterGroup, now);
  }
  if (globalFilterGroup && globalFilterGroup.conditions.length > 0) {
    filteredRows = applyTableFiltersAndSort(filteredRows, columns, [], null, globalFilterGroup, now);
  }

  const palette = getDashboardPalette(config.paletteId);

  // 2. Text chart
  if (config.chartType === "text") {
    return {
      totalSourceRows: allRows.length,
      filteredRows,
      categories: [],
      series: [],
      categoryTotals: [],
      maxValue: 0,
      minValue: 0,
      grandTotal: 0,
      wordCloudItems: [],
    };
  }

  // 3. Word cloud chart
  if (config.chartType === "wordcloud") {
    const kwColId = config.keywordColumnId || "name";
    const kwCol = customColumnMap.get(kwColId);
    const customStops = new Set(
      config.wordCloudFilterCustom
        ? config.wordCloudCustomStopWords
            .split(/\s+/)
            .map((w) => w.trim().toLowerCase())
            .filter(Boolean)
        : [],
    );

    const freqMap = new Map<string, { display: string; count: number; rowUuids: Set<string> }>();
    for (const row of filteredRows) {
      const text = extractRowTextForWordCloud(row, kwColId, kwCol);
      if (!text.trim()) continue;
      const tokens = tokenizeTextForWordCloud(text);
      for (const tok of tokens) {
        const lower = tok.toLowerCase();
        if (config.wordCloudFilterCommon && COMMON_STOP_WORDS.has(lower)) continue;
        if (config.wordCloudFilterCustom && customStops.has(lower)) continue;
        let entry = freqMap.get(lower);
        if (!entry) {
          entry = { display: tok, count: 0, rowUuids: new Set() };
          freqMap.set(lower, entry);
        }
        entry.count++;
        entry.rowUuids.add(row.uuid);
      }
    }

    const sorted = [...freqMap.values()]
      .sort((a, b) => b.count - a.count || naturalCollator.compare(a.display, b.display))
      .slice(0, Math.max(1, config.wordCloudMaxWords));
    const maxCount = sorted[0]?.count ?? 1;
    const minCount = sorted[sorted.length - 1]?.count ?? 1;

    const wordCloudItems: DashboardWordCloudItem[] = sorted.map((item, idx) => ({
      word: item.display,
      count: item.count,
      weight: maxCount === minCount ? 1 : (item.count - minCount) / (maxCount - minCount),
      color: palette.colors[idx % palette.colors.length],
      rowUuids: [...item.rowUuids],
    }));

    return {
      totalSourceRows: allRows.length,
      filteredRows,
      categories: [],
      series: [],
      categoryTotals: [],
      maxValue: maxCount,
      minValue: 0,
      grandTotal: sorted.reduce((acc, i) => acc + i.count, 0),
      wordCloudItems,
    };
  }

  // 4. Metric Card (指标卡)
  if (config.chartType === "metric") {
    const metric = config.metrics[0] ?? { id: "default", kind: "count", aggregation: "count" };
    const value = aggregateRowsForMetric(filteredRows, metric, customColumnMap);
    const metricLabel = getMetricDisplayLabel(metric, getColumnLabel);
    let comparison: DashboardMetricComparisonResult | undefined;

    if (config.metricShowComparison) {
      const bounds = computeComparisonBounds(config.metricComparisonPeriod, now);
      const curRows: StageTableRow[] = [];
      const prevRows: StageTableRow[] = [];
      for (const row of filteredRows) {
        const ms = getRowDateMs(row, config.metricComparisonDateColumnId || "createdAt", customColumnMap);
        if (ms === null) continue;
        if (ms >= bounds.currentStart && ms < bounds.currentEnd) curRows.push(row);
        else if (ms >= bounds.prevStart && ms < bounds.prevEnd) prevRows.push(row);
      }
      const curVal = aggregateRowsForMetric(curRows, metric, customColumnMap);
      const prevVal = aggregateRowsForMetric(prevRows, metric, customColumnMap);
      const diff = curVal - prevVal;
      const percentChange = prevVal === 0 ? (curVal === 0 ? 0 : null) : (diff / Math.abs(prevVal)) * 100;
      comparison = {
        currentValue: curVal,
        previousValue: prevVal,
        diff,
        percentChange,
        trend: diff > 0 ? "up" : diff < 0 ? "down" : "flat",
        periodLabel: bounds.label,
      };
    }

    return {
      totalSourceRows: allRows.length,
      filteredRows,
      categories: [],
      series: [],
      categoryTotals: [],
      maxValue: value,
      minValue: 0,
      grandTotal: value,
      wordCloudItems: [],
      metricResult: {
        value,
        formattedValue: formatNumberCompact(value),
        metricLabel,
        matchedRowCount: filteredRows.length,
        comparison,
      },
    };
  }

  // 5. Category-based charts: bar, line, pie, horizontal_bar, combo, summary_table
  const catColId = config.categoryColumnId || VIRTUAL_NODE_KIND_COLUMN_ID;
  const catCol = customColumnMap.get(catColId);
  const metrics =
    config.chartType === "pie"
      ? [config.metrics[0] ?? { id: "default", kind: "count", aggregation: "count" }]
      : config.metrics.length > 0
        ? config.metrics
        : [{ id: "default", kind: "count" as const, aggregation: "count" as const, seriesType: "bar" as const }];

  // Secondary category is only allowed when chart supports it and there is <= 1 metric
  const supportsSecondary = config.chartType !== "pie" && metrics.length === 1;
  const secColId = supportsSecondary ? config.secondaryCategoryColumnId : null;
  const secCol = secColId ? customColumnMap.get(secColId) : undefined;

  const categoryMap = new Map<
    string,
    { bucket: DashboardCategoryBucket; firstRowIndex: number; rows: StageTableRow[]; primaryValue?: number }
  >();
  const secondaryMap = new Map<string, { bucket: DashboardCategoryBucket; firstRowIndex: number }>();
  const cellRowsMap = new Map<string, StageTableRow[]>();

  filteredRows.forEach((row, rowIdx) => {
    const catTokens = extractRowCategoryTokens(row, catColId, catCol, config.dateGranularity, emptyLabel);
    const secTokens = secColId
      ? extractRowCategoryTokens(row, secColId, secCol, config.dateGranularity, emptyLabel)
      : null;

    for (const cTok of catTokens) {
      if (cTok.isEmpty && !config.showEmptyCategory) continue;
      let cEntry = categoryMap.get(cTok.key);
      if (!cEntry) {
        cEntry = {
          bucket: {
            key: cTok.key,
            label: cTok.label,
            orderHint: cTok.orderHint,
            optionColor: cTok.optionColor,
          },
          firstRowIndex: rowIdx,
          rows: [],
        };
        categoryMap.set(cTok.key, cEntry);
      }
      cEntry.rows.push(row);

      if (secTokens) {
        for (const sTok of secTokens) {
          if (sTok.isEmpty && !config.showEmptyCategory) continue;
          if (!secondaryMap.has(sTok.key)) {
            secondaryMap.set(sTok.key, {
              bucket: {
                key: sTok.key,
                label: sTok.label,
                orderHint: sTok.orderHint,
                optionColor: sTok.optionColor,
              },
              firstRowIndex: rowIdx,
            });
          }
          const cellKey = `${cTok.key}\u0000${sTok.key}`;
          let cellRows = cellRowsMap.get(cellKey);
          if (!cellRows) {
            cellRows = [];
            cellRowsMap.set(cellKey, cellRows);
          }
          cellRows.push(row);
        }
      }
    }
  });

  // Sort categories
  const categoryEntries = [...categoryMap.values()];
  const dir = config.sortDirection === "desc" ? -1 : 1;
  const primaryMetric = metrics[0];
  if (config.sortBy === "value") {
    for (const entry of categoryEntries) {
      entry.primaryValue = aggregateRowsForMetric(entry.rows, primaryMetric, customColumnMap);
    }
  }
  const isSelectCat =
    catCol?.type === "select" || catCol?.type === "multi_select" || catColId === VIRTUAL_NODE_KIND_COLUMN_ID;
  const isDateCat = isDateLikeColumn(catColId, catCol);

  categoryEntries.sort((a, b) => {
    if (config.sortBy === "record_order") {
      return (a.firstRowIndex - b.firstRowIndex) * dir;
    }
    if (config.sortBy === "value") {
      const va = a.primaryValue!;
      const vb = b.primaryValue!;
      if (va !== vb) return (va - vb) * dir;
      return naturalCollator.compare(a.bucket.label, b.bucket.label);
    }
    // sortBy === "category"
    if (isSelectCat) {
      if (a.bucket.orderHint !== b.bucket.orderHint) return (a.bucket.orderHint - b.bucket.orderHint) * dir;
    }
    if (isDateCat) {
      if (a.bucket.key === "__empty__") return 1;
      if (b.bucket.key === "__empty__") return -1;
      return a.bucket.key.localeCompare(b.bucket.key) * dir;
    }
    if (catCol?.type === "number") {
      const na = a.bucket.orderHint;
      const nb = b.bucket.orderHint;
      if (na !== nb) return (na - nb) * dir;
    }
    if (a.bucket.key === "__empty__") return 1;
    if (b.bucket.key === "__empty__") return -1;
    return naturalCollator.compare(a.bucket.label, b.bucket.label) * dir;
  });

  const categories = categoryEntries.map((e) => e.bucket);

  // Build series
  const series: DashboardSeriesData[] = [];
  if (secColId && secondaryMap.size > 0) {
    const secEntries = [...secondaryMap.values()].sort((a, b) => {
      if (a.bucket.orderHint !== b.bucket.orderHint) return a.bucket.orderHint - b.bucket.orderHint;
      return naturalCollator.compare(a.bucket.label, b.bucket.label);
    });
    secEntries.forEach((sec, sIdx) => {
      const values: number[] = [];
      const rowUuidsByCategory: string[][] = [];
      for (const cat of categories) {
        const cellRows = cellRowsMap.get(`${cat.key}\u0000${sec.bucket.key}`) ?? [];
        values.push(aggregateRowsForMetric(cellRows, primaryMetric, customColumnMap));
        rowUuidsByCategory.push(cellRows.map((r) => r.uuid));
      }
      series.push({
        key: sec.bucket.key,
        label: sec.bucket.label,
        color: sec.bucket.optionColor ?? palette.colors[sIdx % palette.colors.length],
        seriesType: config.chartType === "combo" ? (sIdx === 0 ? "bar" : "line") : "bar",
        values,
        percentValues: new Array(categories.length).fill(0),
        rowUuidsByCategory,
      });
    });
  } else {
    metrics.forEach((metric, mIdx) => {
      const values: number[] = [];
      const rowUuidsByCategory: string[][] = [];
      for (const entry of categoryEntries) {
        values.push(
          mIdx === 0 && entry.primaryValue !== undefined
            ? entry.primaryValue
            : aggregateRowsForMetric(entry.rows, metric, customColumnMap),
        );
        rowUuidsByCategory.push(entry.rows.map((r) => r.uuid));
      }
      const seriesType: "bar" | "line" =
        config.chartType === "line"
          ? "line"
          : config.chartType === "combo"
            ? (metric.seriesType ?? (mIdx === 0 ? "bar" : "line"))
            : "bar";
      series.push({
        key: metric.id,
        label: getMetricDisplayLabel(metric, getColumnLabel),
        color: palette.colors[mIdx % palette.colors.length],
        seriesType,
        values,
        percentValues: new Array(categories.length).fill(0),
        rowUuidsByCategory,
      });
    });
  }

  // Compute totals, percentage stacked values, and min/max bounds
  const categoryTotals = categories.map((_, cIdx) =>
    series.reduce((acc, s) => acc + Math.max(0, s.values[cIdx] ?? 0), 0),
  );
  for (let cIdx = 0; cIdx < categories.length; cIdx++) {
    const total = categoryTotals[cIdx];
    for (const s of series) {
      const v = Math.max(0, s.values[cIdx] ?? 0);
      s.percentValues[cIdx] = total > 0 ? (v / total) * 100 : 0;
    }
  }

  const isStacked =
    (config.chartType === "bar" || config.chartType === "horizontal_bar") &&
    (config.barSubtype === "stacked" || config.barSubtype === "percent_stacked");
  const isPercentStacked =
    (config.chartType === "bar" || config.chartType === "horizontal_bar") && config.barSubtype === "percent_stacked";

  let maxValue = 0;
  let minValue = 0;
  if (isPercentStacked) {
    maxValue = 100;
    minValue = 0;
  } else if (isStacked) {
    for (let cIdx = 0; cIdx < categories.length; cIdx++) {
      let posSum = 0;
      let negSum = 0;
      for (const s of series) {
        const v = s.values[cIdx] ?? 0;
        if (v >= 0) posSum += v;
        else negSum += v;
      }
      if (posSum > maxValue) maxValue = posSum;
      if (negSum < minValue) minValue = negSum;
    }
  } else {
    for (const s of series) {
      for (const v of s.values) {
        if (v > maxValue) maxValue = v;
        if (v < minValue) minValue = v;
      }
    }
  }

  const grandTotal = categoryTotals.reduce((acc, n) => acc + n, 0);

  return {
    totalSourceRows: allRows.length,
    filteredRows,
    categories,
    series,
    categoryTotals,
    maxValue,
    minValue,
    grandTotal,
    wordCloudItems: [],
  };
}
