// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";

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
    clipboardPasteMode: "auto",
  },
}));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => new Vector(80, 32),
  getTextSize: () => new Vector(80, 32),
}));
vi.mock("@/core/service/feedbackService/SoundService", () => ({
  SoundService: { play: { entityJumpSoundFile: vi.fn() } },
}));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => false,
}));
vi.mock("@tauri-apps/api/image", () => ({
  Image: { fromBytes: vi.fn() },
}));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  readText: vi.fn().mockResolvedValue(""),
  readImage: vi.fn(),
  writeImage: vi.fn().mockResolvedValue(undefined),
  writeText: vi.fn().mockResolvedValue(undefined),
}));

import { DocCommandBus } from "@/core/sqlite/DocCommandBus";
import { StageTableService } from "@/core/service/dataManageService/stageTableService/StageTableService";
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
import { ArcEdge } from "@/core/stage/stageObject/association/ArcEdge";
import { CubicCatmullRomSplineEdge } from "@/core/stage/stageObject/association/CubicCatmullRomSplineEdge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { MultiTargetUndirectedEdge } from "@/core/stage/stageObject/association/MutiTargetUndirectedEdge";
import { SyncAssociation } from "@/core/stage/stageObject/association/SyncAssociation";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { createDefaultTableData } from "@/types/table";
import { MouseLocation } from "../../controlService/MouseLocation";
import { CopyEngine } from "./copyEngine";
import { VirtualClipboard } from "./VirtualClipboard";

function createTestProject(docId: string) {
  const services = new Map<string, unknown>();
  const cameraLocation = new Vector(500, 400);
  const canvasEl = {
    clientWidth: 1000,
    clientHeight: 800,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }),
  };

  const project: any = {
    docId,
    v3DocId: docId,
    stage: [],
    sectionMoveDepth: 0,
    tags: [],
    references: { sections: {}, files: [] },
    attachments: new Map<string, Blob>(),
    v3AttachmentMetas: new Map(),
    addAttachment: (data: Blob, id: string = crypto.randomUUID()) => {
      project.attachments.set(id, data);
      return id;
    },
    readAttachmentBlob: async (id: string) => project.attachments.get(id),
    getAttachmentMediaUrl: (id: string) =>
      project.v3AttachmentMetas.has(id) ? `flux-media://doc/${docId}/${id}` : null,
    table: createDefaultTableData(),
    projectState: 0,
    isSqliteV3: false,
    isOffscreen: false,
    v3Revision: 0,
    stageRevision: 0,
    bumpStageRevision: () => {
      project.stageRevision++;
    },
    camera: {
      location: cameraLocation,
      currentScale: 1,
    },
    canvas: {
      element: canvasEl,
      clientToView: (clientX: number, clientY: number) => new Vector(clientX, clientY),
    },
    renderer: {
      frameIndex: 0,
      w: 1000,
      h: 800,
      tick: vi.fn(),
      transformView2World: (viewLoc: Vector) => cameraLocation.add(viewLoc.subtract(new Vector(500, 400))),
    },
    textNodeRenderer: { renderTextNode: vi.fn() },
    sectionRenderer: { render: vi.fn() },
    effects: { addEffect: vi.fn(), addMoveShadow: vi.fn() },
    sectionCollisionSolver: { solveOverlaps: vi.fn() },
    stageStyleManager: { currentStyle: { CollideBoxSelected: Color.Green } },
    controller: { pressingKeySet: new Set<string>() },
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
  project.controllerUtils = {
    selectedEntityNormalizing: () => {
      const selectedEntities = project.stageManager.getSelectedEntities();
      const shallowerSections = project.sectionMethods.shallowerSection(
        selectedEntities.filter((entity: any) => entity instanceof Section),
      );
      const shallowerEntities = project.sectionMethods.shallowerNotSectionEntities(selectedEntities);
      for (const entity of selectedEntities) {
        if (entity instanceof Section) {
          if (!shallowerSections.includes(entity)) entity.isSelected = false;
        } else if (!shallowerEntities.includes(entity)) {
          entity.isSelected = false;
        }
      }
    },
  };
  register("copyEngine", new CopyEngine(project));
  return project;
}

describe("CopyEngine optimizations (mouse-position paste, connection preservation, cross-file paste)", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await VirtualClipboard.clearStageClipboard();
    MouseLocation.x = 500;
    MouseLocation.y = 400;
    MouseLocation.clientX = 500;
    MouseLocation.clientY = 400;
    MouseLocation.hasPointerMoved = false;
    globalThis.createImageBitmap = vi.fn().mockResolvedValue({
      width: 120,
      height: 80,
      close: vi.fn(),
    } as unknown as ImageBitmap);
  });

  it("pastes single and multi-node clusters centered at the current mouse world position", async () => {
    const project = createTestProject("doc-mouse");
    const a = new TextNode(project, {
      uuid: "a",
      text: "Node A",
      collisionBox: new CollisionBox([new Rectangle(new Vector(900, 750), new Vector(100, 40))]),
    });
    const b = new TextNode(project, {
      uuid: "b",
      text: "Node B",
      collisionBox: new CollisionBox([new Rectangle(new Vector(1100, 810), new Vector(100, 40))]),
    });
    const edge = new LineEdge(project, {
      uuid: "e1",
      associationList: [a, b],
      text: "link",
    });
    project.stageManager.add(a, true);
    project.stageManager.add(b, true);
    project.stageManager.add(edge, true);
    project.stageManager.updateReferences();
    project.historyManager.recordStep("init");

    a.isSelected = true;
    b.isSelected = true;
    await project.copyEngine.copy();

    // 原位置外接矩形：left=900, top=750, right=1200, bottom=850 -> center=(1050, 800)
    // 鼠标停在 view (300, 250)，相机中心为 (500, 400) -> world = (300, 250)
    MouseLocation.hasPointerMoved = true;
    MouseLocation.clientX = 300;
    MouseLocation.clientY = 250;

    await project.copyEngine.paste();

    const pastedNodes = project.stageManager.getTextNodes().filter((n: TextNode) => n.uuid !== "a" && n.uuid !== "b");
    expect(pastedNodes).toHaveLength(2);
    const pastedA = pastedNodes.find((n: TextNode) => n.text === "Node A")!;
    const pastedB = pastedNodes.find((n: TextNode) => n.text === "Node B")!;
    const pastedRect = Rectangle.getBoundingRectangle([
      pastedA.collisionBox.getRectangle(),
      pastedB.collisionBox.getRectangle(),
    ]);
    expect(pastedRect.center.x).toBeCloseTo(300, 4);
    expect(pastedRect.center.y).toBeCloseTo(250, 4);
    expect(pastedB.collisionBox.getRectangle().location.subtract(pastedA.collisionBox.getRectangle().location)).toEqual(
      new Vector(200, 60),
    );

    // 当鼠标位于画布外时，回退到视口/相机中心 (500, 400)
    MouseLocation.clientX = 1400;
    MouseLocation.clientY = 200;
    await project.copyEngine.paste();

    const allNodes = project.stageManager.getTextNodes();
    expect(allNodes).toHaveLength(6);
    const thirdBatch = allNodes.slice(4);
    const thirdRect = Rectangle.getBoundingRectangle(thirdBatch.map((n: TextNode) => n.collisionBox.getRectangle()));
    expect(thirdRect.center.x).toBeCloseTo(500, 4);
    expect(thirdRect.center.y).toBeCloseTo(400, 4);
  });

  it("preserves LineEdge, self-loop, parallel edges, ArcEdge, CR spline, MultiTargetUndirectedEdge, and SyncAssociation", async () => {
    const project = createTestProject("doc-conn");
    const n1 = new TextNode(project, {
      uuid: "n1",
      text: "One",
      collisionBox: new CollisionBox([new Rectangle(new Vector(100, 100), new Vector(80, 40))]),
    });
    const n2 = new TextNode(project, {
      uuid: "n2",
      text: "Two",
      collisionBox: new CollisionBox([new Rectangle(new Vector(300, 100), new Vector(80, 40))]),
    });
    const n3 = new TextNode(project, {
      uuid: "n3",
      text: "Three",
      collisionBox: new CollisionBox([new Rectangle(new Vector(200, 260), new Vector(80, 40))]),
    });

    const line1 = new LineEdge(project, {
      uuid: "l1",
      associationList: [n1, n2],
      text: "forward",
      color: new Color(255, 0, 0, 1),
      lineType: "dashed",
      arrowType: "hollow-triangle",
      sourceRectangleRate: new Vector(0.99, 0.5),
      targetRectangleRate: new Vector(0.01, 0.5),
    });
    const line2 = new LineEdge(project, {
      uuid: "l2",
      associationList: [n1, n2],
      text: "parallel",
      sourceRectangleRate: new Vector(0.99, 0.5),
      targetRectangleRate: new Vector(0.01, 0.5),
    });
    const selfLoop = new LineEdge(project, {
      uuid: "l-self",
      associationList: [n1, n1],
      text: "self",
    });
    const arc = new ArcEdge(project, {
      uuid: "arc1",
      associationList: [n2, n3],
      text: "arc-label",
      offset: 45,
      textPosition: 0.25,
    });
    const cr = new CubicCatmullRomSplineEdge(project, {
      uuid: "cr1",
      source: "n1",
      target: "n3",
      text: "spline",
      type: "core:cublic_catmull_rom_spline_edge",
      alpha: 0.5,
      tension: 0.3,
      color: [0, 128, 255, 1],
      sourceRectRate: [0.5, 0.5],
      targetRectRate: [0.5, 0.5],
      controlPoints: [
        [140, 120],
        [160, 160],
        [210, 220],
        [240, 280],
      ],
    });
    cr.associationList = [n1, n3];
    (cr as unknown as { _source: TextNode; _target: TextNode })._source = n1;
    (cr as unknown as { _source: TextNode; _target: TextNode })._target = n3;

    const hyper = new MultiTargetUndirectedEdge(project, {
      uuid: "hyper1",
      associationList: [n1, n2, n3],
      text: "group-rel",
      renderType: "convex",
      arrow: "outer",
      padding: 16,
      rectRates: [new Vector(0.5, 0.5), new Vector(0.2, 0.8), new Vector(0.5, 0.5)],
    });
    const sync = new SyncAssociation(project, {
      uuid: "sync1",
      keys: ["text", "color"],
      associationList: [n1, n3],
    });

    for (const obj of [n1, n2, n3, line1, line2, selfLoop, arc, cr, hyper, sync]) {
      project.stageManager.add(obj, true);
    }
    project.stageManager.updateReferences();
    project.historyManager.recordStep("init");

    n1.isSelected = true;
    n2.isSelected = true;
    n3.isSelected = true;
    await project.copyEngine.copy();

    MouseLocation.hasPointerMoved = true;
    MouseLocation.clientX = 700;
    MouseLocation.clientY = 600;
    await project.copyEngine.paste();

    const pastedNodes = project.stageManager
      .getTextNodes()
      .filter((n: TextNode) => !["n1", "n2", "n3"].includes(n.uuid));
    expect(pastedNodes).toHaveLength(3);
    const p1 = pastedNodes.find((n: TextNode) => n.text === "One")!;
    const p2 = pastedNodes.find((n: TextNode) => n.text === "Two")!;
    const p3 = pastedNodes.find((n: TextNode) => n.text === "Three")!;
    const pastedIds = new Set([p1.uuid, p2.uuid, p3.uuid]);

    const pastedLines = project.stageManager.getLineEdges().filter((e: LineEdge) => pastedIds.has(e.source.uuid));
    expect(pastedLines).toHaveLength(3);
    const pLine1 = pastedLines.find((e: LineEdge) => e.text === "forward")!;
    const pLine2 = pastedLines.find((e: LineEdge) => e.text === "parallel")!;
    const pSelf = pastedLines.find((e: LineEdge) => e.text === "self")!;
    expect(pLine1.source).toBe(p1);
    expect(pLine1.target).toBe(p2);
    expect(pLine1.lineType).toBe("dashed");
    expect(pLine1.arrowType).toBe("hollow-triangle");
    expect(pLine1.sourceRectangleRate.x).toBeCloseTo(0.99);
    expect(pLine1.shiftingIndex).not.toBe(pLine2.shiftingIndex);
    expect(pSelf.source).toBe(p1);
    expect(pSelf.target).toBe(p1);

    const pastedArc = project.stageManager.getArcEdges().find((e: ArcEdge) => e.uuid !== "arc1")!;
    expect(pastedArc.source).toBe(p2);
    expect(pastedArc.target).toBe(p3);
    expect(pastedArc.offset).toBe(45);
    expect(pastedArc.textPosition).toBe(0.25);

    const pastedCr = project.stageManager.getCrEdges().find((e: CubicCatmullRomSplineEdge) => e.uuid !== "cr1")!;
    expect(pastedCr.source).toBe(p1);
    expect(pastedCr.target).toBe(p3);
    expect(pastedCr.tension).toBe(0.3);
    const delta = p1.collisionBox.getRectangle().location.subtract(n1.collisionBox.getRectangle().location);
    expect(pastedCr.getControlPoints()[1].x).toBeCloseTo(160 + delta.x, 3);
    expect(pastedCr.getControlPoints()[1].y).toBeCloseTo(160 + delta.y, 3);

    const pastedHyper = project.stageManager
      .getAssociations()
      .find((a: any) => a instanceof MultiTargetUndirectedEdge && a.uuid !== "hyper1") as MultiTargetUndirectedEdge;
    expect(pastedHyper.associationList).toEqual([p1, p2, p3]);
    expect(pastedHyper.renderType).toBe("convex");
    expect(pastedHyper.arrow).toBe("outer");
    expect(pastedHyper.padding).toBe(16);

    const pastedSync = project.stageManager
      .getAssociations()
      .find((a: any) => a instanceof SyncAssociation && a.uuid !== "sync1") as SyncAssociation;
    expect(pastedSync.associationList).toEqual([p1, p3]);
    expect(pastedSync.keys).toEqual(["text", "color"]);
  });

  it("preserves nested sections, collapsed sections, and collapsed tree branches", async () => {
    const project = createTestProject("doc-hierarchy");
    const childA = new TextNode(project, {
      uuid: "cA",
      text: "Child A",
      collisionBox: new CollisionBox([new Rectangle(new Vector(120, 140), new Vector(80, 40))]),
    });
    const childB = new TextNode(project, {
      uuid: "cB",
      text: "Child B",
      collisionBox: new CollisionBox([new Rectangle(new Vector(240, 140), new Vector(80, 40))]),
    });
    const innerEdge = new LineEdge(project, {
      uuid: "e-inner",
      associationList: [childA, childB],
      text: "inside",
    });
    const innerSec = new Section(project, {
      uuid: "sec-inner",
      text: "Inner",
      children: [childA, childB],
      locked: true,
    });
    const outerSec = new Section(project, {
      uuid: "sec-outer",
      text: "Outer",
      children: [innerSec],
    });

    const branchRoot = new TextNode(project, {
      uuid: "b-root",
      text: "Branch Root",
      collisionBox: new CollisionBox([new Rectangle(new Vector(500, 140), new Vector(100, 40))]),
    });
    const branchChild = new TextNode(project, {
      uuid: "b-child",
      text: "Hidden Child",
      collisionBox: new CollisionBox([new Rectangle(new Vector(700, 140), new Vector(100, 40))]),
    });
    const branchEdge = new LineEdge(project, {
      uuid: "e-branch",
      associationList: [branchRoot, branchChild],
      isBranchCollapsed: true,
    });

    for (const obj of [childA, childB, innerEdge, innerSec, outerSec, branchRoot, branchChild, branchEdge]) {
      project.stageManager.add(obj, true);
    }
    project.stageManager.updateReferences();
    project.historyManager.recordStep("init");

    outerSec.isSelected = true;
    branchRoot.isSelected = true;
    await project.copyEngine.copy();

    MouseLocation.hasPointerMoved = true;
    MouseLocation.clientX = 200;
    MouseLocation.clientY = 500;
    await project.copyEngine.paste();

    const pastedOuter = project.stageManager
      .getSections()
      .find((s: Section) => s.text === "Outer" && s.uuid !== "sec-outer") as Section;
    const pastedInner = pastedOuter.children.find((c) => c instanceof Section) as Section;
    expect(pastedInner.text).toBe("Inner");
    expect(pastedInner.locked).toBe(true);
    expect(pastedInner.children).toHaveLength(2);

    const pastedBranchRoot = project.stageManager
      .getTextNodes()
      .find((n: TextNode) => n.text === "Branch Root" && n.uuid !== "b-root")!;
    const pastedBranchChild = project.stageManager
      .getTextNodes()
      .find((n: TextNode) => n.text === "Hidden Child" && n.uuid !== "b-child")!;
    expect(pastedBranchChild).toBeDefined();
    expect(project.stageManager.isHiddenByBranchCollapse(pastedBranchChild)).toBe(true);
    expect(pastedBranchRoot.isSelected).toBe(true);
    expect(pastedBranchChild.isSelected).toBe(false);
  });

  it("supports cross-file paste with v3 lazy attachments and column-mapped tableFields without mutating source", async () => {
    const projectA = createTestProject("doc-A");
    const colPriorityA = projectA.stageTable.addCustomColumn({
      name: "Priority",
      type: "select",
    });
    colPriorityA.options = [
      { id: "opt_a_high", name: "High", color: "rose" },
      { id: "opt_a_low", name: "Low", color: "gray" },
    ];
    const colOnlyA = projectA.stageTable.addCustomColumn({ name: "OnlyInA", type: "text" });

    const imgBlob = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])], { type: "image/png" });
    projectA.v3AttachmentMetas.set("att-v3", {
      id: "att-v3",
      mime: "image/png",
      width: 120,
      height: 80,
      sizeBytes: 8,
      hasThumb: false,
    });
    // 模拟 SQLite v3 内存已释放 Blob、仅可通过 readAttachmentBlob 懒读取的场景
    projectA.isOffscreen = true;
    projectA.readAttachmentBlob = vi.fn().mockResolvedValue(imgBlob);

    const nodeA1 = new TextNode(projectA, {
      uuid: "a1",
      text: "Task 1",
      collisionBox: new CollisionBox([new Rectangle(new Vector(100, 100), new Vector(100, 40))]),
      tableFields: {
        [colPriorityA.id]: "opt_a_high",
        [colOnlyA.id]: "ignore-me",
      },
    });
    const imgNode = new ImageNode(projectA, {
      uuid: "img1",
      attachmentId: "att-v3",
      collisionBox: new CollisionBox([new Rectangle(new Vector(240, 100), new Vector(120, 80))]),
    });
    const edgeA = new LineEdge(projectA, {
      uuid: "ea",
      associationList: [nodeA1, imgNode],
      text: "illustrates",
    });

    projectA.stageManager.add(nodeA1, true);
    projectA.stageManager.add(imgNode, true);
    projectA.stageManager.add(edgeA, true);
    projectA.stageManager.updateReferences();

    nodeA1.isSelected = true;
    imgNode.isSelected = true;
    await projectA.copyEngine.copy();

    const projectB = createTestProject("doc-B");
    const colPriorityB = projectB.stageTable.addCustomColumn({
      name: "Priority",
      type: "select",
    });
    colPriorityB.options = [{ id: "opt_b_high", name: "High", color: "rose" }];
    const existingB = new TextNode(projectB, {
      uuid: "b-existing",
      text: "Existing",
      collisionBox: new CollisionBox([new Rectangle(new Vector(50, 50), new Vector(90, 40))]),
    });
    projectB.stageManager.add(existingB, true);
    projectB.stageManager.updateReferences();
    projectB.historyManager.recordStep("init");
    existingB.isSelected = true;

    MouseLocation.hasPointerMoved = true;
    MouseLocation.clientX = 600;
    MouseLocation.clientY = 350;
    await projectB.copyEngine.paste();

    expect(existingB.isSelected).toBe(false);
    expect(existingB.collisionBox.getRectangle().location).toEqual(new Vector(50, 50));

    const pastedText = projectB.stageManager.getTextNodes().find((n: TextNode) => n.text === "Task 1")!;
    const pastedImg = projectB.stageManager.getEntities().find((e: any) => e instanceof ImageNode) as ImageNode;
    const pastedEdge = projectB.stageManager.getLineEdges()[0];

    expect(pastedText.uuid).not.toBe("a1");
    expect(pastedText.tableFields[colPriorityB.id]).toBe("opt_b_high");
    expect(pastedText.tableFields[colOnlyA.id]).toBeUndefined();
    expect(pastedImg.attachmentId).not.toBe("att-v3");
    expect(projectB.attachments.get(pastedImg.attachmentId)).toBeInstanceOf(Blob);
    expect(pastedEdge.source).toBe(pastedText);
    expect(pastedEdge.target).toBe(pastedImg);

    // 源文档完全不受影响
    expect(nodeA1.collisionBox.getRectangle().location).toEqual(new Vector(100, 100));
    expect(projectA.stageManager.getTextNodes()).toHaveLength(1);
  });

  it("preserves selection on copy for cut(), supports origin-location paste, and undoes/redoes atomically", async () => {
    const project = createTestProject("doc-undo");
    const n1 = new TextNode(project, {
      uuid: "u1",
      text: "Alpha",
      collisionBox: new CollisionBox([new Rectangle(new Vector(120, 180), new Vector(100, 40))]),
    });
    const n2 = new TextNode(project, {
      uuid: "u2",
      text: "Beta",
      collisionBox: new CollisionBox([new Rectangle(new Vector(320, 180), new Vector(100, 40))]),
    });
    const edge = new LineEdge(project, {
      uuid: "ue1",
      associationList: [n1, n2],
    });
    project.stageManager.add(n1, true);
    project.stageManager.add(n2, true);
    project.stageManager.add(edge, true);
    project.stageManager.updateReferences();
    project.historyManager.recordStep("init");

    n1.isSelected = true;
    n2.isSelected = true;
    await project.copyEngine.copy();
    // copy 不再清空选中，确保后续 cut() 等操作生效
    expect(n1.isSelected).toBe(true);
    expect(n2.isSelected).toBe(true);

    // 剪切会删除原始选中的节点与连线
    await project.copyEngine.cut();
    expect(project.stageManager.getTextNodes()).toHaveLength(0);
    expect(project.stageManager.getLineEdges()).toHaveLength(0);

    // Ctrl+Shift+V 按原位置粘贴
    MouseLocation.hasPointerMoved = true;
    MouseLocation.clientX = 900;
    MouseLocation.clientY = 700;
    await project.copyEngine.paste({ preserveOriginLocation: true });

    expect(project.stageManager.getTextNodes()).toHaveLength(2);
    expect(project.stageManager.getLineEdges()).toHaveLength(1);
    const pastedAlpha = project.stageManager.getTextNodes().find((n: TextNode) => n.text === "Alpha")!;
    expect(pastedAlpha.collisionBox.getRectangle().location).toEqual(new Vector(120, 180));

    // Ctrl+Z 一步撤销整批粘贴对象
    await project.docCommandBus.undo();
    expect(project.stageManager.getTextNodes()).toHaveLength(0);
    expect(project.stageManager.getLineEdges()).toHaveLength(0);

    // Ctrl+Y 一步重做恢复
    await project.docCommandBus.redo();
    expect(project.stageManager.getTextNodes()).toHaveLength(2);
    expect(project.stageManager.getLineEdges()).toHaveLength(1);
  });
});
