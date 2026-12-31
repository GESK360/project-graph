// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Color, Vector } from "@graphif/data-structures";
import { Line, Rectangle } from "@graphif/shapes";
import { Settings } from "@/core/service/Settings";
import { MindMapDrag } from "@/core/service/controlService/controller/concrete/MindMapDrag";
import { AutoLayoutFastTree } from "@/core/service/controlService/autoLayoutEngine/autoLayoutFastTreeMode";
import { ControllerCuttingClass } from "@/core/service/controlService/controller/concrete/ControllerCutting";

vi.mock("@/core/Project", () => ({
  Project: class Project {},
  ProjectState: { Saved: 0, Stashed: 1, Unsaved: 2 },
  service: (id: string) => (target: { id?: string }) => {
    target.id = id;
    return target;
  },
}));
vi.mock("@/core/render/canvas2d/renderer", () => ({
  Renderer: { FONT_SIZE: 24, NODE_PADDING: 10, NODE_ROUNDED_RADIUS: 8 },
}));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    historySize: 500,
    mouseLeftMode: "selectAndMove",
    mouseRightDragBackground: "cut",
    showDebug: false,
    isEnableEntityCollision: false,
    sectionInitBorderStyle: "solid",
    textNodeInitBorderStyle: "solid",
    defaultEdgeLineType: "solid",
    defaultEdgeArrowType: "default",
    enableAutoEdgeWidth: false,
    hideSectionContentsWhenBigTitleActive: false,
    sectionBitTitleRenderType: "none",
    autoLayoutWhenSectionCollapseToggle: false,
  },
}));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => new Vector(80, 32),
  getTextSize: () => new Vector(80, 32),
}));
vi.mock("@/core/service/feedbackService/SoundService", () => ({
  SoundService: { play: { entityJumpSoundFile: vi.fn(), cuttingLineStart: vi.fn(), cuttingLineRelease: vi.fn() } },
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));

import { StageTableService } from "@/core/service/dataManageService/stageTableService/StageTableService";
import { ControllerLayerMovingClass } from "@/core/service/controlService/controller/concrete/ControllerEntityLayerMoving";
import { EntityMoveManager } from "@/core/stage/stageManager/concreteMethods/StageEntityMoveManager";
import { StageManager } from "@/core/stage/stageManager/StageManager";
import { HistoryManager } from "@/core/stage/stageManager/StageHistoryManager";
import { GraphMethods } from "@/core/stage/stageManager/basicMethods/GraphMethods";
import { SectionMethods } from "@/core/stage/stageManager/basicMethods/SectionMethods";
import { DeleteManager } from "@/core/stage/stageManager/concreteMethods/StageDeleteManager";
import { NodeConnector } from "@/core/stage/stageManager/concreteMethods/StageNodeConnector";
import { StageObjectColorManager } from "@/core/stage/stageManager/concreteMethods/StageObjectColorManager";
import { SectionInOutManager } from "@/core/stage/stageManager/concreteMethods/StageSectionInOutManager";
import { SectionPackManager } from "@/core/stage/stageManager/concreteMethods/StageSectionPackManager";
import { StageSyncAssociationManager } from "@/core/stage/stageManager/concreteMethods/StageSyncAssociationManager";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { DashboardNode } from "@/core/stage/stageObject/entity/DashboardNode";
import { createDefaultTableData } from "@/types/table";
import { DocCommandBus } from "./DocCommandBus";
import { DocClient, type DocChangeSet } from "./DocClient";
import { insertHeaderGrid, extendHeaderGrid } from "@/core/stage/stageManager/concreteMethods/HeaderGrid";
import {
  HeaderTableNode,
  insertHeaderTable,
  dropTableBranch,
  dropTableNodes,
  constrainTableDrag,
  projectIntoTable,
} from "@/core/stage/stageObject/entity/HeaderTableNode";
import { formatText } from "@/core/stage/stageObject/entity/TextFormatting";
import { TableInteraction, tableButtons } from "@/core/service/controlService/controller/TableInteraction";

function createM2Harness() {
  const services = new Map<string, unknown>();
  const project: any = {
    stage: [],
    sectionMoveDepth: 0,
    tags: [],
    references: { sections: {}, files: [] },
    attachments: new Map<string, Blob>(),
    addAttachment: (data: Blob, id: string = crypto.randomUUID()) => {
      project.attachments.set(id, data);
      return id;
    },
    table: createDefaultTableData(),
    projectState: 0,
    isSqliteV3: false,
    v3DocId: null,
    v3Revision: 0,
    stageRevision: 0,
    bumpStageRevision: () => {
      project.stageRevision++;
    },
    renderer: { frameIndex: 0, w: 1200, h: 800, tick: vi.fn() },
    effects: { addEffect: vi.fn(), addMoveShadow: vi.fn() },
    sectionCollisionSolver: { solveOverlaps: vi.fn() },
    stageStyleManager: { currentStyle: { CollideBoxSelected: Color.Green } },
    emit: vi.fn(),
    loop: vi.fn(),
    getService: (id: string) => services.get(id),
  };

  project.docCommandBus = new DocCommandBus(project);
  const register = <T>(id: string, instance: T): T => {
    services.set(id, instance);
    project[id] = instance;
    return instance;
  };
  register("sectionMethods", new SectionMethods(project));
  register("graphMethods", new GraphMethods(project));
  register("stageManager", new StageManager(project));
  register("syncAssociationManager", new StageSyncAssociationManager(project));
  register("sectionInOutManager", new SectionInOutManager(project));
  register("sectionPackManager", new SectionPackManager(project));
  register("deleteManager", new DeleteManager(project));
  register("nodeConnector", new NodeConnector(project));
  register("stageObjectColorManager", new StageObjectColorManager(project));
  register("stageTable", new StageTableService(project));
  register("historyManager", new HistoryManager(project));
  return project;
}

describe("SQLite command queue", () => {
  afterEach(() => vi.restoreAllMocks());

  function setupWrites() {
    const project = createM2Harness();
    Object.assign(project, { isSqliteV3: true, v3DocId: "test-document" });
    vi.spyOn(DocClient, "isAvailable").mockReturnValue(true);
    const changes: DocChangeSet = {
      docId: project.v3DocId,
      canonicalPath: "",
      revision: 1,
      originWindow: "test",
      source: "command",
      dirtyEntities: [],
      deletedEntityUuids: [],
      dirtyEdges: [],
      deletedEdgeUuids: [],
      dirtyAssociations: [],
      deletedAssociationUuids: [],
      dirtyCells: [],
      deletedCells: [],
      schemaChanged: false,
      metadataChanged: false,
      canUndo: false,
      canRedo: false,
      undoCursor: 0,
    };
    const apply = vi.spyOn(DocClient, "applyCommands").mockResolvedValue(changes);
    const bus: DocCommandBus = project.docCommandBus;
    const writeCache = () =>
      bus.dispatchCommands([{ type: "update_formula_cache_batch", entries: [] }], {
        label: "formula_cache_sync",
        recordHistory: false,
        emitStageCommit: false,
      });
    return { project, bus, changes, apply, writeCache };
  }

  it("persists dashboard dimensions on resize without recalculating chart data on each mouse move", async () => {
    const { project, bus, apply } = setupWrites();
    const node = new DashboardNode(project, { title: "Sales" });
    project.stageManager.add(node);
    bus.commitDirtyStep();
    await bus.flush();
    const revision = project.stageRevision;
    node.resizeHandle(new Vector(20, 10));
    node.resizeHandle(new Vector(40, 30));
    expect(project.stageRevision).toBe(revision);
    bus.commitDirtyStep();
    await bus.flush();
    expect(apply.mock.calls[1][0].commands).toMatchObject([
      { type: "upsert_entities", touchUpdatedAt: false, entities: [{ uuid: node.uuid, w: 520, h: 360 }] },
    ]);
  });

  it("commits a batch move without reading rich text or scanning the stage for each node", async () => {
    const { project, bus, apply } = setupWrites();
    const nodes = Array.from({ length: 1500 }, () => new TextNode(project, { text: "move" }));
    project.stage.push(...nodes);
    project.stageManager.rebuildAllIndexes();
    const lookup = vi.spyOn(project.stage, "indexOf");
    const details = vi.spyOn(nodes[0], "details", "get");
    for (const node of nodes) bus.markGeometryDirty(node);
    bus.commitDirtyStep();
    await bus.flush();
    const command = apply.mock.calls[0][0].commands[0];
    expect(command.type === "move_entities" && command.moves.length).toBe(nodes.length);
    expect(lookup.mock.calls.length).toBe(0);
    expect(details).not.toHaveBeenCalled();
  });

  it("preserves pending canvas edits and the stage revision during a cache-only write", async () => {
    const { project, bus, apply, writeCache } = setupWrites();
    project.stageManager.add(new TextNode(project, { text: "pending" }));
    bus.scheduleDebouncedCommit({ label: "edit" });
    const revision = project.stageRevision;
    writeCache();
    const pending = bus.hasPendingDirty();
    const afterCache = project.stageRevision;
    await bus.flush();
    expect(pending).toBe(true);
    expect(afterCache).toBe(revision);
    expect(apply.mock.calls.map(([request]) => request.label)).toEqual(["formula_cache_sync", "edit"]);
    expect(bus.hasPendingDirty()).toBe(false);
  });

  it("flush waits for formula entries queued while the preceding edit is being applied", async () => {
    const { project, bus, changes, apply, writeCache } = setupWrites();
    apply.mockResolvedValueOnce({ ...changes, schemaChanged: true }).mockResolvedValueOnce({ ...changes, revision: 2 });
    vi.spyOn(project.stageTable, "onDocChangeSetApplied").mockImplementationOnce(writeCache);
    project.stageManager.add(new TextNode(project, { text: "changed" }));
    bus.commitDirtyStep();
    await bus.flush();
    expect(apply).toHaveBeenCalledTimes(2);
    expect(project.v3Revision).toBe(2);
  });
});

describe("DocCommandBus & M2 row-level undo/redo performance and semantic updatedAt rules", () => {
  it("keeps identity, selection, edges and children through type changes and undo", async () => {
    const project = createM2Harness();
    const stage = project.stageManager;
    const node = new TextNode(project, { text: "Topic", outlineMarked: true, borderStyle: "dashed" });
    const target = new TextNode(project, { text: "End" });
    stage.add(node);
    stage.add(target);
    const edge = new LineEdge(project, { associationList: [node, target] });
    stage.add(edge);
    node.isSelected = true;
    project.historyManager.recordStep();
    const convert = (kind: string) => {
      project.sectionPackManager.convertNodes([stage.get(node.uuid)], kind, kind);
      const current = stage.get(node.uuid);
      expect(current.isSelected).toBe(true);
      expect(current.outlineMarked).toBe(true);
      expect(current.borderStyle).toBe("dashed");
      expect(stage.get(edge.uuid).source).toBe(current);
      return current;
    };
    const section = convert("sectionNode");
    expect(section).toBeInstanceOf(Section);
    const child = new TextNode(project, { text: "Child" });
    stage.add(child);
    project.sectionInOutManager.goInSection([child], section);
    project.historyManager.recordStep();
    const table = convert("headerGrid");
    expect(table).toBeInstanceOf(HeaderTableNode);
    expect(table.grid.title).toBe("Topic");
    expect(table.grid.members).toEqual([{ uuid: child.uuid, row: 1, column: 1 }]);
    expect(child.parentSection).toBeNull();
    expect(convert("sectionNode").children.map((n: TextNode) => n.uuid)).toEqual([child.uuid]);
    expect(convert("normalNode").text).toBe("Topic");
    expect(stage.get(child.uuid)).toBe(child);
    expect(child.parentSection).toBeNull();
    await project.docCommandBus.undo();
    expect(stage.get(node.uuid)).toBeInstanceOf(Section);
    expect(stage.get(child.uuid).parentSection).toBe(stage.get(node.uuid));
    await project.docCommandBus.undo();
    expect(stage.get(node.uuid)).toBeInstanceOf(HeaderTableNode);
    expect(stage.get(edge.uuid).source).toBe(stage.get(node.uuid));
    expect(stage.get(node.uuid).grid.members).toHaveLength(1);
  });
  it("moves a fork as one block inside a section, keeping both relative vectors, ports and undo", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    project.stageManager.add(new Section(project, { children: [table] }));
    table.resize("column", 1, 940);
    table.resize("row", 1, 480);
    const cell = { row: 1, column: 1 };
    const add = (text: string, x: number, y: number) => {
      const node = new TextNode(project, { text });
      project.stageManager.add(node);
      projectIntoTable(project, table.bounds(cell).location.add(new Vector(x, y)), [node]);
      return node;
    };
    const upper = add("燃烧反应", 440, 100);
    const root = add("…", 150, 175);
    const lower = add("取代反应", 440, 250);
    const loose = add("独立", 750, 300);
    const edges = [upper, lower].map((child) => LineEdge.fromTwoEntity(project, root, child));
    for (const edge of edges) {
      edge.sourceRectangleRate = new Vector(1, 0.5);
      edge.targetRectangleRate = new Vector(0, 0.5);
      project.stageManager.add(edge);
    }
    const positions = () => [root, upper, lower, loose].map((node) => node.rectangle.location.clone());
    const vectors = () => edges.map((edge) => edge.target.geometryCenter.subtract(edge.source.geometryCenter));
    const before = positions();
    const offsets = vectors();
    project.historyManager.recordStep();
    table.compact();
    expect(root.rectangle.left).toBeCloseTo(table.bounds(cell).left + 10);
    expect(upper.rectangle.top).toBeCloseTo(table.bounds(cell).top + 10);
    expect(loose.rectangle.left).toBeCloseTo(Math.max(upper.rectangle.right, lower.rectangle.right) + 10);
    expect(vectors()).toEqual(offsets);
    expect(edges[0].sourceRectangleRate).toEqual(new Vector(1, 0.5));
    expect(edges[1].targetRectangleRate).toEqual(new Vector(0, 0.5));
    const after = positions();
    table.compact();
    expect(positions()).toEqual(after);
    await project.docCommandBus.undo();
    expect(positions()).toEqual(before);
    await project.docCommandBus.redo();
    expect(positions()).toEqual(after);
    expect(vectors()).toEqual(offsets);
  });

  it("keeps cross-cell endpoints fixed when compacting a split table", () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    const cell = { row: 2, column: 2 };
    table.splitCell(cell, 2, 2);
    table.resize("column", 2, 800);
    table.resize("row", 2, 450);
    const nodes = [cell, { ...cell, part: 3 }, { row: 1, column: 1 }].map((address) => {
      const node = new TextNode(project, { text: "A" });
      project.stageManager.add(node);
      projectIntoTable(project, table.bounds(address).center, [node]);
      return node;
    });
    project.stageManager.add(LineEdge.fromTwoEntity(project, nodes[0], nodes[1]));
    project.stageManager.add(LineEdge.fromTwoEntity(project, nodes[1], nodes[2]));
    const before = nodes.map((node) => node.rectangle.location.clone());
    table.compact();
    expect(nodes.map((node) => node.rectangle.location)).toEqual(before);
  });

  it("packs each cell independently, shrinks slack and restores all positions with one undo", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    const cell = { row: 1, column: 1 };
    table.splitCell(cell, 2, 2);
    table.resize("column", 1, 1300);
    table.resize("row", 1, 700);
    const other = { ...cell, part: 3 };
    const add = (address: typeof cell, x: number, y: number) => {
      const node = new TextNode(project, { text: "A" });
      project.stageManager.add(node);
      node.moveTo(table.bounds(address).location.add(new Vector(x, y)));
      table.place(node, address);
      return node;
    };
    const b = add(cell, 315, 80);
    const a = add(cell, 140, 80);
    const c = add(other, 150, 120);
    const original = [a, b, c].map((n) => n.rectangle.location);
    const members = structuredClone(table.grid.members);
    project.historyManager.recordStep();
    table.compact();
    expect(table.grid.members).toEqual(members);
    expect(table.grid.columns[1].size).toBeLessThan(1300);
    expect(table.grid.rows[1].size).toBeLessThan(700);
    expect(a.rectangle.location).toEqual(table.bounds(cell).location.add(Vector.same(10)));
    expect(b.rectangle.left).toBeCloseTo(a.rectangle.right + 10);
    expect(c.rectangle.location).toEqual(table.bounds(other).location.add(Vector.same(10)));
    await project.docCommandBus.undo();
    expect([a, b, c].map((n) => n.rectangle.location)).toEqual(original);
    expect(table.grid.columns[1].size).toBe(1300);
  });
  it("targets a single subcell, preserving offsets on resize, insertion, merge and undo", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    project.renderer.transformView2World = (v: Vector) => v;
    const table = insertHeaderTable(project);
    const control = new TableInteraction(project);
    const cell = { row: 1, column: 1 };
    const original = table.bounds(cell);
    const adjacent = table.bounds({ row: 2, column: 1 });
    const target = control.contextAt(original.center);
    expect(target?.cell).toEqual(cell);
    expect(table.activeCell).toEqual(cell);
    table.splitCell(cell, 2, 2);
    expect(table.bounds({ row: 2, column: 1 })).toEqual(adjacent);
    expect(table.bounds(cell).size).toEqual(original.size.multiply(0.5));
    const corner = { ...cell, part: 3 };
    const child = new TextNode(project, { text: "Child" });
    project.stageManager.add(child);
    projectIntoTable(project, table.bounds(corner).center, [child]);
    expect(table.membersAt(cell)).toHaveLength(0);
    expect(table.membersAt(corner)[0]).toBe(child);
    const local = child.rectangle.location.subtract(table.bounds(corner).location);
    table.resize("column", 1, 470);
    table.resize("row", 1, 270);
    expect(child.rectangle.location.subtract(table.bounds(corner).location)).toEqual(local);
    expect(control.contextAt(child.rectangle.center)?.onMember).toBe(true);
    table.extend("row", 1);
    const moved = { ...corner, row: 2 };
    expect(table.cellAt(child.rectangle.center)).toEqual(moved);
    expect(table.membersAt(moved)[0]).toBe(child);
    table.splitCell(moved, 1, 1);
    expect(table.cellAt(child.rectangle.center)).toEqual({ row: 2, column: 1 });
    await project.docCommandBus.undo();
    expect(table.cellAt(child.rectangle.center)).toEqual(moved);
    await project.docCommandBus.undo();
    expect(table.cellAt(child.rectangle.center)).toEqual(corner);
    table.selectHeaders("row", { selected: new Set([1, 3]), anchor: 1 });
    control.contextAt(table.bounds({ row: 3, column: 0 }).center);
    expect(table.selectedHeaders).toHaveLength(2);
    control.contextAt(table.bounds({ row: 0, column: 1 }).center);
    expect(table.selectedHeaders).toEqual([{ row: 0, column: 1 }]);
  });
  it("measures all lines of corner, row and column titles, including after manual resizing", () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    for (const cell of [
      { row: 0, column: 0 },
      { row: 0, column: 2 },
      { row: 1, column: 0 },
    ]) {
      table.setTitle(cell, "A\nB\nC\nD\nE");
      table.resize("row", cell.row, 42);
      expect(table.bounds(cell).height).toBeGreaterThanOrEqual(150);
      expect(table.title(cell).split("\n")).toHaveLength(5);
    }
  });
  it("keeps plus buttons in world coordinates and only moves the row when dragging its label", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 2 };
    project.renderer.transformWorld2View = (p: Vector) => p.multiply(2);
    project.renderer.transformView2World = (p: Vector) => p.divide(2);
    const table = insertHeaderTable(project);
    const control = new TableInteraction(project);
    const plus = tableButtons(project, table).column;
    expect(plus).toEqual(table.rectangle.rightTop.add(new Vector(16, 13)).multiply(2));
    expect(control.cursor(plus.add(new Vector(16, 0)))).toBe("pointer");
    table.setTitle({ row: 1, column: 0 }, "任务");
    const pos = (row: number) => table.bounds({ row, column: 0 }).center.multiply(2);
    const node = new TextNode(project, { text: "A" });
    project.stageManager.add(node);
    projectIntoTable(project, table.bounds({ row: 1, column: 1 }).center, [node]);
    const start = node.rectangle.location;
    const origin = table.origin.clone();
    expect(control.down(pos(1))).toBe(true);
    expect(table.isSelected).toBe(false);
    expect(table.selectedAxis).toBe("row");
    control.move(pos(3));
    control.up(pos(3));
    expect(table.origin).toEqual(origin);
    expect(table.grid.rows[3].title).toBe("任务");
    expect(table.grid.members[0].row).toBe(3);
    expect(node.rectangle.location).toEqual(start.add(new Vector(0, 260)));
    project.stageManager.deleteSelectedStageObjects();
    expect(table.grid.rows).toHaveLength(3);
    expect(project.stageManager.get(node.uuid)).toBeUndefined();
    await project.docCommandBus.undo();
    expect(table.grid.rows).toHaveLength(4);
    expect(table.grid.members[0]).toMatchObject({ row: 3, uuid: node.uuid });
    expect(project.stageManager.get(node.uuid)).toBeInstanceOf(TextNode);
  });

  it("inserts multiple rows or columns at a gap, retaining order, sizes, membership and undo", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    project.renderer.transformWorld2View = project.renderer.transformView2World = (v: Vector) => v;
    project.curveRenderer = { renderSolidLine: vi.fn() };
    project.shapeRenderer = { renderCircle: vi.fn() };
    const table = insertHeaderTable(project);
    table.extend("row");
    table.extend("column");
    table.extend("column");
    for (let index = 1; index <= 4; index++) {
      table.setTitle({ row: index, column: 0 }, "R" + index);
      table.setTitle({ row: 0, column: index }, "C" + index);
    }
    table.resize("row", 3, 200);
    table.resize("column", 2, 320);
    const occupant = new TextNode(project, { text: "R3 C2" });
    project.stageManager.add(occupant);
    projectIntoTable(project, table.bounds({ row: 3, column: 2 }).center, [occupant]);
    const control = new TableInteraction(project);
    const row = (i: number) => table.bounds({ row: i, column: 0 }).center;
    const col = (i: number) => table.bounds({ row: 0, column: i }).center;
    const pick = (point: Vector, modifiers: MouseEventInit = {}) => {
      expect(control.down(point, modifiers)).toBe(true);
      control.up(point);
    };
    const rows = () => table.grid.rows.slice(1).map((r) => r.title);
    const columns = () => table.grid.columns.slice(1).map((c) => c.title);
    pick(row(3));
    pick(row(1), { ctrlKey: true });
    expect(table.selectedHeaders).toHaveLength(2);
    const after4 = row(4).add(new Vector(0, 30));
    control.down(row(3));
    control.move(after4);
    control.renderGuide();
    expect(project.curveRenderer.renderSolidLine).toHaveBeenLastCalledWith(
      table.rectangle.leftBottom,
      table.rectangle.rightBottom,
      Color.Green,
      2,
    );
    control.up(after4);
    expect(rows()).toEqual(["R2", "R4", "R1", "R3"]);
    expect(table.grid.rows[4].size).toBe(200);
    expect(table.grid.members[0]).toMatchObject({ row: 4, column: 2 });
    expect(table.selectedHeaders).toEqual([
      { row: 3, column: 0 },
      { row: 4, column: 0 },
    ]);
    pick(col(2), { ctrlKey: true });
    expect(table.selectedHeaders).toEqual([{ row: 0, column: 2 }]);
    pick(col(3), { shiftKey: true });
    const before1 = col(1).subtract(new Vector(20, 0));
    control.down(col(2));
    control.move(before1);
    control.renderGuide();
    expect(project.curveRenderer.renderSolidLine).toHaveBeenLastCalledWith(
      new Vector(table.xs[1], table.rectangle.top),
      new Vector(table.xs[1], table.rectangle.bottom),
      Color.Green,
      2,
    );
    control.up(before1);
    expect(columns()).toEqual(["C2", "C3", "C1", "C4"]);
    expect(table.grid.columns[1].size).toBe(320);
    expect(table.grid.members[0]).toMatchObject({ row: 4, column: 1 });
    expect(table.bounds({ row: 4, column: 1 }).isPointIn(occupant.rectangle.center)).toBe(true);
    project.stageManager.deleteSelectedStageObjects();
    expect(columns()).toEqual(["C1", "C4"]);
    await project.docCommandBus.undo();
    expect(columns()).toEqual(["C2", "C3", "C1", "C4"]);
    await project.docCommandBus.undo();
    expect(columns()).toEqual(["C1", "C2", "C3", "C4"]);
    expect(table.grid.members[0]).toMatchObject({ row: 4, column: 2 });
    await project.docCommandBus.undo();
    expect(rows()).toEqual(["R1", "R2", "R3", "R4"]);
    expect(table.grid.members[0]).toMatchObject({ row: 3, column: 2 });
  });

  it("cuts only the crossed headers, closes gaps with the original widths and leaves the body border harmless", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    table.resize("column", 1, 340);
    const node = new TextNode(project, { text: "保留" });
    project.stageManager.add(node);
    projectIntoTable(project, table.bounds({ row: 2, column: 2 }).center, [node]);
    const before = node.rectangle.location;
    const header = table.bounds({ row: 0, column: 1 }).center;
    const cut = table.cutHeaders(new Line(header.subtract(new Vector(0, 80)), header.add(new Vector(0, 45))));
    expect(cut).toEqual([{ row: 0, column: 1 }]);
    project.controller = { setCursorName: vi.fn(), penStrokeControl: { isAdjusting: false } };
    project.renderer.transformView2World = (pt: Vector) => pt;
    project.stageStyleManager.currentStyle.effects = { warningShadow: Color.Green };
    const cutter = new ControllerCuttingClass(project);
    const slash = (from: Vector, to: Vector) => {
      cutter.mousedown(new MouseEvent("mousedown", { button: 2, clientX: from.x, clientY: from.y }));
      cutter.mouseup(new MouseEvent("mouseup", { button: 2, clientX: to.x, clientY: to.y }));
    };
    slash(header.subtract(new Vector(0, 80)), header.add(new Vector(0, 45)));
    expect(table.grid.columns).toHaveLength(2);
    expect(node.rectangle.location).toEqual(before.subtract(new Vector(340, 0)));
    expect(table.grid.members[0].column).toBe(1);
    const p = table.rectangle.rightBottom;
    expect(table.cutHeaders(new Line(p.subtract(Vector.same(20)), p.add(Vector.same(20))))).toEqual([]);
    const corner = table.bounds({ row: 0, column: 0 }).center;
    expect(table.cutHeaders(new Line(corner.subtract(new Vector(150, 0)), corner.add(new Vector(300, 0))))).toEqual([
      { row: 0, column: 0 },
    ]);
    slash(corner.subtract(new Vector(150, 0)), corner.add(new Vector(300, 0)));
    cutter.dispose();
    expect(project.stage).toHaveLength(0);
    await project.docCommandBus.undo();
    expect(project.stageManager.get(table.uuid).grid.members).toEqual([{ row: 2, column: 1, uuid: node.uuid }]);
    expect(project.stageManager.get(node.uuid)).toBeInstanceOf(TextNode);
  });

  it("blocks ordinary entry, allows Alt projection, separates colliding members and grows and shrinks during edit", () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    const point = table.bounds({ row: 1, column: 1 }).center;
    const a = new TextNode(project, { text: "卡片" });
    const b = new TextNode(project, { text: "另一张" });
    project.stageManager.add(a);
    project.stageManager.add(b);
    a.moveTo(point);
    constrainTableDrag(project, [a], new Map([[a, new Vector(-900, 0)]]));
    expect(a.rectangle.right).toBeLessThan(table.rectangle.left);
    expect(table.grid.members).toHaveLength(0);
    projectIntoTable(project, point, [a]);
    projectIntoTable(project, point, [b]);
    expect(table.grid.members).toHaveLength(2);
    expect(a.rectangle.isCollideWith(b.rectangle)).toBe(false);
    const width = table.grid.columns[1].size;
    b.rectangle.size = new Vector(500, 52);
    table.settle(b, "edit");
    expect(table.grid.columns[1].size).toBeGreaterThan(500);
    b.rectangle.size = new Vector(60, 52);
    table.settle(b, "edit");
    expect(table.grid.columns[1].size).toBeLessThanOrEqual(width);
  });

  it("fits the entire cell after a branch expands past its top and left edges, preserving sibling positions", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    const cell = { row: 2, column: 1 };
    const adjacent = { row: 3, column: 2 };
    const [root, first, second, third, neighbour] = ["root", "first", "second", "third", "other"].map((text) => {
      const node = new TextNode(project, { text });
      project.stageManager.add(node);
      return node;
    });
    const original = table.bounds(cell);
    projectIntoTable(project, original.center, [root]);
    projectIntoTable(project, table.bounds(adjacent).center, [neighbour]);
    const neighbourOffset = neighbour.rectangle.location.subtract(table.bounds(adjacent).location);
    table.inheritCell(root, first);
    table.inheritCell(first, second);
    const positions = [new Vector(-42, 42), new Vector(200, -50), new Vector(200, 42), new Vector(200, 134)];
    const branch = [root, first, second, third];
    branch.forEach((item, i) => item.moveTo(original.location.add(positions[i])));
    dropTableBranch(project, original.center, [third]);
    const assertFits = () => {
      const current = table.bounds(cell);
      for (const [i, item] of branch.entries()) {
        const box = item.rectangle;
        expect(box.left).toBeGreaterThanOrEqual(current.left + 10);
        expect(box.top).toBeGreaterThanOrEqual(current.top + 10);
        expect(box.bottom).toBeLessThanOrEqual(current.bottom - 10);
        expect(box.right).toBeLessThanOrEqual(current.right - 10);
        expect(box.location.subtract(root.rectangle.location)).toEqual(positions[i].subtract(positions[0]));
      }
      expect(neighbour.rectangle.location.subtract(table.bounds(adjacent).location)).toEqual(neighbourOffset);
    };
    assertFits();
    const after = root.rectangle.location.clone();
    project.historyManager.recordStep();
    table.fitContents();
    expect(root.rectangle.location).toEqual(after);
    await project.docCommandBus.undo();
    expect(table.grid.members).toHaveLength(2);
    await project.docCommandBus.redo();
    expect(table.grid.members).toHaveLength(5);
    assertFits();
    for (const node of branch) node.move(new Vector(-60, -90));
    table.settle(second, "edit");
    assertFits();
  });

  it.each(["ordinary", "preserve", "align"] as const)(
    "isolates a %s drag inside a grouped table cell",
    async (mode) => {
      const project = createM2Harness();
      project.camera = { location: Vector.getZero(), currentScale: 1 };
      project.entityMoveManager = new EntityMoveManager(project);
      project.autoLayoutFastTree = new AutoLayoutFastTree(project);
      const table = insertHeaderTable(project);
      table.resize("row", 1, 500);
      const group = new Section(project, { text: "Group", children: [table] });
      project.stageManager.add(group);
      const moving = new TextNode(project, { text: "left" });
      const peer = new TextNode(project, { text: "right" });
      const below = new TextNode(project, { text: "below" });
      project.stageManager.add(moving);
      project.stageManager.add(peer);
      project.stageManager.add(below);
      const cell = table.bounds({ row: 1, column: 1 });
      projectIntoTable(project, cell.center, [moving]);
      projectIntoTable(project, table.bounds({ row: 1, column: 2 }).center, [peer]);
      projectIntoTable(project, table.bounds({ row: 2, column: 1 }).center, [below]);
      expect(moving.parentSection).toBe(group);
      project.stageManager.add(
        new LineEdge(project, {
          associationList: [group, peer],
          sourceRectangleRate: new Vector(0.5, 0.99),
          targetRectangleRate: new Vector(0.5, 0.01),
        }),
      );
      project.stageManager.clearSelectAll();
      moving.isSelected = true;
      // 模拟打开已有文件，另一格的节点还在格内，但距离底边不足 10。
      const right = table.bounds({ row: 1, column: 2 });
      peer.moveTo(new Vector(peer.rectangle.left, right.bottom - peer.rectangle.height - 2));
      project.docCommandBus.resetBaseline();
      const initial = moving.rectangle.center;
      const otherPositions = [peer.rectangle.clone(), below.rectangle.clone()];
      const bounds = table.rectangle.clone();
      const check = () => {
        expect([peer.rectangle, below.rectangle]).toEqual(otherPositions);
        expect(table.rectangle).toEqual(bounds);
      };
      Settings.persistentDragToConnectMindMap = mode === "preserve";
      Settings.persistentDragToConnectMindMapAligned = mode === "align";
      Settings.isEnableEntityCollision = true;
      try {
        const delta = new Vector(20, -80);
        if (mode === "ordinary") {
          const starts = new Map([[moving, moving.rectangle.location.clone()]]);
          project.entityMoveManager.moveSelectedEntities(delta);
          const withinTableCell = constrainTableDrag(project, [moving], starts);
          project.historyManager.recordStep("", { withinTableCell });
        } else {
          new MindMapDrag(project, moving, initial, mode).drop(initial.add(delta));
        }
        check();
        expect(moving.rectangle.center).toEqual(initial.add(delta));
        await project.docCommandBus.undo();
        check();
        expect(moving.rectangle.center).toEqual(initial);
        await project.docCommandBus.redo();
        check();
        expect(moving.rectangle.center).toEqual(initial.add(delta));
      } finally {
        Settings.persistentDragToConnectMindMap = false;
        Settings.persistentDragToConnectMindMapAligned = false;
        Settings.isEnableEntityCollision = false;
      }
    },
  );

  it("keeps a crowded cell from expanding during an ordinary drag", () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    project.stageManager.add(new Section(project, { children: [table] }));
    const cell = table.bounds({ row: 1, column: 1 });
    const [moving, other, below] = ["left", "right", "below"].map((text) => {
      const node = new TextNode(project, { text });
      project.stageManager.add(node);
      return node;
    });
    projectIntoTable(project, cell.center.add(new Vector(-65, 0)), [moving]);
    projectIntoTable(project, cell.center.add(new Vector(65, 0)), [other]);
    projectIntoTable(project, table.bounds({ row: 2, column: 1 }).center, [below]);
    const start = moving.rectangle.location.clone();
    const before = below.rectangle.clone();
    moving.move(new Vector(65, 0));
    const withinTableCell = constrainTableDrag(project, [moving], new Map([[moving, start]]));
    project.historyManager.recordStep("", { withinTableCell });
    expect(table.bounds({ row: 1, column: 1 })).toEqual(cell);
    expect(below.rectangle).toEqual(before);
    expect(moving.rectangle.isCollideWith(other.rectangle)).toBe(false);
  });

  it.each(["tree", "mind map"])("stops a %s drag at a split cell boundary even across a link", (mode) => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    project.entityMoveManager = new EntityMoveManager(project);
    const table = insertHeaderTable(project);
    project.stageManager.add(new Section(project, { children: [table] }));
    table.resize("row", 1, 500);
    const cell = { row: 1, column: 1 };
    table.splitCell(cell, 2, 1);
    const top = table.bounds(cell);
    const bottom = table.bounds({ ...cell, part: 1 });
    const [root, child, peer] = [
      top.center.add(new Vector(-60, 0)),
      top.center.add(new Vector(60, 0)),
      bottom.center,
    ].map((point) => {
      const node = new TextNode(project, { text: "node" });
      project.stageManager.add(node);
      projectIntoTable(project, point, [node]);
      return node;
    });
    project.stageManager.add(LineEdge.fromTwoEntity(project, root, child));
    project.stageManager.add(LineEdge.fromTwoEntity(project, child, peer));
    project.stageManager.clearSelectAll();
    root.isSelected = true;
    const dest = new Vector(root.rectangle.center.x, top.bottom - 1);
    if (mode === "tree") project.entityMoveManager.moveEntitiesWithChildren(dest.subtract(root.rectangle.center));
    else new MindMapDrag(project, root, root.rectangle.center).drop(dest);
    expect(root.rectangle.bottom).toBe(top.bottom - 10);
    expect(child.rectangle.bottom).toBe(root.rectangle.bottom);
    expect(peer.rectangle.center).toEqual(bottom.center);
    expect(table.membersAt({ ...cell, part: 1 })).toEqual([peer]);
    expect(table.bounds(cell)).toEqual(top);
  });

  it("continues mind map dragging into, within, and out of a table", () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    project.entityMoveManager = new EntityMoveManager(project);
    const table = insertHeaderTable(project);
    const node = new TextNode(project, { text: "思维导图" });
    node.moveTo(new Vector(-700, 0));
    project.stageManager.add(node);
    Settings.persistentDragToConnectMindMap = true;
    try {
      const drag = (dest: Vector) => new MindMapDrag(project, node, node.rectangle.center).drop(dest);
      drag(table.bounds({ row: 1, column: 1 }).center);
      expect(table.grid.members).toEqual([{ row: 1, column: 1, uuid: node.uuid }]);
      drag(table.bounds({ row: 2, column: 2 }).center);
      expect(table.grid.members).toEqual([{ row: 2, column: 2, uuid: node.uuid }]);
      drag(new Vector(1100, 1100));
      expect(table.grid.members).toEqual([]);
      expect(node.rectangle.center).toEqual(new Vector(1100, 1100));
    } finally {
      Settings.persistentDragToConnectMindMap = false;
    }
  });

  it("edits only headers, resizes columns by dragging and appends an empty row using the plus button", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    project.renderer.transformWorld2View = project.renderer.transformView2World = (v: Vector) => v;
    project.canvas = { viewToClient: (v: Vector) => v, viewToClientScale: () => new Vector(1, 1) };
    project.inputElement = { textarea: vi.fn().mockResolvedValue("任务\n安排") };
    const table = insertHeaderTable(project);
    const control = new TableInteraction(project);
    const add = tableButtons(project, table).row;
    const rows = table.grid.rows.length;
    expect(control.down(add)).toBe(true);
    expect(control.up(add)).toBe(true);
    expect(table.grid.rows).toHaveLength(rows + 1);
    const divider = new Vector(table.xs[2], table.origin.y + 15);
    const width = table.grid.columns[1].size;
    expect(control.cursor(divider)).toBe("col-resize");
    expect(control.down(divider)).toBe(true);
    const end = divider.add(new Vector(52, 0));
    control.move(end);
    control.up(end);
    expect(table.grid.columns[1].size).toBe(width + 52);
    const header = { row: 1, column: 0 };
    expect(control.down(table.bounds(header).center)).toBe(true);
    expect(control.up(table.bounds(header).center)).toBe("title");
    expect(control.doubleClick(table.bounds(header).center)).toBe(true);
    await Promise.resolve();
    expect(table.title(header)).toBe("任务\n安排");
    expect(control.doubleClick(table.bounds({ row: 1, column: 1 }).center)).toBe(false);
    expect(project.inputElement.textarea).toHaveBeenCalledTimes(1);
    expect(table.grid.members).toEqual([]);
  });

  it("stores one independent header table with empty cells, moves dropped nodes and restores history", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    const table = insertHeaderTable(project);
    expect(project.stage).toHaveLength(1);
    expect(table).toBeInstanceOf(HeaderTableNode);
    expect(table).not.toBeInstanceOf(Section);
    expect(table.grid.members).toEqual([]);
    const header = { row: 0, column: 1 },
      body = { row: 1, column: 1 };
    table.setTitle(header, "主题");
    expect(project.stageManager.findEntityByLocation(table.bounds(header).center)).toBe(table);
    expect(project.stageManager.findEntityByLocation(table.bounds(body).center)).toBeNull();
    table.extend("row");
    expect(table.grid.rows).toHaveLength(5);
    await project.docCommandBus.undo();
    expect(table.grid.rows).toHaveLength(4);
    table.extend("column");
    expect(table.grid.columns).toHaveLength(4);
    const node = new TextNode(project, { text: "卡片" });
    project.stageManager.add(node);
    project.historyManager.recordStep();
    dropTableNodes(project, table.bounds(header).center, [node]);
    expect(table.grid.members).toHaveLength(0);
    dropTableNodes(project, table.bounds(body).center, [node]);
    project.historyManager.recordStep();
    expect(table.grid.members).toEqual([{ uuid: node.uuid, ...body }]);
    const pt = node.rectangle.location.clone();
    table.move(new Vector(50, 20));
    expect(node.rectangle.location).toEqual(pt.add(new Vector(50, 20)));
    table.resize("column", 0, 210);
    expect(node.rectangle.location).toEqual(pt.add(new Vector(100, 20)));
    project.historyManager.recordStep();
    node.moveTo(new Vector(1500, 500));
    dropTableNodes(project, node.rectangle.center, [node]);
    project.historyManager.recordStep();
    expect(table.grid.members).toHaveLength(0);
    expect(project.stage).toHaveLength(2);
    await project.docCommandBus.undo();
    expect(table.grid.members).toEqual([{ uuid: node.uuid, ...body }]);
    expect(table.title(header)).toBe("主题");
    await project.docCommandBus.redo();
    expect(table.grid.members).toHaveLength(0);
  });

  it("replays local text styles without changing the base style", async () => {
    const project = createM2Harness();
    const node = new TextNode(project, { text: "甲乙丙" });
    project.stageManager.add(node);
    project.historyManager.recordStep();
    formatText(node, { underline: true, size: 40 }, { from: 1, to: 2 });
    project.docCommandBus.markStyleDirty(node);
    project.historyManager.recordStep();
    await project.docCommandBus.undo();
    expect(node.textRuns).toEqual([]);
    await project.docCommandBus.redo();
    expect(node.textRuns).toEqual([{ from: 1, to: 2, style: { underline: true, size: 40 } }]);
    expect(node.underline).toBe(false);
  });
  it("projects text through a real grid cell, keeping the original node and undoing the refill atomically", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero(), currentScale: 1 };
    project.renderer.transformView2World = (pt: Vector) => pt;
    project.entityMoveManager = new EntityMoveManager(project);
    project.controller = { pressingKeySet: new Set(["alt"]) };
    const controller = new ControllerLayerMovingClass(project);
    const click = (point: Vector) =>
      controller.mouseup(
        new MouseEvent("mouseup", {
          altKey: true,
          clientX: point.x,
          clientY: point.y,
        }),
      );
    const grid = insertHeaderGrid(project);
    const cell = grid.children[4] as Section;
    const placeholder = cell.children[0] as TextNode;
    const incoming = new TextNode(project, {
      text: "复习题",
      outlineMarked: true,
      spacedRepetitionMarked: true,
      hyperlink: "https://example.org",
      collisionBox: new CollisionBox([new Rectangle(new Vector(810, 20), new Vector(115, 55))]),
    });
    project.stageManager.add(incoming);
    project.stageManager.clearSelectAll();
    incoming.isSelected = true;
    project.historyManager.recordStep();
    click(placeholder.rectangle.center);
    expect(cell.children.map((child) => child.uuid)).toEqual([incoming.uuid]);
    expect(incoming.parentSection).toBe(cell);
    expect(incoming.rectangle.center).toEqual(cell.rectangle.center);
    expect(project.stageManager.get(placeholder.uuid)).toBeUndefined();
    click(new Vector(900, 500));
    expect(incoming.parentSection).toBeNull();
    expect(cell.children).toHaveLength(1);
    expect(cell.children[0]).toMatchObject({ gridPlaceholder: true });
    expect(incoming).toMatchObject({
      outlineMarked: true,
      spacedRepetitionMarked: true,
      hyperlink: "https://example.org",
    });
    await project.docCommandBus.undo();
    expect(cell.children.map((child) => child.uuid)).toEqual([incoming.uuid]);
    await project.docCommandBus.undo();
    expect(cell.children.map((child) => child.uuid)).toEqual([placeholder.uuid]);
    expect(incoming.parentSection).toBeNull();
  });

  it("keeps styled blank nodes and treats a projected blank as a regular node", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero() };
    const grid = insertHeaderGrid(project);
    const source = grid.children[4] as Section;
    const target = grid.children[5] as Section;
    const projected = source.children[0] as TextNode;
    const styled = target.children[0] as TextNode;
    styled.italic = true;
    project.docCommandBus.markStyleDirty(styled);
    project.historyManager.recordStep();
    project.sectionInOutManager.goInSection([projected], target);
    project.historyManager.recordStep();
    expect(projected.gridPlaceholder).toBe(false);
    expect(target.children.map((node) => node.uuid)).toEqual([styled.uuid, projected.uuid]);
    expect(source.children[0].uuid).not.toEqual(projected.uuid);
    await project.docCommandBus.undo();
    expect(source.children[0]).toMatchObject({ uuid: projected.uuid, gridPlaceholder: true });
    expect(target.children).toHaveLength(1);
    expect(styled.italic).toBe(true);
  });

  it("undoes and redoes grid growth and an Alt projection without duplicating the replacement", async () => {
    const project = createM2Harness();
    project.camera = { location: Vector.getZero() };
    const root = insertHeaderGrid(project);
    const cell = root.children[4] as Section;
    const original = cell.children[0] as TextNode;
    original.rename("保留这张卡片");
    project.historyManager.recordStep();
    extendHeaderGrid(project, root, "column");
    expect(root.children).toHaveLength(16);
    await project.docCommandBus.undo();
    expect(root.children).toHaveLength(12);
    expect(root.headerGrid?.columns).toBe(3);
    await project.docCommandBus.redo();
    expect(root.children).toHaveLength(16);
    project.sectionInOutManager.goOutSection([original], cell);
    original.moveTo(new Vector(950, 920));
    project.historyManager.recordStep();
    const replacement = cell.children[0].uuid;
    expect(replacement).not.toBe(original.uuid);
    await project.docCommandBus.undo();
    expect(cell.children.map((child) => child.uuid)).toEqual([original.uuid]);
    expect(project.stageManager.get(replacement)).toBeUndefined();
    await project.docCommandBus.redo();
    expect(cell.children.map((child) => child.uuid)).toEqual([replacement]);
    expect(original.parentSection).toBeNull();
    expect(original.text).toBe("保留这张卡片");
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces 100% of semantic updatedAt rules (non-semantic edits keep updatedAt; semantic edits bump & undo reverts)", () => {
    const project = createM2Harness();
    const t0 = 1_700_000_000_000;
    const colScore = project.stageTable.addCustomColumn({ name: "评分", type: "number" });

    const nodeA = new TextNode(project, {
      uuid: "a",
      text: "Alpha",
      createdAt: t0,
      updatedAt: t0,
      collisionBox: new CollisionBox([new Rectangle(new Vector(0, 0), new Vector(100, 44))]),
    });
    const nodeB = new TextNode(project, {
      uuid: "b",
      text: "Beta",
      createdAt: t0,
      updatedAt: t0,
      collisionBox: new CollisionBox([new Rectangle(new Vector(220, 0), new Vector(100, 44))]),
    });
    const sec = new Section(project, {
      uuid: "sec",
      text: "Group",
      children: [nodeA],
      createdAt: t0,
      updatedAt: t0,
    });
    project.stage.push(nodeA, nodeB, sec);
    project.stageManager.updateReferences();
    project.historyManager.clearHistory();

    // 1. 拖拽位置不刷新 updatedAt
    vi.spyOn(Date, "now").mockReturnValue(t0 + 1000);
    nodeA.move(new Vector(60, 40));
    project.historyManager.recordStep("move");
    expect(nodeA.updatedAt).toBe(t0);
    expect(sec.updatedAt).toBe(t0);

    // 2. 折叠/展开分组框不刷新 updatedAt
    vi.spyOn(Date, "now").mockReturnValue(t0 + 2000);
    project.sectionPackManager.toggleSectionCollapse(sec);
    project.historyManager.recordStep("collapse");
    expect(sec.isCollapsed).toBe(true);
    expect(sec.updatedAt).toBe(t0);
    project.sectionPackManager.toggleSectionCollapse(sec);
    project.historyManager.recordStep("expand");
    expect(sec.isCollapsed).toBe(false);
    expect(sec.updatedAt).toBe(t0);

    // 3. 修改配色/样式不刷新 updatedAt
    vi.spyOn(Date, "now").mockReturnValue(t0 + 3000);
    nodeA.isSelected = true;
    project.stageObjectColorManager.setSelectedStageObjectColor(Color.Red);
    expect(nodeA.updatedAt).toBe(t0);

    // 4. 间隔重复作答不刷新 updatedAt
    vi.spyOn(Date, "now").mockReturnValue(t0 + 4000);
    project.stageTable.createView({ type: "spaced_repetition", name: "复习" });
    project.stageTable.answerSpacedRepetitionRow("a", "correct_closed");
    expect(nodeA.updatedAt).toBe(t0);

    // 5. 编辑普通自定义单元格刷新 updatedAt，Undo 精确回滚
    vi.spyOn(Date, "now").mockReturnValue(t0 + 5000);
    project.stageTable.updateRowCustomField("a", colScore.id, 95);
    expect(nodeA.updatedAt).toBe(t0 + 5000);
    expect(nodeA.tableFields[colScore.id]).toBe(95);

    project.historyManager.undo();
    expect(nodeA.updatedAt).toBe(t0);
    expect(nodeA.tableFields[colScore.id]).toBeUndefined();

    // Redo 重新前进到 t0 + 5000
    project.historyManager.redo();
    expect(nodeA.updatedAt).toBe(t0 + 5000);
    expect(nodeA.tableFields[colScore.id]).toBe(95);

    // 6. 建立连线刷新两端点，删除连线刷新两端点，Undo 精确恢复
    vi.spyOn(Date, "now").mockReturnValue(t0 + 6000);
    project.stageTable.setRowChildren("a", ["b"]);
    expect(nodeA.updatedAt).toBe(t0 + 6000);
    expect(nodeB.updatedAt).toBe(t0 + 6000);

    project.historyManager.undo();
    expect(nodeA.updatedAt).toBe(t0 + 5000);
    expect(nodeB.updatedAt).toBe(t0);
  });

  it("5,000-node single-cell edit + Undo/Redo completes in < 2ms and supports 500 consecutive row-level steps", () => {
    const project = createM2Harness();
    const colVal = project.stageTable.addCustomColumn({ name: "数值", type: "number" });

    for (let i = 0; i < 5000; i++) {
      project.stage.push(
        new TextNode(project, {
          uuid: `n-${i}`,
          text: `Item ${i}`,
          createdAt: 1000,
          updatedAt: 1000,
          collisionBox: new CollisionBox([
            new Rectangle(new Vector((i % 100) * 160, Math.floor(i / 100) * 80), new Vector(120, 40)),
          ]),
        }),
      );
    }
    project.stageManager.updateReferences();
    project.historyManager.clearHistory();

    // 预热一次 JIT
    project.stageTable.updateRowCustomField("n-0", colVal.id, 1);
    project.historyManager.undo();
    project.historyManager.redo();

    // 单次单元格编辑 + Undo + Redo 耗时验收（< 2ms）
    const tEdit0 = performance.now();
    project.stageTable.updateRowCustomField("n-4999", colVal.id, 42);
    const editMs = performance.now() - tEdit0;

    const tUndo0 = performance.now();
    project.historyManager.undo();
    const undoMs = performance.now() - tUndo0;

    const tRedo0 = performance.now();
    project.historyManager.redo();
    const redoMs = performance.now() - tRedo0;

    expect((project.stageManager.get("n-4999") as TextNode).tableFields[colVal.id]).toBe(42);
    expect(editMs).toBeLessThan(2);
    expect(undoMs).toBeLessThan(2);
    expect(redoMs).toBeLessThan(2);

    // 连续 500 步仅存储单行增量补丁，绝不存储整图 5000 节点快照
    for (let step = 0; step < 500; step++) {
      project.stageTable.updateRowCustomField(`n-${step}`, colVal.id, step + 100);
    }
    const state = project.historyManager.getHistoryState();
    expect(state.totalEntries).toBeLessThanOrEqual(500);
    expect(state.canUndo).toBe(true);

    // 连续回滚 10 步验证状态一致
    for (let k = 0; k < 10; k++) {
      project.historyManager.undo();
    }
    expect((project.stageManager.get("n-499") as TextNode).tableFields[colVal.id]).toBeUndefined();
    expect((project.stageManager.get("n-489") as TextNode).tableFields[colVal.id]).toBe(589);
  });
});
