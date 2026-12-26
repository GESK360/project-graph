import type { TableColumnSchema, TableFilterGroup } from "./table";

export type DashboardChartType =
  | "bar"
  | "line"
  | "pie"
  | "horizontal_bar"
  | "combo"
  | "summary_table"
  | "wordcloud"
  | "metric"
  | "text";

export const DASHBOARD_CHART_TYPES: readonly DashboardChartType[] = [
  "bar",
  "line",
  "pie",
  "horizontal_bar",
  "combo",
  "summary_table",
  "wordcloud",
  "metric",
  "text",
];

export type DashboardBarSubtype = "grouped" | "stacked" | "percent_stacked";
export type DashboardLineSubtype = "straight" | "smooth";
export type DashboardPieSubtype = "pie" | "donut";
export type DashboardWordCloudShape = "cloud" | "circle" | "diamond" | "rect" | "star" | "heart";

export type DashboardSortBy = "category" | "value" | "record_order";
export type DashboardSortDirection = "asc" | "desc";

export type DashboardDateGranularity = "day" | "week" | "month" | "quarter" | "year";

export type DashboardValueAggregation = "sum" | "avg" | "max" | "min" | "count" | "count_non_empty" | "count_unique";

export type DashboardComboSeriesType = "bar" | "line";

export interface DashboardValueMetric {
  id: string;
  kind: "count" | "field";
  columnId?: string;
  aggregation: DashboardValueAggregation;
  seriesType?: DashboardComboSeriesType;
}

export type DashboardLegendPosition = "top" | "bottom" | "left" | "right" | "top-right";
export type DashboardDataLabelPosition = "center" | "inside" | "outside" | "inside_base";

export type DashboardComparisonPeriod = "day" | "week" | "month" | "year";
export type DashboardComparisonMode = "percent" | "diff" | "previous";

export interface DashboardColorPalette {
  id: string;
  name: string;
  colors: readonly string[];
}

export const DASHBOARD_COLOR_PALETTES: readonly DashboardColorPalette[] = [
  {
    id: "tencent_default",
    name: "默认多彩",
    colors: ["#267EF0", "#38C976", "#FFCA28", "#FF7D34", "#9E5CF6", "#5B7CFA", "#20C9C9", "#F0568C"],
  },
  {
    id: "business_blue",
    name: "商务蓝",
    colors: ["#1D6FE2", "#3B8BF5", "#60A5FA", "#93C5FD", "#1E40AF", "#2563EB", "#0284C7", "#38BDF8"],
  },
  {
    id: "fresh_green",
    name: "翠绿清新",
    colors: ["#16A34A", "#22C55E", "#4ADE80", "#10B981", "#14B8A6", "#84CC16", "#059669", "#34D399"],
  },
  {
    id: "warm_sunset",
    name: "暖阳橙红",
    colors: ["#F97316", "#EF4444", "#F59E0B", "#FB7185", "#EA580C", "#FBBF24", "#E11D48", "#FB923C"],
  },
  {
    id: "dream_purple",
    name: "梦幻紫",
    colors: ["#7C3AED", "#8B5CF6", "#A855F7", "#C084FC", "#6366F1", "#EC4899", "#D946EF", "#818CF8"],
  },
  {
    id: "morandi",
    name: "莫兰迪",
    colors: ["#6B8E9B", "#A3B18A", "#D4A373", "#B5838D", "#8E9AAF", "#CB997E", "#9C89B8", "#84A59D"],
  },
  {
    id: "macaron",
    name: "马卡龙",
    colors: ["#60A5FA", "#6EE7B7", "#FDE047", "#FDA4AF", "#C4B5FD", "#67E8F9", "#FDBA74", "#F9A8D4"],
  },
  {
    id: "cyber_neon",
    name: "极客霓虹",
    colors: ["#06B6D4", "#8B5CF6", "#EC4899", "#10B981", "#F59E0B", "#3B82F6", "#F43F5E", "#22D3EE"],
  },
  {
    id: "ocean_teal",
    name: "海洋蓝绿",
    colors: ["#0891B2", "#0EA5E9", "#14B8A6", "#2DD4BF", "#0284C7", "#0D9488", "#38BDF8", "#06B6D4"],
  },
  {
    id: "forest_earth",
    name: "森林大地",
    colors: ["#2D6A4F", "#40916C", "#52B788", "#D97706", "#B45309", "#74C69D", "#92400E", "#1B4332"],
  },
  {
    id: "berry_rose",
    name: "霞光粉紫",
    colors: ["#E11D48", "#EC4899", "#DB2777", "#A855F7", "#F43F5E", "#C026D3", "#FB7185", "#9333EA"],
  },
  {
    id: "classic_contrast",
    name: "高对比度",
    colors: ["#2563EB", "#DC2626", "#16A34A", "#CA8A04", "#9333EA", "#0891B2", "#EA580C", "#4F46E5"],
  },
  {
    id: "slate_mono",
    name: "灰度商务",
    colors: ["#334155", "#475569", "#64748B", "#94A3B8", "#1E293B", "#0F172A", "#CBD5E1", "#6B7280"],
  },
];

export const VIRTUAL_NODE_KIND_COLUMN_ID = "__node_kind__";

export interface DashboardChartDisplayConfig {
  showLegend: boolean;
  legendPosition: DashboardLegendPosition;
  showDataLabels: boolean;
  dataLabelPosition: DashboardDataLabelPosition;
  showXAxis: boolean;
  xAxisTitle: string;
  showYAxis: boolean;
  yAxisTitle: string;
  yAxisMin: number | null;
  yAxisMax: number | null;
  yAxisStep: number | null;
  yAxisLogScale: boolean;
  showGridLines: boolean;
  centerAlign: boolean;
  showPercentage: boolean;
}

export interface DashboardChartConfig {
  chartType: DashboardChartType;
  barSubtype: DashboardBarSubtype;
  lineSubtype: DashboardLineSubtype;
  pieSubtype: DashboardPieSubtype;
  wordCloudShape: DashboardWordCloudShape;
  paletteId: string;
  /** "all" 表示源表全部记录，否则为指定视图 ID（继承其筛选条件） */
  sourceViewId: string;
  filterGroup?: TableFilterGroup;
  categoryColumnId: string;
  secondaryCategoryColumnId: string | null;
  dateGranularity: DashboardDateGranularity;
  sortBy: DashboardSortBy;
  sortDirection: DashboardSortDirection;
  showEmptyCategory: boolean;
  metrics: DashboardValueMetric[];
  // 词云专属配置
  keywordColumnId: string;
  wordCloudMaxWords: number;
  wordCloudFilterCommon: boolean;
  wordCloudFilterCustom: boolean;
  wordCloudCustomStopWords: string;
  // 指标卡专属配置
  metricSubtitle: string;
  metricShowComparison: boolean;
  metricComparisonDateColumnId: string;
  metricComparisonPeriod: DashboardComparisonPeriod;
  metricComparisonMode: DashboardComparisonMode;
  // 文本专属配置
  textContent: string;
  textAlign?: "left" | "center" | "right";
  textFontSize?: "sm" | "md" | "lg" | "xl";
  // 更多配置
  display: DashboardChartDisplayConfig;
}

export interface DashboardWidgetLayout {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DashboardWidgetSchema {
  id: string;
  title: string;
  layout: DashboardWidgetLayout;
  config: DashboardChartConfig;
}

export type DashboardBackgroundGridMode = "horizontal" | "vertical" | "dots" | "cartesian" | "none";

export interface TableDashboardViewConfig {
  widgets?: DashboardWidgetSchema[];
  globalFilterGroup?: TableFilterGroup;
  gridCols?: number;
  backgroundGrid?: DashboardBackgroundGridMode;
}

export function createDashboardWidgetId(): string {
  return `wgt_${crypto.randomUUID()}`;
}

export function createDashboardMetricId(): string {
  return `met_${crypto.randomUUID()}`;
}

export function getDashboardPalette(paletteId?: string): DashboardColorPalette {
  return DASHBOARD_COLOR_PALETTES.find((p) => p.id === paletteId) ?? DASHBOARD_COLOR_PALETTES[0];
}

export function createDefaultDisplayConfig(chartType: DashboardChartType): DashboardChartDisplayConfig {
  return {
    showLegend:
      chartType !== "metric" && chartType !== "text" && chartType !== "summary_table" && chartType !== "wordcloud",
    legendPosition: "top",
    showDataLabels: chartType !== "text",
    dataLabelPosition: chartType === "pie" ? "outside" : "outside",
    showXAxis:
      chartType !== "pie" &&
      chartType !== "metric" &&
      chartType !== "text" &&
      chartType !== "wordcloud" &&
      chartType !== "summary_table",
    xAxisTitle: "",
    showYAxis: false,
    yAxisTitle: "",
    yAxisMin: null,
    yAxisMax: null,
    yAxisStep: null,
    yAxisLogScale: false,
    showGridLines: true,
    centerAlign: true,
    showPercentage: chartType === "pie",
  };
}

export function pickDefaultCategoryColumnId(columns: readonly TableColumnSchema[]): string {
  const selectCol = columns.find((c) => c.type === "select" || c.type === "multi_select");
  if (selectCol) return selectCol.id;
  const textOrDateCol = columns.find((c) => c.type === "text" || c.type === "date");
  if (textOrDateCol) return textOrDateCol.id;
  return VIRTUAL_NODE_KIND_COLUMN_ID;
}

export function createDefaultChartConfig(
  chartType: DashboardChartType = "bar",
  columns: readonly TableColumnSchema[] = [],
): DashboardChartConfig {
  const defaultCat = pickDefaultCategoryColumnId(columns);
  const defaultTextCol = columns.find((c) => c.type === "text")?.id ?? "name";
  const defaultDateCol = columns.find((c) => c.type === "date")?.id ?? "createdAt";
  return {
    chartType,
    barSubtype: "grouped",
    lineSubtype: "straight",
    pieSubtype: "pie",
    wordCloudShape: "cloud",
    paletteId: DASHBOARD_COLOR_PALETTES[0].id,
    sourceViewId: "all",
    categoryColumnId: defaultCat,
    secondaryCategoryColumnId: null,
    dateGranularity: "day",
    sortBy: "category",
    sortDirection: "asc",
    showEmptyCategory: true,
    metrics: [
      {
        id: createDashboardMetricId(),
        kind: "count",
        aggregation: "count",
        seriesType: "bar",
      },
    ],
    keywordColumnId: defaultTextCol,
    wordCloudMaxWords: 30,
    wordCloudFilterCommon: true,
    wordCloudFilterCustom: false,
    wordCloudCustomStopWords: "",
    metricSubtitle: "",
    metricShowComparison: false,
    metricComparisonDateColumnId: defaultDateCol,
    metricComparisonPeriod: "day",
    metricComparisonMode: "percent",
    textContent: "",
    textAlign: "left",
    textFontSize: "md",
    display: createDefaultDisplayConfig(chartType),
  };
}

export function cloneDashboardChartConfig(config: DashboardChartConfig): DashboardChartConfig {
  return {
    ...config,
    filterGroup: config.filterGroup
      ? {
          conjunction: config.filterGroup.conjunction,
          conditions: config.filterGroup.conditions.map((c) => ({
            ...c,
            ...(c.values ? { values: [...c.values] } : {}),
          })),
        }
      : undefined,
    metrics: config.metrics.map((m) => ({ ...m })),
    display: { ...config.display },
  };
}

export function cloneDashboardWidget(widget: DashboardWidgetSchema): DashboardWidgetSchema {
  return {
    id: widget.id,
    title: widget.title,
    layout: { ...widget.layout },
    config: cloneDashboardChartConfig(widget.config),
  };
}

export function cloneDashboardViewConfig(config?: TableDashboardViewConfig): TableDashboardViewConfig | undefined {
  if (!config) return undefined;
  return {
    ...(config.gridCols !== undefined ? { gridCols: config.gridCols } : {}),
    ...(config.backgroundGrid !== undefined ? { backgroundGrid: config.backgroundGrid } : {}),
    ...(config.globalFilterGroup
      ? {
          globalFilterGroup: {
            conjunction: config.globalFilterGroup.conjunction,
            conditions: config.globalFilterGroup.conditions.map((c) => ({
              ...c,
              ...(c.values ? { values: [...c.values] } : {}),
            })),
          },
        }
      : {}),
    ...(config.widgets ? { widgets: config.widgets.map(cloneDashboardWidget) } : {}),
  };
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

export function normalizeDashboardChartConfig(raw: unknown): DashboardChartConfig {
  const defaults = createDefaultChartConfig("bar");
  if (!isRecord(raw)) return defaults;

  const chartType: DashboardChartType =
    typeof raw.chartType === "string" && DASHBOARD_CHART_TYPES.includes(raw.chartType as DashboardChartType)
      ? (raw.chartType as DashboardChartType)
      : "bar";
  const base = createDefaultChartConfig(chartType);

  const barSubtype: DashboardBarSubtype =
    raw.barSubtype === "grouped" || raw.barSubtype === "stacked" || raw.barSubtype === "percent_stacked"
      ? raw.barSubtype
      : base.barSubtype;
  const lineSubtype: DashboardLineSubtype =
    raw.lineSubtype === "straight" || raw.lineSubtype === "smooth" ? raw.lineSubtype : base.lineSubtype;
  const pieSubtype: DashboardPieSubtype =
    raw.pieSubtype === "pie" || raw.pieSubtype === "donut" ? raw.pieSubtype : base.pieSubtype;
  const wordCloudShape: DashboardWordCloudShape =
    raw.wordCloudShape === "cloud" ||
    raw.wordCloudShape === "circle" ||
    raw.wordCloudShape === "diamond" ||
    raw.wordCloudShape === "rect" ||
    raw.wordCloudShape === "star" ||
    raw.wordCloudShape === "heart"
      ? raw.wordCloudShape
      : base.wordCloudShape;

  const paletteId =
    typeof raw.paletteId === "string" && DASHBOARD_COLOR_PALETTES.some((p) => p.id === raw.paletteId)
      ? raw.paletteId
      : base.paletteId;

  const metrics: DashboardValueMetric[] = [];
  if (Array.isArray(raw.metrics)) {
    for (const item of raw.metrics) {
      if (!isRecord(item)) continue;
      const kind = item.kind === "field" ? "field" : "count";
      const agg =
        item.aggregation === "sum" ||
        item.aggregation === "avg" ||
        item.aggregation === "max" ||
        item.aggregation === "min" ||
        item.aggregation === "count" ||
        item.aggregation === "count_non_empty" ||
        item.aggregation === "count_unique"
          ? item.aggregation
          : kind === "count"
            ? "count"
            : "sum";
      metrics.push({
        id: typeof item.id === "string" && item.id ? item.id : createDashboardMetricId(),
        kind,
        ...(typeof item.columnId === "string" && item.columnId ? { columnId: item.columnId } : {}),
        aggregation: agg,
        seriesType: item.seriesType === "line" ? "line" : "bar",
      });
    }
  }

  const rawDisp = isRecord(raw.display) ? raw.display : {};
  const baseDisp = createDefaultDisplayConfig(chartType);
  const display: DashboardChartDisplayConfig = {
    showLegend: typeof rawDisp.showLegend === "boolean" ? rawDisp.showLegend : baseDisp.showLegend,
    legendPosition:
      rawDisp.legendPosition === "top" ||
      rawDisp.legendPosition === "bottom" ||
      rawDisp.legendPosition === "left" ||
      rawDisp.legendPosition === "right" ||
      rawDisp.legendPosition === "top-right"
        ? rawDisp.legendPosition
        : baseDisp.legendPosition,
    showDataLabels: typeof rawDisp.showDataLabels === "boolean" ? rawDisp.showDataLabels : baseDisp.showDataLabels,
    dataLabelPosition:
      rawDisp.dataLabelPosition === "center" ||
      rawDisp.dataLabelPosition === "inside" ||
      rawDisp.dataLabelPosition === "outside" ||
      rawDisp.dataLabelPosition === "inside_base"
        ? rawDisp.dataLabelPosition
        : baseDisp.dataLabelPosition,
    showXAxis: typeof rawDisp.showXAxis === "boolean" ? rawDisp.showXAxis : baseDisp.showXAxis,
    xAxisTitle: typeof rawDisp.xAxisTitle === "string" ? rawDisp.xAxisTitle : "",
    showYAxis: typeof rawDisp.showYAxis === "boolean" ? rawDisp.showYAxis : baseDisp.showYAxis,
    yAxisTitle: typeof rawDisp.yAxisTitle === "string" ? rawDisp.yAxisTitle : "",
    yAxisMin: typeof rawDisp.yAxisMin === "number" && Number.isFinite(rawDisp.yAxisMin) ? rawDisp.yAxisMin : null,
    yAxisMax: typeof rawDisp.yAxisMax === "number" && Number.isFinite(rawDisp.yAxisMax) ? rawDisp.yAxisMax : null,
    yAxisStep:
      typeof rawDisp.yAxisStep === "number" && Number.isFinite(rawDisp.yAxisStep) && rawDisp.yAxisStep > 0
        ? rawDisp.yAxisStep
        : null,
    yAxisLogScale: Boolean(rawDisp.yAxisLogScale),
    showGridLines: typeof rawDisp.showGridLines === "boolean" ? rawDisp.showGridLines : baseDisp.showGridLines,
    centerAlign: typeof rawDisp.centerAlign === "boolean" ? rawDisp.centerAlign : baseDisp.centerAlign,
    showPercentage: typeof rawDisp.showPercentage === "boolean" ? rawDisp.showPercentage : baseDisp.showPercentage,
  };

  let filterGroup: TableFilterGroup | undefined;
  if (isRecord(raw.filterGroup) && Array.isArray(raw.filterGroup.conditions)) {
    filterGroup = {
      conjunction: raw.filterGroup.conjunction === "or" ? "or" : "and",
      conditions: raw.filterGroup.conditions.filter(isRecord).map((c) => ({
        id: typeof c.id === "string" && c.id ? c.id : `flt_${crypto.randomUUID()}`,
        columnId: typeof c.columnId === "string" ? c.columnId : "name",
        operator: (typeof c.operator === "string"
          ? c.operator
          : "contains") as TableFilterGroup["conditions"][number]["operator"],
        ...(typeof c.value === "string" ? { value: c.value } : {}),
        ...(Array.isArray(c.values) ? { values: c.values.filter((v): v is string => typeof v === "string") } : {}),
        ...(typeof c.datePreset === "string"
          ? { datePreset: c.datePreset as TableFilterGroup["conditions"][number]["datePreset"] }
          : {}),
      })),
    };
  }

  return {
    chartType,
    barSubtype,
    lineSubtype,
    pieSubtype,
    wordCloudShape,
    paletteId,
    sourceViewId: typeof raw.sourceViewId === "string" && raw.sourceViewId ? raw.sourceViewId : "all",
    ...(filterGroup ? { filterGroup } : {}),
    categoryColumnId:
      typeof raw.categoryColumnId === "string" && raw.categoryColumnId
        ? raw.categoryColumnId
        : VIRTUAL_NODE_KIND_COLUMN_ID,
    secondaryCategoryColumnId:
      typeof raw.secondaryCategoryColumnId === "string" && raw.secondaryCategoryColumnId
        ? raw.secondaryCategoryColumnId
        : null,
    dateGranularity:
      raw.dateGranularity === "day" ||
      raw.dateGranularity === "week" ||
      raw.dateGranularity === "month" ||
      raw.dateGranularity === "quarter" ||
      raw.dateGranularity === "year"
        ? raw.dateGranularity
        : "day",
    sortBy:
      raw.sortBy === "category" || raw.sortBy === "value" || raw.sortBy === "record_order" ? raw.sortBy : "category",
    sortDirection: raw.sortDirection === "desc" ? "desc" : "asc",
    showEmptyCategory: typeof raw.showEmptyCategory === "boolean" ? raw.showEmptyCategory : true,
    metrics: metrics.length > 0 ? metrics : base.metrics,
    keywordColumnId: typeof raw.keywordColumnId === "string" && raw.keywordColumnId ? raw.keywordColumnId : "name",
    wordCloudMaxWords:
      typeof raw.wordCloudMaxWords === "number" && Number.isFinite(raw.wordCloudMaxWords)
        ? Math.max(1, Math.min(200, Math.round(raw.wordCloudMaxWords)))
        : 30,
    wordCloudFilterCommon: typeof raw.wordCloudFilterCommon === "boolean" ? raw.wordCloudFilterCommon : true,
    wordCloudFilterCustom: Boolean(raw.wordCloudFilterCustom),
    wordCloudCustomStopWords: typeof raw.wordCloudCustomStopWords === "string" ? raw.wordCloudCustomStopWords : "",
    metricSubtitle: typeof raw.metricSubtitle === "string" ? raw.metricSubtitle : "",
    metricShowComparison: Boolean(raw.metricShowComparison),
    metricComparisonDateColumnId:
      typeof raw.metricComparisonDateColumnId === "string" && raw.metricComparisonDateColumnId
        ? raw.metricComparisonDateColumnId
        : "createdAt",
    metricComparisonPeriod:
      raw.metricComparisonPeriod === "day" ||
      raw.metricComparisonPeriod === "week" ||
      raw.metricComparisonPeriod === "month" ||
      raw.metricComparisonPeriod === "year"
        ? raw.metricComparisonPeriod
        : "day",
    metricComparisonMode:
      raw.metricComparisonMode === "percent" ||
      raw.metricComparisonMode === "diff" ||
      raw.metricComparisonMode === "previous"
        ? raw.metricComparisonMode
        : "percent",
    textContent: typeof raw.textContent === "string" ? raw.textContent : "",
    textAlign: raw.textAlign === "center" || raw.textAlign === "right" ? raw.textAlign : "left",
    textFontSize:
      raw.textFontSize === "sm" || raw.textFontSize === "lg" || raw.textFontSize === "xl" ? raw.textFontSize : "md",
    display,
  };
}

export function normalizeDashboardViewConfig(raw: unknown): TableDashboardViewConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const gridCols =
    typeof raw.gridCols === "number" && Number.isFinite(raw.gridCols)
      ? Math.max(6, Math.min(48, Math.round(raw.gridCols)))
      : 24;

  const widgets: DashboardWidgetSchema[] = [];
  const seenIds = new Set<string>();
  if (Array.isArray(raw.widgets)) {
    for (const item of raw.widgets) {
      if (!isRecord(item)) continue;
      const id = typeof item.id === "string" && item.id && !seenIds.has(item.id) ? item.id : createDashboardWidgetId();
      seenIds.add(id);
      const rawLayout = isRecord(item.layout) ? item.layout : {};
      const w =
        typeof rawLayout.w === "number" && Number.isFinite(rawLayout.w)
          ? Math.max(4, Math.min(gridCols, Math.round(rawLayout.w)))
          : 12;
      const h =
        typeof rawLayout.h === "number" && Number.isFinite(rawLayout.h)
          ? Math.max(4, Math.min(40, Math.round(rawLayout.h)))
          : 11;
      const x =
        typeof rawLayout.x === "number" && Number.isFinite(rawLayout.x)
          ? Math.max(0, Math.min(gridCols - w, Math.round(rawLayout.x)))
          : 0;
      const y =
        typeof rawLayout.y === "number" && Number.isFinite(rawLayout.y) ? Math.max(0, Math.round(rawLayout.y)) : 0;

      widgets.push({
        id,
        title: typeof item.title === "string" && item.title.trim() ? item.title : "图表",
        layout: { x, y, w, h },
        config: normalizeDashboardChartConfig(item.config),
      });
    }
  }

  let globalFilterGroup: TableFilterGroup | undefined;
  if (isRecord(raw.globalFilterGroup) && Array.isArray(raw.globalFilterGroup.conditions)) {
    globalFilterGroup = {
      conjunction: raw.globalFilterGroup.conjunction === "or" ? "or" : "and",
      conditions: raw.globalFilterGroup.conditions.filter(isRecord).map((c) => ({
        id: typeof c.id === "string" && c.id ? c.id : `flt_${crypto.randomUUID()}`,
        columnId: typeof c.columnId === "string" ? c.columnId : "name",
        operator: (typeof c.operator === "string"
          ? c.operator
          : "contains") as TableFilterGroup["conditions"][number]["operator"],
        ...(typeof c.value === "string" ? { value: c.value } : {}),
        ...(Array.isArray(c.values) ? { values: c.values.filter((v): v is string => typeof v === "string") } : {}),
        ...(typeof c.datePreset === "string"
          ? { datePreset: c.datePreset as TableFilterGroup["conditions"][number]["datePreset"] }
          : {}),
      })),
    };
  }

  const backgroundGrid: DashboardBackgroundGridMode | undefined =
    raw.backgroundGrid === "horizontal" ||
    raw.backgroundGrid === "vertical" ||
    raw.backgroundGrid === "dots" ||
    raw.backgroundGrid === "cartesian" ||
    raw.backgroundGrid === "none"
      ? raw.backgroundGrid
      : undefined;

  return {
    gridCols,
    widgets,
    ...(backgroundGrid ? { backgroundGrid } : {}),
    ...(globalFilterGroup && (globalFilterGroup.conditions.length > 0 || globalFilterGroup.conjunction === "or")
      ? { globalFilterGroup }
      : {}),
  };
}
