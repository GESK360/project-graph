import type { Project } from "@/core/Project";
import { getSelectedHandwritingPen, Settings } from "@/core/service/Settings";
import { PenStroke, PenStrokeSegment } from "@/core/stage/stageObject/entity/PenStroke";
import { Color, Vector } from "@graphif/data-structures";
import i18next from "i18next";

export type ShapeName = "rectangle" | "circle" | "triangle" | "diamond" | "line" | "arrow";

export function shapeSegments(shape: ShapeName, a: Vector, b: Vector) {
  const center = a.add(b).multiply(0.5);
  const delta = b.subtract(a);
  if (shape === "circle") {
    return Array.from({ length: 65 }, (_, i) => {
      const angle = (i * Math.PI) / 32;
      return new PenStrokeSegment(
        center.add(new Vector((delta.x * Math.cos(angle)) / 2, (delta.y * Math.sin(angle)) / 2)),
        1,
      );
    });
  }
  let path: Vector[];
  if (shape === "rectangle") path = [a, new Vector(b.x, a.y), b, new Vector(a.x, b.y), a];
  else if (shape === "triangle") path = [new Vector(center.x, a.y), b, new Vector(a.x, b.y), new Vector(center.x, a.y)];
  else if (shape === "diamond")
    path = [
      new Vector(center.x, a.y),
      new Vector(b.x, center.y),
      new Vector(center.x, b.y),
      new Vector(a.x, center.y),
      new Vector(center.x, a.y),
    ];
  else if (shape === "arrow") {
    const tip = delta.multiply(-0.2);
    path = [a, b, b.add(tip.rotateDegrees(30)), b, b.add(tip.rotateDegrees(-30))];
  } else path = [a, b];
  // 笔迹按采样点中点做二次插值，重复顶点保持折线的尖角。
  return path.flatMap((point, i) =>
    (i && i < path.length - 1 ? [point, point] : [point]).map((p) => new PenStrokeSegment(p, 1)),
  );
}

const cursors = [
  "nwse-resize",
  "ns-resize",
  "nesw-resize",
  "ew-resize",
  "move",
  "ew-resize",
  "nesw-resize",
  "ns-resize",
  "nwse-resize",
];
type Drag = {
  start: Vector;
  stroke: PenStroke;
  handle: number;
  original: PenStrokeSegment[];
  bounds: [number, number, number, number];
};

export class InkTransform {
  shape?: ShapeName;
  private drag?: Drag;
  private listeners = new Set<() => void>();
  constructor(private project: Project) {}
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  arm(shape?: ShapeName) {
    if (this.drag && this.drag.handle >= 0) this.drag.stroke.replaceSegments(this.drag.original);
    this.drag = undefined;
    this.shape = shape;
    this.project.controller.syncCanvasCursor();
    this.listeners.forEach((fn) => fn());
    this.project.controller.resetCountdownTimer();
  }

  private selected() {
    if (this.shape || Settings.viewerMode || Settings.mouseLeftMode !== "selectAndMove") return;
    const item = this.project.stageManager.getSingleSelectedStroke();
    if (
      item &&
      !item.nearestLockedAncestorSection &&
      !item.isHiddenBySectionCollapse &&
      !this.project.stageManager.isHiddenByBranchCollapse(item)
    )
      return item;
  }

  private handles(stroke: PenStroke) {
    const [x, y, right, bottom] = stroke.getBoundsTuple();
    const a = this.project.renderer.transformWorld2View(new Vector(x, y));
    const b = this.project.renderer.transformWorld2View(new Vector(right, bottom));
    const center = a.add(b).multiply(0.5);
    const w = Math.max(14, (b.x - a.x) / 2 + 4);
    const h = Math.max(14, (b.y - a.y) / 2 + 4);
    return cursors.map((_, i) => center.add(new Vector(((i % 3) - 1) * w, (Math.floor(i / 3) - 1) * h)));
  }

  cursor(view: Vector) {
    if (this.shape) return "crosshair";
    if (this.drag) return cursors[this.drag.handle];
    const stroke = this.selected();
    return stroke && cursors[this.handles(stroke).findIndex((pt) => pt.distance(view) <= 7)];
  }

  down(view: Vector) {
    if (Settings.viewerMode) return false;
    const start = this.project.renderer.transformView2World(view);
    if (this.shape) {
      const pen = getSelectedHandwritingPen();
      const stroke = new PenStroke(this.project, {
        segments: [],
        color: Color.fromCss(pen.color),
        width: pen.width / this.project.camera.currentScale,
      });
      this.drag = { start, stroke, handle: -1, original: [], bounds: [0, 0, 0, 0] };
      return true;
    }
    const stroke = this.selected();
    if (!stroke) return false;
    const handle = this.handles(stroke).findIndex((pt) => pt.distance(view) <= 7);
    if (handle < 0) return false;
    this.drag = { start, stroke, handle, original: stroke.segments, bounds: stroke.getBoundsTuple() };
    return true;
  }

  move(view: Vector) {
    if (!this.drag) return false;
    const {
      start,
      stroke,
      handle,
      original,
      bounds: [x, y, right, bottom],
    } = this.drag;
    const end = this.project.renderer.transformView2World(view);
    const delta = end.subtract(start);
    if (this.shape) {
      stroke.replaceSegments(shapeSegments(this.shape, start, end), { notify: false });
    } else {
      const scale = (v: number, min: number, max: number, side: number, d: number) => {
        if (handle === 4) return v + d;
        if (!side || max === min) return v;
        const anchor = side === 1 ? min : max;
        return anchor + (v - anchor) * Math.max(0.01, 1 + (side * d) / (max - min));
      };
      stroke.replaceSegments(
        original.map(
          ({ location, pressure }) =>
            new PenStrokeSegment(
              new Vector(
                scale(location.x, x, right, (handle % 3) - 1, delta.x),
                scale(location.y, y, bottom, Math.floor(handle / 3) - 1, delta.y),
              ),
              pressure,
            ),
        ),
      );
    }
    return true;
  }

  up(view: Vector) {
    const drag = this.drag;
    if (!drag) return false;
    const moved = this.project.renderer.transformWorld2View(drag.start).distance(view);
    if (Settings.viewerMode || moved < 2) {
      this.arm(this.shape);
      return true;
    }
    this.move(view);
    this.drag = undefined;
    if (this.shape) {
      this.project.stageManager.clearSelectAll();
      this.project.stageManager.add(drag.stroke);
      drag.stroke.isSelected = true;
      this.project.historyManager.recordStep(i18next.t(`ribbon:${this.shape}`));
    } else {
      drag.stroke.parentSection?.adjustLocationAndSize();
      this.project.docCommandBus?.markStyleDirty(drag.stroke);
      this.project.historyManager.recordStep(i18next.t("ribbon:resizeInk"));
    }
    this.arm();
    return true;
  }

  cancel() {
    if (!this.shape && !this.drag) return false;
    this.arm();
    return true;
  }

  render() {
    if (this.shape && this.drag?.stroke.segments.length)
      this.project.entityRenderer.renderPenStrokeBody(this.drag.stroke);
    const stroke = this.selected();
    if (!stroke) return;
    const handles = this.handles(stroke);
    const ctx = this.project.canvas.ctx;
    const color = this.project.stageStyleManager.currentStyle;
    ctx.save();
    ctx.strokeStyle = color.CollideBoxSelected.toString();
    ctx.lineWidth = 1.4;
    ctx.fillStyle = color.Background.toString();
    ctx.strokeRect(handles[0].x, handles[0].y, handles[8].x - handles[0].x, handles[8].y - handles[0].y);
    for (const { x, y } of handles) {
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }
}
