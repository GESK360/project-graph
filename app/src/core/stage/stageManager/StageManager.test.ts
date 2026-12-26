import { describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";

vi.mock("@/core/Project", () => ({
  Project: class Project {},
  ProjectState: { Saved: "saved", Unsaved: "unsaved" },
  service: (id: string) => (target: { id?: string }) => {
    target.id = id;
    return target;
  },
}));
vi.mock("@/core/render/canvas2d/renderer", () => ({
  Renderer: { FONT_SIZE: 24, NODE_PADDING: 10 },
}));
vi.mock("@/core/service/Settings", () => ({ Settings: { watch: vi.fn(), lineStyle: "bezier" } }));
vi.mock("@/core/service/feedbackService/SoundService", () => ({ SoundService: {} }));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => new Vector(20, 20),
  getTextSize: () => new Vector(20, 20),
}));
vi.mock("sonner", () => ({ toast: vi.fn() }));

import { SectionMethods } from "./basicMethods/SectionMethods";
import { StageManager } from "./StageManager";
import { SectionInOutManager } from "./concreteMethods/StageSectionInOutManager";
import { VerticalPolyEdgeRenderer } from "@/core/render/canvas2d/entityRenderer/edge/concrete/VerticalPolyEdgeRenderer";
import { Settings } from "@/core/service/Settings";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { PenStroke } from "@/core/stage/stageObject/entity/PenStroke";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { Direction } from "@/types/directions";
import { findHiddenBranchNodes, getBranchSize } from "./basicMethods/BranchCollapse";

function createStageManager(stage: object[]) {
  return new StageManager({ stage } as never);
}

function textNode(uuid: string, x = 0, y = 0): TextNode {
  return Object.assign(Object.create(TextNode.prototype), {
    uuid,
    collisionBox: new CollisionBox([new Rectangle(new Vector(x, y), new Vector(100, 80))]),
    unknown: false,
  }) as TextNode;
}

/** 反序列化过程中尚未加载的占位节点：uuid 已知、unknown 为 true */
function unknownEntity(uuid: string): TextNode {
  return Object.assign(Object.create(TextNode.prototype), {
    uuid,
    collisionBox: new CollisionBox([new Rectangle(new Vector(0, 0), new Vector(100, 80))]),
    unknown: true,
  }) as TextNode;
}

function section(uuid: string, children: Entity[]): Section {
  const collisionBox = new CollisionBox([new Rectangle(new Vector(0, 0), new Vector(300, 200))]);
  return Object.assign(Object.create(Section.prototype), {
    uuid,
    text: "",
    children,
    isCollapsed: false,
    locked: false,
    unknown: false,
    // Section.collisionBox 是 getter，读取这两个内部字段
    _collisionBoxNormal: collisionBox,
    _collisionBoxWhenCollapsed: collisionBox,
    adjustLocationAndSize: () => {},
    adjustChildrenStateByCollapse: () => {},
  }) as Section;
}

function lineEdge(associationList: ConnectableEntity[], uuid = crypto.randomUUID()): LineEdge {
  return new LineEdge({} as never, { associationList, uuid });
}

describe("StageManager.updateReferences", () => {
  it("breaks cyclic section parents without losing children and refuses to recreate the cycle", () => {
    const child = textNode("leaf");
    const inner = section("inner", [child]);
    const outer = section("outer", [inner]);
    inner.children.push(outer);
    const manager = createStageManager([outer, inner, child]);
    manager.updateReferences();
    expect(manager.getRootSections()).toEqual([outer]);
    expect(inner.parentSection).toBe(outer);
    expect(inner.children).toEqual([child]);
    const inOut = new SectionInOutManager({ stageManager: manager } as never);
    expect(inOut.attachEntityToSection(outer, inner)).toBe(false);
    expect(outer.parentSection).toBeNull();
    expect(child.sectionDepth).toBe(2);
  });

  it("rebuilds depth and visibility through deeply nested sections without recursion", () => {
    const leaf = textNode("leaf");
    const stage: Entity[] = [leaf];
    for (let i = 0; i < 10000; i++) stage.push(section(String(i), [stage[i]]));
    const root = stage.at(-1)! as Section;
    root.isCollapsed = true;
    Section.prototype.adjustChildrenStateByCollapse.call(root);
    expect(leaf.isHiddenBySectionCollapse).toBe(true);
    const manager = createStageManager(stage);
    manager.updateReferences({ skipSectionAdjust: true });
    expect(leaf.sectionDepth).toBe(10000);
    expect(leaf.isHiddenBySectionCollapse).toBe(true);
    root.isCollapsed = false;
    manager.updateReferences({ skipSectionAdjust: true });
    expect(leaf.isHiddenBySectionCollapse).toBe(false);
  });

  it("replaces unknown edge endpoints with the real entities on stage", () => {
    const source = textNode("source-uuid", 0, 0);
    const target = textNode("target-uuid", 300, 0);
    const edge = lineEdge([unknownEntity("source-uuid"), unknownEntity("target-uuid")]);
    const manager = createStageManager([source, target, edge]);

    manager.updateReferences();

    expect(edge.source).toBe(source);
    expect(edge.target).toBe(target);
    expect(edge.source.unknown).toBe(false);
  });

  it("only replaces the endpoint that is still unknown", () => {
    const source = textNode("source-uuid");
    const edge = lineEdge([source, unknownEntity("target-uuid")]);
    const target = textNode("target-uuid");
    const manager = createStageManager([source, target, edge]);

    manager.updateReferences();

    expect(edge.source).toBe(source);
    expect(edge.target).toBe(target);
  });

  it("keeps unknown endpoints whose uuid is not on stage", () => {
    const edge = lineEdge([unknownEntity("source-uuid"), unknownEntity("missing-uuid")]);
    const manager = createStageManager([textNode("source-uuid"), edge]);

    manager.updateReferences();

    expect(edge.source.unknown).toBe(false);
    expect(edge.target.unknown).toBe(true);
  });

  it("does not resolve endpoints against entities that cannot be connected", () => {
    // PenStroke 是 Entity 但不是 ConnectableEntity，不能作为 Edge 端点
    const penStroke = Object.assign(Object.create(PenStroke.prototype), {
      uuid: "pen-uuid",
      collisionBox: new CollisionBox([new Rectangle(new Vector(0, 0), new Vector(100, 80))]),
    }) as PenStroke;
    const edge = lineEdge([unknownEntity("pen-uuid"), unknownEntity("other-uuid")]);
    const manager = createStageManager([penStroke, edge]);

    manager.updateReferences();

    expect(edge.source.unknown).toBe(true);
  });

  it("rebuilds the section runtime tree", () => {
    const node = textNode("node-uuid", 10, 10);
    const sectionObject = section("section-uuid", [node]);
    const manager = createStageManager([sectionObject, node]);

    manager.updateReferences();

    expect(sectionObject.children).toEqual([node]);
    expect(node.parentSection).toBe(sectionObject);
    expect(manager.getRootSections()).toEqual([sectionObject]);
    expect(manager.getTopLevelEntities()).toEqual([sectionObject]);
    expect(node.sectionDepth).toBe(1);
  });

  it("assigns symmetric shifting indexes to multi-edges of the same geometry group", () => {
    const source = textNode("a", 0, 0);
    const target = textNode("b", 300, 0);
    const first = lineEdge([source, target], "11111111-1111-1111-1111-111111111111");
    const second = lineEdge([target, source], "22222222-2222-2222-2222-222222222222");
    const selfLoop = lineEdge([source, source], "33333333-3333-3333-3333-333333333333");
    const manager = createStageManager([source, target, first, second, selfLoop]);

    manager.updateReferences();

    expect([first.shiftingIndex, second.shiftingIndex].sort()).toEqual([-1, 1]);
    expect(selfLoop.shiftingIndex).toBe(0);
  });

  it("scans the association list once regardless of entity count", () => {
    // 回归护栏：修复前每个实体都会触发一次全量关系扫描，调用次数随实体数线性增长（O(N*E)）
    const stage: object[] = [];
    for (let i = 0; i < 200; i++) {
      const node = textNode(`node-${i}`, i, 0);
      stage.push(node, lineEdge([node, node]));
    }
    const manager = createStageManager(stage);
    const associationsSpy = vi.spyOn(StageManager.prototype, "getAssociations");

    manager.updateReferences();

    expect(associationsSpy).toHaveBeenCalledOnce();
    associationsSpy.mockRestore();
  });
});

describe("branch drag hit testing in sections", () => {
  it("finds the visible node rather than an overlapping section", () => {
    const node = textNode("node", 75, 75);
    const owner = section("owner", [node]);
    const coveringSection = section("cover", []);
    const isEntityCoveredByBigTitleSection = vi.fn<(entity: Entity) => boolean>(() => false);
    const manager = new StageManager({
      stage: [owner, node, coveringSection],
      sectionMethods: { isSectionBigTitleActive: () => true, isEntityCoveredByBigTitleSection },
    } as never);
    const point = new Vector(125, 110);

    manager.updateReferences();
    expect(manager.findBranchDragNodeByLocation(point)).toBe(node);
    isEntityCoveredByBigTitleSection.mockImplementation((entity: Entity) => entity === node);
    expect(manager.findBranchDragNodeByLocation(point)).toBe(coveringSection);
    isEntityCoveredByBigTitleSection.mockReturnValue(true);
    expect(manager.findBranchDragNodeByLocation(point)).toBeNull();
  });

  it.each(["locked", "collapsed"] as const)("moves %s group bounds along with its nodes", (state) => {
    const node = textNode("node", 75, 75);
    node.move = (delta) => {
      const rect = node.collisionBox.getRectangle();
      node.collisionBox.updateShapeList([rect.translate(delta)]);
    };
    const project = {
      stage: [node],
      sectionMoveDepth: 0,
      effects: { addMoveShadow: vi.fn() },
      sectionMethods: { isEntityHiddenByBigTitleSection: () => false },
    };
    const manager = new StageManager(project as never);
    Object.assign(project, { stageManager: manager });
    const group = new Section(project as never, {
      children: [node],
      text: "Group",
      locked: state === "locked",
      isCollapsed: state === "collapsed",
    });
    manager.add(group);
    if (state === "collapsed") {
      expect(node.isHiddenBySectionCollapse).toBe(true);
      expect(manager.findBranchDragNodeByLocation(group.rectangle.center)).toBe(group);
    }
    const before = node.collisionBox.getRectangle().location;
    const groupBefore = group.rectangle.location;
    const offset = new Vector(400, 500);

    group.move(offset);
    expect(group.rectangle.location).toEqual(groupBefore.add(offset));
    expect(node.collisionBox.getRectangle().location).toEqual(before.add(offset));

    group.locked = false;
    group.isCollapsed = false;
    const newCenter = node.collisionBox.getRectangle().center;
    expect(group.rectangle.isPointIn(newCenter)).toBe(true);
    manager.updateReferences();
    expect(manager.findBranchDragNodeByLocation(newCenter)).toBe(node);
  });
});

describe("branch folding", () => {
  const createFoldingManager = (stage: object[], recordStep = vi.fn()) => {
    const manager = new StageManager({
      stage,
      camera: { currentScale: 1 },
      renderer: { transformWorld2View: (point: Vector) => point, transformView2World: (point: Vector) => point },
      verticalPolyEdgeRenderer: new VerticalPolyEdgeRenderer({} as never),
      sectionMethods: {
        isEntityHiddenByBigTitleSection: () => false,
        isEntityCoveredByBigTitleSection: () => false,
        isObjectBeLockedBySection: () => false,
        isAssociationHiddenByBigTitleSection: () => false,
      },
      historyManager: { recordStep },
    } as never);
    manager.updateReferences();
    return manager;
  };

  it("keeps a folded branch and a hovered junction visible across 2500 independent branches", () => {
    const stage: object[] = [];
    for (let i = 0; i < 2500; i++) {
      const source = textNode(`s${i}`, 0, i * 200);
      const target = textNode(`t${i}`, 250, i * 200);
      const edge = lineEdge([source, target]);
      edge.isBranchCollapsed = i === 2499;
      stage.push(source, target, edge);
    }
    const manager = createFoldingManager(stage);
    const pointer = new Vector(112, 40);
    expect(manager.getBranchFoldBadges().map((badge) => badge.source.uuid)).toEqual(["s2499"]);
    const view = new Rectangle(Vector.getZero(), new Vector(500, 300));
    expect(manager.getBranchFoldBadges(pointer, view).map((badge) => badge.source.uuid)).toEqual(["s0"]);
    const far = stage[300] as TextNode;
    const readBounds = vi.spyOn(far.collisionBox, "getRectangle");
    for (let frame = 0; frame < 120; frame++) {
      const badges = manager.getBranchFoldBadges(pointer);
      expect(badges.map((badge) => badge.source.uuid)).toEqual(["s0", "s2499"]);
    }
    expect(readBounds).not.toHaveBeenCalled();
  });

  it("shows a section fold badge in the title bar and keeps it available when collapsed", () => {
    const child = textNode("child", 50, 60);
    const group = section("group", [child]);
    group.text = "Group";
    const manager = createFoldingManager([group, child]);
    const pointer = new Vector(286, 14);

    expect(manager.getSectionFoldBadges()).toEqual([]);
    expect(manager.getSectionFoldBadges(new Vector(288, 100))).toEqual([]);
    expect(manager.getSectionFoldBadges(pointer)).toEqual([
      {
        section: group,
        center: pointer,
        radius: 10,
        count: undefined,
      },
    ]);
    expect(manager.findSectionFoldBadge(pointer, pointer)?.section).toBe(group);

    group.isCollapsed = true;
    expect(manager.getSectionFoldBadges()).toEqual([
      {
        section: group,
        center: pointer,
        radius: 10,
        count: 1,
      },
    ]);
  });

  it("counts nested sections and nodes on a collapsed section badge", () => {
    const internalSections = Array.from({ length: 4 }, (_, index) => section(`internal-${index}`, []));
    const internalNodes = Array.from({ length: 3 }, (_, index) => textNode(`internal-node-${index}`));
    const group = section("group", [...internalSections, ...internalNodes]);
    group.isCollapsed = true;
    const manager = createFoldingManager([group, ...internalSections, ...internalNodes]);

    expect(manager.getSectionFoldBadges()[0]).toMatchObject({ section: group, count: 7 });
  });

  it("supports external branch folding from a section on each side", () => {
    const group = section("group", [textNode("internal")]);
    const edges = [
      { target: textNode("right", 500, 80), sourceRectangleRate: new Vector(0.99, 0.5), side: Direction.Right },
      { target: textNode("left", -300, 80), sourceRectangleRate: new Vector(0.01, 0.5), side: Direction.Left },
      { target: textNode("up", 130, -300), sourceRectangleRate: new Vector(0.5, 0.01), side: Direction.Up },
      { target: textNode("down", 130, 400), sourceRectangleRate: new Vector(0.5, 0.99), side: Direction.Down },
    ].map(({ target, sourceRectangleRate, side }) => {
      const edge = lineEdge([group, target]);
      edge.sourceRectangleRate = sourceRectangleRate;
      return { edge, target, side };
    });
    const manager = createFoldingManager([group, ...edges.flatMap(({ edge, target }) => [target, edge])]);

    for (const { edge, target, side } of edges) {
      manager.toggleBranchCollapse({ source: group, side });
      expect(edge.isBranchCollapsed).toBe(true);
      expect(manager.isHiddenByBranchCollapse(target)).toBe(true);
    }
  });

  it("folds a normal-node branch whose target is a section", () => {
    const source = textNode("source");
    const inside = textNode("inside");
    const target = section("target", [inside]);
    const edge = lineEdge([source, target]);
    edge.sourceRectangleRate = new Vector(0.99, 0.5);
    const manager = createFoldingManager([source, target, inside, edge]);

    manager.toggleBranchCollapse({ source, side: Direction.Right });

    expect(edge.isBranchCollapsed).toBe(true);
    expect(manager.isHiddenByBranchCollapse(target)).toBe(true);
    expect(manager.isHiddenByBranchCollapse(inside)).toBe(true);
  });

  it("folds a branch between two sections", () => {
    const sourceInside = textNode("source-inside");
    const targetInside = textNode("target-inside");
    const source = section("source", [sourceInside]);
    const target = section("target", [targetInside]);
    const edge = lineEdge([source, target]);
    edge.sourceRectangleRate = new Vector(0.99, 0.5);
    const manager = createFoldingManager([source, target, sourceInside, targetInside, edge]);

    manager.toggleBranchCollapse({ source, side: Direction.Right });

    expect(edge.isBranchCollapsed).toBe(true);
    expect(manager.isHiddenByBranchCollapse(target)).toBe(true);
    expect(manager.isHiddenByBranchCollapse(targetInside)).toBe(true);
  });

  it("routes a section fold click through the section pack manager", () => {
    const child = textNode("child");
    const group = section("group", [child]);
    const toggleSectionCollapse = vi.fn();
    const recordStep = vi.fn();
    const manager = new StageManager({
      stage: [group, child],
      sectionPackManager: { toggleSectionCollapse },
      historyManager: { recordStep },
    } as never);

    manager.toggleSectionCollapse(group);

    expect(toggleSectionCollapse).toHaveBeenCalledWith(group);
    expect(recordStep).toHaveBeenCalledOnce();
  });

  it("shows the minus only at a hovered junction and leaves the line body clickable", () => {
    const root = textNode("root");
    const child = textNode("child", 250);
    const sibling = textNode("sibling", 0, 250);
    const horizontal = lineEdge([root, child]);
    const vertical = lineEdge([root, sibling]);
    const manager = createFoldingManager([root, child, sibling, horizontal, vertical]);
    expect(manager.getBranchFoldBadges()).toEqual([]);
    expect(manager.getBranchFoldBadges(new Vector(175, 170))).toEqual([]);
    const rightJunction = horizontal.bodyLine.start.add(new Vector(12, 0));
    expect(manager.getBranchFoldBadges(rightJunction)).toEqual([
      {
        source: root,
        side: Direction.Right,
        center: rightJunction,
        radius: 10,
        count: undefined,
        origin: horizontal.bodyLine.start,
      },
    ]);
    expect(manager.findBranchFoldBadge(rightJunction, rightJunction)).toMatchObject({
      source: root,
      side: Direction.Right,
    });
    const lineBody = horizontal.bodyLine.midPoint();
    expect(manager.getBranchFoldBadges(lineBody)).toEqual([]);
    expect(manager.findBranchFoldBadge(lineBody, rightJunction)).toBeUndefined();
    const lowerJunction = vertical.bodyLine.start.add(new Vector(0, 12));
    expect(manager.findBranchFoldBadge(lowerJunction, lowerJunction)).toMatchObject({
      source: root,
      side: Direction.Down,
    });
  });

  it("uses the source junction of an orthogonal edge", () => {
    const root = textNode("root");
    const child = textNode("child", 400, 160);
    const edge = lineEdge([root, child]);
    const manager = createFoldingManager([root, child, edge]);
    const settings = Settings.lineStyle;
    Settings.lineStyle = "vertical";
    try {
      const [origin, turn] = new VerticalPolyEdgeRenderer({} as never).getPolyline(edge).points;
      const pointer = origin.add(new Vector(12, 0));
      expect(manager.getBranchFoldBadges(pointer)[0]).toMatchObject({ source: root, side: Direction.Right, origin });
      expect(manager.getBranchFoldBadges(turn)).toEqual([]);
      manager.toggleBranchCollapse({ source: root, side: Direction.Right });
      expect(manager.getBranchFoldBadges()[0].origin).toEqual(origin);
    } finally {
      Settings.lineStyle = settings;
    }
  });

  it("folds all children on one side, counts unique descendants, and keeps other sides open", () => {
    const root = textNode("root");
    const child = textNode("child", 250);
    const sibling = textNode("sibling", 250, 140);
    const otherSide = textNode("otherSide", -250);
    const grandchild = textNode("grandchild", 500);
    const reference = textNode("reference", 250, 200);
    const branch = lineEdge([root, child]);
    const siblingBranch = lineEdge([root, sibling]);
    branch.sourceRectangleRate = siblingBranch.sourceRectangleRate = new Vector(0.99, 0.5);
    const otherBranch = lineEdge([root, otherSide]);
    const nested = lineEdge([child, grandchild]);
    const shared = lineEdge([sibling, grandchild]);
    const dashed = lineEdge([root, reference]);
    dashed.lineType = "dashed";
    const stage = [
      root,
      child,
      sibling,
      otherSide,
      grandchild,
      reference,
      branch,
      siblingBranch,
      otherBranch,
      nested,
      shared,
      dashed,
    ];
    const recordStep = vi.fn();
    const manager = createFoldingManager(stage, recordStep);

    manager.toggleBranchCollapse({ source: child, side: Direction.Right });
    manager.toggleBranchCollapse({ source: sibling, side: Direction.Right });
    child.isSelected = branch.isSelected = true;
    manager.toggleBranchCollapse({ source: root, side: Direction.Right });
    const badges = manager.getBranchFoldBadges();
    expect(badges).toHaveLength(1);
    const [badge] = badges;
    expect(badge.count).toBe(3);
    expect(manager.findBranchFoldBadge(badge.center)).toMatchObject({ source: root, side: Direction.Right });
    expect(manager.findTextNodeByLocation(child.geometryCenter)).toBeNull();
    expect(manager.isHiddenByBranchCollapse(branch)).toBe(true);
    expect(manager.isHiddenByBranchCollapse(nested)).toBe(true);
    expect(manager.isHiddenByBranchCollapse(reference)).toBe(false);
    expect(manager.isHiddenByBranchCollapse(siblingBranch)).toBe(true);
    expect(manager.isHiddenByBranchCollapse(otherBranch)).toBe(false);
    expect(child.isSelected).toBe(false);
    expect(branch.isSelected).toBe(false);

    manager.toggleBranchCollapse({ source: root, side: Direction.Right });
    expect(manager.findTextNodeByLocation(child.geometryCenter)).toBe(child);
    expect(manager.isHiddenByBranchCollapse(branch)).toBe(false);
    expect(manager.isHiddenByBranchCollapse(grandchild)).toBe(true);
    expect(manager.getLineEdges()).toHaveLength(6);
    expect(recordStep).toHaveBeenCalledTimes(4);
  });

  it("reveals a nested outline target without opening an unrelated branch", () => {
    const root = textNode("root");
    const child = textNode("child", 250);
    const target = textNode("target", 500);
    const other = textNode("other", -250);
    const edges = [lineEdge([root, child]), lineEdge([child, target]), lineEdge([root, other])];
    for (const edge of edges) edge.isBranchCollapsed = true;
    const manager = createFoldingManager([root, child, target, other, ...edges]);
    expect(manager.isHiddenByBranchCollapse(target)).toBe(true);
    manager.revealBranch(target);
    expect(manager.isHiddenByBranchCollapse(target)).toBe(false);
    expect(manager.isHiddenByBranchCollapse(other)).toBe(true);
  });

  it("merges old node folds into a single count for the side", () => {
    const root = textNode("root");
    root.legacyBranchCollapsed = true;
    const child = textNode("child", 250);
    const sibling = textNode("sibling", 250, 130);
    const first = lineEdge([root, child]);
    const second = lineEdge([root, sibling]);
    first.sourceRectangleRate = second.sourceRectangleRate = new Vector(0.99, 0.5);
    const manager = createFoldingManager([root, child, sibling, first, second]);

    const badges = manager.getBranchFoldBadges();
    expect(badges).toHaveLength(1);
    expect(badges[0].count).toBe(2);
    expect(manager.findBranchFoldBadge(badges[0].center)).toMatchObject({ source: root, side: Direction.Right });
    manager.toggleBranchCollapse({ source: root, side: Direction.Right });
    manager.updateReferences();
    expect(first.isBranchCollapsed).toBe(false);
    expect(second.isBranchCollapsed).toBe(false);
    expect(manager.isHiddenByBranchCollapse(child)).toBe(false);
    expect(manager.isHiddenByBranchCollapse(sibling)).toBe(false);
  });

  it("folds parallel links together and counts their destination once", () => {
    const root = textNode("root");
    const child = textNode("child", 250);
    const first = lineEdge([root, child]);
    const second = lineEdge([root, child]);
    const manager = createFoldingManager([root, child, first, second]);

    manager.toggleBranchCollapse({ source: root, side: Direction.Right });
    expect(manager.isHiddenByBranchCollapse(first)).toBe(true);
    expect(manager.isHiddenByBranchCollapse(second)).toBe(true);
    expect(manager.isHiddenByBranchCollapse(child)).toBe(true);
    expect(manager.getBranchFoldBadges().map((badge) => badge.count)).toEqual([1]);
  });

  it("counts shared descendants once, preserves open routes, and excludes the source in cycles", () => {
    const link = (source: string, target: string, isBranchCollapsed = false) => ({ source, target, isBranchCollapsed });
    const folded = link("a", "b", true);
    const cycle = link("cycle", "loop", true);
    const outgoing = new Map([
      ["a", [folded]],
      ["b", [link("b", "c"), link("b", "d")]],
      ["d", [link("d", "c")]],
      ["other", [link("other", "c")]],
      ["cycle", [cycle]],
      ["loop", [link("loop", "cycle")]],
    ]);
    expect(findHiddenBranchNodes(outgoing, [folded, cycle])).toEqual(new Set(["b", "d", "loop"]));
    expect(getBranchSize(outgoing, folded.source, [folded.target])).toBe(3);
    expect(getBranchSize(outgoing, cycle.source, [cycle.target])).toBe(1);
  });

  it("scales branch and section fold badges proportionally with camera scale in world space", () => {
    const child = textNode("child", 50, 60);
    const leaf = textNode("leaf", 500, 80);
    const group = section("group", [child]);
    group.text = "Group";
    const edge = lineEdge([group, leaf]);
    edge.sourceRectangleRate = new Vector(0.99, 0.5);
    const camera = { currentScale: 1 };
    const manager = new StageManager({
      stage: [group, child, leaf, edge],
      camera,
      renderer: {
        transformWorld2View: (point: Vector) => point.multiply(camera.currentScale),
        transformView2World: (point: Vector) => point.divide(camera.currentScale),
      },
      verticalPolyEdgeRenderer: new VerticalPolyEdgeRenderer({} as never),
      sectionMethods: {
        isEntityHiddenByBigTitleSection: () => false,
        isEntityCoveredByBigTitleSection: () => false,
        isObjectBeLockedBySection: () => false,
        isAssociationHiddenByBigTitleSection: () => false,
      },
      historyManager: { recordStep: vi.fn() },
    } as never);
    manager.updateReferences();

    const groupRect = group.collisionBox.getRectangle();
    const branchOriginWorld = edge.bodyLine.start;

    for (const scale of [0.5, 2]) {
      camera.currentScale = scale;
      const sectionWorldCenter = new Vector(groupRect.right - 14, groupRect.top + 14);
      const sectionViewPointer = sectionWorldCenter.multiply(scale);
      const [sectionBadge] = manager.getSectionFoldBadges(sectionViewPointer);
      expect(sectionBadge.radius).toBeCloseTo(10 * scale);
      expect(sectionBadge.center.x).toBeCloseTo(sectionWorldCenter.x * scale);
      expect(sectionBadge.center.y).toBeCloseTo(sectionWorldCenter.y * scale);
      expect(manager.findSectionFoldBadge(sectionViewPointer, sectionViewPointer)?.section).toBe(group);

      const branchWorldCenter = branchOriginWorld.add(new Vector(12, 0));
      const branchViewPointer = branchWorldCenter.multiply(scale);
      const [branchBadge] = manager.getBranchFoldBadges(branchViewPointer);
      expect(branchBadge.radius).toBeCloseTo(10 * scale);
      expect(branchBadge.center.x).toBeCloseTo(branchWorldCenter.x * scale);
      expect(branchBadge.center.y).toBeCloseTo(branchWorldCenter.y * scale);
      expect(manager.findBranchFoldBadge(branchViewPointer, branchViewPointer)).toMatchObject({
        source: group,
        side: Direction.Right,
      });
    }
  });
});

describe("section empty title bar", () => {
  it("always keeps the 50px title bar bounds and hit rectangle when section text is empty", () => {
    const child = textNode("child", 100, 100);
    const childRect = child.collisionBox.getRectangle();
    const emptySec = new Section(
      {
        stageManager: {
          getMultiTargetNonLineEdges: () => [],
          getAssociations: () => [],
          updateSpatialIndex: vi.fn(),
        },
        sectionMethods: { isEntityInSection: () => false },
        effects: { addMoveShadow: vi.fn() },
        sectionMoveDepth: 0,
      } as never,
      {
        text: "",
        children: [child],
      },
    );

    const rect = emptySec.rectangle;
    expect(rect.top).toBe(childRect.top - Section.AUTO_PADDING - 50);
    expect(emptySec.collisionBox.isContainsPoint(new Vector(rect.center.x, rect.top + 20))).toBe(true);
  });
});

describe("big-title section interaction isolation", () => {
  it("exposes only the outermost big-title section fold badge and hides inner fold badges even when contents are visible", () => {
    const leaf = textNode("leaf", 80, 80);
    const inner = section("inner", [leaf]);
    inner.isCollapsed = true;
    const outer = section("outer", [inner]);
    outer.isSelected = true;

    const covered = new Set<Entity>([inner, leaf]);
    const manager = new StageManager({
      stage: [outer, inner, leaf],
      camera: { currentScale: 0.2 },
      renderer: {
        transformWorld2View: (point: Vector) => point.multiply(0.2),
        transformView2World: (point: Vector) => point.divide(0.2),
      },
      verticalPolyEdgeRenderer: new VerticalPolyEdgeRenderer({} as never),
      sectionMethods: {
        // 即使“大标题时隐藏内部内容”关闭，交互仍应只命中外层 Section
        isEntityHiddenByBigTitleSection: () => false,
        isEntityCoveredByBigTitleSection: (entity: Entity) => covered.has(entity),
        isObjectBeLockedBySection: () => false,
        isAssociationHiddenByBigTitleSection: () => false,
      },
      historyManager: { recordStep: vi.fn() },
    } as never);
    manager.updateReferences();

    const badges = manager.getSectionFoldBadges();
    expect(badges).toHaveLength(1);
    expect(badges[0].section).toBe(outer);

    // 缩小时未选中外层框，悬停外层徽章位置也能唤醒外层徽章，而不会命中内层徽章
    outer.isSelected = false;
    const outerBadgeView = badges[0].center;
    expect(manager.findSectionFoldBadge(outerBadgeView, outerBadgeView)?.section).toBe(outer);
  });

  it("blocks findEntityByLocation, branch drag, details/text/edge hit tests, and selectAll for covered children", () => {
    const child = textNode("child", 80, 80);
    const inner = section("inner", [child]);
    const outer = section("outer", [inner]);
    const covered = new Set<Entity>([inner, child]);

    const manager = new StageManager({
      stage: [outer, inner, child],
      sectionMethods: {
        isSectionBigTitleActive: (sec: Section) => sec === outer || sec === inner,
        isEntityHiddenByBigTitleSection: () => false,
        isEntityCoveredByBigTitleSection: (entity: Entity) => covered.has(entity),
      },
    } as never);
    manager.updateReferences();

    const insidePoint = new Vector(100, 100);
    expect(manager.findEntityByLocation(insidePoint)).toBe(outer);
    expect(manager.findConnectableEntityByLocation(insidePoint)).toBe(outer);
    expect(manager.findBranchDragNodeByLocation(insidePoint)).toBe(outer);
    expect(manager.findTextNodeByLocation(insidePoint)).toBeNull();
    expect(manager.findSectionByLocation(insidePoint)).toBe(outer);

    outer.isSelected = false;
    inner.isSelected = false;
    child.isSelected = false;
    manager.selectAll();
    expect(outer.isSelected).toBe(true);
    expect(inner.isSelected).toBe(false);
    expect(child.isSelected).toBe(false);
  });

  it("skips branch-collapsed nodes and respects exclude predicate in findConnectableEntityByLocation and SectionMethods", () => {
    const root = textNode("root", 0, 0);
    const collapsedBranchNode = textNode("collapsed-branch", 400, 100);
    const collapsedBranchSectionChild = textNode("collapsed-branch-sec-child", 410, 310);
    const collapsedBranchSection = section("collapsed-branch-sec", [collapsedBranchSectionChild]);
    Object.assign(collapsedBranchSection, {
      _collisionBoxNormal: new CollisionBox([new Rectangle(new Vector(380, 280), new Vector(200, 150))]),
    });
    const foldEdge = lineEdge([root, collapsedBranchNode]);
    foldEdge.isBranchCollapsed = true;
    const sectionFoldEdge = lineEdge([root, collapsedBranchSection]);
    sectionFoldEdge.isBranchCollapsed = true;

    const innerSource = textNode("inner-source", 50, 50);
    const innerSibling = textNode("inner-sibling", 160, 50);
    const parentSection = section("parent-sec", [innerSource, innerSibling]);
    const parentTitleBox = new CollisionBox([
      ...new Rectangle(new Vector(20, 20), new Vector(280, 140)).getBoundingLines(),
      new Rectangle(new Vector(20, 20), new Vector(280, 50)),
    ]);
    Object.assign(parentSection, {
      _collisionBoxNormal: parentTitleBox,
    });
    const externalUnderTitle = textNode("external-under-title", 40, 25);

    const project: Record<string, unknown> = {
      stage: [
        root,
        collapsedBranchNode,
        collapsedBranchSection,
        collapsedBranchSectionChild,
        foldEdge,
        sectionFoldEdge,
        externalUnderTitle,
        parentSection,
        innerSource,
        innerSibling,
      ],
    };
    const manager = new StageManager(project as never);
    const sectionMethods = new SectionMethods(project as never);
    Object.assign(project, { stageManager: manager, sectionMethods });
    manager.updateReferences();

    // 分支折叠隐藏的节点和隐藏分支节点后面重叠的可见节点均应正确过滤
    expect(manager.findConnectableEntityByLocation(new Vector(420, 120))).toBeNull();
    expect(manager.findConnectableEntityByLocation(new Vector(420, 330))).toBeNull();
    expect(sectionMethods.getSectionsByInnerLocation(new Vector(420, 330))).toEqual([]);

    // 排除祖先 Section 时，应穿透祖先标题栏命中其背后的外部节点，同时仍能命中框内子节点
    const hitThroughAncestor = manager.findConnectableEntityByLocation(
      new Vector(50, 35),
      (entity) => entity === parentSection,
    );
    expect(hitThroughAncestor).toBe(externalUnderTitle);
    const hitInnerSibling = manager.findConnectableEntityByLocation(
      new Vector(180, 70),
      (entity) => entity === parentSection,
    );
    expect(hitInnerSibling).toBe(innerSibling);
  });
});
