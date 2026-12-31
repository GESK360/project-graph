import { StageTableDashboardChartRenderer } from "@/components/stage-table-dashboard-charts";
import { StageTableFilterToolbarPopover } from "@/components/stage-table-filter-popover";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import {
  computeDashboardChartData,
  getAggregationLabel,
  isDateLikeColumn,
  isNumericMetricColumn,
} from "@/core/service/dataManageService/stageTableService/dashboardEngine";
import type { StageTableRow } from "@/core/service/dataManageService/stageTableService/StageTableService";
import type { TableDataSource } from "@/core/service/dataManageService/stageTableService/TableDataSource";
import {
  cloneDashboardChartConfig,
  createDashboardMetricId,
  createDefaultDisplayConfig,
  DASHBOARD_COLOR_PALETTES,
  getDashboardPalette,
  VIRTUAL_NODE_KIND_COLUMN_ID,
  type DashboardBarSubtype,
  type DashboardChartConfig,
  type DashboardChartType,
  type DashboardComparisonMode,
  type DashboardComparisonPeriod,
  type DashboardDataLabelPosition,
  type DashboardDateGranularity,
  type DashboardLegendPosition,
  type DashboardLineSubtype,
  type DashboardPieSubtype,
  type DashboardSortBy,
  type DashboardSortDirection,
  type DashboardValueAggregation,
  type DashboardWordCloudShape,
} from "@/types/dashboard";
import {
  createFilterConditionId,
  getColumnFilterKind,
  getDefaultFilterOperator,
  type TableColumnGroup,
  type TableColumnSchema,
  type TableFilterCondition,
  type TableFilterConjunction,
  type TableFilterGroup,
  type TableViewSchema,
} from "@/types/table";
import { cn } from "@/utils/cn";
import {
  BarChart2,
  BarChart3,
  BarChartHorizontal,
  ChevronDown,
  ChevronRight,
  Cloud,
  Hash,
  LineChart,
  Minus,
  PieChart,
  Plus,
  Table2,
  TrendingUp,
  Type,
  X,
} from "lucide-react";
import React, { useMemo, useState } from "react";
import { createPortal } from "react-dom";

interface StageTableDashboardChartDialogProps {
  open: boolean;
  mode: "create" | "edit";
  initialTitle: string;
  initialConfig: DashboardChartConfig;
  allRows: readonly StageTableRow[];
  columns: readonly TableColumnSchema[];
  customColumnMap: ReadonlyMap<string, TableColumnSchema>;
  allColumnIds: readonly string[];
  filterableColumnIds: readonly string[];
  filterColumnGroups: readonly TableColumnGroup[];
  views: readonly TableViewSchema[];
  dataSource: TableDataSource;
  getColumnLabel: (colId: string) => string;
  globalFilterGroup?: TableFilterGroup;
  onCancel: () => void;
  onConfirm: (title: string, config: DashboardChartConfig) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}

const CHART_TYPE_ITEMS: readonly {
  type: DashboardChartType;
  label: string;
  icon: React.FC<{ className?: string }>;
}[] = [
  { type: "bar", label: "柱状图", icon: BarChart3 },
  { type: "line", label: "折线图", icon: LineChart },
  { type: "pie", label: "饼图", icon: PieChart },
  { type: "horizontal_bar", label: "条形图", icon: BarChartHorizontal },
  { type: "combo", label: "组合图", icon: TrendingUp },
  { type: "summary_table", label: "表格", icon: Table2 },
  { type: "wordcloud", label: "词云", icon: Cloud },
  { type: "metric", label: "指标卡", icon: Hash },
  { type: "text", label: "文本", icon: Type },
];

const WORD_CLOUD_SHAPES: readonly { id: DashboardWordCloudShape; label: string }[] = [
  { id: "cloud", label: "云朵" },
  { id: "circle", label: "圆形" },
  { id: "diamond", label: "菱形" },
  { id: "rect", label: "矩形" },
  { id: "star", label: "星形" },
  { id: "heart", label: "心形" },
];

const NUMERIC_AGGREGATIONS: readonly DashboardValueAggregation[] = [
  "sum",
  "avg",
  "max",
  "min",
  "count_non_empty",
  "count_unique",
];

const NON_NUMERIC_AGGREGATIONS: readonly DashboardValueAggregation[] = ["count_non_empty", "count_unique", "count"];

function SectionHeading({ children }: { children: React.ReactNode }) {
  return <div className="text-foreground mb-1.5 text-xs font-semibold">{children}</div>;
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <div className="text-muted-foreground mb-1 text-[11px]">{children}</div>;
}

function NativeSelect<T extends string>({
  value,
  onChange,
  disabled,
  className,
  children,
}: {
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as T)}
      onMouseDown={(e) => e.stopPropagation()}
      className={cn(
        "border-input bg-background text-foreground focus:border-primary h-8 w-full rounded-md border px-2 text-xs outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      {children}
    </select>
  );
}

function CollapsibleToggleSection({
  title,
  checked,
  onCheckedChange,
  children,
}: {
  title: string;
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
  children?: React.ReactNode;
}) {
  const [expanded, setExpanded] = useState(true);
  return (
    <div className="border-border/50 border-b py-3">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => children && setExpanded((v) => !v)}
          className="text-foreground flex cursor-pointer items-center gap-1 text-xs font-medium"
        >
          {children ? (
            expanded ? (
              <ChevronDown className="text-muted-foreground size-3.5" />
            ) : (
              <ChevronRight className="text-muted-foreground size-3.5" />
            )
          ) : (
            <span className="w-3.5" />
          )}
          <span>{title}</span>
        </button>
        <Switch checked={checked} onCheckedChange={onCheckedChange} />
      </div>
      {children && expanded && <div className="mt-2.5 space-y-2 pl-4">{children}</div>}
    </div>
  );
}

export const StageTableDashboardChartDialog: React.FC<StageTableDashboardChartDialogProps> = ({
  open,
  mode,
  initialTitle,
  initialConfig,
  allRows,
  columns,
  customColumnMap,
  allColumnIds,
  filterableColumnIds,
  filterColumnGroups,
  views,
  dataSource,
  getColumnLabel,
  globalFilterGroup,
  onCancel,
  onConfirm,
  t,
}) => {
  const [activeTab, setActiveTab] = useState<"basic" | "more">("basic");
  const [title, setTitle] = useState(initialTitle);
  const [config, setConfig] = useState<DashboardChartConfig>(() => cloneDashboardChartConfig(initialConfig));
  const [paletteOpen, setPaletteOpen] = useState(false);

  const updateConfig = (patch: Partial<DashboardChartConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  };

  const updateDisplay = (patch: Partial<DashboardChartConfig["display"]>) => {
    setConfig((prev) => ({ ...prev, display: { ...prev.display, ...patch } }));
  };

  const handleSelectChartType = (nextType: DashboardChartType) => {
    setConfig((prev) => {
      const nextDisplay = {
        ...createDefaultDisplayConfig(nextType),
        showLegend:
          nextType !== "metric" && nextType !== "text" && nextType !== "summary_table" && nextType !== "wordcloud",
        showDataLabels: prev.display.showDataLabels,
        showGridLines: prev.display.showGridLines,
      };
      let nextMetrics = prev.metrics;
      if ((nextType === "pie" || nextType === "metric") && nextMetrics.length > 1) {
        nextMetrics = [nextMetrics[0]];
      } else if (nextType === "combo" && nextMetrics.length >= 2) {
        nextMetrics = nextMetrics.map((m, idx) => ({ ...m, seriesType: idx === 0 ? "bar" : "line" }));
      }
      return {
        ...prev,
        chartType: nextType,
        metrics: nextMetrics,
        display: nextDisplay,
      };
    });
  };

  const categoryColumnOptions = useMemo(() => {
    const list: { id: string; label: string }[] = [{ id: VIRTUAL_NODE_KIND_COLUMN_ID, label: "节点类型" }];
    for (const colId of allColumnIds) {
      list.push({ id: colId, label: getColumnLabel(colId) });
    }
    return list;
  }, [allColumnIds, getColumnLabel]);

  const numericFieldOptions = useMemo(() => {
    const list: { id: string; label: string; isNumeric: boolean }[] = [];
    for (const colId of allColumnIds) {
      const col = customColumnMap.get(colId);
      const isNum = isNumericMetricColumn(colId, col);
      list.push({ id: colId, label: getColumnLabel(colId), isNumeric: isNum });
    }
    // Put numeric columns first
    list.sort((a, b) => Number(b.isNumeric) - Number(a.isNumeric));
    return list;
  }, [allColumnIds, customColumnMap, getColumnLabel]);

  const dateColumnOptions = useMemo(() => {
    const list: { id: string; label: string }[] = [];
    for (const colId of allColumnIds) {
      const col = customColumnMap.get(colId);
      if (isDateLikeColumn(colId, col)) {
        list.push({ id: colId, label: getColumnLabel(colId) });
      }
    }
    if (list.length === 0) {
      list.push({ id: "createdAt", label: getColumnLabel("createdAt") });
    }
    return list;
  }, [allColumnIds, customColumnMap, getColumnLabel]);

  const tableViewsForSource = useMemo(() => views.filter((v) => v.type !== "dashboard"), [views]);

  const chartFilterGroup: TableFilterGroup = config.filterGroup ?? { conjunction: "and", conditions: [] };

  const setChartFilterGroup = (next: TableFilterGroup) => {
    updateConfig({ filterGroup: next.conditions.length > 0 || next.conjunction === "or" ? next : undefined });
  };

  const handleAddChartFilterCond = (columnId?: string) => {
    const targetCol = columnId ?? filterableColumnIds[0] ?? "name";
    const kind = getColumnFilterKind(targetCol, customColumnMap.get(targetCol));
    const nextCond: TableFilterCondition = {
      id: createFilterConditionId(),
      columnId: targetCol,
      operator: getDefaultFilterOperator(kind),
    };
    setChartFilterGroup({
      conjunction: chartFilterGroup.conjunction,
      conditions: [...chartFilterGroup.conditions, nextCond],
    });
  };

  const handleUpdateChartFilterCond = (condId: string, patch: Partial<TableFilterCondition>) => {
    setChartFilterGroup({
      conjunction: chartFilterGroup.conjunction,
      conditions: chartFilterGroup.conditions.map((c) => (c.id === condId ? { ...c, ...patch } : c)),
    });
  };

  const handleRemoveChartFilterCond = (condId: string) => {
    setChartFilterGroup({
      conjunction: chartFilterGroup.conjunction,
      conditions: chartFilterGroup.conditions.filter((c) => c.id !== condId),
    });
  };

  const handleSetChartFilterConjunction = (conjunction: TableFilterConjunction) => {
    setChartFilterGroup({ ...chartFilterGroup, conjunction });
  };

  const computed = useMemo(
    () =>
      computeDashboardChartData({
        config,
        allRows,
        columns,
        customColumnMap,
        views,
        getColumnLabel,
        globalFilterGroup,
      }),
    [config, allRows, columns, customColumnMap, views, getColumnLabel, globalFilterGroup],
  );

  const supportsColorPalette =
    config.chartType !== "summary_table" && config.chartType !== "metric" && config.chartType !== "text";
  const supportsMultiMetric =
    config.chartType === "bar" ||
    config.chartType === "line" ||
    config.chartType === "horizontal_bar" ||
    config.chartType === "combo" ||
    config.chartType === "summary_table";
  const supportsSecondaryCategory = supportsMultiMetric;
  const secondaryDisabled = config.metrics.length > 1;
  const isCategoryDate = isDateLikeColumn(config.categoryColumnId, customColumnMap.get(config.categoryColumnId));
  const currentPalette = getDashboardPalette(config.paletteId);

  const categorySectionTitle =
    config.chartType === "pie"
      ? "扇区名称（类别）"
      : config.chartType === "horizontal_bar"
        ? "纵轴（类别）"
        : config.chartType === "summary_table"
          ? "维度行"
          : "横轴（类别）";

  const valueSectionTitle =
    config.chartType === "pie"
      ? "扇区大小（值）"
      : config.chartType === "horizontal_bar"
        ? "横轴（值）"
        : config.chartType === "summary_table"
          ? "统计值"
          : config.chartType === "metric"
            ? "数值"
            : "纵轴（值）";

  const sortByCategoryLabel =
    config.chartType === "pie" ? "扇区名称" : config.chartType === "horizontal_bar" ? "纵轴值" : "横轴值";
  const sortByValueLabel =
    config.chartType === "pie" ? "扇区大小" : config.chartType === "horizontal_bar" ? "横轴值" : "纵轴值";

  const supportsMoreConfig =
    config.chartType !== "summary_table" && config.chartType !== "wordcloud" && config.chartType !== "text";

  const dialog = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    dialog.current?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);
  if (!open) return null;

  const modal = (
    <div
      data-dashboard-chart-dialog
      role="dialog"
      aria-modal="true"
      ref={dialog}
      tabIndex={-1}
      className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="bg-background border-border flex h-[min(86vh,740px)] w-[min(94vw,1060px)] overflow-hidden rounded-xl border shadow-2xl">
        {/* Left Config Sidebar */}
        <div className="border-border/70 bg-muted/20 flex w-[320px] shrink-0 flex-col border-r">
          {/* Top Tabs: 基础配置 / 更多配置 */}
          <div className="border-border/70 flex h-11 shrink-0 border-b px-4">
            <button
              type="button"
              onClick={() => setActiveTab("basic")}
              className={cn(
                "relative flex-1 cursor-pointer text-xs font-semibold transition-colors",
                activeTab === "basic" ? "text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              基础配置
              {activeTab === "basic" && (
                <span className="bg-primary absolute right-4 bottom-0 left-4 h-0.5 rounded-full" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("more")}
              className={cn(
                "relative flex-1 cursor-pointer text-xs font-semibold transition-colors",
                activeTab === "more" ? "text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              更多配置
              {activeTab === "more" && (
                <span className="bg-primary absolute right-4 bottom-0 left-4 h-0.5 rounded-full" />
              )}
            </button>
          </div>

          {/* Scrollable Config Body */}
          <div className="flex-1 space-y-4 overflow-y-auto p-4">
            {activeTab === "basic" ? (
              <>
                {/* Chart Type 9-icon grid */}
                <div>
                  <SectionHeading>图表类型</SectionHeading>
                  <div className="grid grid-cols-5 gap-1.5">
                    {CHART_TYPE_ITEMS.map(({ type, label, icon: Icon }) => {
                      const active = config.chartType === type;
                      return (
                        <button
                          key={type}
                          type="button"
                          onClick={() => handleSelectChartType(type)}
                          className={cn(
                            "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border px-1 py-2 text-[11px] transition-colors",
                            active
                              ? "border-primary/60 bg-primary/10 text-primary font-medium"
                              : "text-muted-foreground hover:bg-accent hover:text-foreground border-transparent",
                          )}
                        >
                          <Icon className="size-4" />
                          <span className="truncate">{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Subtype selector */}
                {(config.chartType === "bar" || config.chartType === "horizontal_bar") && (
                  <div>
                    <FieldLabel>{config.chartType === "bar" ? "柱状图类型" : "条形图类型"}</FieldLabel>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: "grouped", label: config.chartType === "bar" ? "柱状图" : "条形图" },
                          { id: "stacked", label: config.chartType === "bar" ? "堆积柱状图" : "堆积条形图" },
                          {
                            id: "percent_stacked",
                            label: config.chartType === "bar" ? "百分比堆积" : "百分比条形",
                          },
                        ] as { id: DashboardBarSubtype; label: string }[]
                      ).map((sub) => (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => updateConfig({ barSubtype: sub.id })}
                          className={cn(
                            "flex cursor-pointer flex-col items-center gap-1 rounded-md border p-2 text-[10px] transition-colors",
                            config.barSubtype === sub.id
                              ? "border-primary bg-primary/8 text-primary font-medium"
                              : "border-border/70 text-muted-foreground hover:bg-accent",
                          )}
                        >
                          <BarChart2 className={cn("size-4", config.chartType === "horizontal_bar" && "rotate-90")} />
                          <span className="truncate">{sub.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {config.chartType === "line" && (
                  <div>
                    <FieldLabel>折线图类型</FieldLabel>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(
                        [
                          { id: "straight", label: "折线图" },
                          { id: "smooth", label: "平滑折线图" },
                        ] as { id: DashboardLineSubtype; label: string }[]
                      ).map((sub) => (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => updateConfig({ lineSubtype: sub.id })}
                          className={cn(
                            "flex cursor-pointer items-center justify-center gap-1.5 rounded-md border py-2 text-xs transition-colors",
                            config.lineSubtype === sub.id
                              ? "border-primary bg-primary/8 text-primary font-medium"
                              : "border-border/70 text-muted-foreground hover:bg-accent",
                          )}
                        >
                          <LineChart className="size-3.5" />
                          <span>{sub.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {config.chartType === "pie" && (
                  <div>
                    <FieldLabel>饼图类型</FieldLabel>
                    <div className="grid grid-cols-2 gap-1.5">
                      {(
                        [
                          { id: "pie", label: "饼图" },
                          { id: "donut", label: "环形图" },
                        ] as { id: DashboardPieSubtype; label: string }[]
                      ).map((sub) => (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => updateConfig({ pieSubtype: sub.id })}
                          className={cn(
                            "flex cursor-pointer items-center justify-center gap-1.5 rounded-md border py-2 text-xs transition-colors",
                            config.pieSubtype === sub.id
                              ? "border-primary bg-primary/8 text-primary font-medium"
                              : "border-border/70 text-muted-foreground hover:bg-accent",
                          )}
                        >
                          <PieChart className="size-3.5" />
                          <span>{sub.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {config.chartType === "wordcloud" && (
                  <div>
                    <FieldLabel>词云形状</FieldLabel>
                    <div className="grid grid-cols-3 gap-1.5">
                      {WORD_CLOUD_SHAPES.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => updateConfig({ wordCloudShape: s.id })}
                          className={cn(
                            "cursor-pointer rounded-md border px-2 py-1.5 text-xs transition-colors",
                            config.wordCloudShape === s.id
                              ? "border-primary bg-primary/8 text-primary font-medium"
                              : "border-border/70 text-muted-foreground hover:bg-accent",
                          )}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Color Palette Picker (13 palettes) */}
                {supportsColorPalette && (
                  <div>
                    <SectionHeading>主题色</SectionHeading>
                    <Popover open={paletteOpen} onOpenChange={setPaletteOpen}>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          className="border-input bg-background hover:bg-accent/40 flex h-8 w-full cursor-pointer items-center justify-between rounded-md border px-2.5"
                        >
                          <span className="flex items-center gap-1">
                            {currentPalette.colors.slice(0, 6).map((hex, i) => (
                              <span key={i} className="size-3.5 rounded-[3px]" style={{ backgroundColor: hex }} />
                            ))}
                          </span>
                          <ChevronDown className="text-muted-foreground size-3.5" />
                        </button>
                      </PopoverTrigger>
                      <PopoverContent
                        align="start"
                        className="z-[140] w-[280px] space-y-1 p-1.5"
                        onWheel={(e) => e.stopPropagation()}
                      >
                        {DASHBOARD_COLOR_PALETTES.map((pal) => (
                          <button
                            key={pal.id}
                            type="button"
                            onClick={() => {
                              updateConfig({ paletteId: pal.id });
                              setPaletteOpen(false);
                            }}
                            className={cn(
                              "flex w-full cursor-pointer items-center justify-between rounded px-2 py-1.5 text-xs transition-colors",
                              pal.id === config.paletteId
                                ? "bg-primary/10 text-primary font-medium"
                                : "hover:bg-accent",
                            )}
                          >
                            <span>{pal.name}</span>
                            <span className="flex items-center gap-1">
                              {pal.colors.slice(0, 6).map((hex, i) => (
                                <span key={i} className="size-3 rounded-[2px]" style={{ backgroundColor: hex }} />
                              ))}
                            </span>
                          </button>
                        ))}
                      </PopoverContent>
                    </Popover>
                  </div>
                )}

                {/* Text-only config */}
                {config.chartType === "text" && (
                  <div className="space-y-3">
                    <div>
                      <SectionHeading>文本内容</SectionHeading>
                      <textarea
                        value={config.textContent}
                        onChange={(e) => updateConfig({ textContent: e.target.value })}
                        rows={5}
                        placeholder="输入看板说明文字（也可添加后直接在仪表盘卡片上编辑）"
                        className="border-input bg-background text-foreground focus:border-primary w-full resize-y rounded-md border p-2 text-xs outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <FieldLabel>字号</FieldLabel>
                        <NativeSelect
                          value={config.textFontSize ?? "md"}
                          onChange={(val) =>
                            updateConfig({ textFontSize: val as DashboardChartConfig["textFontSize"] })
                          }
                        >
                          <option value="sm">小</option>
                          <option value="md">中</option>
                          <option value="lg">大</option>
                          <option value="xl">超大</option>
                        </NativeSelect>
                      </div>
                      <div>
                        <FieldLabel>对齐</FieldLabel>
                        <NativeSelect
                          value={config.textAlign ?? "left"}
                          onChange={(val) => updateConfig({ textAlign: val as DashboardChartConfig["textAlign"] })}
                        >
                          <option value="left">左对齐</option>
                          <option value="center">居中</option>
                          <option value="right">右对齐</option>
                        </NativeSelect>
                      </div>
                    </div>
                  </div>
                )}

                {/* Data Source + Per-Chart Filter */}
                {config.chartType !== "text" && (
                  <div className="border-border/50 border-t pt-3">
                    <SectionHeading>数据源</SectionHeading>
                    <div className="flex items-center gap-1.5">
                      <NativeSelect
                        value={config.sourceViewId}
                        onChange={(val) => updateConfig({ sourceViewId: val })}
                        className="flex-1"
                      >
                        <option value="all">源表（全部记录）</option>
                        {tableViewsForSource.map((v) => (
                          <option key={v.id} value={v.id}>
                            视图：{v.name}
                          </option>
                        ))}
                      </NativeSelect>

                      <StageTableFilterToolbarPopover
                        dataSource={dataSource}
                        allRows={allRows}
                        filterableColumnIds={filterableColumnIds}
                        columnGroups={filterColumnGroups}
                        customColumns={columns}
                        customColumnMap={customColumnMap}
                        activeFilters={[]}
                        filterGroup={chartFilterGroup}
                        getColumnLabel={getColumnLabel}
                        onSetConjunction={handleSetChartFilterConjunction}
                        onAddCondition={handleAddChartFilterCond}
                        onUpdateCondition={handleUpdateChartFilterCond}
                        onRemoveCondition={handleRemoveChartFilterCond}
                        onReorderConditions={() => {}}
                        onToggleConditionCollapse={(cid) =>
                          handleUpdateChartFilterCond(cid, {
                            collapsed: !chartFilterGroup.conditions.find((c) => c.id === cid)?.collapsed,
                          })
                        }
                        onSetColumnFilter={() => {}}
                        onClearAllFilters={() => updateConfig({ filterGroup: undefined })}
                        popoverClassName="z-[150]"
                        t={t}
                      />
                    </div>
                  </div>
                )}

                {/* Word Cloud specific config */}
                {config.chartType === "wordcloud" && (
                  <div className="space-y-3">
                    <div>
                      <SectionHeading>关键词</SectionHeading>
                      <NativeSelect
                        value={config.keywordColumnId}
                        onChange={(val) => updateConfig({ keywordColumnId: val })}
                      >
                        {categoryColumnOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-xs">
                        <span className="font-semibold">展示个数</span>
                        <span className="text-muted-foreground tabular-nums">{config.wordCloudMaxWords}</span>
                      </div>
                      <input
                        type="range"
                        min={5}
                        max={80}
                        value={config.wordCloudMaxWords}
                        onChange={(e) => updateConfig({ wordCloudMaxWords: Number(e.target.value) })}
                        className="accent-primary w-full cursor-pointer"
                      />
                    </div>
                    <div className="space-y-2">
                      <SectionHeading>过滤词汇</SectionHeading>
                      <label className="flex cursor-pointer items-center gap-2 text-xs">
                        <Checkbox
                          checked={config.wordCloudFilterCommon}
                          onCheckedChange={(v) => updateConfig({ wordCloudFilterCommon: Boolean(v) })}
                        />
                        <span>常用词</span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-xs">
                        <Checkbox
                          checked={config.wordCloudFilterCustom}
                          onCheckedChange={(v) => updateConfig({ wordCloudFilterCustom: Boolean(v) })}
                        />
                        <span>自定义词汇</span>
                      </label>
                      {config.wordCloudFilterCustom && (
                        <Input
                          value={config.wordCloudCustomStopWords}
                          onChange={(e) => updateConfig({ wordCloudCustomStopWords: e.target.value })}
                          placeholder="使用空格区分多个词汇"
                          className="h-8 text-xs"
                        />
                      )}
                    </div>
                  </div>
                )}

                {/* Category Axis Config (bar, line, pie, horizontal_bar, combo, summary_table) */}
                {config.chartType !== "text" && config.chartType !== "wordcloud" && config.chartType !== "metric" && (
                  <div className="space-y-2.5">
                    <SectionHeading>{categorySectionTitle}</SectionHeading>
                    <div>
                      <FieldLabel>类别字段</FieldLabel>
                      <NativeSelect
                        value={config.categoryColumnId}
                        onChange={(val) => updateConfig({ categoryColumnId: val })}
                      >
                        {categoryColumnOptions.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>

                    {isCategoryDate && (
                      <div>
                        <FieldLabel>日期聚合粒度</FieldLabel>
                        <NativeSelect
                          value={config.dateGranularity}
                          onChange={(val) => updateConfig({ dateGranularity: val as DashboardDateGranularity })}
                        >
                          <option value="day">按天</option>
                          <option value="week">按周</option>
                          <option value="month">按月</option>
                          <option value="quarter">按季度</option>
                          <option value="year">按年</option>
                        </NativeSelect>
                      </div>
                    )}

                    <div>
                      <FieldLabel>排序依据</FieldLabel>
                      <div className="grid grid-cols-2 gap-1.5">
                        <NativeSelect
                          value={config.sortBy}
                          onChange={(val) => updateConfig({ sortBy: val as DashboardSortBy })}
                        >
                          <option value="category">{sortByCategoryLabel}</option>
                          <option value="value">{sortByValueLabel}</option>
                          <option value="record_order">记录顺序</option>
                        </NativeSelect>
                        <NativeSelect
                          value={config.sortDirection}
                          onChange={(val) => updateConfig({ sortDirection: val as DashboardSortDirection })}
                        >
                          <option value="asc">{config.sortBy === "category" ? "选项正序" : "0 → 9"}</option>
                          <option value="desc">{config.sortBy === "category" ? "选项逆序" : "9 → 0"}</option>
                        </NativeSelect>
                      </div>
                    </div>

                    {supportsSecondaryCategory && (
                      <div>
                        <FieldLabel>二级类别字段</FieldLabel>
                        <NativeSelect
                          value={secondaryDisabled ? "" : (config.secondaryCategoryColumnId ?? "")}
                          disabled={secondaryDisabled}
                          onChange={(val) => updateConfig({ secondaryCategoryColumnId: val || null })}
                        >
                          <option value="">无</option>
                          {categoryColumnOptions
                            .filter((opt) => opt.id !== config.categoryColumnId)
                            .map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                        </NativeSelect>
                      </div>
                    )}

                    <label className="flex cursor-pointer items-center gap-2 text-xs">
                      <Checkbox
                        checked={config.showEmptyCategory}
                        onCheckedChange={(v) => updateConfig({ showEmptyCategory: Boolean(v) })}
                      />
                      <span>展示空值类别</span>
                    </label>
                  </div>
                )}

                {/* Value / Metrics Section */}
                {config.chartType !== "text" && config.chartType !== "wordcloud" && (
                  <div className="space-y-2">
                    <SectionHeading>{valueSectionTitle}</SectionHeading>
                    {config.metrics.map((metric, mIdx) => {
                      const selectedCol = metric.columnId ? customColumnMap.get(metric.columnId) : undefined;
                      const isNum = metric.columnId ? isNumericMetricColumn(metric.columnId, selectedCol) : false;
                      const aggList = isNum ? NUMERIC_AGGREGATIONS : NON_NUMERIC_AGGREGATIONS;

                      return (
                        <div
                          key={metric.id}
                          className="border-border/60 bg-background/70 space-y-1.5 rounded-md border p-2"
                        >
                          <div className="flex items-center gap-1.5">
                            <NativeSelect
                              value={metric.kind === "count" ? "__count__" : (metric.columnId ?? "__count__")}
                              onChange={(val) => {
                                const nextMetrics = [...config.metrics];
                                if (val === "__count__") {
                                  nextMetrics[mIdx] = {
                                    ...metric,
                                    kind: "count",
                                    columnId: undefined,
                                    aggregation: "count",
                                  };
                                } else {
                                  const nextCol = customColumnMap.get(val);
                                  const nextIsNum = isNumericMetricColumn(val, nextCol);
                                  nextMetrics[mIdx] = {
                                    ...metric,
                                    kind: "field",
                                    columnId: val,
                                    aggregation: nextIsNum ? "sum" : "count_non_empty",
                                  };
                                }
                                updateConfig({ metrics: nextMetrics });
                              }}
                              className="flex-1"
                            >
                              {mIdx === 0 && <option value="__count__">123 记录行数</option>}
                              {numericFieldOptions.map((opt) => (
                                <option key={opt.id} value={opt.id}>
                                  {opt.label}
                                </option>
                              ))}
                            </NativeSelect>

                            {config.metrics.length > 1 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const nextMetrics = config.metrics.filter((_, i) => i !== mIdx);
                                  updateConfig({ metrics: nextMetrics });
                                }}
                                className="text-muted-foreground hover:text-destructive border-border/60 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded border"
                                title="移除字段"
                              >
                                <Minus className="size-3.5" />
                              </button>
                            )}
                          </div>

                          {metric.kind === "field" && (
                            <div className="flex items-center gap-1.5">
                              <NativeSelect
                                value={metric.aggregation}
                                onChange={(val) => {
                                  const nextMetrics = [...config.metrics];
                                  nextMetrics[mIdx] = { ...metric, aggregation: val as DashboardValueAggregation };
                                  updateConfig({ metrics: nextMetrics });
                                }}
                                className="flex-1"
                              >
                                {aggList.map((agg) => (
                                  <option key={agg} value={agg}>
                                    {getAggregationLabel(agg)}
                                  </option>
                                ))}
                              </NativeSelect>

                              {config.chartType === "combo" && (
                                <NativeSelect
                                  value={metric.seriesType ?? (mIdx === 0 ? "bar" : "line")}
                                  onChange={(val) => {
                                    const nextMetrics = [...config.metrics];
                                    nextMetrics[mIdx] = { ...metric, seriesType: val as "bar" | "line" };
                                    updateConfig({ metrics: nextMetrics });
                                  }}
                                  className="w-20"
                                >
                                  <option value="bar">柱状</option>
                                  <option value="line">折线</option>
                                </NativeSelect>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {supportsMultiMetric && numericFieldOptions.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const used = new Set(config.metrics.map((m) => m.columnId).filter(Boolean));
                          const nextField = numericFieldOptions.find((f) => !used.has(f.id)) ?? numericFieldOptions[0];
                          if (!nextField) return;
                          updateConfig({
                            secondaryCategoryColumnId: null,
                            metrics: [
                              ...config.metrics,
                              {
                                id: createDashboardMetricId(),
                                kind: "field",
                                columnId: nextField.id,
                                aggregation: nextField.isNumeric ? "sum" : "count_non_empty",
                                seriesType: config.chartType === "combo" ? "line" : "bar",
                              },
                            ],
                          });
                        }}
                        className="text-primary hover:bg-primary/8 inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs font-medium"
                      >
                        <Plus className="size-3.5" />
                        <span>添加字段</span>
                      </button>
                    )}
                  </div>
                )}

                {/* Metric Card subtitle & YoY/MoM comparison */}
                {config.chartType === "metric" && (
                  <div className="border-border/50 space-y-3 border-t pt-3">
                    <div>
                      <SectionHeading>说明文字</SectionHeading>
                      <Input
                        value={config.metricSubtitle}
                        onChange={(e) => updateConfig({ metricSubtitle: e.target.value })}
                        placeholder="输入说明"
                        className="h-8 text-xs"
                      />
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
                      <Checkbox
                        checked={config.metricShowComparison}
                        onCheckedChange={(v) => updateConfig({ metricShowComparison: Boolean(v) })}
                      />
                      <span>同环比</span>
                    </label>
                    {config.metricShowComparison && (
                      <div className="border-border/60 bg-background/60 space-y-2 rounded-md border p-2.5">
                        <div>
                          <FieldLabel>日期字段</FieldLabel>
                          <NativeSelect
                            value={config.metricComparisonDateColumnId}
                            onChange={(val) => updateConfig({ metricComparisonDateColumnId: val })}
                          >
                            {dateColumnOptions.map((opt) => (
                              <option key={opt.id} value={opt.id}>
                                {opt.label}
                              </option>
                            ))}
                          </NativeSelect>
                        </div>
                        <div>
                          <FieldLabel>对比周期</FieldLabel>
                          <NativeSelect
                            value={config.metricComparisonPeriod}
                            onChange={(val) =>
                              updateConfig({ metricComparisonPeriod: val as DashboardComparisonPeriod })
                            }
                          >
                            <option value="day">昨天 对比 前天</option>
                            <option value="week">本周 对比 上周</option>
                            <option value="month">本月 对比 上月</option>
                            <option value="year">今年 对比 去年</option>
                          </NativeSelect>
                        </div>
                        <div>
                          <FieldLabel>计算方式</FieldLabel>
                          <NativeSelect
                            value={config.metricComparisonMode}
                            onChange={(val) => updateConfig({ metricComparisonMode: val as DashboardComparisonMode })}
                          >
                            <option value="percent">涨跌幅</option>
                            <option value="diff">涨跌额</option>
                            <option value="previous">上一周期的原始值</option>
                          </NativeSelect>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              /* MORE CONFIG TAB */
              <div>
                {!supportsMoreConfig ? (
                  <div className="text-muted-foreground py-12 text-center text-xs">此图表暂不支持更多配置</div>
                ) : config.chartType === "metric" ? (
                  <CollapsibleToggleSection
                    title="居中展示"
                    checked={config.display.centerAlign}
                    onCheckedChange={(v) => updateDisplay({ centerAlign: v })}
                  />
                ) : (
                  <>
                    <CollapsibleToggleSection
                      title="图例"
                      checked={config.display.showLegend}
                      onCheckedChange={(v) => updateDisplay({ showLegend: v })}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground text-xs">位置</span>
                        <NativeSelect
                          value={config.display.legendPosition}
                          onChange={(val) => updateDisplay({ legendPosition: val as DashboardLegendPosition })}
                          className="w-36"
                        >
                          <option value="top">靠上</option>
                          <option value="bottom">靠下</option>
                          <option value="left">靠左</option>
                          <option value="right">靠右</option>
                          <option value="top-right">右上</option>
                        </NativeSelect>
                      </div>
                    </CollapsibleToggleSection>

                    <CollapsibleToggleSection
                      title="数据标签"
                      checked={config.display.showDataLabels}
                      onCheckedChange={(v) => updateDisplay({ showDataLabels: v })}
                    >
                      {config.chartType !== "line" && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted-foreground text-xs">位置</span>
                          <NativeSelect
                            value={config.display.dataLabelPosition}
                            onChange={(val) => updateDisplay({ dataLabelPosition: val as DashboardDataLabelPosition })}
                            className="w-36"
                          >
                            {config.chartType === "pie" ? (
                              <>
                                <option value="outside">外部</option>
                                <option value="inside">内部</option>
                              </>
                            ) : (
                              <>
                                <option value="outside">数据标签外</option>
                                <option value="inside">数据标签内</option>
                                <option value="center">居中</option>
                                <option value="inside_base">轴内侧</option>
                              </>
                            )}
                          </NativeSelect>
                        </div>
                      )}
                      {config.chartType === "pie" && (
                        <label className="flex cursor-pointer items-center gap-2 text-xs">
                          <Checkbox
                            checked={config.display.showPercentage}
                            onCheckedChange={(v) => updateDisplay({ showPercentage: Boolean(v) })}
                          />
                          <span>显示百分比</span>
                        </label>
                      )}
                    </CollapsibleToggleSection>

                    {config.chartType !== "pie" && (
                      <>
                        <CollapsibleToggleSection
                          title={config.chartType === "horizontal_bar" ? "纵坐标轴" : "横坐标轴"}
                          checked={config.display.showXAxis}
                          onCheckedChange={(v) => updateDisplay({ showXAxis: v })}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground text-xs">标题</span>
                            <Input
                              value={config.display.xAxisTitle}
                              onChange={(e) => updateDisplay({ xAxisTitle: e.target.value })}
                              placeholder="请输入"
                              className="h-7 w-36 text-xs"
                            />
                          </div>
                        </CollapsibleToggleSection>

                        <CollapsibleToggleSection
                          title={
                            config.chartType === "horizontal_bar"
                              ? "横坐标轴"
                              : config.chartType === "combo"
                                ? "纵坐标轴（左轴）"
                                : "纵坐标轴"
                          }
                          checked={config.display.showYAxis}
                          onCheckedChange={(v) => updateDisplay({ showYAxis: v })}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground text-xs">标题</span>
                            <Input
                              value={config.display.yAxisTitle}
                              onChange={(e) => updateDisplay({ yAxisTitle: e.target.value })}
                              placeholder="请输入"
                              className="h-7 w-36 text-xs"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground text-xs">最小边界值</span>
                            <Input
                              type="number"
                              value={config.display.yAxisMin ?? ""}
                              onChange={(e) =>
                                updateDisplay({ yAxisMin: e.target.value === "" ? null : Number(e.target.value) })
                              }
                              placeholder="默认"
                              className="h-7 w-36 text-xs"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground text-xs">最大边界值</span>
                            <Input
                              type="number"
                              value={config.display.yAxisMax ?? ""}
                              onChange={(e) =>
                                updateDisplay({ yAxisMax: e.target.value === "" ? null : Number(e.target.value) })
                              }
                              placeholder="默认"
                              className="h-7 w-36 text-xs"
                            />
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground text-xs">间距</span>
                            <Input
                              type="number"
                              min={0}
                              value={config.display.yAxisStep ?? ""}
                              onChange={(e) =>
                                updateDisplay({
                                  yAxisStep:
                                    e.target.value === "" || Number(e.target.value) <= 0
                                      ? null
                                      : Number(e.target.value),
                                })
                              }
                              placeholder="默认"
                              className="h-7 w-36 text-xs"
                            />
                          </div>
                          <label className="flex cursor-pointer items-center gap-2 pt-1 text-xs">
                            <Checkbox
                              checked={config.display.yAxisLogScale}
                              onCheckedChange={(v) => updateDisplay({ yAxisLogScale: Boolean(v) })}
                            />
                            <span>对数刻度</span>
                          </label>
                        </CollapsibleToggleSection>

                        <CollapsibleToggleSection
                          title="网格线"
                          checked={config.display.showGridLines}
                          onCheckedChange={(v) => updateDisplay({ showGridLines: v })}
                        />
                      </>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Live Preview Pane */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Header with editable chart title + close button */}
          <div className="flex h-12 shrink-0 items-center justify-between gap-3 px-5 pt-2">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="图表"
              className="text-foreground focus:border-primary/60 hover:border-border/70 min-w-0 flex-1 rounded border border-transparent bg-transparent px-1.5 py-0.5 text-base font-semibold outline-none"
            />
            <button
              type="button"
              onClick={onCancel}
              className="text-muted-foreground hover:bg-accent hover:text-foreground inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md"
              aria-label="关闭"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Live Chart Preview Canvas */}
          <div className="min-h-0 flex-1 p-5">
            <StageTableDashboardChartRenderer config={config} computed={computed} isPreview />
          </div>

          {/* Footer Buttons */}
          <div className="border-border/60 flex h-14 shrink-0 items-center justify-between border-t px-5">
            <span className="text-muted-foreground text-xs">
              统计范围：{computed.filteredRows.length} / {computed.totalSourceRows} 条记录
            </span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" onClick={onCancel}>
                取消
              </Button>
              <Button size="sm" onClick={() => onConfirm(title.trim() || "图表", config)}>
                {mode === "create" ? "添加" : "保存"}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
};
