import type { Project } from "@/core/Project";
import { buildVariableWidthStrokeOutline } from "@/core/service/controlService/controller/concrete/handwritingGeometry";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { Color, Vector } from "@graphif/data-structures";
import { id, passExtraAtArg1, passObject, serializable } from "@graphif/serializer";
import { Line } from "@graphif/shapes";

export type PenStrokeRenderCache = {
  mainPath: Path2D;
  lodPath: Path2D;
  isVariableWidth: boolean;
  minPressure: number;
  maxPressure: number;
  avgPressure: number;
  offsetX: number;
  offsetY: number;
};

/**
 * 一笔画中的某一个小段
 * 起始点，结束点，宽度
 */
export class PenStrokeSegment {
  @serializable
  location: Vector;
  @serializable
  pressure: number;
  constructor(location: Vector, pressure: number) {
    this.location = location;
    this.pressure = pressure;
  }
}

@passExtraAtArg1
@passObject
export class PenStroke extends Entity {
  /** 涂鸦不参与吸附对齐 */
  public isAlignExcluded: boolean = true;

  public isHiddenBySectionCollapse: boolean = false;
  // @serializable
  collisionBox: CollisionBox = new CollisionBox([]);

  @id
  @serializable
  public uuid: string;

  public minPressure = 1;
  public maxPressure = 1;
  public avgPressure = 1;
  public isUniformPressure = true;

  private boundsMinX = 0;
  private boundsMinY = 0;
  private boundsMaxX = 0;
  private boundsMaxY = 0;
  private cachedSegmentsRef: PenStrokeSegment[] | null = null;
  private cachedWidth = -1;
  private renderCacheOffsetX = 0;
  private renderCacheOffsetY = 0;
  private cachedMainPath: Path2D | null = null;
  private cachedLodPath: Path2D | null = null;
  private cachedColorR = -1;
  private cachedColorG = -1;
  private cachedColorB = -1;
  private cachedColorA = -1;
  private cachedColorCss = "";

  move(delta: Vector): void {
    const count = this.segments.length;
    const reuseLines = this.collisionBox.shapes.length === Math.max(0, count - 1);
    for (let i = 0; i < count; i++) {
      const seg = this.segments[i];
      const nextLoc = new Vector(seg.location.x + delta.x, seg.location.y + delta.y);
      seg.location = nextLoc;
      if (reuseLines && i > 0) {
        const line = this.collisionBox.shapes[i - 1];
        if (line instanceof Line) {
          line.start = this.segments[i - 1].location;
          line.end = nextLoc;
        }
      }
    }
    if (!reuseLines) {
      this.updateCollisionBoxBySegmentList();
    }
    if (this.cachedSegmentsRef === this.segments) {
      if (count > 0) {
        this.boundsMinX += delta.x;
        this.boundsMinY += delta.y;
        this.boundsMaxX += delta.x;
        this.boundsMaxY += delta.y;
        this.collisionBox.setCachedBounds(this.boundsMinX, this.boundsMinY, this.boundsMaxX, this.boundsMaxY);
      }
      this.renderCacheOffsetX += delta.x;
      this.renderCacheOffsetY += delta.y;
    } else {
      this.recomputeStatsAndBounds();
      this.invalidateRenderCache();
    }
    this.project?.stageManager?.updateSpatialIndex?.(this);
    this.project?.docCommandBus?.markGeometryDirty(this);
  }
  moveTo(location: Vector): void {
    const [minX, minY] = this.getBoundsTuple();
    const anchor = this.segments.length > 0 ? new Vector(minX, minY) : undefined;
    if (!anchor) return;
    this.move(location.subtract(anchor));
  }

  replaceSegments(segments: PenStrokeSegment[], options?: { notify?: boolean }) {
    this.segments = segments;
    this.updateCollisionBoxBySegmentList();
    this.recomputeStatsAndBounds();
    this.invalidateRenderCache();
    if (options?.notify !== false) {
      this.project?.stageManager?.updateSpatialIndex?.(this);
      this.project?.docCommandBus?.markGeometryDirty?.(this);
    }
  }
  private updateCollisionBoxBySegmentList() {
    this.collisionBox.shapes = [];
    for (let i = 1; i < this.segments.length; i++) {
      const segment = this.segments[i];
      const previousSegment = this.segments[i - 1];
      this.collisionBox.shapes.push(new Line(previousSegment.location, segment.location));
    }
  }

  private recomputeStatsAndBounds(): void {
    const count = this.segments.length;
    this.cachedSegmentsRef = this.segments;
    if (count === 0) {
      this.boundsMinX = 0;
      this.boundsMinY = 0;
      this.boundsMaxX = 0;
      this.boundsMaxY = 0;
      this.minPressure = 1;
      this.maxPressure = 1;
      this.avgPressure = 1;
      this.isUniformPressure = true;
      this.collisionBox.clearCachedBounds();
      return;
    }

    const first = this.segments[0];
    let minX = first.location.x;
    let minY = first.location.y;
    let maxX = minX;
    let maxY = minY;
    let minP = first.pressure;
    let maxP = minP;
    let sumP = minP;

    for (let i = 1; i < count; i++) {
      const seg = this.segments[i];
      const x = seg.location.x;
      const y = seg.location.y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const p = seg.pressure;
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
      sumP += p;
    }

    this.boundsMinX = minX;
    this.boundsMinY = minY;
    this.boundsMaxX = maxX;
    this.boundsMaxY = maxY;
    this.minPressure = minP;
    this.maxPressure = maxP;
    this.avgPressure = sumP / count;
    this.isUniformPressure = maxP - minP <= 0.005;
    if (count >= 2) {
      this.collisionBox.setCachedBounds(minX, minY, maxX, maxY);
    } else {
      this.collisionBox.clearCachedBounds();
    }
  }

  private invalidateRenderCache(): void {
    this.cachedMainPath = null;
    this.cachedLodPath = null;
    this.cachedWidth = -1;
    this.renderCacheOffsetX = 0;
    this.renderCacheOffsetY = 0;
  }

  public getBoundsTuple(): [number, number, number, number] {
    if (this.cachedSegmentsRef !== this.segments) {
      this.recomputeStatsAndBounds();
    }
    return [this.boundsMinX, this.boundsMinY, this.boundsMaxX, this.boundsMaxY];
  }

  public getColorCss(fallbackCss: string): string {
    if (this.color.a === 0) return fallbackCss;
    const { r, g, b, a } = this.color;
    if (r !== this.cachedColorR || g !== this.cachedColorG || b !== this.cachedColorB || a !== this.cachedColorA) {
      this.cachedColorR = r;
      this.cachedColorG = g;
      this.cachedColorB = b;
      this.cachedColorA = a;
      this.cachedColorCss = this.color.toString();
    }
    return this.cachedColorCss;
  }

  public getRenderCache(): PenStrokeRenderCache | null {
    if (this.cachedSegmentsRef !== this.segments) {
      this.recomputeStatsAndBounds();
      this.updateCollisionBoxBySegmentList();
      this.invalidateRenderCache();
    }
    if (typeof Path2D === "undefined" || this.segments.length < 2) {
      return null;
    }
    const width = this.width ?? 5;
    if (this.cachedMainPath === null || this.cachedLodPath === null || this.cachedWidth !== width) {
      const segs = this.segments;
      const lodPath = new Path2D();
      const firstLoc = segs[0].location;
      lodPath.moveTo(firstLoc.x, firstLoc.y);
      let prevLodX = firstLoc.x;
      let prevLodY = firstLoc.y;
      const minStepSq = Math.max(4, (width * 0.5) ** 2);
      for (let i = 1; i < segs.length - 1; i++) {
        const loc = segs[i].location;
        const dx = loc.x - prevLodX;
        const dy = loc.y - prevLodY;
        if (dx * dx + dy * dy < minStepSq) continue;
        lodPath.lineTo(loc.x, loc.y);
        prevLodX = loc.x;
        prevLodY = loc.y;
      }
      const lastLoc = segs[segs.length - 1].location;
      lodPath.lineTo(lastLoc.x, lastLoc.y);

      const mainPath = new Path2D();
      if (this.isUniformPressure) {
        mainPath.moveTo(firstLoc.x, firstLoc.y);
        for (let i = 1; i < segs.length - 1; i++) {
          const curr = segs[i].location;
          const next = segs[i + 1].location;
          mainPath.quadraticCurveTo(curr.x, curr.y, (curr.x + next.x) / 2, (curr.y + next.y) / 2);
        }
        mainPath.lineTo(lastLoc.x, lastLoc.y);
      } else {
        const outline = buildVariableWidthStrokeOutline(segs, width, 1);
        if (outline.length >= 3) {
          mainPath.moveTo(outline[0].x, outline[0].y);
          for (let i = 1; i < outline.length; i++) {
            mainPath.lineTo(outline[i].x, outline[i].y);
          }
          mainPath.closePath();
        }
      }

      this.cachedMainPath = mainPath;
      this.cachedLodPath = lodPath;
      this.cachedWidth = width;
      this.renderCacheOffsetX = 0;
      this.renderCacheOffsetY = 0;
    }

    return {
      mainPath: this.cachedMainPath,
      lodPath: this.cachedLodPath,
      isVariableWidth: !this.isUniformPressure,
      minPressure: this.minPressure,
      maxPressure: this.maxPressure,
      avgPressure: this.avgPressure,
      offsetX: this.renderCacheOffsetX,
      offsetY: this.renderCacheOffsetY,
    };
  }

  @serializable
  public segments: PenStrokeSegment[] = [];
  @serializable
  public color: Color = Color.Transparent;
  @serializable
  public width: number = 5;

  public getPath(): Vector[] {
    return this.segments.map((it) => it.location);
  }

  constructor(
    protected readonly project: Project,
    {
      uuid = crypto.randomUUID() as string,
      segments = [] as PenStrokeSegment[],
      color = Color.White,
      width = 5,
      createdAt = undefined as number | undefined,
      updatedAt = undefined as number | undefined,
      tableFields = undefined as Record<string, unknown> | undefined,
    },
  ) {
    super();
    this.uuid = uuid;
    this.segments = segments;
    this.color = color;
    this.width = width;
    this.restoreEntityTableMetadata({ createdAt, updatedAt, tableFields });
    this.updateCollisionBoxBySegmentList();
    this.recomputeStatsAndBounds();
  }

  getCollisionBoxFromSegmentList(segmentList: PenStrokeSegment[]): CollisionBox {
    const result = new CollisionBox([]);
    for (let i = 1; i < segmentList.length; i++) {
      const segment = segmentList[i];
      const previousSegment = segmentList[i - 1];
      result.shapes.push(new Line(previousSegment.location, segment.location));
    }
    return result;
  }
}
