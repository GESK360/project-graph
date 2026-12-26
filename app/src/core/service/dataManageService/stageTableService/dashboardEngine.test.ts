import {
  computeDashboardChartData,
  computeNiceScale,
} from "@/core/service/dataManageService/stageTableService/dashboardEngine";
import type { StageTableRow } from "@/core/service/dataManageService/stageTableService/StageTableService";
import {
  createDashboardMetricId,
  createDefaultChartConfig,
  normalizeDashboardViewConfig,
  VIRTUAL_NODE_KIND_COLUMN_ID,
} from "@/types/dashboard";
import { normalizeTableData, type TableColumnSchema, type TableViewSchema } from "@/types/table";
import { describe, expect, it } from "vitest";

const sampleColumns: TableColumnSchema[] = [
  {
    id: "col_source",
    name: "出处",
    type: "select",
    options: [
      { id: "opt_a", name: "真题分类", color: "blue" },
      { id: "opt_b", name: "教材例题", color: "green" },
    ],
  },
  {
    id: "col_tags",
    name: "标签",
    type: "multi_select",
    options: [
      { id: "opt_t1", name: "重点", color: "rose" },
      { id: "opt_t2", name: "易错", color: "amber" },
    ],
  },
  {
    id: "col_score",
    name: "掌握度",
    type: "number",
  },
  {
    id: "col_due",
    name: "日期",
    type: "date",
  },
];

const colMap = new Map(sampleColumns.map((c) => [c.id, c]));

const getLabel = (id: string) => colMap.get(id)?.name ?? id;

const makeRow = (partial: Partial<StageTableRow> & { uuid: string; primaryText: string }): StageTableRow => ({
  kind: "text",
  editableText: true,
  images: [],
  canEditImages: true,
  createdAt: new Date("2026-12-25T10:00:00").getTime(),
  updatedAt: new Date("2026-12-25T10:00:00").getTime(),
  parents: [],
  children: [],
  roots: [],
  isRoot: false,
  outer: null,
  inner: [],
  canEditInner: false,
  tableFields: {},
  formulaValues: {},
  ...partial,
});

const sampleRows: StageTableRow[] = [
  makeRow({
    uuid: "r1",
    primaryText: "微积分极限题 重点复习",
    kind: "text",
    createdAt: new Date("2026-12-25T09:00:00").getTime(),
    tableFields: { col_source: "opt_a", col_tags: ["opt_t1", "opt_t2"], col_score: 80, col_due: "2026-12-25" },
  }),
  makeRow({
    uuid: "r2",
    primaryText: "线性代数矩阵 重点总结",
    kind: "text",
    createdAt: new Date("2026-12-25T12:00:00").getTime(),
    tableFields: { col_source: "opt_a", col_tags: ["opt_t1"], col_score: 90, col_due: "2026-12-25" },
  }),
  makeRow({
    uuid: "r3",
    primaryText: "概率论基础概念",
    kind: "section",
    createdAt: new Date("2026-12-24T12:00:00").getTime(),
    tableFields: { col_source: "opt_b", col_tags: ["opt_t2"], col_score: 60, col_due: "2026-12-24" },
  }),
  makeRow({
    uuid: "r4",
    primaryText: "未分类笔记",
    kind: "latex",
    createdAt: new Date("2026-12-24T15:00:00").getTime(),
    tableFields: { col_score: 50, col_due: "2026-12-24" },
  }),
];

const sampleViews: TableViewSchema[] = [
  {
    id: "default-table-view",
    name: "原始表",
    type: "table",
    deletable: false,
    visibleColumnIds: ["name"],
  },
];

describe("dashboardEngine", () => {
  it("computes bar chart counts by select column preserving option order and empty bucket", () => {
    const config = createDefaultChartConfig("bar", sampleColumns);
    config.categoryColumnId = "col_source";
    const res = computeDashboardChartData({
      config,
      allRows: sampleRows,
      columns: sampleColumns,
      customColumnMap: colMap,
      views: sampleViews,
      getColumnLabel: getLabel,
    });
    expect(res.categories.map((c) => c.label)).toEqual(["真题分类", "教材例题", "(空)"]);
    expect(res.series[0].values).toEqual([2, 1, 1]);
    expect(res.grandTotal).toBe(4);
  });

  it("computes secondary category breakdown and percent_stacked normalization", () => {
    const config = createDefaultChartConfig("bar", sampleColumns);
    config.barSubtype = "percent_stacked";
    config.categoryColumnId = "col_source";
    config.secondaryCategoryColumnId = VIRTUAL_NODE_KIND_COLUMN_ID;
    config.showEmptyCategory = false;
    const res = computeDashboardChartData({
      config,
      allRows: sampleRows,
      columns: sampleColumns,
      customColumnMap: colMap,
      views: sampleViews,
      getColumnLabel: getLabel,
    });
    expect(res.categories.map((c) => c.label)).toEqual(["真题分类", "教材例题"]);
    expect(res.series.length).toBe(2);
    expect(res.maxValue).toBe(100);
    // Each category's percent values sum to 100
    for (let c = 0; c < res.categories.length; c++) {
      const pctSum = res.series.reduce((acc, s) => acc + s.percentValues[c], 0);
      expect(Math.round(pctSum)).toBe(100);
    }
  });

  it.each(["min", "max"] as const)(
    "aggregates %s without spreading large row sets onto the call stack",
    (aggregation) => {
      const config = createDefaultChartConfig("metric", sampleColumns);
      config.metricShowComparison = false;
      config.metrics = [{ id: "score", kind: "field", columnId: "col_score", aggregation }];
      const result = computeDashboardChartData({
        config,
        allRows: Array.from({ length: 200000 }, (_, i) => sampleRows[i % sampleRows.length]),
        columns: sampleColumns,
        customColumnMap: colMap,
        views: sampleViews,
        getColumnLabel: getLabel,
      });
      expect(result.metricResult?.value).toBe(aggregation === "min" ? 50 : 90);
    },
  );

  it("sorts by the primary metric without re-reading each score during comparisons", () => {
    let reads = 0;
    const scores = [8, 6, 10, 7, 9];
    const rows = scores.map((score, i) =>
      makeRow({
        uuid: String(i),
        primaryText: String(i),
        tableFields: {
          get col_score() {
            reads++;
            return score;
          },
        },
      }),
    );
    const config = createDefaultChartConfig("bar", sampleColumns);
    config.categoryColumnId = "name";
    config.sortBy = "value";
    config.sortDirection = "desc";
    config.metrics = [{ id: "score", kind: "field", columnId: "col_score", aggregation: "sum" }];
    const result = computeDashboardChartData({
      config,
      allRows: rows,
      columns: sampleColumns,
      customColumnMap: colMap,
      views: sampleViews,
      getColumnLabel: getLabel,
    });
    expect(result.series[0].values).toEqual([10, 9, 8, 7, 6]);
    expect(reads).toBe(rows.length);
  });

  it("computes multi-metric field aggregations (sum & avg) for combo charts", () => {
    const config = createDefaultChartConfig("combo", sampleColumns);
    config.categoryColumnId = "col_source";
    config.showEmptyCategory = false;
    config.metrics = [
      { id: createDashboardMetricId(), kind: "field", columnId: "col_score", aggregation: "sum", seriesType: "bar" },
      { id: createDashboardMetricId(), kind: "field", columnId: "col_score", aggregation: "avg", seriesType: "line" },
    ];
    const res = computeDashboardChartData({
      config,
      allRows: sampleRows,
      columns: sampleColumns,
      customColumnMap: colMap,
      views: sampleViews,
      getColumnLabel: getLabel,
    });
    expect(res.series[0].seriesType).toBe("bar");
    expect(res.series[0].values).toEqual([170, 60]);
    expect(res.series[1].seriesType).toBe("line");
    expect(res.series[1].values).toEqual([85, 60]);
  });

  it("computes metric card with period-over-period comparison (yesterday vs day before)", () => {
    const config = createDefaultChartConfig("metric", sampleColumns);
    config.metrics = [{ id: createDashboardMetricId(), kind: "field", columnId: "col_score", aggregation: "sum" }];
    config.metricShowComparison = true;
    config.metricComparisonDateColumnId = "col_due";
    config.metricComparisonPeriod = "day";

    const now = new Date("2026-12-26T10:00:00");
    const res = computeDashboardChartData({
      config,
      allRows: sampleRows,
      columns: sampleColumns,
      customColumnMap: colMap,
      views: sampleViews,
      getColumnLabel: getLabel,
      now,
    });
    expect(res.metricResult?.value).toBe(280);
    // Yesterday (2026-12-25) = 80+90=170, Day before (2026-12-24) = 60+50=110
    expect(res.metricResult?.comparison?.currentValue).toBe(170);
    expect(res.metricResult?.comparison?.previousValue).toBe(110);
    expect(res.metricResult?.comparison?.diff).toBe(60);
    expect(res.metricResult?.comparison?.trend).toBe("up");
  });

  it("extracts word cloud items and filters custom stop words", () => {
    const config = createDefaultChartConfig("wordcloud", sampleColumns);
    config.keywordColumnId = "name";
    config.wordCloudFilterCustom = true;
    config.wordCloudCustomStopWords = "概率论基础概念";
    const res = computeDashboardChartData({
      config,
      allRows: sampleRows,
      columns: sampleColumns,
      customColumnMap: colMap,
      views: sampleViews,
      getColumnLabel: getLabel,
    });
    expect(res.wordCloudItems.length).toBeGreaterThan(0);
    expect(res.wordCloudItems.some((w) => w.word === "概率论基础概念")).toBe(false);
  });

  it("applies dashboard global filter group on top of source rows", () => {
    const config = createDefaultChartConfig("bar", sampleColumns);
    config.categoryColumnId = VIRTUAL_NODE_KIND_COLUMN_ID;
    const res = computeDashboardChartData({
      config,
      allRows: sampleRows,
      columns: sampleColumns,
      customColumnMap: colMap,
      views: sampleViews,
      getColumnLabel: getLabel,
      globalFilterGroup: {
        conjunction: "and",
        conditions: [{ id: "f1", columnId: "col_score", operator: "gte", value: "80" }],
      },
    });
    expect(res.filteredRows.map((r) => r.uuid)).toEqual(["r1", "r2"]);
    expect(res.grandTotal).toBe(2);
  });

  it("normalizes dashboard view schema cleanly through normalizeTableData", () => {
    const normalized = normalizeTableData({
      columns: sampleColumns,
      views: [
        {
          id: "default-table-view",
          name: "原始表",
          type: "table",
          deletable: false,
          visibleColumnIds: ["name"],
        },
        {
          id: "view_dash",
          name: "仪表盘",
          type: "dashboard",
          deletable: true,
          visibleColumnIds: ["name"],
          dashboard: {
            gridCols: 24,
            widgets: [
              {
                id: "w1",
                title: "统计图",
                layout: { x: 0, y: 0, w: 12, h: 10 },
                config: { chartType: "pie", pieSubtype: "donut", categoryColumnId: "col_source" },
              },
            ],
          },
        },
      ],
      activeViewId: "view_dash",
    });
    const dashView = normalized.views.find((v) => v.id === "view_dash");
    expect(dashView?.type).toBe("dashboard");
    expect(dashView?.dashboard?.widgets?.length).toBe(1);
    expect(dashView?.dashboard?.widgets?.[0].config.pieSubtype).toBe("donut");
    expect(normalizeDashboardViewConfig(undefined)).toBeUndefined();
  });

  it("computes clean nice axis ticks and honors custom min/max/step/logScale", () => {
    const auto23 = computeNiceScale(0, 23, null, null, null, false, false);
    expect(auto23.ticks).toEqual([0, 5, 10, 15, 20, 25]);

    const customStep = computeNiceScale(0, 23, 0, 30, 10, false, false);
    expect(customStep.ticks).toEqual([0, 10, 20, 30]);

    const log = computeNiceScale(0, 250, null, null, null, true, false);
    expect(log.ticks).toEqual([1, 10, 100, 1000]);
  });
});
