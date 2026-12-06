import type { Project } from "@/core/Project";
import { SectionMethods } from "@/core/stage/stageManager/basicMethods/SectionMethods";
import { StageManager } from "@/core/stage/stageManager/StageManager";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { describe, expect, it, vi } from "vitest";
import { ControllerNodeConnectionClass } from "./ControllerNodeConnection";

vi.mock("@/core/Project", () => ({
  Project: class {},
  ProjectState: { Saved: "saved", Unsaved: "unsaved" },
  service: (id: string) => (target: { id?: string }) => {
    target.id = id;
    return target;
  },
}));
vi.mock("@/core/render/canvas2d/renderer", () => ({
  Renderer: { FONT_SIZE: 32, NODE_PADDING: 14 },
}));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    watch: vi.fn(),
    lineStyle: "bezier",
    mouseLeftMode: "selectAndMove",
    autoAdjustLineEndpointsByMouseTrack: true,
    autoAdjustLineEndpointsWhenRightDragToBlank: true,
    enableRightClickConnect: true,
    rightClickConnectEdgeType: "arc",
    persistentDragToConnectMindMap: false,
    persistentDragToConnectMindMapAligned: false,
    defaultEdgeLineType: "solid",
    sectionBitTitleRenderType: "cover",
    sectionBigTitleThresholdRatio: 1,
    sectionBigTitleCameraScaleThreshold: 0.25,
    hideSectionContentsWhenBigTitleActive: false,
  },
}));
vi.mock("@/core/service/feedbackService/SoundService", () => ({
  SoundService: {
    play: {
      connectLineStart: vi.fn(),
      connectFindTarget: vi.fn(),
    },
  },
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectangleNoteEffect", () => ({
  RectangleNoteEffect: class {},
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/LineEffect", () => ({
  LineEffect: { rectangleEdgeTip: vi.fn(() => ({})) },
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/SparkBurstEffect", () => ({
  SparkBurstEffect: class {},
}));
vi.mock("@/utils/platform", () => ({ isMac: false }));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => new Vector(20, 20),
  getTextSize: () => new Vector(40, 20),
}));

function makeTextNode(uuid: string, x: number, y: number, width = 80, height = 50): TextNode {
  return Object.assign(Object.create(TextNode.prototype), {
    uuid,
    text: uuid,
    isSelected: false,
    isHiddenBySectionCollapse: false,
    collisionBox: new CollisionBox([new Rectangle(new Vector(x, y), new Vector(width, height))]),
    unknown: false,
  }) as TextNode;
}

function makeSection(uuid: string, rect: Rectangle, children: Entity[], isCollapsed = false): Section {
  const titleBar = new Rectangle(rect.location.clone(), new Vector(rect.size.x, 50));
  const normalBox = new CollisionBox([...rect.getBoundingLines(), titleBar]);
  return Object.assign(Object.create(Section.prototype), {
    uuid,
    text: uuid,
    children,
    isCollapsed,
    locked: false,
    borderStyle: "solid",
    isSelected: false,
    isHiddenBySectionCollapse: false,
    unknown: false,
    _collisionBoxNormal: normalBox,
    _collisionBoxWhenCollapsed: isCollapsed
      ? new CollisionBox([new Rectangle(rect.location.clone(), new Vector(100, 40))])
      : null,
    adjustLocationAndSize: () => {},
    adjustChildrenStateByCollapse: () => {},
  }) as Section;
}

function setupConnectionHarness(
  stage: (Entity | LineEdge)[],
  options: { bigTitleSections?: Set<Section>; cameraScale?: number } = {},
) {
  const bigTitleSections = options.bigTitleSections ?? new Set<Section>();
  const color = { clone: () => color };
  const project: Record<string, unknown> = {
    stage,
    camera: { currentScale: options.cameraScale ?? 1 },
    renderer: {
      w: 1600,
      h: 900,
      frameIndex: 1,
      transformView2World: (point: Vector) => point,
    },
    controller: {
      isMouseDown: [false, false, true],
      pressingKeySet: new Set<string>(),
      rectangleSelect: { isUsing: false },
      cutting: { isUsing: false },
      lastMoveLocation: Vector.getZero(),
      setCursorName: vi.fn(),
    },
    effects: { addEffect: vi.fn() },
    stageStyleManager: {
      currentStyle: {
        effects: { successShadow: color },
        StageObjectBorder: color,
      },
    },
    edgeRenderer: { getConnectedEffects: () => [] },
  };
  const stageManager = new StageManager(project as never);
  const sectionMethods = new SectionMethods(project as never);
  if (options.bigTitleSections) {
    vi.spyOn(sectionMethods, "isSectionBigTitleActive").mockImplementation((sec) => bigTitleSections.has(sec));
  }
  Object.assign(project, { stageManager, sectionMethods });
  stageManager.updateReferences();

  vi.stubGlobal("window", new EventTarget());
  const controller = new ControllerNodeConnectionClass(project as unknown as Project);
  return {
    controller,
    cleanup: () => {
      controller.dispose();
      vi.unstubAllGlobals();
    },
  };
}

describe("ControllerNodeConnection", () => {
  it("does not snap onto branch-collapsed or section-collapsed entities and penetrates to overlapping visible nodes", () => {
    const source = makeTextNode("source", 100, 200);
    const branchRoot = makeTextNode("branch-root", 0, 0);
    const branchHidden = makeTextNode("branch-hidden", 300, 200);
    const collapseEdge = new LineEdge({} as never, { associationList: [branchRoot, branchHidden] });
    collapseEdge.isBranchCollapsed = true;

    const sectionCollapsedChild = makeTextNode("sec-hidden-child", 300, 320);
    sectionCollapsedChild.isHiddenBySectionCollapse = true;
    const collapsedSection = makeSection("collapsed-sec", new Rectangle(new Vector(280, 300), new Vector(180, 120)), [
      sectionCollapsedChild,
    ]);
    collapsedSection.isCollapsed = true;

    const overlappingVisible = makeTextNode("overlapping-visible", 300, 460);
    const overlappingBranchHidden = makeTextNode("overlapping-branch-hidden", 300, 460);
    const overlapCollapseEdge = new LineEdge({} as never, {
      associationList: [branchRoot, overlappingBranchHidden],
    });
    overlapCollapseEdge.isBranchCollapsed = true;

    const { controller, cleanup } = setupConnectionHarness([
      source,
      branchRoot,
      branchHidden,
      collapseEdge,
      collapsedSection,
      sectionCollapsedChild,
      overlappingVisible,
      overlappingBranchHidden,
      overlapCollapseEdge,
    ]);

    try {
      controller.mousedown({ button: 2, clientX: 120, clientY: 220 } as MouseEvent);
      expect(controller.isUsing).toBe(true);

      // 经过被分支折叠隐藏的节点，不应吸附粘滞
      controller.mousemove({ button: 2, clientX: 330, clientY: 220 } as MouseEvent);
      expect(controller.connectToEntity).toBeNull();

      // 经过被折叠分组框隐藏的子节点（其真实世界矩形仍留原位），不应吸附粘滞
      controller.mousemove({ button: 2, clientX: 330, clientY: 340 } as MouseEvent);
      expect(controller.connectToEntity).toBeNull();

      // 当隐藏节点叠在可见节点上层时，应穿透隐藏节点吸附到可见节点
      controller.mousemove({ button: 2, clientX: 330, clientY: 480 } as MouseEvent);
      expect(controller.connectToEntity).toBe(overlappingVisible);
    } finally {
      cleanup();
    }
  });

  it("snaps to big-title outer section instead of covered inner children", () => {
    const source = makeTextNode("source", 0, 100);
    const innerChild = makeTextNode("inner-child", 240, 120, 100, 60);
    const bigTitleSection = makeSection(
      "big-title-sec",
      new Rectangle(new Vector(200, 80), new Vector(220, 140)),
      [innerChild],
      false,
    );

    const { controller, cleanup } = setupConnectionHarness([source, bigTitleSection, innerChild], {
      bigTitleSections: new Set([bigTitleSection]),
      cameraScale: 0.1,
    });

    try {
      controller.mousedown({ button: 2, clientX: 20, clientY: 120 } as MouseEvent);
      controller.mousemove({ button: 2, clientX: 280, clientY: 145 } as MouseEvent);
      expect(controller.connectToEntity).toBe(bigTitleSection);
    } finally {
      cleanup();
    }
  });

  it("ignores ancestor section titlebar/border while still hitting visible external sibling behind it", () => {
    const externalUnderTitle = makeTextNode("external-under-title", 230, 90, 90, 40);
    const innerSource = makeTextNode("inner-source", 240, 180, 80, 50);
    const parentSection = makeSection(
      "parent-sec",
      new Rectangle(new Vector(200, 80), new Vector(240, 190)),
      [innerSource],
      false,
    );

    const { controller, cleanup } = setupConnectionHarness([externalUnderTitle, parentSection, innerSource]);

    try {
      controller.mousedown({ button: 2, clientX: 260, clientY: 200 } as MouseEvent);

      // 停留在祖先 Section 标题栏空白区域：不吸附祖先 Section
      controller.mousemove({ button: 2, clientX: 360, clientY: 100 } as MouseEvent);
      expect(controller.connectToEntity).toBeNull();

      // 经过与祖先标题栏重叠的外部可见节点：穿透祖先 Section 命中外部节点
      controller.mousemove({ button: 2, clientX: 260, clientY: 105 } as MouseEvent);
      expect(controller.connectToEntity).toBe(externalUnderTitle);
    } finally {
      cleanup();
    }
  });
});
