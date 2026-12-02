// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { Vector, Color } from "@graphif/data-structures";

vi.mock("@/core/service/Settings", () => ({
  Settings: {
    watch: vi.fn(() => vi.fn()),
    showDebug: false,
    isEnableEntityCollision: false,
    sectionInitBorderStyle: "solid",
    textNodeInitBorderStyle: "solid",
    hideSectionContentsWhenBigTitleActive: false,
    sectionBitTitleRenderType: "none",
  },
}));
vi.mock("@/core/render/canvas2d/renderer", () => ({
  Renderer: { FONT_SIZE: 24, NODE_PADDING: 10, NODE_ROUNDED_RADIUS: 8 },
}));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => new Vector(60, 30),
  getTextSize: () => new Vector(60, 30),
}));

import { PenStroke, PenStrokeSegment } from "@/core/stage/stageObject/entity/PenStroke";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { AIObjectReferenceRegistry } from "./AIObjectReferenceRegistry";
import { loadBuiltInToolExecutor } from "./BuiltInToolExecutors";

describe("PenStroke.moveTo and batch canvas tools", () => {
  it("translates all PenStroke segments instead of collapsing them in moveTo", () => {
    const stroke = new PenStroke({} as never, {
      segments: [new PenStrokeSegment(new Vector(10, 20), 1), new PenStrokeSegment(new Vector(30, 50), 1)],
      color: new Color(255, 0, 0, 1),
    });

    stroke.moveTo(new Vector(100, 200));

    expect(stroke.segments.map((s) => [s.location.x, s.location.y])).toEqual([
      [100, 200],
      [120, 230],
    ]);
    const rect = stroke.collisionBox.getRectangle();
    expect(rect.location.x).toBe(100);
    expect(rect.location.y).toBe(200);
    expect(rect.size.x).toBe(20);
    expect(rect.size.y).toBe(30);
  });

  it("supports clusterPenStrokes, groupMoves, and create_sections end-to-end", () => {
    const objects = new Map<string, any>();
    const stage: any[] = [];
    const goInSection = vi.fn((entities: any[], section: Section) => {
      for (const ent of entities) {
        ent.parentSection = section;
        if (!section.children.includes(ent)) section.children.push(ent);
      }
    });
    const project: any = {
      stage,
      stageManager: {
        get: (uuid: string) => objects.get(uuid),
        add: (obj: any) => {
          objects.set(obj.uuid, obj);
          stage.push(obj);
        },
        getMultiTargetNonLineEdges: () => [],
        getAssociations: () => [],
        updateReferences: vi.fn(),
      },
      sectionInOutManager: { goInSection },
      historyManager: { recordStep: vi.fn() },
      docCommandBus: { markGeometryDirty: vi.fn() },
    };

    const s1 = new PenStroke(project, {
      segments: [new PenStrokeSegment(new Vector(10, 10), 1), new PenStrokeSegment(new Vector(30, 20), 1)],
      color: new Color(255, 0, 0, 1),
    });
    const s2 = new PenStroke(project, {
      segments: [new PenStrokeSegment(new Vector(40, 15), 1), new PenStrokeSegment(new Vector(60, 30), 1)],
      color: new Color(255, 0, 0, 1),
    });
    const s3 = new PenStroke(project, {
      segments: [new PenStrokeSegment(new Vector(500, 500), 1), new PenStrokeSegment(new Vector(540, 520), 1)],
      color: new Color(0, 0, 255, 1),
    });
    for (const s of [s1, s2, s3]) project.stageManager.add(s);

    const refs = new AIObjectReferenceRegistry(project);

    const getAllNodes = loadBuiltInToolExecutor("get_all_nodes");
    const summaryResult = getAllNodes(project, { clusterPenStrokes: true, penStrokeClusterPadding: 30 }, refs, {});
    expect(summaryResult.objects).toEqual([]);
    expect(summaryResult.penStrokeSummary.count).toBe(3);
    expect(summaryResult.penStrokeSummary.clusters).toHaveLength(2);

    const [c1, c2] = summaryResult.penStrokeSummary.clusters;
    expect(c1.count).toBe(2);
    expect(c1.bounds).toEqual({ x: 10, y: 10, width: 50, height: 20 });
    expect(c2.count).toBe(1);

    const moveEntities = loadBuiltInToolExecutor("move_entities");
    const moveRes = moveEntities(
      project,
      {
        groupMoves: [
          { refs: c1.refs, x: 700, y: 100 },
          { refs: c2.refs, x: 700, y: 300 },
        ],
      },
      refs,
      {},
    );
    expect(moveRes.movedCount).toBe(3);
    expect(s1.collisionBox.getRectangle().location.x).toBe(700);
    expect(s1.collisionBox.getRectangle().location.y).toBe(100);
    expect(s2.collisionBox.getRectangle().location.x).toBe(730);
    expect(s2.collisionBox.getRectangle().location.y).toBe(105);
    expect(s3.collisionBox.getRectangle().location.x).toBe(700);
    expect(s3.collisionBox.getRectangle().location.y).toBe(300);

    const createSections = loadBuiltInToolExecutor("create_sections");
    const secRes = createSections(
      project,
      {
        sections: [
          { title: "组一", childRefs: c1.refs },
          { title: "组二", childRefs: c2.refs },
        ],
      },
      refs,
      {},
    );
    expect(secRes.createdCount).toBe(2);
    expect(secRes.sections.map((s: any) => s.text)).toEqual(["组一", "组二"]);
    expect(secRes.sections[0].childRefs).toHaveLength(2);
    expect(secRes.sections[1].childRefs).toHaveLength(1);
    expect(project.historyManager.recordStep).toHaveBeenCalledTimes(2);
  });

  it("caches bounds on move and refreshes spatial index and dirty state on replaceSegments", () => {
    const updateSpatialIndex = vi.fn();
    const markGeometryDirty = vi.fn();
    const mockProject: any = {
      stageManager: { updateSpatialIndex },
      docCommandBus: { markGeometryDirty },
    };
    const stroke = new PenStroke(mockProject, {
      segments: [
        new PenStrokeSegment(new Vector(0, 0), 0.8),
        new PenStrokeSegment(new Vector(40, 20), 0.8),
        new PenStrokeSegment(new Vector(80, 60), 0.8),
      ],
      color: new Color(255, 0, 0, 1),
      width: 6,
    });

    expect(stroke.getBoundsTuple()).toEqual([0, 0, 80, 60]);
    expect(stroke.isUniformPressure).toBe(true);
    const originalLines = [...stroke.collisionBox.shapes];

    stroke.move(new Vector(15, -5));
    expect(stroke.getBoundsTuple()).toEqual([15, -5, 95, 55]);
    // Line instances are updated in place without reallocating collisionBox.shapes
    expect(stroke.collisionBox.shapes[0]).toBe(originalLines[0]);
    expect(stroke.collisionBox.getRectangle().location.x).toBe(15);
    expect(stroke.collisionBox.getRectangle().location.y).toBe(-5);

    updateSpatialIndex.mockClear();
    markGeometryDirty.mockClear();
    stroke.replaceSegments([
      new PenStrokeSegment(new Vector(10, 10), 0.2),
      new PenStrokeSegment(new Vector(50, 90), 1.0),
    ]);
    expect(stroke.getBoundsTuple()).toEqual([10, 10, 50, 90]);
    expect(stroke.isUniformPressure).toBe(false);
    expect(stroke.maxPressure).toBe(1.0);
    expect(updateSpatialIndex).toHaveBeenCalledWith(stroke);
    expect(markGeometryDirty).toHaveBeenCalledWith(stroke);
  });
});
