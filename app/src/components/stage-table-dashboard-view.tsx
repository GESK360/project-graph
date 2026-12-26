import { StageTableDashboardChartDialog } from "@/components/stage-table-dashboard-chart-dialog";
import { StageTableDashboardChartRenderer } from "@/components/stage-table-dashboard-charts";
import { StageTableFilterToolbarPopover } from "@/components/stage-table-filter-popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Project } from "@/core/Project";
import { computeDashboardChartData } from "@/core/service/dataManageService/stageTableService/dashboardEngine";
import type { StageTableRow } from "@/core/service/dataManageService/stageTableService/StageTableService";
import type { TableDataSource } from "@/core/service/dataManageService/stageTableService/TableDataSource";
import {
  cloneDashboardChartConfig,
  cloneDashboardWidget,
  createDashboardWidgetId,
  createDefaultChartConfig,
  type DashboardBackgroundGridMode,
  type DashboardChartConfig,
  type DashboardWidgetLayout,
  type DashboardWidgetSchema,
  type TableDashboardViewConfig,
} from "@/types/dashboard";
import {
  createFilterConditionId,
  getColumnFilterKind,
  getDefaultFilterOperator,
  type TableColumnFilter,
  type TableColumnGroup,
  type TableColumnSchema,
  type TableFilterCondition,
  type TableFilterConjunction,
  type TableFilterGroup,
  type TableSortConfig,
  type TableViewSchema,
} from "@/types/table";
import { cn } from "@/utils/cn";
import {
  Axis3d,
  Check,
  ChevronDown,
  Columns4,
  Copy,
  Edit3,
  Grip,
  GripHorizontal,
  LayoutDashboard,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pencil,
  Pin,
  PlusCircle,
  Rows4,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

const DASHBOARD_GRID_OPTIONS = [
  ["horizontal", Rows4],
  ["vertical", Columns4],
  ["dots", Grip],
  ["cartesian", Axis3d],
  ["none", Square],
] as const;

function getDashboardGridBackgroundStyle(
  mode: DashboardBackgroundGridMode,
  colUnit: number,
  rowUnit: number,
): React.CSSProperties {
  const lineColor = "color-mix(in srgb, var(--foreground) 11%, transparent)";
  const majorLineColor = "color-mix(in srgb, var(--foreground) 20%, transparent)";
  const dotColor = "color-mix(in srgb, var(--foreground) 22%, transparent)";
  const offsetX = 16 - GRID_GAP / 2;
  const offsetY = 16 - GRID_GAP / 2;
  const cw = `${colUnit}px`;
  const rh = `${rowUnit}px`;
  const majorCw = `${colUnit * 4}px`;
  const majorRh = `${rowUnit * 4}px`;

  switch (mode) {
    case "horizontal":
      return {
        backgroundImage: `linear-gradient(to bottom, ${lineColor} 1px, transparent 1px)`,
        backgroundSize: `${cw} ${rh}`,
        backgroundPosition: `${offsetX}px ${offsetY}px`,
        backgroundAttachment: "local",
      };
    case "vertical":
      return {
        backgroundImage: `linear-gradient(to right, ${lineColor} 1px, transparent 1px)`,
        backgroundSize: `${cw} ${rh}`,
        backgroundPosition: `${offsetX}px ${offsetY}px`,
        backgroundAttachment: "local",
      };
    case "dots":
      return {
        backgroundImage: `radial-gradient(circle, ${dotColor} 1.4px, transparent 1.4px)`,
        backgroundSize: `${cw} ${rh}`,
        backgroundPosition: `${offsetX - colUnit / 2}px ${offsetY - rowUnit / 2}px`,
        backgroundAttachment: "local",
      };
    case "cartesian":
      return {
        backgroundImage: [
          `linear-gradient(to right, ${majorLineColor} 1px, transparent 1px)`,
          `linear-gradient(to bottom, ${majorLineColor} 1px, transparent 1px)`,
          `linear-gradient(to right, ${lineColor} 1px, transparent 1px)`,
          `linear-gradient(to bottom, ${lineColor} 1px, transparent 1px)`,
        ].join(", "),
        backgroundSize: `${majorCw} ${majorRh}, ${majorCw} ${majorRh}, ${cw} ${rh}, ${cw} ${rh}`,
        backgroundPosition: `${offsetX}px ${offsetY}px`,
        backgroundAttachment: "local",
      };
    case "none":
    default:
      return {};
  }
}

interface StageTableDashboardViewProps {
  project?: Project | null;
  dataSource: TableDataSource;
  dataRevision: number;
  activeView: TableViewSchema;
  allRows: readonly StageTableRow[];
  rows: readonly StageTableRow[];
  allColumnIds: readonly string[];
  filterableColumnIds: readonly string[];
  filterColumnGroups: readonly TableColumnGroup[];
  customColumns: readonly TableColumnSchema[];
  customColumnMap: ReadonlyMap<string, TableColumnSchema>;
  activeFilters: readonly TableColumnFilter[];
  activeFilterGroup: TableFilterGroup;
  activeSort: TableSortConfig | null;
  getColumnLabel: (colId: string) => string;
  onSelectRows: (uuids: string[], focusCamera?: boolean) => void;
  t: (key: string, opts?: Record<string, unknown>) => string;
}

const GRID_COLS = 24;
const ROW_HEIGHT = 28;
const GRID_GAP = 12;
const MIN_W = 4;
const MIN_H = 5;

function rectsOverlap(a: DashboardWidgetLayout, b: DashboardWidgetLayout): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function findNextFreeSlot(
  widgets: readonly DashboardWidgetSchema[],
  w: number,
  h: number,
  cols: number = GRID_COLS,
): DashboardWidgetLayout {
  const maxY = widgets.reduce((acc, item) => Math.max(acc, item.layout.y + item.layout.h), 0);
  for (let y = 0; y <= maxY + 1; y++) {
    for (let x = 0; x <= cols - w; x += 1) {
      const candidate: DashboardWidgetLayout = { x, y, w, h };
      if (!widgets.some((item) => rectsOverlap(candidate, item.layout))) {
        return candidate;
      }
    }
  }
  return { x: 0, y: maxY, w, h };
}

function defaultSizeForChartType(chartType: DashboardChartConfig["chartType"]): { w: number; h: number } {
  switch (chartType) {
    case "metric":
      return { w: 6, h: 6 };
    case "text":
      return { w: 12, h: 5 };
    case "pie":
    case "wordcloud":
      return { w: 10, h: 11 };
    default:
      return { w: 12, h: 11 };
  }
}

type DragSession = {
  mode: "move" | "resize-se" | "resize-e" | "resize-s";
  widgetId: string;
  startClientX: number;
  startClientY: number;
  originLayout: DashboardWidgetLayout;
  currentLayout: DashboardWidgetLayout;
};

export const StageTableDashboardView: React.FC<StageTableDashboardViewProps> = ({
  project,
  dataSource,
  activeView,
  allRows,
  allColumnIds,
  filterableColumnIds,
  filterColumnGroups,
  customColumns,
  customColumnMap,
  getColumnLabel,
  onSelectRows,
  t,
}) => {
  const { t: tRibbon } = useTranslation("ribbon");
  const dashboardConfig: TableDashboardViewConfig = activeView.dashboard ?? { gridCols: GRID_COLS, widgets: [] };
  const widgets = dashboardConfig.widgets ?? [];
  const gridCols = dashboardConfig.gridCols ?? GRID_COLS;
  const backgroundGrid: DashboardBackgroundGridMode = dashboardConfig.backgroundGrid ?? "dots";
  const ActiveGridIcon = (DASHBOARD_GRID_OPTIONS.find(([id]) => id === backgroundGrid) ?? DASHBOARD_GRID_OPTIONS[2])[1];
  const globalFilterGroup: TableFilterGroup = dashboardConfig.globalFilterGroup ?? {
    conjunction: "and",
    conditions: [],
  };

  const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(null);
  const [renamingWidgetId, setRenamingWidgetId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [dialogState, setDialogState] = useState<{
    open: boolean;
    mode: "create" | "edit";
    widgetId?: string;
    initialTitle: string;
    initialConfig: DashboardChartConfig;
  } | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [canvasWidth, setCanvasWidth] = useState(960);
  const [dragSession, setDragSession] = useState<DragSession | null>(null);
  const dragSessionRef = useRef<DragSession | null>(null);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const sync = () => {
      const w = el.clientWidth;
      if (w > 0) setCanvasWidth(w);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isFullscreen]);

  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dialogState?.open) {
        setIsFullscreen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isFullscreen, dialogState?.open]);

  const views = useMemo(() => dataSource.getViews(), [dataSource, activeView]);

  const commitDashboard = useCallback(
    (patch: Partial<TableDashboardViewConfig>) => {
      dataSource.updateActiveViewConfig({
        dashboard: {
          gridCols,
          widgets,
          backgroundGrid,
          ...(dashboardConfig.globalFilterGroup ? { globalFilterGroup: dashboardConfig.globalFilterGroup } : {}),
          ...patch,
        },
      });
    },
    [dataSource, gridCols, widgets, backgroundGrid, dashboardConfig.globalFilterGroup],
  );

  // ── Global Filter Handlers ──
  const updateGlobalFilter = (next: TableFilterGroup) => {
    commitDashboard({
      globalFilterGroup: next.conditions.length > 0 || next.conjunction === "or" ? next : undefined,
    });
  };

  const handleAddGlobalFilter = (columnId?: string) => {
    const targetCol = columnId ?? filterableColumnIds[0] ?? "name";
    const kind = getColumnFilterKind(targetCol, customColumnMap.get(targetCol));
    const nextCond: TableFilterCondition = {
      id: createFilterConditionId(),
      columnId: targetCol,
      operator: getDefaultFilterOperator(kind),
    };
    updateGlobalFilter({
      conjunction: globalFilterGroup.conjunction,
      conditions: [...globalFilterGroup.conditions, nextCond],
    });
  };

  const handleUpdateGlobalFilter = (condId: string, patch: Partial<TableFilterCondition>) => {
    updateGlobalFilter({
      conjunction: globalFilterGroup.conjunction,
      conditions: globalFilterGroup.conditions.map((c) => (c.id === condId ? { ...c, ...patch } : c)),
    });
  };

  const handleRemoveGlobalFilter = (condId: string) => {
    updateGlobalFilter({
      conjunction: globalFilterGroup.conjunction,
      conditions: globalFilterGroup.conditions.filter((c) => c.id !== condId),
    });
  };

  const handleSetGlobalConjunction = (conjunction: TableFilterConjunction) => {
    updateGlobalFilter({ ...globalFilterGroup, conjunction });
  };

  // ── Widget CRUD ──
  const handleOpenCreateDialog = () => {
    const initialConfig = createDefaultChartConfig("bar", customColumns);
    setDialogState({
      open: true,
      mode: "create",
      initialTitle: "图表",
      initialConfig,
    });
  };

  const handleOpenEditDialog = (widget: DashboardWidgetSchema) => {
    setDialogState({
      open: true,
      mode: "edit",
      widgetId: widget.id,
      initialTitle: widget.title,
      initialConfig: cloneDashboardChartConfig(widget.config),
    });
  };

  const handleDialogConfirm = (title: string, config: DashboardChartConfig) => {
    if (!dialogState) return;
    if (dialogState.mode === "create") {
      const sz = defaultSizeForChartType(config.chartType);
      const layout = findNextFreeSlot(widgets, sz.w, sz.h, gridCols);
      const nextWidget: DashboardWidgetSchema = {
        id: createDashboardWidgetId(),
        title,
        layout,
        config,
      };
      commitDashboard({ widgets: [...widgets, nextWidget] });
      setSelectedWidgetId(nextWidget.id);
    } else if (dialogState.widgetId) {
      commitDashboard({
        widgets: widgets.map((w) => (w.id === dialogState.widgetId ? { ...w, title, config } : w)),
      });
    }
    setDialogState(null);
  };

  const handleDuplicateWidget = (widget: DashboardWidgetSchema) => {
    const copy = cloneDashboardWidget(widget);
    copy.id = createDashboardWidgetId();
    copy.title = `${widget.title} 副本`;
    copy.layout = findNextFreeSlot(widgets, widget.layout.w, widget.layout.h, gridCols);
    commitDashboard({ widgets: [...widgets, copy] });
    setSelectedWidgetId(copy.id);
  };

  const handleDeleteWidget = (widgetId: string) => {
    commitDashboard({ widgets: widgets.filter((w) => w.id !== widgetId) });
    if (selectedWidgetId === widgetId) setSelectedWidgetId(null);
  };

  const handleCommitRename = (widgetId: string) => {
    const trimmed = renameDraft.trim();
    if (trimmed) {
      commitDashboard({
        widgets: widgets.map((w) => (w.id === widgetId ? { ...w, title: trimmed } : w)),
      });
    }
    setRenamingWidgetId(null);
  };

  const handleSendToCanvasNode = async (widget: DashboardWidgetSchema) => {
    if (!project) return;
    const { insertDashboardNode } = await import("@/core/stage/stageObject/entity/DashboardNode");
    insertDashboardNode(project, {
      title: widget.title,
      config: cloneDashboardChartConfig(widget.config),
    });
    toast.success("已将图表作为「仪表节点」添加到画布");
  };

  const handleApplyStarterTemplate = () => {
    const metricCfg = createDefaultChartConfig("metric", customColumns);
    metricCfg.metricSubtitle = "当前节点总数";
    const barCfg = createDefaultChartConfig("bar", customColumns);
    const pieCfg = createDefaultChartConfig("pie", customColumns);
    pieCfg.pieSubtype = "donut";
    const lineCfg = createDefaultChartConfig("line", customColumns);
    lineCfg.categoryColumnId = "createdAt";
    lineCfg.lineSubtype = "smooth";

    const starterWidgets: DashboardWidgetSchema[] = [
      { id: createDashboardWidgetId(), title: "节点总览", layout: { x: 0, y: 0, w: 6, h: 6 }, config: metricCfg },
      { id: createDashboardWidgetId(), title: "分类统计", layout: { x: 6, y: 0, w: 10, h: 11 }, config: barCfg },
      { id: createDashboardWidgetId(), title: "占比分布", layout: { x: 16, y: 0, w: 8, h: 11 }, config: pieCfg },
      { id: createDashboardWidgetId(), title: "创建趋势", layout: { x: 0, y: 11, w: 24, h: 10 }, config: lineCfg },
    ];
    commitDashboard({ widgets: starterWidgets });
  };

  // ── Drag & Resize Pointer Logic ──
  const innerWidth = Math.max(320, canvasWidth - 32);
  const colUnit = (innerWidth + GRID_GAP) / gridCols;
  const rowUnit = ROW_HEIGHT + GRID_GAP;

  const startDrag = (e: React.PointerEvent, widget: DashboardWidgetSchema, mode: DragSession["mode"]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setSelectedWidgetId(widget.id);
    const session: DragSession = {
      mode,
      widgetId: widget.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originLayout: { ...widget.layout },
      currentLayout: { ...widget.layout },
    };
    dragSessionRef.current = session;
    setDragSession(session);
  };

  useEffect(() => {
    if (!dragSession) return;
    const handlePointerMove = (e: PointerEvent) => {
      const cur = dragSessionRef.current;
      if (!cur) return;
      const dx = e.clientX - cur.startClientX;
      const dy = e.clientY - cur.startClientY;
      const dCols = Math.round(dx / colUnit);
      const dRows = Math.round(dy / rowUnit);

      const next: DashboardWidgetLayout = { ...cur.originLayout };
      if (cur.mode === "move") {
        next.x = Math.max(0, Math.min(gridCols - cur.originLayout.w, cur.originLayout.x + dCols));
        next.y = Math.max(0, cur.originLayout.y + dRows);
      } else {
        if (cur.mode === "resize-se" || cur.mode === "resize-e") {
          next.w = Math.max(MIN_W, Math.min(gridCols - cur.originLayout.x, cur.originLayout.w + dCols));
        }
        if (cur.mode === "resize-se" || cur.mode === "resize-s") {
          next.h = Math.max(MIN_H, Math.min(40, cur.originLayout.h + dRows));
        }
      }

      if (
        next.x !== cur.currentLayout.x ||
        next.y !== cur.currentLayout.y ||
        next.w !== cur.currentLayout.w ||
        next.h !== cur.currentLayout.h
      ) {
        const updated: DragSession = { ...cur, currentLayout: next };
        dragSessionRef.current = updated;
        setDragSession(updated);
      }
    };

    const handlePointerUp = () => {
      const cur = dragSessionRef.current;
      dragSessionRef.current = null;
      setDragSession(null);
      if (!cur) return;
      const changed =
        cur.currentLayout.x !== cur.originLayout.x ||
        cur.currentLayout.y !== cur.originLayout.y ||
        cur.currentLayout.w !== cur.originLayout.w ||
        cur.currentLayout.h !== cur.originLayout.h;
      if (changed) {
        commitDashboard({
          widgets: widgets.map((w) => (w.id === cur.widgetId ? { ...w, layout: cur.currentLayout } : w)),
        });
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [dragSession !== null, colUnit, rowUnit, gridCols, widgets, commitDashboard]);

  const boardPixelHeight = useMemo(() => {
    let maxRow = 18;
    for (const w of widgets) {
      const lay = dragSession?.widgetId === w.id ? dragSession.currentLayout : w.layout;
      maxRow = Math.max(maxRow, lay.y + lay.h + 4);
    }
    return maxRow * rowUnit + 32;
  }, [widgets, dragSession, rowUnit]);

  const toPixelRect = (layout: DashboardWidgetLayout) => ({
    left: 16 + layout.x * colUnit,
    top: 16 + layout.y * rowUnit,
    width: Math.max(40, layout.w * colUnit - GRID_GAP),
    height: Math.max(40, layout.h * rowUnit - GRID_GAP),
  });

  const dashboardBody = (
    <div
      data-stage-table-dashboard-view
      className={cn(
        "bg-muted/25 flex min-h-0 flex-1 flex-col overflow-hidden",
        isFullscreen && "bg-background fixed inset-0 z-[100]",
      )}
      onMouseDown={() => setSelectedWidgetId(null)}
    >
      {/* Top Toolbar (matches Tencent Docs: + 添加图表 | 筛选 ... 全屏查看) */}
      <div className="border-border/60 bg-background flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3 text-xs select-none">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-dashboard-add-chart
            onClick={(e) => {
              e.stopPropagation();
              handleOpenCreateDialog();
            }}
            className="text-primary hover:bg-primary/10 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 font-medium transition-colors"
          >
            <PlusCircle className="size-3.5" />
            <span>添加图表</span>
          </button>

          <div className="bg-border mx-0.5 h-3.5 w-px shrink-0" />

          <StageTableFilterToolbarPopover
            dataSource={dataSource}
            allRows={allRows}
            filterableColumnIds={filterableColumnIds}
            columnGroups={filterColumnGroups}
            customColumns={customColumns}
            customColumnMap={customColumnMap}
            activeFilters={[]}
            filterGroup={globalFilterGroup}
            getColumnLabel={getColumnLabel}
            onSetConjunction={handleSetGlobalConjunction}
            onAddCondition={handleAddGlobalFilter}
            onUpdateCondition={handleUpdateGlobalFilter}
            onRemoveCondition={handleRemoveGlobalFilter}
            onReorderConditions={() => {}}
            onToggleConditionCollapse={(cid) =>
              handleUpdateGlobalFilter(cid, {
                collapsed: !globalFilterGroup.conditions.find((c) => c.id === cid)?.collapsed,
              })
            }
            onSetColumnFilter={() => {}}
            onClearAllFilters={() => commitDashboard({ globalFilterGroup: undefined })}
            popoverClassName="z-[150]"
            t={t}
          />

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-dashboard-background-grid
                onClick={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                className="text-muted-foreground hover:bg-accent hover:text-foreground inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded px-2 transition-colors"
              >
                <ActiveGridIcon className="size-3.5 shrink-0" />
                <span>{tRibbon("grid")}</span>
                <ChevronDown className="size-3 opacity-70" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="z-[150] min-w-32 text-xs"
              onMouseDown={(e) => e.stopPropagation()}
            >
              {DASHBOARD_GRID_OPTIONS.map(([id, GridIcon]) => (
                <DropdownMenuItem key={id} onSelect={() => commitDashboard({ backgroundGrid: id })}>
                  <GridIcon className="mr-2 size-3.5" />
                  <span>{tRibbon(`background.${id}`)}</span>
                  {id === backgroundGrid && <Check className="ml-auto size-3.5" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-muted-foreground hidden text-[11px] sm:inline">实时同步 · {allRows.length} 条记录</span>
          <button
            type="button"
            data-dashboard-fullscreen
            onClick={(e) => {
              e.stopPropagation();
              setIsFullscreen((v) => !v);
            }}
            className="text-foreground/85 hover:bg-accent inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 transition-colors"
          >
            {isFullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
            <span>{isFullscreen ? "退出全屏" : "全屏查看"}</span>
          </button>
        </div>
      </div>

      {/* Scrollable Free-Grid Dashboard Canvas */}
      <div
        ref={canvasRef}
        style={getDashboardGridBackgroundStyle(backgroundGrid, colUnit, rowUnit)}
        onWheel={(e) => e.stopPropagation()}
        className="relative min-h-0 flex-1 overflow-auto"
      >
        {widgets.length === 0 ? (
          <div className="flex h-full min-h-[360px] flex-col items-center justify-center gap-4 p-8 text-center">
            <div className="bg-primary/10 text-primary flex size-14 items-center justify-center rounded-2xl">
              <LayoutDashboard className="size-7" />
            </div>
            <div className="space-y-1">
              <div className="text-foreground text-base font-semibold">仪表盘看板</div>
              <div className="text-muted-foreground max-w-md text-xs leading-relaxed">
                自由拖拽与缩放各类数据图表，实时统计当前画布与多维表格中的节点、属性与公式数据。
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenCreateDialog();
                }}
                className="bg-primary text-primary-foreground hover:bg-primary/90 inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-4 text-xs font-medium shadow-xs transition-colors"
              >
                <PlusCircle className="size-3.5" />
                <span>添加第一个图表</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleApplyStarterTemplate();
                }}
                className="border-border bg-background hover:bg-accent inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-3.5 text-xs font-medium transition-colors"
              >
                <Sparkles className="size-3.5 text-amber-500" />
                <span>一键生成节点概览模板</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="relative w-full" style={{ height: `${boardPixelHeight}px` }}>
            {/* Blue drop-zone preview while dragging or resizing */}
            {dragSession && (
              <div
                style={toPixelRect(dragSession.currentLayout)}
                className="border-primary/70 bg-primary/10 pointer-events-none absolute z-10 rounded-xl border-2 border-dashed transition-all duration-75"
              />
            )}

            {widgets.map((widget) => {
              const isDragging = dragSession?.widgetId === widget.id;
              const layout = isDragging ? dragSession.currentLayout : widget.layout;
              const rect = toPixelRect(layout);
              const isSelected = selectedWidgetId === widget.id;
              const isRenaming = renamingWidgetId === widget.id;

              const computed = computeDashboardChartData({
                config: widget.config,
                allRows,
                columns: customColumns,
                customColumnMap,
                views,
                getColumnLabel,
                globalFilterGroup,
              });

              return (
                <div
                  key={widget.id}
                  data-dashboard-widget={widget.id}
                  style={rect}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setSelectedWidgetId(widget.id);
                  }}
                  className={cn(
                    "group bg-background absolute flex flex-col rounded-xl border shadow-xs transition-shadow",
                    isSelected
                      ? "border-primary ring-primary/30 z-20 ring-2"
                      : "border-border/70 hover:border-primary/40 z-10 hover:shadow-md",
                    isDragging && "z-30 opacity-90 shadow-xl",
                  )}
                >
                  {/* Top-center 6-dot Drag Handle (matches Tencent Docs) */}
                  <div
                    onPointerDown={(e) => startDrag(e, widget, "move")}
                    title="拖动调整位置"
                    className={cn(
                      "text-muted-foreground hover:text-primary absolute top-0 left-1/2 z-20 flex h-4 w-12 -translate-x-1/2 cursor-grab items-center justify-center rounded-b-md transition-opacity active:cursor-grabbing",
                      isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                    )}
                  >
                    <GripHorizontal className="size-3.5" />
                  </div>

                  {/* Card Header */}
                  <div
                    onPointerDown={(e) => {
                      if (isRenaming) return;
                      startDrag(e, widget, "move");
                    }}
                    className="flex h-10 shrink-0 cursor-grab items-center justify-between gap-2 px-3.5 pt-1 active:cursor-grabbing"
                  >
                    {isRenaming ? (
                      <input
                        autoFocus
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => handleCommitRename(widget.id)}
                        onPointerDown={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === "Enter") handleCommitRename(widget.id);
                          if (e.key === "Escape") setRenamingWidgetId(null);
                        }}
                        className="border-primary bg-background text-foreground h-6 min-w-0 flex-1 rounded border px-1.5 text-xs font-semibold outline-none"
                      />
                    ) : (
                      <div
                        className="text-foreground min-w-0 flex-1 truncate text-xs font-semibold"
                        title={widget.title}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          handleOpenEditDialog(widget);
                        }}
                      >
                        {widget.title}
                      </div>
                    )}

                    {/* Card ... Menu (编辑 / 重命名 / 创建副本 / 发送到画布 / 删除) */}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          data-dashboard-widget-menu={widget.id}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => e.stopPropagation()}
                          className={cn(
                            "text-muted-foreground hover:bg-accent hover:text-foreground inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded transition-opacity",
                            isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                          )}
                        >
                          <MoreHorizontal className="size-3.5" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="end"
                        className="z-[130] w-44 text-xs"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <DropdownMenuItem onSelect={() => handleOpenEditDialog(widget)}>
                          <Edit3 className="mr-2 size-3.5" />
                          <span>编辑</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            setRenamingWidgetId(widget.id);
                            setRenameDraft(widget.title);
                          }}
                        >
                          <Pencil className="mr-2 size-3.5" />
                          <span>重命名</span>
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => handleDuplicateWidget(widget)}>
                          <Copy className="mr-2 size-3.5" />
                          <span>创建副本</span>
                        </DropdownMenuItem>
                        {project && (
                          <DropdownMenuItem onSelect={() => void handleSendToCanvasNode(widget)}>
                            <Pin className="mr-2 size-3.5" />
                            <span>添加到画布仪表节点</span>
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onSelect={() => handleDeleteWidget(widget.id)}
                        >
                          <Trash2 className="mr-2 size-3.5" />
                          <span>删除</span>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>

                  {/* Chart Content */}
                  <div className="min-h-0 flex-1 px-2.5 pb-2.5">
                    <StageTableDashboardChartRenderer
                      config={widget.config}
                      computed={computed}
                      onSelectRows={(uuids) => {
                        if (uuids.length > 0) onSelectRows(uuids, true);
                      }}
                      onChangeTextContent={
                        widget.config.chartType === "text"
                          ? (nextText) => {
                              commitDashboard({
                                widgets: widgets.map((w) =>
                                  w.id === widget.id ? { ...w, config: { ...w.config, textContent: nextText } } : w,
                                ),
                              });
                            }
                          : undefined
                      }
                    />
                  </div>

                  {/* Resize Handles: Right Edge, Bottom Edge, and Bottom-Right Corner */}
                  <div
                    onPointerDown={(e) => startDrag(e, widget, "resize-e")}
                    className="absolute top-3 right-0 bottom-3 w-1.5 cursor-ew-resize"
                  />
                  <div
                    onPointerDown={(e) => startDrag(e, widget, "resize-s")}
                    className="absolute right-3 bottom-0 left-3 h-1.5 cursor-ns-resize"
                  />
                  <div
                    onPointerDown={(e) => startDrag(e, widget, "resize-se")}
                    title="拖拽调整大小"
                    className={cn(
                      "absolute right-0 bottom-0 z-20 flex size-4 cursor-nwse-resize items-end justify-end p-0.5 transition-opacity",
                      isSelected ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                    )}
                  >
                    <span className="border-primary block size-2.5 rounded-br-[3px] border-r-2 border-b-2" />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Chart Create / Edit Dialog */}
      {dialogState?.open && (
        <StageTableDashboardChartDialog
          open={dialogState.open}
          mode={dialogState.mode}
          initialTitle={dialogState.initialTitle}
          initialConfig={dialogState.initialConfig}
          allRows={allRows}
          columns={customColumns}
          customColumnMap={customColumnMap}
          allColumnIds={allColumnIds}
          filterableColumnIds={filterableColumnIds}
          filterColumnGroups={filterColumnGroups}
          views={views}
          dataSource={dataSource}
          getColumnLabel={getColumnLabel}
          globalFilterGroup={globalFilterGroup}
          onCancel={() => setDialogState(null)}
          onConfirm={handleDialogConfirm}
          t={t}
        />
      )}
    </div>
  );

  return isFullscreen ? createPortal(dashboardBody, document.body) : dashboardBody;
};
