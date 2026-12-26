import {
  computeNiceScale,
  formatNumberCompact,
  isPointInWordCloudShape,
  projectScaleValue,
  type DashboardComputedResult,
  type DashboardWordCloudItem,
} from "@/core/service/dataManageService/stageTableService/dashboardEngine";
import { getDashboardPalette, type DashboardChartConfig, type DashboardWordCloudShape } from "@/types/dashboard";
import { cn } from "@/utils/cn";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import React, { useEffect, useMemo, useRef, useState } from "react";

interface ChartRenderProps {
  config: DashboardChartConfig;
  computed: DashboardComputedResult;
  onSelectRows?: (uuids: string[]) => void;
  onChangeTextContent?: (nextText: string) => void;
  isPreview?: boolean;
  className?: string;
}

interface TooltipState {
  x: number;
  y: number;
  title: string;
  items: { label: string; value: string; color?: string }[];
}

function buildSmoothPath(points: readonly { x: number; y: number }[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p2.x} ${p2.y}`;
  }
  return d;
}

function truncateLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

interface PlacedWord {
  item: DashboardWordCloudItem;
  x: number;
  y: number;
  fontSize: number;
  width: number;
  height: number;
}

function layoutWordCloud(
  items: readonly DashboardWordCloudItem[],
  width: number,
  height: number,
  shape: DashboardWordCloudShape,
): PlacedWord[] {
  if (items.length === 0 || width < 40 || height < 40) return [];
  const cx = width / 2;
  const cy = height / 2;
  const rx = Math.max(20, width * 0.46);
  const ry = Math.max(20, height * 0.44);
  const minFont = Math.max(11, Math.min(13, Math.min(width, height) * 0.045));
  const maxFont = Math.max(minFont + 8, Math.min(44, Math.min(width, height) * 0.17));

  const placed: PlacedWord[] = [];
  const boxes: { x1: number; y1: number; x2: number; y2: number }[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const fontSize = Math.round(minFont + item.weight * (maxFont - minFont));
    // Estimate word bounding box
    let charUnits = 0;
    for (const ch of item.word) {
      charUnits += ch.charCodeAt(0) > 127 ? 1.05 : 0.6;
    }
    const w = Math.max(fontSize, charUnits * fontSize) + 8;
    const h = fontSize * 1.25;

    let found = false;
    const maxSteps = 260;
    const angleOffset = (i * 2.39996) % (Math.PI * 2);
    for (let step = 0; step < maxSteps; step++) {
      const t = step * 0.22;
      const dist = step === 0 ? 0 : (step / maxSteps) * 0.95;
      const angle = angleOffset + t;
      const nx = dist * Math.cos(angle);
      const ny = dist * Math.sin(angle);
      if (step > 0 && !isPointInWordCloudShape(nx, ny, shape)) continue;
      const px = cx + nx * rx;
      const py = cy + ny * ry;
      const x1 = px - w / 2;
      const y1 = py - h / 2;
      const x2 = px + w / 2;
      const y2 = py + h / 2;
      if (x1 < 4 || y1 < 4 || x2 > width - 4 || y2 > height - 4) continue;

      let overlaps = false;
      for (const b of boxes) {
        if (x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        boxes.push({ x1, y1, x2, y2 });
        placed.push({ item, x: px, y: py, fontSize, width: w, height: h });
        found = true;
        break;
      }
    }
    if (!found && i < 3) {
      placed.push({
        item,
        x: cx,
        y: cy + (i - 1) * (h + 4),
        fontSize: Math.max(11, fontSize * 0.75),
        width: w,
        height: h,
      });
    }
  }
  return placed;
}

function LegendBlock({
  items,
  position,
}: {
  items: { key: string; label: string; color: string }[];
  position: DashboardChartConfig["display"]["legendPosition"];
}) {
  if (items.length === 0) return null;
  const isVertical = position === "left" || position === "right";
  return (
    <div
      className={cn(
        "text-muted-foreground flex shrink-0 flex-wrap gap-x-3 gap-y-1 text-[11px] leading-tight select-none",
        isVertical && "max-w-[118px] flex-col flex-nowrap justify-center overflow-y-auto px-1",
        position === "top" && "justify-center pb-1.5",
        position === "top-right" && "justify-end pb-1.5",
        position === "bottom" && "justify-center pt-1.5",
      )}
    >
      {items.map((item) => (
        <div key={item.key} className="flex min-w-0 items-center gap-1.5">
          <span className="size-2 shrink-0 rounded-[2px]" style={{ backgroundColor: item.color }} />
          <span className="truncate" title={item.label}>
            {item.label}
          </span>
        </div>
      ))}
    </div>
  );
}

export const StageTableDashboardChartRenderer: React.FC<ChartRenderProps> = ({
  config,
  computed,
  onSelectRows,
  onChangeTextContent,
  isPreview = false,
  className,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 360, height: 240 });
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const [tableSort, setTableSort] = useState<{ colIdx: number; dir: "asc" | "desc" } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: Math.floor(rect.width), height: Math.floor(rect.height) });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [config.chartType]);

  const palette = useMemo(() => getDashboardPalette(config.paletteId), [config.paletteId]);

  const isHorizontalBar = config.chartType === "horizontal_bar";
  const isStacked =
    (config.chartType === "bar" || isHorizontalBar) &&
    (config.barSubtype === "stacked" || config.barSubtype === "percent_stacked");
  const isPercentStacked = (config.chartType === "bar" || isHorizontalBar) && config.barSubtype === "percent_stacked";

  const wordCloudPlaced = useMemo(
    () =>
      config.chartType === "wordcloud"
        ? layoutWordCloud(computed.wordCloudItems, size.width, size.height, config.wordCloudShape)
        : [],
    [config.chartType, computed.wordCloudItems, size.width, size.height, config.wordCloudShape],
  );

  const piePrimarySeries = computed.series[0];
  const pieSlices = useMemo(() => {
    if (config.chartType !== "pie" || !piePrimarySeries) return [];
    const total = piePrimarySeries.values.reduce((acc, v) => acc + Math.max(0, v), 0);
    if (total <= 0) return [];
    let angle = -Math.PI / 2;
    return computed.categories
      .map((cat, idx) => {
        const val = Math.max(0, piePrimarySeries.values[idx] ?? 0);
        const pct = (val / total) * 100;
        const sweep = (val / total) * Math.PI * 2;
        const startAngle = angle;
        const endAngle = angle + sweep;
        angle = endAngle;
        const color = cat.optionColor ?? palette.colors[idx % palette.colors.length];
        return {
          key: cat.key,
          label: cat.label,
          value: val,
          pct,
          startAngle,
          endAngle,
          midAngle: (startAngle + endAngle) / 2,
          color,
          rowUuids: piePrimarySeries.rowUuidsByCategory[idx] ?? [],
        };
      })
      .filter((s) => s.value > 0);
  }, [config.chartType, computed.categories, piePrimarySeries, palette]);

  const cartesianScale = useMemo(
    () =>
      computeNiceScale(
        computed.minValue,
        computed.maxValue,
        config.display.yAxisMin,
        config.display.yAxisMax,
        config.display.yAxisStep,
        config.display.yAxisLogScale,
        isPercentStacked,
      ),
    [
      computed.minValue,
      computed.maxValue,
      config.display.yAxisMin,
      config.display.yAxisMax,
      config.display.yAxisStep,
      config.display.yAxisLogScale,
      isPercentStacked,
    ],
  );

  const showTooltip = (e: React.MouseEvent, title: string, items: TooltipState["items"]) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setTooltip({
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      title,
      items,
    });
  };

  // ── 1. TEXT WIDGET ──
  if (config.chartType === "text") {
    const fontSizeClass =
      config.textFontSize === "sm"
        ? "text-xs"
        : config.textFontSize === "lg"
          ? "text-lg font-medium"
          : config.textFontSize === "xl"
            ? "text-2xl font-semibold"
            : "text-sm";
    const alignClass =
      config.textAlign === "center" ? "text-center" : config.textAlign === "right" ? "text-right" : "text-left";

    if (isPreview && !config.textContent.trim()) {
      return (
        <div
          ref={containerRef}
          className={cn("text-muted-foreground flex h-full w-full items-center justify-center p-4 text-sm", className)}
        >
          添加后，请前往仪表盘页面添加文本
        </div>
      );
    }

    if (onChangeTextContent && !isPreview) {
      return (
        <div ref={containerRef} className={cn("flex h-full w-full flex-col p-1", className)}>
          <textarea
            value={config.textContent}
            onChange={(e) => onChangeTextContent(e.target.value)}
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            placeholder="点击此处输入文本说明..."
            className={cn(
              "text-foreground placeholder:text-muted-foreground/60 focus:border-primary/40 h-full w-full resize-none rounded border border-transparent bg-transparent p-2 outline-none",
              fontSizeClass,
              alignClass,
            )}
          />
        </div>
      );
    }

    return (
      <div
        ref={containerRef}
        className={cn(
          "text-foreground h-full w-full overflow-auto p-3 whitespace-pre-wrap",
          fontSizeClass,
          alignClass,
          className,
        )}
      >
        {config.textContent || "暂无文本内容"}
      </div>
    );
  }

  // ── 2. METRIC CARD (指标卡) ──
  if (config.chartType === "metric") {
    const res = computed.metricResult;
    const centered = config.display.centerAlign;
    const comp = res?.comparison;
    let compText = "";
    if (comp) {
      if (config.metricComparisonMode === "percent") {
        compText =
          comp.percentChange === null
            ? "较上期新增"
            : `${comp.percentChange >= 0 ? "+" : ""}${comp.percentChange.toFixed(1)}%`;
      } else if (config.metricComparisonMode === "diff") {
        compText = `${comp.diff >= 0 ? "+" : ""}${formatNumberCompact(comp.diff)}`;
      } else {
        compText = `上期: ${formatNumberCompact(comp.previousValue)}`;
      }
    }

    return (
      <div
        ref={containerRef}
        onClick={() => {
          if (onSelectRows && computed.filteredRows.length > 0) {
            onSelectRows(computed.filteredRows.map((r) => r.uuid));
          }
        }}
        className={cn(
          "flex h-full w-full flex-col justify-center gap-1.5 px-4 py-3 select-none",
          centered ? "items-center text-center" : "items-start text-left",
          onSelectRows && "cursor-pointer",
          className,
        )}
      >
        <div className="text-muted-foreground text-xs font-medium">
          {config.metricSubtitle.trim() || res?.metricLabel || "记录数"}
        </div>
        <div
          className="leading-none font-bold tracking-tight tabular-nums"
          style={{
            fontSize: `${Math.max(24, Math.min(54, Math.min(size.width * 0.16, size.height * 0.34)))}px`,
            color: palette.colors[0],
          }}
        >
          {res?.formattedValue ?? "0"}
        </div>
        {comp && (
          <div
            className={cn(
              "mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
              comp.trend === "up" && "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400",
              comp.trend === "down" && "bg-rose-500/12 text-rose-600 dark:text-rose-400",
              comp.trend === "flat" && "bg-muted text-muted-foreground",
            )}
          >
            {comp.trend === "up" && <ArrowUpRight className="size-3.5" />}
            {comp.trend === "down" && <ArrowDownRight className="size-3.5" />}
            {comp.trend === "flat" && <Minus className="size-3.5" />}
            <span>{comp.periodLabel}</span>
            <span className="tabular-nums">{compText}</span>
          </div>
        )}
      </div>
    );
  }

  // ── 3. SUMMARY TABLE (表格) ──
  if (config.chartType === "summary_table") {
    if (computed.categories.length === 0) {
      return (
        <div
          ref={containerRef}
          className={cn("text-muted-foreground flex h-full w-full items-center justify-center text-xs", className)}
        >
          暂无统计数据
        </div>
      );
    }

    const rowIndices = computed.categories.map((_, idx) => idx);
    if (tableSort) {
      rowIndices.sort((a, b) => {
        const dir = tableSort.dir === "asc" ? 1 : -1;
        if (tableSort.colIdx === -1) {
          return computed.categories[a].label.localeCompare(computed.categories[b].label, "zh-CN") * dir;
        }
        const s = computed.series[tableSort.colIdx];
        return ((s?.values[a] ?? 0) - (s?.values[b] ?? 0)) * dir;
      });
    }

    const seriesTotals = computed.series.map((s) => s.values.reduce((acc, v) => acc + v, 0));

    return (
      <div
        ref={containerRef}
        onWheel={(e) => e.stopPropagation()}
        className={cn("border-border/60 h-full w-full overflow-auto rounded border text-xs", className)}
      >
        <table className="w-full border-collapse">
          <thead className="bg-muted/60 sticky top-0 z-10 backdrop-blur-xs">
            <tr>
              <th
                onClick={() =>
                  setTableSort((prev) =>
                    prev?.colIdx === -1
                      ? { colIdx: -1, dir: prev.dir === "asc" ? "desc" : "asc" }
                      : { colIdx: -1, dir: "asc" },
                  )
                }
                className="border-border/60 text-muted-foreground hover:text-foreground cursor-pointer border-b px-2.5 py-2 text-left font-medium"
              >
                类别 {tableSort?.colIdx === -1 ? (tableSort.dir === "asc" ? "↑" : "↓") : ""}
              </th>
              {computed.series.map((s, sIdx) => (
                <th
                  key={s.key}
                  onClick={() =>
                    setTableSort((prev) =>
                      prev?.colIdx === sIdx
                        ? { colIdx: sIdx, dir: prev.dir === "asc" ? "desc" : "asc" }
                        : { colIdx: sIdx, dir: "desc" },
                    )
                  }
                  className="border-border/60 text-muted-foreground hover:text-foreground cursor-pointer border-b px-2.5 py-2 text-right font-medium"
                >
                  {s.label} {tableSort?.colIdx === sIdx ? (tableSort.dir === "asc" ? "↑" : "↓") : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rowIndices.map((cIdx) => {
              const cat = computed.categories[cIdx];
              const allRowIds = Array.from(new Set(computed.series.flatMap((s) => s.rowUuidsByCategory[cIdx] ?? [])));
              return (
                <tr
                  key={cat.key}
                  onClick={() => onSelectRows?.(allRowIds)}
                  className={cn(
                    "border-border/40 hover:bg-accent/50 border-b transition-colors",
                    onSelectRows && "cursor-pointer",
                  )}
                >
                  <td className="text-foreground max-w-[180px] truncate px-2.5 py-1.5 font-medium" title={cat.label}>
                    {cat.label}
                  </td>
                  {computed.series.map((s) => (
                    <td key={s.key} className="text-foreground/90 px-2.5 py-1.5 text-right tabular-nums">
                      {formatNumberCompact(s.values[cIdx] ?? 0)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
          <tfoot className="bg-muted/40 sticky bottom-0 font-semibold">
            <tr>
              <td className="border-border/60 border-t px-2.5 py-1.5">合计</td>
              {seriesTotals.map((tot, idx) => (
                <td key={idx} className="border-border/60 border-t px-2.5 py-1.5 text-right tabular-nums">
                  {formatNumberCompact(tot)}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    );
  }

  // ── 4. WORD CLOUD (词云) ──
  if (config.chartType === "wordcloud") {
    const placed = wordCloudPlaced;

    return (
      <div
        ref={containerRef}
        onMouseLeave={() => setTooltip(null)}
        className={cn("relative h-full w-full overflow-hidden select-none", className)}
      >
        {placed.length === 0 ? (
          <div className="text-muted-foreground flex h-full w-full items-center justify-center text-xs">
            暂无可提取的关键词
          </div>
        ) : (
          <svg width={size.width} height={size.height} className="block">
            {placed.map((p) => (
              <text
                key={p.item.word}
                x={p.x}
                y={p.y}
                textAnchor="middle"
                dominantBaseline="central"
                fill={p.item.color}
                fontSize={p.fontSize}
                fontWeight={p.item.weight > 0.55 ? 700 : 500}
                className="cursor-pointer transition-opacity hover:opacity-80"
                onMouseMove={(e) =>
                  showTooltip(e, p.item.word, [{ label: "出现次数", value: String(p.item.count), color: p.item.color }])
                }
                onClick={() => onSelectRows?.(p.item.rowUuids)}
              >
                {p.item.word}
              </text>
            ))}
          </svg>
        )}
        {tooltip && <ChartTooltip tooltip={tooltip} containerSize={size} />}
      </div>
    );
  }

  // ── 5. PIE / DONUT (饼图 / 环形图) ──
  if (config.chartType === "pie") {
    const primarySeries = piePrimarySeries;
    const slices = pieSlices;

    const legendItems = slices.map((s) => ({ key: s.key, label: s.label, color: s.color }));
    const legendPos = config.display.legendPosition;
    const isHorizontalLayout = config.display.showLegend && (legendPos === "left" || legendPos === "right");
    const chartW = isHorizontalLayout ? Math.max(100, size.width - 122) : size.width;
    const chartH = config.display.showLegend && !isHorizontalLayout ? Math.max(100, size.height - 28) : size.height;

    const cx = chartW / 2;
    const cy = chartH / 2;
    const outerR = Math.max(
      24,
      Math.min(chartW, chartH) *
        (config.display.showDataLabels && config.display.dataLabelPosition === "outside" ? 0.33 : 0.42),
    );
    const innerR = config.pieSubtype === "donut" ? outerR * 0.56 : 0;

    const arcPath = (start: number, end: number, rOut: number, rIn: number): string => {
      if (end - start >= Math.PI * 1.9999) {
        const half = start + Math.PI;
        return `${arcPath(start, half, rOut, rIn)} ${arcPath(half, end - 0.0001, rOut, rIn)}`;
      }
      const x1 = cx + rOut * Math.cos(start);
      const y1 = cy + rOut * Math.sin(start);
      const x2 = cx + rOut * Math.cos(end);
      const y2 = cy + rOut * Math.sin(end);
      const large = end - start > Math.PI ? 1 : 0;
      if (rIn <= 0) {
        return `M ${cx} ${cy} L ${x1} ${y1} A ${rOut} ${rOut} 0 ${large} 1 ${x2} ${y2} Z`;
      }
      const ix1 = cx + rIn * Math.cos(end);
      const iy1 = cy + rIn * Math.sin(end);
      const ix2 = cx + rIn * Math.cos(start);
      const iy2 = cy + rIn * Math.sin(start);
      return `M ${x1} ${y1} A ${rOut} ${rOut} 0 ${large} 1 ${x2} ${y2} L ${ix1} ${iy1} A ${rIn} ${rIn} 0 ${large} 0 ${ix2} ${iy2} Z`;
    };

    const pieSvg =
      slices.length === 0 ? (
        <div className="text-muted-foreground flex flex-1 items-center justify-center text-xs">暂无统计数据</div>
      ) : (
        <div className="relative flex-1 overflow-hidden">
          <svg width={chartW} height={chartH} className="block">
            {slices.map((s) => {
              const labelText = config.display.showPercentage
                ? `${truncateLabel(s.label, 8)} ${s.pct.toFixed(1)}%`
                : `${truncateLabel(s.label, 8)} ${formatNumberCompact(s.value)}`;
              const isRight = Math.cos(s.midAngle) >= 0;
              const lx1 = cx + outerR * Math.cos(s.midAngle);
              const ly1 = cy + outerR * Math.sin(s.midAngle);
              const lx2 = cx + (outerR + 12) * Math.cos(s.midAngle);
              const ly2 = cy + (outerR + 12) * Math.sin(s.midAngle);
              const lx3 = lx2 + (isRight ? 12 : -12);
              const inR = innerR > 0 ? (innerR + outerR) / 2 : outerR * 0.62;
              const inX = cx + inR * Math.cos(s.midAngle);
              const inY = cy + inR * Math.sin(s.midAngle);

              return (
                <g key={s.key}>
                  <path
                    d={arcPath(s.startAngle, s.endAngle, outerR, innerR)}
                    fill={s.color}
                    stroke="var(--background)"
                    strokeWidth={1.5}
                    className="cursor-pointer transition-opacity hover:opacity-85"
                    onMouseMove={(e) =>
                      showTooltip(e, s.label, [
                        {
                          label: primarySeries?.label ?? "数值",
                          value: `${formatNumberCompact(s.value)} (${s.pct.toFixed(1)}%)`,
                          color: s.color,
                        },
                      ])
                    }
                    onClick={() => onSelectRows?.(s.rowUuids)}
                  />
                  {config.display.showDataLabels &&
                    s.pct >= 4 &&
                    (config.display.dataLabelPosition === "inside" ? (
                      <text
                        x={inX}
                        y={inY}
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="#FFFFFF"
                        fontSize={10}
                        fontWeight={600}
                        className="pointer-events-none"
                      >
                        {s.pct.toFixed(0)}%
                      </text>
                    ) : (
                      <g className="pointer-events-none">
                        <polyline
                          points={`${lx1},${ly1} ${lx2},${ly2} ${lx3},${ly2}`}
                          fill="none"
                          stroke={s.color}
                          strokeWidth={1}
                          opacity={0.75}
                        />
                        <text
                          x={lx3 + (isRight ? 3 : -3)}
                          y={ly2}
                          textAnchor={isRight ? "start" : "end"}
                          dominantBaseline="central"
                          className="fill-muted-foreground text-[10px]"
                        >
                          {labelText}
                        </text>
                      </g>
                    ))}
                </g>
              );
            })}
            {config.pieSubtype === "donut" && (
              <g className="pointer-events-none">
                <text x={cx} y={cy - 7} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                  总计
                </text>
                <text x={cx} y={cy + 10} textAnchor="middle" className="fill-foreground text-sm font-bold tabular-nums">
                  {formatNumberCompact(computed.grandTotal)}
                </text>
              </g>
            )}
          </svg>
        </div>
      );

    return (
      <div
        ref={containerRef}
        onMouseLeave={() => setTooltip(null)}
        className={cn(
          "relative flex h-full w-full overflow-hidden select-none",
          isHorizontalLayout ? "flex-row" : "flex-col",
          className,
        )}
      >
        {config.display.showLegend && (legendPos === "top" || legendPos === "top-right" || legendPos === "left") && (
          <LegendBlock items={legendItems} position={legendPos} />
        )}
        {pieSvg}
        {config.display.showLegend && (legendPos === "bottom" || legendPos === "right") && (
          <LegendBlock items={legendItems} position={legendPos} />
        )}
        {tooltip && <ChartTooltip tooltip={tooltip} containerSize={size} />}
      </div>
    );
  }

  // ── 6. CARTESIAN CHARTS: bar, line, horizontal_bar, combo ──
  const legendItems = computed.series.map((s) => ({ key: s.key, label: s.label, color: s.color }));
  const legendPos = config.display.legendPosition;
  const isHorizontalLegendLayout = config.display.showLegend && (legendPos === "left" || legendPos === "right");
  const svgW = isHorizontalLegendLayout ? Math.max(120, size.width - 122) : size.width;
  const svgH = config.display.showLegend && !isHorizontalLegendLayout ? Math.max(100, size.height - 26) : size.height;

  const scale = cartesianScale;

  const margin = isHorizontalBar
    ? {
        top: 14,
        right: config.display.showDataLabels ? 42 : 18,
        bottom: config.display.showYAxis || config.display.xAxisTitle ? 36 : 24,
        left: config.display.showXAxis ? 76 : 16,
      }
    : {
        top: 22,
        right: 16,
        bottom: config.display.showXAxis ? (config.display.xAxisTitle ? 44 : 30) : 14,
        left: config.display.yAxisTitle ? 56 : 40,
      };

  const plotW = Math.max(40, svgW - margin.left - margin.right);
  const plotH = Math.max(40, svgH - margin.top - margin.bottom);
  const catCount = computed.categories.length;

  const chartBody =
    catCount === 0 || computed.series.length === 0 ? (
      <div className="text-muted-foreground flex flex-1 items-center justify-center text-xs">暂无统计数据</div>
    ) : (
      <div className="relative flex-1 overflow-hidden">
        <svg width={svgW} height={svgH} className="block">
          {/* Gridlines & Value Axis Ticks */}
          {scale.ticks.map((tick) => {
            const ratio = projectScaleValue(tick, scale.min, scale.max, config.display.yAxisLogScale);
            const tickText = isPercentStacked ? `${Math.round(tick)}%` : formatNumberCompact(tick);
            if (isHorizontalBar) {
              const x = margin.left + ratio * plotW;
              return (
                <g key={tick}>
                  {config.display.showGridLines && (
                    <line
                      x1={x}
                      y1={margin.top}
                      x2={x}
                      y2={margin.top + plotH}
                      stroke="currentColor"
                      strokeDasharray="3 3"
                      className="text-border/70"
                    />
                  )}
                  <text
                    x={x}
                    y={margin.top + plotH + 14}
                    textAnchor="middle"
                    className="fill-muted-foreground text-[10px] tabular-nums"
                  >
                    {tickText}
                  </text>
                </g>
              );
            }
            const y = margin.top + plotH - ratio * plotH;
            return (
              <g key={tick}>
                {config.display.showGridLines && (
                  <line
                    x1={margin.left}
                    y1={y}
                    x2={margin.left + plotW}
                    y2={y}
                    stroke="currentColor"
                    strokeDasharray="3 3"
                    className="text-border/70"
                  />
                )}
                <text
                  x={margin.left - 8}
                  y={y}
                  textAnchor="end"
                  dominantBaseline="central"
                  className="fill-muted-foreground text-[10px] tabular-nums"
                >
                  {tickText}
                </text>
              </g>
            );
          })}

          {/* Axes lines & titles */}
          {isHorizontalBar ? (
            <>
              {config.display.showXAxis && (
                <line
                  x1={margin.left}
                  y1={margin.top}
                  x2={margin.left}
                  y2={margin.top + plotH}
                  stroke="currentColor"
                  className="text-border"
                />
              )}
              {config.display.showYAxis && (
                <line
                  x1={margin.left}
                  y1={margin.top + plotH}
                  x2={margin.left + plotW}
                  y2={margin.top + plotH}
                  stroke="currentColor"
                  className="text-border"
                />
              )}
              {config.display.yAxisTitle && (
                <text
                  x={margin.left + plotW / 2}
                  y={svgH - 4}
                  textAnchor="middle"
                  className="fill-muted-foreground text-[10px]"
                >
                  {config.display.yAxisTitle}
                </text>
              )}
            </>
          ) : (
            <>
              {config.display.showXAxis && (
                <line
                  x1={margin.left}
                  y1={margin.top + plotH}
                  x2={margin.left + plotW}
                  y2={margin.top + plotH}
                  stroke="currentColor"
                  className="text-border"
                />
              )}
              {config.display.showYAxis && (
                <line
                  x1={margin.left}
                  y1={margin.top}
                  x2={margin.left}
                  y2={margin.top + plotH}
                  stroke="currentColor"
                  className="text-border"
                />
              )}
              {config.display.xAxisTitle && (
                <text
                  x={margin.left + plotW / 2}
                  y={svgH - 4}
                  textAnchor="middle"
                  className="fill-muted-foreground text-[10px]"
                >
                  {config.display.xAxisTitle}
                </text>
              )}
              {config.display.yAxisTitle && (
                <text
                  x={12}
                  y={margin.top + plotH / 2}
                  textAnchor="middle"
                  transform={`rotate(-90 12 ${margin.top + plotH / 2})`}
                  className="fill-muted-foreground text-[10px]"
                >
                  {config.display.yAxisTitle}
                </text>
              )}
            </>
          )}

          {/* Horizontal Bar Rendering */}
          {isHorizontalBar &&
            (() => {
              const slotH = plotH / catCount;
              const groupH = Math.min(slotH * 0.72, isStacked ? 36 : 48);
              const barH = isStacked
                ? groupH
                : Math.max(4, (groupH - (computed.series.length - 1) * 2) / computed.series.length);

              return computed.categories.map((cat, cIdx) => {
                const slotCenterY = margin.top + slotH * (cIdx + 0.5);
                let stackAcc = 0;

                return (
                  <g key={cat.key}>
                    {config.display.showXAxis && (
                      <text
                        x={margin.left - 8}
                        y={slotCenterY}
                        textAnchor="end"
                        dominantBaseline="central"
                        className="fill-muted-foreground text-[10px]"
                      >
                        {truncateLabel(cat.label, 9)}
                      </text>
                    )}
                    {computed.series.map((s, sIdx) => {
                      const rawVal = s.values[cIdx] ?? 0;
                      const plotVal = isPercentStacked ? (s.percentValues[cIdx] ?? 0) : rawVal;
                      const prevAcc = stackAcc;
                      if (isStacked) stackAcc += Math.max(0, plotVal);

                      const rStart = isStacked
                        ? projectScaleValue(prevAcc, scale.min, scale.max, config.display.yAxisLogScale)
                        : projectScaleValue(Math.max(scale.min, 0), scale.min, scale.max, config.display.yAxisLogScale);
                      const rEnd = projectScaleValue(
                        isStacked ? stackAcc : plotVal,
                        scale.min,
                        scale.max,
                        config.display.yAxisLogScale,
                      );
                      const x = margin.left + Math.min(rStart, rEnd) * plotW;
                      const w = Math.max(1, Math.abs(rEnd - rStart) * plotW);
                      const y = isStacked ? slotCenterY - barH / 2 : slotCenterY - groupH / 2 + sIdx * (barH + 2);
                      const labelStr = isPercentStacked ? `${Math.round(plotVal)}%` : formatNumberCompact(rawVal);

                      let labelX = x + w + 5;
                      let labelAnchor: "start" | "middle" | "end" = "start";
                      let labelFill = s.color;
                      if (config.display.dataLabelPosition === "center") {
                        labelX = x + w / 2;
                        labelAnchor = "middle";
                        labelFill = "#FFFFFF";
                      } else if (config.display.dataLabelPosition === "inside") {
                        labelX = x + w - 5;
                        labelAnchor = "end";
                        labelFill = "#FFFFFF";
                      } else if (config.display.dataLabelPosition === "inside_base") {
                        labelX = x + 5;
                        labelAnchor = "start";
                        labelFill = "#FFFFFF";
                      }

                      return (
                        <g key={s.key}>
                          <rect
                            x={x}
                            y={y}
                            width={w}
                            height={barH}
                            rx={isStacked ? 1 : 3}
                            fill={s.color}
                            className="cursor-pointer transition-opacity hover:opacity-85"
                            onMouseMove={(e) =>
                              showTooltip(
                                e,
                                cat.label,
                                computed.series.map((ser) => ({
                                  label: ser.label,
                                  value: isPercentStacked
                                    ? `${formatNumberCompact(ser.values[cIdx] ?? 0)} (${(ser.percentValues[cIdx] ?? 0).toFixed(1)}%)`
                                    : formatNumberCompact(ser.values[cIdx] ?? 0),
                                  color: ser.color,
                                })),
                              )
                            }
                            onClick={() => onSelectRows?.(s.rowUuidsByCategory[cIdx] ?? [])}
                          />
                          {config.display.showDataLabels &&
                            (config.display.dataLabelPosition === "outside" || w > 24) && (
                              <text
                                x={labelX}
                                y={y + barH / 2}
                                textAnchor={labelAnchor}
                                dominantBaseline="central"
                                fill={labelFill}
                                fontSize={10}
                                className="pointer-events-none tabular-nums"
                              >
                                {labelStr}
                              </text>
                            )}
                        </g>
                      );
                    })}
                  </g>
                );
              });
            })()}

          {/* Vertical Bar & Combo Bar Series */}
          {!isHorizontalBar &&
            (() => {
              const slotW = plotW / catCount;
              const barSeries = computed.series.filter((s) => s.seriesType === "bar");
              const lineSeries = computed.series.filter((s) => s.seriesType === "line");
              const groupW = Math.min(slotW * 0.68, isStacked ? 64 : 80);
              const barW =
                barSeries.length === 0
                  ? 0
                  : isStacked
                    ? groupW
                    : Math.max(4, (groupW - (barSeries.length - 1) * 3) / barSeries.length);
              const labelStep = Math.max(1, Math.ceil((catCount * 54) / Math.max(80, plotW)));

              return (
                <>
                  {/* Category X labels */}
                  {config.display.showXAxis &&
                    computed.categories.map((cat, cIdx) => {
                      if (cIdx % labelStep !== 0 && cIdx !== catCount - 1) return null;
                      const cx = margin.left + slotW * (cIdx + 0.5);
                      return (
                        <text
                          key={cat.key}
                          x={cx}
                          y={margin.top + plotH + 15}
                          textAnchor="middle"
                          className="fill-muted-foreground text-[10px]"
                        >
                          {truncateLabel(cat.label, Math.max(4, Math.floor((slotW * labelStep) / 9)))}
                        </text>
                      );
                    })}

                  {/* Bars */}
                  {barSeries.length > 0 &&
                    computed.categories.map((cat, cIdx) => {
                      const slotCenterX = margin.left + slotW * (cIdx + 0.5);
                      let stackAcc = 0;

                      return (
                        <g key={cat.key}>
                          {barSeries.map((s, sIdx) => {
                            const rawVal = s.values[cIdx] ?? 0;
                            const plotVal = isPercentStacked ? (s.percentValues[cIdx] ?? 0) : rawVal;
                            const prevAcc = stackAcc;
                            if (isStacked) stackAcc += Math.max(0, plotVal);

                            const rStart = isStacked
                              ? projectScaleValue(prevAcc, scale.min, scale.max, config.display.yAxisLogScale)
                              : projectScaleValue(
                                  Math.max(scale.min, 0),
                                  scale.min,
                                  scale.max,
                                  config.display.yAxisLogScale,
                                );
                            const rEnd = projectScaleValue(
                              isStacked ? stackAcc : plotVal,
                              scale.min,
                              scale.max,
                              config.display.yAxisLogScale,
                            );
                            const yTop = margin.top + plotH - Math.max(rStart, rEnd) * plotH;
                            const yBottom = margin.top + plotH - Math.min(rStart, rEnd) * plotH;
                            const h = Math.max(1, yBottom - yTop);
                            const x = isStacked ? slotCenterX - barW / 2 : slotCenterX - groupW / 2 + sIdx * (barW + 3);

                            const labelStr = isPercentStacked ? `${Math.round(plotVal)}%` : formatNumberCompact(rawVal);
                            let labelY = yTop - 6;
                            let labelFill = s.color;
                            if (config.display.dataLabelPosition === "center") {
                              labelY = yTop + h / 2;
                              labelFill = "#FFFFFF";
                            } else if (config.display.dataLabelPosition === "inside") {
                              labelY = yTop + 12;
                              labelFill = "#FFFFFF";
                            } else if (config.display.dataLabelPosition === "inside_base") {
                              labelY = yBottom - 8;
                              labelFill = "#FFFFFF";
                            }

                            return (
                              <g key={s.key}>
                                <rect
                                  x={x}
                                  y={yTop}
                                  width={barW}
                                  height={h}
                                  rx={isStacked ? 1 : 4}
                                  fill={s.color}
                                  className="cursor-pointer transition-opacity hover:opacity-85"
                                  onMouseMove={(e) =>
                                    showTooltip(
                                      e,
                                      cat.label,
                                      computed.series.map((ser) => ({
                                        label: ser.label,
                                        value: isPercentStacked
                                          ? `${formatNumberCompact(ser.values[cIdx] ?? 0)} (${(ser.percentValues[cIdx] ?? 0).toFixed(1)}%)`
                                          : formatNumberCompact(ser.values[cIdx] ?? 0),
                                        color: ser.color,
                                      })),
                                    )
                                  }
                                  onClick={() => onSelectRows?.(s.rowUuidsByCategory[cIdx] ?? [])}
                                />
                                {config.display.showDataLabels &&
                                  (config.display.dataLabelPosition === "outside" || h > 16) && (
                                    <text
                                      x={x + barW / 2}
                                      y={labelY}
                                      textAnchor="middle"
                                      dominantBaseline="central"
                                      fill={labelFill}
                                      fontSize={10}
                                      className="pointer-events-none tabular-nums"
                                    >
                                      {labelStr}
                                    </text>
                                  )}
                              </g>
                            );
                          })}
                        </g>
                      );
                    })}

                  {/* Lines (for Line Chart and Combo Chart) */}
                  {lineSeries.map((s) => {
                    const pts = computed.categories.map((_, cIdx) => {
                      const val = s.values[cIdx] ?? 0;
                      const ratio = projectScaleValue(val, scale.min, scale.max, config.display.yAxisLogScale);
                      return {
                        x: margin.left + slotW * (cIdx + 0.5),
                        y: margin.top + plotH - ratio * plotH,
                        val,
                        cIdx,
                      };
                    });
                    const smooth = config.chartType === "line" && config.lineSubtype === "smooth";
                    const linePath = smooth
                      ? buildSmoothPath(pts)
                      : pts.map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
                    const areaPath =
                      config.chartType === "line" && pts.length >= 2
                        ? `${linePath} L ${pts[pts.length - 1].x} ${margin.top + plotH} L ${pts[0].x} ${margin.top + plotH} Z`
                        : "";

                    return (
                      <g key={s.key}>
                        {areaPath && (
                          <path d={areaPath} fill={s.color} opacity={0.08} className="pointer-events-none" />
                        )}
                        <path
                          d={linePath}
                          fill="none"
                          stroke={s.color}
                          strokeWidth={2.2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        {pts.map((p) => (
                          <g key={p.cIdx}>
                            <circle
                              cx={p.x}
                              cy={p.y}
                              r={4}
                              fill={s.color}
                              stroke="var(--background)"
                              strokeWidth={1.8}
                              className="cursor-pointer transition-transform hover:scale-125"
                              onMouseMove={(e) =>
                                showTooltip(
                                  e,
                                  computed.categories[p.cIdx]?.label ?? "",
                                  computed.series.map((ser) => ({
                                    label: ser.label,
                                    value: formatNumberCompact(ser.values[p.cIdx] ?? 0),
                                    color: ser.color,
                                  })),
                                )
                              }
                              onClick={() => onSelectRows?.(s.rowUuidsByCategory[p.cIdx] ?? [])}
                            />
                            {config.display.showDataLabels && (
                              <text
                                x={p.x}
                                y={p.y - 10}
                                textAnchor="middle"
                                fill={s.color}
                                fontSize={10}
                                className="pointer-events-none tabular-nums"
                              >
                                {formatNumberCompact(p.val)}
                              </text>
                            )}
                          </g>
                        ))}
                      </g>
                    );
                  })}
                </>
              );
            })()}
        </svg>
      </div>
    );

  return (
    <div
      ref={containerRef}
      onMouseLeave={() => setTooltip(null)}
      className={cn(
        "relative flex h-full w-full overflow-hidden select-none",
        isHorizontalLegendLayout ? "flex-row" : "flex-col",
        className,
      )}
    >
      {config.display.showLegend && (legendPos === "top" || legendPos === "top-right" || legendPos === "left") && (
        <LegendBlock items={legendItems} position={legendPos} />
      )}
      {chartBody}
      {config.display.showLegend && (legendPos === "bottom" || legendPos === "right") && (
        <LegendBlock items={legendItems} position={legendPos} />
      )}
      {tooltip && <ChartTooltip tooltip={tooltip} containerSize={size} />}
    </div>
  );
};

function ChartTooltip({
  tooltip,
  containerSize,
}: {
  tooltip: TooltipState;
  containerSize: { width: number; height: number };
}) {
  const left = Math.min(Math.max(8, tooltip.x + 12), Math.max(8, containerSize.width - 170));
  const top = Math.min(Math.max(8, tooltip.y - 12), Math.max(8, containerSize.height - 80));
  return (
    <div
      style={{ left, top }}
      className="bg-popover text-popover-foreground border-border/80 pointer-events-none absolute z-30 max-w-[220px] min-w-[120px] rounded-md border px-2.5 py-1.5 text-[11px] shadow-md"
    >
      <div className="mb-1 truncate font-medium">{tooltip.title}</div>
      <div className="space-y-0.5">
        {tooltip.items.map((item, idx) => (
          <div key={idx} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-1.5">
              {item.color && <span className="size-2 shrink-0 rounded-[2px]" style={{ backgroundColor: item.color }} />}
              <span className="text-muted-foreground truncate">{item.label}</span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums">{item.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
