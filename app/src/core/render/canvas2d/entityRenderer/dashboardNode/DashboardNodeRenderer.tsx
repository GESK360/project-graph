import { Project, service } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import {
  computeDashboardChartData,
  computeNiceScale,
  formatNumberCompact,
  isPointInWordCloudShape,
  projectScaleValue,
  type DashboardComputedResult,
} from "@/core/service/dataManageService/stageTableService/dashboardEngine";
import { DashboardNode } from "@/core/stage/stageObject/entity/DashboardNode";
import { getDashboardPalette, VIRTUAL_NODE_KIND_COLUMN_ID, type DashboardLegendPosition } from "@/types/dashboard";
import { ALL_SYSTEM_COLUMN_IDS, type TableColumnSchema } from "@/types/table";
import { superellipseRect } from "@/utils/superellipse";
import { Color } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";

interface CachedDashboardComputation {
  key: string;
  result: DashboardComputedResult;
}

const SYSTEM_COL_FALLBACK_LABELS: Record<string, string> = {
  name: "名称",
  images: "图片",
  createdAt: "创建时间",
  updatedAt: "修改时间",
  parents: "父节点",
  children: "子节点",
  roots: "根节点",
  isRoot: "是否根节点",
  outer: "所属分组框",
  inner: "包含节点",
  [VIRTUAL_NODE_KIND_COLUMN_ID]: "节点类型",
};

const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", sans-serif';

function truncateCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 8) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? `${text.slice(0, lo)}…` : "…";
}

function isDarkColor(color: Color): boolean {
  const lum = 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;
  return lum < 128;
}

@service("dashboardNodeRenderer")
export class DashboardNodeRenderer {
  private readonly cache = new WeakMap<DashboardNode, CachedDashboardComputation>();

  constructor(private readonly project: Project) {}

  private getComputed(node: DashboardNode): DashboardComputedResult {
    const tableSvc = this.project.stageTable;
    const tableRev = tableSvc?.getDataRevision?.() ?? 0;
    const stageRev = this.project.stageRevision ?? 0;
    const cacheKey = `${stageRev}:${tableRev}:${node.configVersion}`;
    const cached = this.cache.get(node);
    if (cached && cached.key === cacheKey) {
      return cached.result;
    }

    const allRows = tableSvc ? tableSvc.getRows() : [];
    const columns: readonly TableColumnSchema[] = this.project.table?.columns ?? [];
    const customColumnMap = new Map(columns.map((c) => [c.id, c]));
    const views = this.project.table?.views ?? [];
    const sysNames = this.project.table?.systemColumnNames ?? {};

    const getColumnLabel = (colId: string): string => {
      if (colId === VIRTUAL_NODE_KIND_COLUMN_ID) return "节点类型";
      if ((ALL_SYSTEM_COLUMN_IDS as readonly string[]).includes(colId)) {
        const custom = sysNames[colId as keyof typeof sysNames];
        return custom || SYSTEM_COL_FALLBACK_LABELS[colId] || colId;
      }
      return customColumnMap.get(colId)?.name ?? colId;
    };

    const result = computeDashboardChartData({
      config: node.config,
      allRows,
      columns,
      customColumnMap,
      views,
      getColumnLabel,
    });
    this.cache.set(node, { key: cacheKey, result });
    return result;
  }

  public render(entity: DashboardNode): void {
    const scale = this.project.camera.currentScale;
    const worldW = entity.rectangle.size.x;
    const worldH = entity.rectangle.size.y;
    const viewLoc = this.project.renderer.transformWorld2View(entity.rectangle.location);

    if (Settings.protectingPrivacy) {
      this.project.collisionBoxRenderer.render(
        entity.collisionBox,
        this.project.stageStyleManager.currentStyle.StageObjectBorder,
      );
      if (entity.isSelected && !this.project.sectionMethods?.isEntityCoveredByBigTitleSection?.(entity)) {
        this.renderSelectedState(entity);
      }
      return;
    }

    const ctx = this.project.canvas.ctx;
    const style = this.project.stageStyleManager.currentStyle;
    const dark = isDarkColor(style.Background);
    const cardBg =
      entity.color.a > 0 ? entity.color.toString() : dark ? "rgba(28, 31, 38, 0.94)" : "rgba(255, 255, 255, 0.96)";
    const borderColor = entity.isSelected
      ? style.CollideBoxSelected.toString()
      : dark
        ? "rgba(255, 255, 255, 0.14)"
        : "rgba(15, 23, 42, 0.14)";
    const textPrimary = dark ? "#F1F5F9" : "#0F172A";
    const textMuted = dark ? "#94A3B8" : "#64748B";
    const axisStroke = dark ? "rgba(148, 163, 184, 0.45)" : "rgba(100, 116, 139, 0.42)";
    const gridStroke = dark ? "rgba(148, 163, 184, 0.2)" : "rgba(100, 116, 139, 0.18)";
    const radius = 12;

    // 统一在世界坐标系下按固定字号与固定间距绘制，由 ctx.scale(scale, scale) 随画布等比缩放，
    // 保证任意缩放倍率与任意节点宽高下文字大小固定、排版永不错位重叠。
    ctx.save();
    ctx.translate(viewLoc.x, viewLoc.y);
    ctx.scale(scale, scale);

    // Card frame
    ctx.beginPath();
    superellipseRect(ctx, 0, 0, worldW, worldH, radius);
    ctx.fillStyle = cardBg;
    ctx.fill();
    ctx.lineWidth = entity.isSelected ? 2.2 : 1.2;
    ctx.strokeStyle = borderColor;
    ctx.stroke();

    // Skip inner detail when zoomed extremely far out
    if (worldW * scale < 40 || worldH * scale < 28) {
      ctx.restore();
      if (entity.isSelected && !this.project.sectionMethods?.isEntityCoveredByBigTitleSection?.(entity)) {
        this.renderSelectedState(entity);
      }
      return;
    }

    ctx.save();
    ctx.beginPath();
    superellipseRect(ctx, 0, 0, worldW, worldH, radius);
    ctx.clip();

    const headerH = 40;
    const padX = 14;

    // Header divider
    ctx.beginPath();
    ctx.moveTo(0, headerH);
    ctx.lineTo(worldW, headerH);
    ctx.strokeStyle = gridStroke;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Header title (fixed 15px world font)
    ctx.font = `600 15px ${FONT_FAMILY}`;
    ctx.fillStyle = textPrimary;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const titleMaxW = Math.max(20, worldW - padX * 2 - 34);
    ctx.fillText(truncateCanvasText(ctx, entity.title || "仪表节点", titleMaxW), padX, headerH / 2);

    // Top-right config gear button (fixed 26x26 world rect matching getEditButtonRect)
    const btnX = worldW - 34;
    const btnY = 7;
    const btnSize = 26;
    ctx.fillStyle = dark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.06)";
    ctx.beginPath();
    superellipseRect(ctx, btnX, btnY, btnSize, btnSize, 6);
    ctx.fill();
    ctx.fillStyle = textMuted;
    ctx.font = `14px ${FONT_FAMILY}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("⚙", btnX + btnSize / 2, btnY + btnSize / 2);

    // Chart body rect in world units
    const bodyX = padX;
    const bodyY = headerH + 10;
    const bodyW = Math.max(20, worldW - padX * 2);
    const bodyH = Math.max(20, worldH - headerH - 20);

    const computed = this.getComputed(entity);
    this.renderChartContent(ctx, entity, computed, {
      x: bodyX,
      y: bodyY,
      w: bodyW,
      h: bodyH,
      textPrimary,
      textMuted,
      axisStroke,
      gridStroke,
      cardBg,
    });

    ctx.restore();
    ctx.restore();

    if (entity.isSelected && !this.project.sectionMethods?.isEntityCoveredByBigTitleSection?.(entity)) {
      this.renderSelectedState(entity);
    }
  }

  private layoutLegendBox(
    showLegend: boolean,
    position: DashboardLegendPosition,
    x: number,
    y: number,
    w: number,
    h: number,
  ): {
    chartBox: { x: number; y: number; w: number; h: number };
    legendBox: { x: number; y: number; w: number; h: number } | null;
  } {
    if (!showLegend) {
      return { chartBox: { x, y, w, h }, legendBox: null };
    }
    const horizH = 22;
    const sideW = Math.min(w * 0.3, 96);
    switch (position) {
      case "bottom":
        return {
          chartBox: { x, y, w, h: Math.max(20, h - horizH) },
          legendBox: { x, y: y + h - horizH, w, h: horizH },
        };
      case "left":
        return {
          chartBox: { x: x + sideW, y, w: Math.max(40, w - sideW), h },
          legendBox: { x, y, w: sideW - 6, h },
        };
      case "right":
        return {
          chartBox: { x, y, w: Math.max(40, w - sideW), h },
          legendBox: { x: x + w - sideW + 6, y, w: sideW - 6, h },
        };
      case "top-right":
      case "top":
      default:
        return {
          chartBox: { x, y: y + horizH, w, h: Math.max(20, h - horizH) },
          legendBox: { x, y, w, h: horizH },
        };
    }
  }

  private drawLegend(
    ctx: CanvasRenderingContext2D,
    items: { label: string; color: string }[],
    position: DashboardLegendPosition,
    box: { x: number; y: number; w: number; h: number },
    textColor: string,
  ): void {
    if (items.length === 0) return;
    ctx.font = `11px ${FONT_FAMILY}`;
    ctx.textBaseline = "middle";
    const dotSize = 8;
    const gap = 5;

    if (position === "left" || position === "right") {
      const lineH = 18;
      const visible = items.slice(0, Math.max(1, Math.floor(box.h / lineH)));
      const startY = box.y + (box.h - visible.length * lineH) / 2 + lineH / 2;
      ctx.textAlign = "left";
      visible.forEach((item, idx) => {
        const cy = startY + idx * lineH;
        ctx.fillStyle = item.color;
        ctx.fillRect(box.x, cy - dotSize / 2, dotSize, dotSize);
        ctx.fillStyle = textColor;
        ctx.fillText(
          truncateCanvasText(ctx, item.label, Math.max(12, box.w - dotSize - gap - 2)),
          box.x + dotSize + gap,
          cy,
        );
      });
      return;
    }

    const measured = items.slice(0, 8).map((item) => {
      const label = truncateCanvasText(ctx, item.label, 90);
      const itemW = dotSize + gap + ctx.measureText(label).width;
      return { ...item, label, itemW };
    });
    const spacing = 14;
    const totalW = measured.reduce((acc, m, idx) => acc + m.itemW + (idx > 0 ? spacing : 0), 0);
    let cursorX =
      position === "top-right"
        ? Math.max(box.x, box.x + box.w - totalW)
        : Math.max(box.x, box.x + (box.w - totalW) / 2);
    const cy = box.y + box.h / 2;
    ctx.textAlign = "left";
    for (const item of measured) {
      if (cursorX + item.itemW > box.x + box.w + 2 && cursorX > box.x) break;
      ctx.fillStyle = item.color;
      ctx.fillRect(cursorX, cy - dotSize / 2, dotSize, dotSize);
      ctx.fillStyle = textColor;
      ctx.fillText(item.label, cursorX + dotSize + gap, cy);
      cursorX += item.itemW + spacing;
    }
  }

  private renderChartContent(
    ctx: CanvasRenderingContext2D,
    entity: DashboardNode,
    computed: DashboardComputedResult,
    box: {
      x: number;
      y: number;
      w: number;
      h: number;
      textPrimary: string;
      textMuted: string;
      axisStroke: string;
      gridStroke: string;
      cardBg: string;
    },
  ): void {
    const cfg = entity.config;
    const palette = getDashboardPalette(cfg.paletteId);
    const { x, y, w, h, textPrimary, textMuted, axisStroke, gridStroke } = box;

    // 1. Text (fixed world font sizes)
    if (cfg.chartType === "text") {
      const fontPx =
        cfg.textFontSize === "sm" ? 12 : cfg.textFontSize === "lg" ? 18 : cfg.textFontSize === "xl" ? 24 : 14;
      ctx.font = `${fontPx}px ${FONT_FAMILY}`;
      ctx.fillStyle = cfg.textContent.trim() ? textPrimary : textMuted;
      ctx.textAlign = cfg.textAlign ?? "left";
      ctx.textBaseline = "top";
      const textX = cfg.textAlign === "center" ? x + w / 2 : cfg.textAlign === "right" ? x + w : x;
      const lines = (cfg.textContent || "双击编辑仪表节点内容").split("\n");
      const lineH = fontPx * 1.5;
      lines.forEach((line, idx) => {
        if (y + idx * lineH < y + h - fontPx * 0.5) {
          ctx.fillText(truncateCanvasText(ctx, line, w), textX, y + idx * lineH);
        }
      });
      return;
    }

    // 2. Metric Card (fixed world font sizes + non-overlapping vertical stack)
    if (cfg.chartType === "metric") {
      const res = computed.metricResult;
      const subFont = 13;
      const valueFont = 42;
      const compFont = 12;
      const gapSubToVal = 10;
      const gapValToComp = 12;
      const hasComp = Boolean(res?.comparison);

      const totalBlockH = subFont + gapSubToVal + valueFont + (hasComp ? gapValToComp + compFont : 0);
      const startY = y + (h - totalBlockH) / 2;
      const alignX = cfg.display.centerAlign ? x + w / 2 : x + 6;
      ctx.textAlign = cfg.display.centerAlign ? "center" : "left";
      ctx.textBaseline = "top";

      // Subtitle
      ctx.font = `500 ${subFont}px ${FONT_FAMILY}`;
      ctx.fillStyle = textMuted;
      ctx.fillText(
        truncateCanvasText(ctx, cfg.metricSubtitle.trim() || res?.metricLabel || "记录数", w - 8),
        alignX,
        startY,
      );

      // Value (fixed 42px world font)
      ctx.font = `700 ${valueFont}px ${FONT_FAMILY}`;
      ctx.fillStyle = palette.colors[0];
      ctx.fillText(truncateCanvasText(ctx, res?.formattedValue ?? "0", w - 8), alignX, startY + subFont + gapSubToVal);

      // Comparison badge
      if (res?.comparison) {
        const comp = res.comparison;
        const deltaStr =
          cfg.metricComparisonMode === "percent"
            ? comp.percentChange === null
              ? "新增"
              : `${comp.percentChange >= 0 ? "+" : ""}${comp.percentChange.toFixed(1)}%`
            : cfg.metricComparisonMode === "diff"
              ? `${comp.diff >= 0 ? "+" : ""}${formatNumberCompact(comp.diff)}`
              : `上期 ${formatNumberCompact(comp.previousValue)}`;
        ctx.font = `600 ${compFont}px ${FONT_FAMILY}`;
        ctx.fillStyle = comp.trend === "up" ? "#16A34A" : comp.trend === "down" ? "#E11D48" : textMuted;
        ctx.fillText(
          `${comp.periodLabel} ${deltaStr}`,
          alignX,
          startY + subFont + gapSubToVal + valueFont + gapValToComp,
        );
      }
      return;
    }

    // 3. Word Cloud (fixed world font range 12..32px)
    if (cfg.chartType === "wordcloud") {
      const items = computed.wordCloudItems.slice(0, cfg.wordCloudMaxWords);
      if (items.length === 0) {
        this.drawEmptyHint(ctx, x, y, w, h, textMuted);
        return;
      }
      const cx = x + w / 2;
      const cy = y + h / 2;
      const rx = Math.max(16, w * 0.45);
      const ry = Math.max(16, h * 0.43);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const minF = 12;
      const maxF = 30;
      const placedBoxes: { x1: number; y1: number; x2: number; y2: number }[] = [];

      items.forEach((item, idx) => {
        const f = minF + item.weight * (maxF - minF);
        ctx.font = `${item.weight > 0.55 ? 700 : 500} ${f}px ${FONT_FAMILY}`;
        const tw = ctx.measureText(item.word).width + 6;
        const th = f * 1.25;
        const angleOffset = (idx * 2.39996) % (Math.PI * 2);

        for (let step = 0; step < 180; step++) {
          const dist = step === 0 ? 0 : (step / 180) * 0.94;
          const angle = angleOffset + step * 0.25;
          const nx = dist * Math.cos(angle);
          const ny = dist * Math.sin(angle);
          if (step > 0 && !isPointInWordCloudShape(nx, ny, cfg.wordCloudShape)) continue;
          const px = cx + nx * rx;
          const py = cy + ny * ry;
          const x1 = px - tw / 2;
          const y1 = py - th / 2;
          const x2 = px + tw / 2;
          const y2 = py + th / 2;
          if (x1 < x || y1 < y || x2 > x + w || y2 > y + h) continue;
          let hit = false;
          for (const b of placedBoxes) {
            if (x1 < b.x2 && x2 > b.x1 && y1 < b.y2 && y2 > b.y1) {
              hit = true;
              break;
            }
          }
          if (!hit) {
            placedBoxes.push({ x1, y1, x2, y2 });
            ctx.fillStyle = item.color;
            ctx.fillText(item.word, px, py);
            break;
          }
        }
      });
      return;
    }

    // 4. Summary Table (fixed 12px world font)
    if (cfg.chartType === "summary_table") {
      if (computed.categories.length === 0) {
        this.drawEmptyHint(ctx, x, y, w, h, textMuted);
        return;
      }
      const colsCount = 1 + computed.series.length;
      const colW = w / colsCount;
      const rowH = 26;
      const maxRows = Math.max(1, Math.floor((h - rowH * 2) / rowH));
      ctx.font = `600 12px ${FONT_FAMILY}`;
      ctx.fillStyle = textMuted;
      ctx.textBaseline = "middle";
      ctx.textAlign = "left";
      ctx.fillText("类别", x + 4, y + rowH / 2);
      computed.series.forEach((s, idx) => {
        ctx.textAlign = "right";
        ctx.fillText(truncateCanvasText(ctx, s.label, colW - 8), x + (idx + 2) * colW - 4, y + rowH / 2);
      });
      ctx.beginPath();
      ctx.moveTo(x, y + rowH);
      ctx.lineTo(x + w, y + rowH);
      ctx.strokeStyle = gridStroke;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = `12px ${FONT_FAMILY}`;
      computed.categories.slice(0, maxRows).forEach((cat, rIdx) => {
        const ry = y + (rIdx + 1) * rowH;
        ctx.fillStyle = textPrimary;
        ctx.textAlign = "left";
        ctx.fillText(truncateCanvasText(ctx, cat.label, colW - 8), x + 4, ry + rowH / 2);
        computed.series.forEach((s, sIdx) => {
          ctx.textAlign = "right";
          ctx.fillText(formatNumberCompact(s.values[rIdx] ?? 0), x + (sIdx + 2) * colW - 4, ry + rowH / 2);
        });
      });

      const fy = y + h - rowH;
      ctx.beginPath();
      ctx.moveTo(x, fy);
      ctx.lineTo(x + w, fy);
      ctx.strokeStyle = gridStroke;
      ctx.stroke();
      ctx.font = `600 12px ${FONT_FAMILY}`;
      ctx.fillStyle = textPrimary;
      ctx.textAlign = "left";
      ctx.fillText("合计", x + 4, fy + rowH / 2);
      computed.series.forEach((s, sIdx) => {
        const tot = s.values.reduce((acc, v) => acc + v, 0);
        ctx.textAlign = "right";
        ctx.fillText(formatNumberCompact(tot), x + (sIdx + 2) * colW - 4, fy + rowH / 2);
      });
      return;
    }

    // 5. Pie / Donut
    if (cfg.chartType === "pie") {
      const ser = computed.series[0];
      if (!ser || computed.categories.length === 0 || computed.grandTotal <= 0) {
        this.drawEmptyHint(ctx, x, y, w, h, textMuted);
        return;
      }
      const { chartBox, legendBox } = this.layoutLegendBox(
        cfg.display.showLegend,
        cfg.display.legendPosition,
        x,
        y,
        w,
        h,
      );
      if (legendBox) {
        this.drawLegend(
          ctx,
          computed.categories.map((c, idx) => ({
            label: c.label,
            color: c.optionColor ?? palette.colors[idx % palette.colors.length],
          })),
          cfg.display.legendPosition,
          legendBox,
          textMuted,
        );
      }

      const cx = chartBox.x + chartBox.w / 2;
      const cy = chartBox.y + chartBox.h / 2;
      const outsideLabels = cfg.display.showDataLabels && cfg.display.dataLabelPosition === "outside";
      const outerR = Math.max(16, Math.min(chartBox.w, chartBox.h) * (outsideLabels ? 0.32 : 0.41));
      const innerR = cfg.pieSubtype === "donut" ? outerR * 0.56 : 0;

      let start = -Math.PI / 2;
      computed.categories.forEach((cat, idx) => {
        const val = Math.max(0, ser.values[idx] ?? 0);
        if (val <= 0) return;
        const sweep = (val / computed.grandTotal) * Math.PI * 2;
        const end = start + sweep;
        const color = cat.optionColor ?? palette.colors[idx % palette.colors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, start, end);
        if (innerR > 0) {
          ctx.arc(cx, cy, innerR, end, start, true);
        } else {
          ctx.lineTo(cx, cy);
        }
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = box.cardBg;
        ctx.lineWidth = 1.5;
        ctx.stroke();

        const pct = (val / computed.grandTotal) * 100;
        if (cfg.display.showDataLabels && pct >= 4) {
          const mid = (start + end) / 2;
          ctx.font = `11px ${FONT_FAMILY}`;
          ctx.textBaseline = "middle";
          if (cfg.display.dataLabelPosition === "inside") {
            const rIn = innerR > 0 ? (innerR + outerR) / 2 : outerR * 0.62;
            ctx.fillStyle = "#FFFFFF";
            ctx.textAlign = "center";
            ctx.fillText(`${Math.round(pct)}%`, cx + Math.cos(mid) * rIn, cy + Math.sin(mid) * rIn);
          } else {
            const isRight = Math.cos(mid) >= 0;
            const lx1 = cx + outerR * Math.cos(mid);
            const ly1 = cy + outerR * Math.sin(mid);
            const lx2 = cx + (outerR + 10) * Math.cos(mid);
            const ly2 = cy + (outerR + 10) * Math.sin(mid);
            const lx3 = lx2 + (isRight ? 10 : -10);
            ctx.beginPath();
            ctx.moveTo(lx1, ly1);
            ctx.lineTo(lx2, ly2);
            ctx.lineTo(lx3, ly2);
            ctx.strokeStyle = color;
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.fillStyle = textMuted;
            ctx.textAlign = isRight ? "left" : "right";
            const labelVal = cfg.display.showPercentage ? `${pct.toFixed(1)}%` : formatNumberCompact(val);
            const maxLblW = isRight ? chartBox.x + chartBox.w - lx3 - 4 : lx3 - chartBox.x - 4;
            ctx.fillText(truncateCanvasText(ctx, `${cat.label} ${labelVal}`, maxLblW), lx3 + (isRight ? 3 : -3), ly2);
          }
        }
        start = end;
      });

      if (cfg.pieSubtype === "donut") {
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `11px ${FONT_FAMILY}`;
        ctx.fillStyle = textMuted;
        ctx.fillText("总计", cx, cy - 9);
        ctx.font = `700 16px ${FONT_FAMILY}`;
        ctx.fillStyle = textPrimary;
        ctx.fillText(formatNumberCompact(computed.grandTotal), cx, cy + 9);
      }
      return;
    }

    // 6. Cartesian charts: bar, line, horizontal_bar, combo
    const catCount = computed.categories.length;
    if (catCount === 0 || computed.series.length === 0) {
      this.drawEmptyHint(ctx, x, y, w, h, textMuted);
      return;
    }

    const { chartBox, legendBox } = this.layoutLegendBox(
      cfg.display.showLegend,
      cfg.display.legendPosition,
      x,
      y,
      w,
      h,
    );
    if (legendBox) {
      this.drawLegend(
        ctx,
        computed.series.map((s) => ({ label: s.label, color: s.color })),
        cfg.display.legendPosition,
        legendBox,
        textMuted,
      );
    }

    const isHoriz = cfg.chartType === "horizontal_bar";
    const isStacked =
      (cfg.chartType === "bar" || isHoriz) && (cfg.barSubtype === "stacked" || cfg.barSubtype === "percent_stacked");
    const isPercent = (cfg.chartType === "bar" || isHoriz) && cfg.barSubtype === "percent_stacked";

    const niceScale = computeNiceScale(
      computed.minValue,
      computed.maxValue,
      cfg.display.yAxisMin,
      cfg.display.yAxisMax,
      cfg.display.yAxisStep,
      cfg.display.yAxisLogScale,
      isPercent,
    );

    ctx.font = `11px ${FONT_FAMILY}`;
    const maxTickTextW = niceScale.ticks.reduce(
      (maxW, tick) =>
        Math.max(maxW, ctx.measureText(isPercent ? `${Math.round(tick)}%` : formatNumberCompact(tick)).width),
      20,
    );

    const padL = isHoriz
      ? cfg.display.showXAxis
        ? 72 + (cfg.display.xAxisTitle ? 16 : 0)
        : 12
      : Math.max(30, maxTickTextW + 12) + (cfg.display.yAxisTitle ? 18 : 0);
    const padR = isHoriz && cfg.display.showDataLabels ? 40 : 14;
    const padT = 18;
    const padB = isHoriz
      ? 24 + (cfg.display.yAxisTitle ? 16 : 0)
      : cfg.display.showXAxis
        ? 26 + (cfg.display.xAxisTitle ? 16 : 0)
        : 10;

    const plotX = chartBox.x + padL;
    const plotY = chartBox.y + padT;
    const plotW = Math.max(20, chartBox.w - padL - padR);
    const plotH = Math.max(20, chartBox.h - padT - padB);

    // Gridlines & Value Axis Ticks
    ctx.font = `11px ${FONT_FAMILY}`;
    ctx.lineWidth = 1;
    for (const tick of niceScale.ticks) {
      const ratio = projectScaleValue(tick, niceScale.min, niceScale.max, cfg.display.yAxisLogScale);
      const txt = isPercent ? `${Math.round(tick)}%` : formatNumberCompact(tick);
      if (isHoriz) {
        const gx = plotX + ratio * plotW;
        if (cfg.display.showGridLines) {
          ctx.beginPath();
          ctx.strokeStyle = gridStroke;
          ctx.setLineDash([3, 3]);
          ctx.moveTo(gx, plotY);
          ctx.lineTo(gx, plotY + plotH);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.fillStyle = textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(txt, gx, plotY + plotH + 5);
      } else {
        const gy = plotY + plotH - ratio * plotH;
        if (cfg.display.showGridLines) {
          ctx.beginPath();
          ctx.strokeStyle = gridStroke;
          ctx.setLineDash([3, 3]);
          ctx.moveTo(plotX, gy);
          ctx.lineTo(plotX + plotW, gy);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.fillStyle = textMuted;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(txt, plotX - 7, gy);
      }
    }

    // Axis Lines & Custom Titles
    ctx.strokeStyle = axisStroke;
    ctx.lineWidth = 1.1;
    if (isHoriz) {
      if (cfg.display.showXAxis) {
        ctx.beginPath();
        ctx.moveTo(plotX, plotY);
        ctx.lineTo(plotX, plotY + plotH);
        ctx.stroke();
      }
      if (cfg.display.showYAxis) {
        ctx.beginPath();
        ctx.moveTo(plotX, plotY + plotH);
        ctx.lineTo(plotX + plotW, plotY + plotH);
        ctx.stroke();
      }
      if (cfg.display.yAxisTitle) {
        ctx.fillStyle = textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillText(cfg.display.yAxisTitle, plotX + plotW / 2, chartBox.y + chartBox.h);
      }
      if (cfg.display.xAxisTitle) {
        ctx.save();
        ctx.fillStyle = textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.translate(chartBox.x + 2, plotY + plotH / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(cfg.display.xAxisTitle, 0, 0);
        ctx.restore();
      }
    } else {
      if (cfg.display.showXAxis) {
        ctx.beginPath();
        ctx.moveTo(plotX, plotY + plotH);
        ctx.lineTo(plotX + plotW, plotY + plotH);
        ctx.stroke();
      }
      if (cfg.display.showYAxis) {
        ctx.beginPath();
        ctx.moveTo(plotX, plotY);
        ctx.lineTo(plotX, plotY + plotH);
        ctx.stroke();
      }
      if (cfg.display.xAxisTitle) {
        ctx.fillStyle = textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "bottom";
        ctx.fillText(cfg.display.xAxisTitle, plotX + plotW / 2, chartBox.y + chartBox.h);
      }
      if (cfg.display.yAxisTitle) {
        ctx.save();
        ctx.fillStyle = textMuted;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.translate(chartBox.x + 2, plotY + plotH / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText(cfg.display.yAxisTitle, 0, 0);
        ctx.restore();
      }
    }

    // Horizontal Bars
    if (isHoriz) {
      const slotH = plotH / catCount;
      const groupH = Math.min(slotH * 0.72, isStacked ? 32 : 42);
      const barH = isStacked
        ? groupH
        : Math.max(4, (groupH - (computed.series.length - 1) * 2) / computed.series.length);

      computed.categories.forEach((cat, cIdx) => {
        const cy = plotY + slotH * (cIdx + 0.5);
        if (cfg.display.showXAxis) {
          ctx.fillStyle = textMuted;
          ctx.textAlign = "right";
          ctx.textBaseline = "middle";
          ctx.fillText(truncateCanvasText(ctx, cat.label, padL - 10), plotX - 7, cy);
        }

        let acc = 0;
        computed.series.forEach((s, sIdx) => {
          const raw = s.values[cIdx] ?? 0;
          const v = isPercent ? (s.percentValues[cIdx] ?? 0) : raw;
          const prev = acc;
          if (isStacked) acc += Math.max(0, v);

          const rStart = isStacked
            ? projectScaleValue(prev, niceScale.min, niceScale.max, cfg.display.yAxisLogScale)
            : projectScaleValue(Math.max(niceScale.min, 0), niceScale.min, niceScale.max, cfg.display.yAxisLogScale);
          const rEnd = projectScaleValue(isStacked ? acc : v, niceScale.min, niceScale.max, cfg.display.yAxisLogScale);
          const bx = plotX + Math.min(rStart, rEnd) * plotW;
          const bw = Math.max(2, Math.abs(rEnd - rStart) * plotW);
          const by = isStacked ? cy - barH / 2 : cy - groupH / 2 + sIdx * (barH + 2);

          ctx.fillStyle = s.color;
          ctx.beginPath();
          superellipseRect(ctx, bx, by, bw, barH, isStacked ? 1 : Math.min(3, barH / 3));
          ctx.fill();

          if (cfg.display.showDataLabels && (cfg.display.dataLabelPosition === "outside" || bw > 22)) {
            const labelStr = isPercent ? `${Math.round(v)}%` : formatNumberCompact(raw);
            let lx = bx + bw + 5;
            let align: CanvasTextAlign = "left";
            let fill = s.color;
            if (cfg.display.dataLabelPosition === "center") {
              lx = bx + bw / 2;
              align = "center";
              fill = "#FFFFFF";
            } else if (cfg.display.dataLabelPosition === "inside") {
              lx = bx + bw - 5;
              align = "right";
              fill = "#FFFFFF";
            } else if (cfg.display.dataLabelPosition === "inside_base") {
              lx = bx + 5;
              align = "left";
              fill = "#FFFFFF";
            }
            ctx.fillStyle = fill;
            ctx.textAlign = align;
            ctx.textBaseline = "middle";
            ctx.fillText(labelStr, lx, by + barH / 2);
          }
        });
      });
      return;
    }

    // Vertical Bars + Lines (bar, line, combo)
    const slotW = plotW / catCount;
    const barSeries = computed.series.filter((s) => s.seriesType === "bar");
    const lineSeries = computed.series.filter((s) => s.seriesType === "line");
    const groupW = Math.min(slotW * 0.68, isStacked ? 60 : 72);
    const barW =
      barSeries.length === 0
        ? 0
        : isStacked
          ? groupW
          : Math.max(4, (groupW - (barSeries.length - 1) * 3) / barSeries.length);
    const step = Math.max(1, Math.ceil((catCount * 52) / Math.max(60, plotW)));

    if (cfg.display.showXAxis) {
      ctx.fillStyle = textMuted;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      computed.categories.forEach((cat, cIdx) => {
        if (cIdx % step !== 0 && cIdx !== catCount - 1) return;
        const cx = plotX + slotW * (cIdx + 0.5);
        ctx.fillText(truncateCanvasText(ctx, cat.label, slotW * step * 0.92), cx, plotY + plotH + 6);
      });
    }

    // Draw bar series
    if (barSeries.length > 0) {
      computed.categories.forEach((_, cIdx) => {
        const cx = plotX + slotW * (cIdx + 0.5);
        let acc = 0;
        barSeries.forEach((s, sIdx) => {
          const raw = s.values[cIdx] ?? 0;
          const v = isPercent ? (s.percentValues[cIdx] ?? 0) : raw;
          const prev = acc;
          if (isStacked) acc += Math.max(0, v);

          const rStart = isStacked
            ? projectScaleValue(prev, niceScale.min, niceScale.max, cfg.display.yAxisLogScale)
            : projectScaleValue(Math.max(niceScale.min, 0), niceScale.min, niceScale.max, cfg.display.yAxisLogScale);
          const rEnd = projectScaleValue(isStacked ? acc : v, niceScale.min, niceScale.max, cfg.display.yAxisLogScale);
          const yTop = plotY + plotH - Math.max(rStart, rEnd) * plotH;
          const yBottom = plotY + plotH - Math.min(rStart, rEnd) * plotH;
          const bh = Math.max(2, yBottom - yTop);
          const bx = isStacked ? cx - barW / 2 : cx - groupW / 2 + sIdx * (barW + 3);

          ctx.fillStyle = s.color;
          ctx.beginPath();
          superellipseRect(ctx, bx, yTop, barW, bh, isStacked ? 1 : Math.min(4, barW / 3));
          ctx.fill();

          if (cfg.display.showDataLabels && (cfg.display.dataLabelPosition === "outside" || bh > 16)) {
            const labelStr = isPercent ? `${Math.round(v)}%` : formatNumberCompact(raw);
            let ly = yTop - 4;
            let baseline: CanvasTextBaseline = "bottom";
            let fill = s.color;
            if (cfg.display.dataLabelPosition === "center") {
              ly = yTop + bh / 2;
              baseline = "middle";
              fill = "#FFFFFF";
            } else if (cfg.display.dataLabelPosition === "inside") {
              ly = yTop + 5;
              baseline = "top";
              fill = "#FFFFFF";
            } else if (cfg.display.dataLabelPosition === "inside_base") {
              ly = yBottom - 5;
              baseline = "bottom";
              fill = "#FFFFFF";
            }
            ctx.fillStyle = fill;
            ctx.textAlign = "center";
            ctx.textBaseline = baseline;
            ctx.fillText(labelStr, bx + barW / 2, ly);
          }
        });
      });
    }

    // Draw line series
    lineSeries.forEach((s) => {
      const pts = computed.categories.map((_, cIdx) => {
        const v = s.values[cIdx] ?? 0;
        const ratio = projectScaleValue(v, niceScale.min, niceScale.max, cfg.display.yAxisLogScale);
        return {
          x: plotX + slotW * (cIdx + 0.5),
          y: plotY + plotH - ratio * plotH,
          v,
        };
      });
      if (pts.length === 0) return;

      const smooth = cfg.chartType === "line" && cfg.lineSubtype === "smooth";
      const traceLine = () => {
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 0; i < pts.length - 1; i++) {
          if (smooth) {
            const p0 = pts[Math.max(0, i - 1)];
            const p1 = pts[i];
            const p2 = pts[i + 1];
            const p3 = pts[Math.min(pts.length - 1, i + 2)];
            ctx.bezierCurveTo(
              p1.x + (p2.x - p0.x) / 6,
              p1.y + (p2.y - p0.y) / 6,
              p2.x - (p3.x - p1.x) / 6,
              p2.y - (p3.y - p1.y) / 6,
              p2.x,
              p2.y,
            );
          } else {
            ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
          }
        }
      };

      if (cfg.chartType === "line" && pts.length >= 2) {
        ctx.save();
        ctx.beginPath();
        traceLine();
        ctx.lineTo(pts[pts.length - 1].x, plotY + plotH);
        ctx.lineTo(pts[0].x, plotY + plotH);
        ctx.closePath();
        ctx.fillStyle = s.color;
        ctx.globalAlpha = 0.08;
        ctx.fill();
        ctx.restore();
      }

      ctx.beginPath();
      traceLine();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      pts.forEach((p) => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.8, 0, Math.PI * 2);
        ctx.fillStyle = s.color;
        ctx.fill();
        ctx.strokeStyle = box.cardBg;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        if (cfg.display.showDataLabels) {
          ctx.fillStyle = s.color;
          ctx.textAlign = "center";
          ctx.textBaseline = "bottom";
          ctx.fillText(formatNumberCompact(p.v), p.x, p.y - 7);
        }
      });
    });
  }

  private drawEmptyHint(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    textColor: string,
  ): void {
    ctx.font = `12px ${FONT_FAMILY}`;
    ctx.fillStyle = textColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("暂无数据 · 双击配置仪表节点", x + w / 2, y + h / 2);
  }

  private renderSelectedState(entity: DashboardNode): void {
    const scale = this.project.camera.currentScale;
    const resizeHandleRect = entity.getResizeHandleRect();
    const viewResizeHandleRect = new Rectangle(
      this.project.renderer.transformWorld2View(resizeHandleRect.location),
      resizeHandleRect.size.multiply(scale),
    );
    this.project.shapeRenderer.renderRect(
      viewResizeHandleRect,
      this.project.stageStyleManager.currentStyle.CollideBoxSelected,
      this.project.stageStyleManager.currentStyle.StageObjectBorder,
      2 * scale,
      6 * scale,
    );
    this.project.shapeRenderer.renderResizeArrow(
      viewResizeHandleRect,
      this.project.stageStyleManager.currentStyle.StageObjectBorder,
      2 * scale,
    );
  }
}
