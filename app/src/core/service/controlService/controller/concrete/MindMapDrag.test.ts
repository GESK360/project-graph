import type { Project } from "@/core/Project";
import { AutoLayoutFastTree } from "@/core/service/controlService/autoLayoutEngine/autoLayoutFastTreeMode";
import { KeyBindsUI } from "@/core/service/controlService/shortcutKeysEngine/KeyBindsUI";
import { Settings } from "@/core/service/Settings";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { GraphMethods } from "@/core/stage/stageManager/basicMethods/GraphMethods";
import { SectionMethods } from "@/core/stage/stageManager/basicMethods/SectionMethods";
import { EntityMoveManager } from "@/core/stage/stageManager/concreteMethods/StageEntityMoveManager";
import { SectionInOutManager } from "@/core/stage/stageManager/concreteMethods/StageSectionInOutManager";
import { SectionPackManager } from "@/core/stage/stageManager/concreteMethods/StageSectionPackManager";
import { StageManager } from "@/core/stage/stageManager/StageManager";
import { Direction } from "@/types/directions";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { describe, expect, it, vi } from "vitest";
import { ControllerEntityClickSelectAndMoveClass } from "./ControllerEntityClickSelectAndMove";
import { ControllerLayerMovingClass } from "./ControllerEntityLayerMoving";
import { ControllerNodeConnectionClass } from "./ControllerNodeConnection";
import {
  getMindMapAllowedSides,
  MindMapDrag,
  mindMapPorts,
  moveMindMapSibling,
  reflowMindMapTree,
  reflowMindMapTreesForEntities,
} from "./MindMapDrag";
import { ControllerUtils } from "./utilsControl";

vi.mock("@/core/Project", () => ({ Project: class {}, service: () => () => {} }));
vi.mock("@/core/TabWorkspace", () => ({ TabWorkspace: {} }));
vi.mock("./utilsControlTools", () => ({ AutoCompleteManager: class {} }));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    defaultEdgeArrowType: "default",
    mouseLeftMode: "selectAndMove",
    persistentDragToConnectMindMap: false,
    persistentDragToConnectMindMapAligned: false,
    textNodeAutoFormatTreeWhenInput: true,
  },
}));
vi.mock("@/core/service/controlService/shortcutKeysEngine/KeyBindsUI", () => ({
  KeyBindsUI: { getUIKeyBind: vi.fn() },
}));
vi.mock("@/core/service/dataManageService/connectNodeSmartTools", () => ({ ConnectNodeSmartTools: {} }));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectangleNoteEffect", () => ({
  RectangleNoteEffect: class {},
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectangleRenderEffect", () => ({
  RectangleRenderEffect: class {},
}));
vi.mock("@/utils/platform", () => ({ isMac: false }));
vi.mock("@/core/service/feedbackService/SoundService", () => ({
  SoundService: {
    play: {
      connectLineStart: vi.fn(),
      packEntityToSectionSoundFile: vi.fn(),
      entityJumpSoundFile: vi.fn(),
    },
  },
}));
vi.mock("@/core/stage/stageObject/entity/TextNode", () => ({ TextNode: class {} }));
vi.mock("@/core/stage/stageObject/entity/ConnectPoint", () => ({ ConnectPoint: class {} }));
vi.mock("@/core/stage/stageObject/association/MutiTargetUndirectedEdge", () => ({
  MultiTargetUndirectedEdge: class {},
}));
vi.mock("@/core/stage/stageObject/association/EdgeCollisionBoxGetter", () => ({ EdgeCollisionBoxGetter: {} }));
vi.mock("@/core/render/canvas2d/renderer", () => ({ Renderer: { FONT_SIZE: 32, NODE_PADDING: 14 } }));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => Vector.getZero(),
  getTextSize: () => new Vector(20, 20),
  resolveFontFamily: () => "sans-serif",
}));

function setup() {
  const nodes: ConnectableEntity[] = [];
  const sections: Section[] = [];
  const edges: LineEdge[] = [];
  const section = (...children: ConnectableEntity[]) => {
    const group = new Section(project, { text: "Group", children });
    sections.push(group);
    nodes.push(group);
    for (const child of children) child.parentSection = group;
    return group;
  };
  const node = (x: number, y: number, size = new Vector(40, 30)) => {
    const rect = new Rectangle(new Vector(x, y), size);
    const entity = Object.assign(Object.create(ConnectableEntity.prototype), {
      uuid: `node-${nodes.length}`,
      collisionBox: { getRectangle: () => rect.clone() },
      move: (offset: Vector) => (rect.location = rect.location.add(offset)),
      moveTo: (location: Vector) => (rect.location = location.clone()),
      parentSection: null,
    }) as ConnectableEntity;
    nodes.push(entity);
    return entity;
  };
  const parent = node(0, 0, new Vector(100, 80));
  const root = node(-300, -300);
  const recordStep = vi.fn();
  const updateReferences = vi.fn();
  const changeEdgesConnectLocation = vi.fn((edges: LineEdge[], direction: Direction, isSource = false) => {
    const rates = {
      [Direction.Up]: new Vector(0.5, 0.01),
      [Direction.Down]: new Vector(0.5, 0.99),
      [Direction.Left]: new Vector(0.01, 0.5),
      [Direction.Right]: new Vector(0.99, 0.5),
    };
    for (const edge of edges) {
      if (isSource) edge.sourceRectangleRate = rates[direction];
      else edge.targetRectangleRate = rates[direction];
    }
  });
  const pressingKeySet = new Set<string>();
  const project = {
    sectionMoveDepth: 0,
    camera: { currentScale: 1 },
    controller: { camera: {}, pressingKeySet, rectangleSelect: {}, cutting: {} },
    controllerUtils: { isClickedResizeRect: () => false, getClickedStageObject: () => root },
    renderer: { transformView2World: (view: Vector) => view },
    effects: { addMoveShadow: vi.fn() },
    historyManager: { recordStep },
    stageUtils: { replaceAutoNameTemplate: () => "Section_0" },
    stageManager: {
      getStageObjects: () => [...nodes, ...edges],
      getEntities: () => nodes,
      getSections: () => sections,
      getRootSections: () => sections.filter((section) => section.parentSection === null),
      isHiddenByBranchCollapse: () => false,
      isHaveEntitySelected: () => nodes.some((node) => node.isSelected),
      getConnectableEntity: () => nodes,
      getEdges: () => edges,
      getLineEdges: () => edges,
      getIncidentAssociations: (id: string) =>
        edges.filter((edge) => edge.source.uuid === id || edge.target.uuid === id),
      getAssociations: () => edges,
      changeEdgesConnectLocation,
      getConnectableEntityByUUID: (id: string) => nodes.find((node) => node.uuid === id),
      getSectionByUUID: (id: string) => sections.find((section) => section.uuid === id),
      isEntityExists: (id: string) => nodes.some((node) => node.uuid === id),
      add: (object: LineEdge | Section, skipUpdateReferences = false) => {
        if (object instanceof Section) {
          sections.push(object);
          nodes.push(object);
          for (const child of object.children) child.parentSection = object;
        } else {
          edges.push(object);
        }
        if (!skipUpdateReferences) updateReferences();
      },
      delete: (edge: LineEdge) => edges.splice(edges.indexOf(edge), 1),
      updateReferences,
    },
  } as unknown as Project;
  Object.assign(project, {
    graphMethods: new GraphMethods(project),
    autoLayoutFastTree: new AutoLayoutFastTree(project),
    entityMoveManager: new EntityMoveManager(project),
    sectionMethods: new SectionMethods(project),
    sectionInOutManager: new SectionInOutManager(project),
  });
  return { project, parent, root, node, section, edges, recordStep, pressingKeySet, changeEdgesConnectLocation };
}

describe("mind-map drag direction lookup", () => {
  it("shares a single-parent path without leaking merged directions to either parent", () => {
    const { project, parent, node } = setup();
    const left = node(-300, 0);
    const right = node(300, 0);
    const merge = node(0, 300);
    const child = node(0, 500);
    const incoming = new Map([
      [left, [new LineEdge(project, { associationList: [parent, left] })]],
      [right, [new LineEdge(project, { associationList: [parent, right] })]],
      [
        merge,
        [
          new LineEdge(project, { associationList: [left, merge] }),
          new LineEdge(project, { associationList: [right, merge] }),
        ],
      ],
      [child, [new LineEdge(project, { associationList: [merge, child] })]],
    ]);
    const cache = new Map();
    const result = getMindMapAllowedSides(child, incoming, cache);
    expect(result).toEqual(new Set(["left", "right"]));
    expect(getMindMapAllowedSides(merge, incoming, cache)).toBe(result);
    expect(getMindMapAllowedSides(left, incoming, cache)).toEqual(new Set(["left"]));
    expect(getMindMapAllowedSides(right, incoming, cache)).toEqual(new Set(["right"]));
  });

  it("refreshes the launch side when a connection changes between pointer updates", () => {
    const { project, parent, node, root, edges } = setup();
    const child = node(400, 300);
    const edge = new LineEdge(project, { associationList: [parent, child] });
    edges.push(edge);
    const drag = new MindMapDrag(project, root, root.collisionBox.getRectangle().center);
    const pointer = new Vector(445, 315);
    expect(drag.update(pointer).contact).toEqual({ node: child, side: "right" });
    edge.sourceRectangleRate = mindMapPorts.top.source.clone();
    edge.targetRectangleRate = mindMapPorts.top.target.clone();
    expect(drag.update(pointer).contact?.node).not.toBe(child);
  });
});

describe("mind-map sibling shortcuts", () => {
  it("swaps the third and second branches and can swap them back", () => {
    const { project, parent, node, edges, recordStep } = setup();
    const siblings = Array.from({ length: 5 }, (_, i) => node(250, -60 + i * 45));
    const otherSide = node(-190, 30);
    const descendant = node(480, 30);
    edges.push(
      ...siblings.map((child) => new LineEdge(project, { associationList: [parent, child] })),
      new LineEdge(project, { associationList: [parent, otherSide] }),
      new LineEdge(project, { associationList: [siblings[2], descendant] }),
    );
    const originalEdges = [...edges];
    const y = (member: ConnectableEntity) => member.collisionBox.getRectangle().top;
    const order = () => [...siblings].sort((a, b) => y(a) - y(b)).map((member) => siblings.indexOf(member) + 1);
    moveMindMapSibling(project, siblings[2], -1);
    expect(order()).toEqual([1, 3, 2, 4, 5]);
    expect(y(descendant)).toBe(y(siblings[2]));
    expect(y(otherSide)).toBe(30);
    expect(edges).toEqual(originalEdges);
    expect(recordStep).toHaveBeenCalledOnce();

    moveMindMapSibling(project, siblings[2], 1);
    expect(order()).toEqual([1, 2, 3, 4, 5]);
    expect(y(descendant)).toBe(30);
    moveMindMapSibling(project, siblings[0], -1);
    expect(recordStep).toHaveBeenCalledTimes(2);
  });

  it("moves section contents and keeps spacing for branches of different heights", () => {
    const { project, parent, node, section, edges, recordStep } = setup();
    const first = node(250, -80);
    const inner = node(270, 65);
    const group = section(inner, node(270, 115));
    const { source, target } = mindMapPorts.right;
    for (const branch of [first, group]) {
      edges.push(
        new LineEdge(project, {
          associationList: [parent, branch],
          sourceRectangleRate: source.clone(),
          targetRectangleRate: target.clone(),
        }),
      );
    }
    const rect = (member: ConnectableEntity) => member.collisionBox.getRectangle();
    const gap = rect(group).top - rect(first).bottom;
    const innerOffset = rect(inner).top - rect(group).top;
    const top = rect(first).top;
    moveMindMapSibling(project, group, -1);
    expect(rect(group).top).toBe(top);
    expect(rect(first).top - rect(group).bottom).toBe(gap);
    expect(rect(inner).top - rect(group).top).toBe(innerOffset);
    expect(recordStep).toHaveBeenCalledOnce();
  });
});

describe("mind-map drag", () => {
  it.each(["preserve", "align"] as const)("spaces and aligns the %s branch inside nested sections", (mode) => {
    const { project, parent, root, section, node, edges, recordStep } = setup();
    const child = node(-500, -300);
    const grandchild = node(-550, -400);
    const referenceOnly = node(-700, -600);
    const source = section(root, referenceOnly);
    const previousChildSection = section(child, grandchild);
    parent.move(new Vector(300, 100));
    const destination = section(parent);
    const neighboringSection = section(node(455, 205));
    const outerSection = section(destination, neighboringSection);
    const rootSection = section(outerSection, source, previousChildSection);
    const childEdge = new LineEdge(project, { associationList: [root, child] });
    const grandchildEdge = new LineEdge(project, { associationList: [child, grandchild] });
    const reference = new LineEdge(project, { associationList: [root, referenceOnly], lineType: "dashed" });
    edges.push(childEdge, grandchildEdge, reference);

    const drag = new MindMapDrag(project, root, new Vector(-300, -300), mode);
    const release = new Vector(411, 133);
    const ghostCenter = release.add(root.collisionBox.getRectangle().size.multiply(0.5));
    expect(project.sectionMethods.getInnermostSectionByLocation(ghostCenter)).toBe(neighboringSection);
    drag.update(release);
    expect(drag.preview?.contact).toEqual({ node: parent, side: "right" });
    drag.drop(release);

    expect(edges.at(-1)).toMatchObject({ associationList: [parent, root] });
    expect(edges.slice(0, -1)).toEqual([childEdge, grandchildEdge, reference]);
    expect(destination.children).toEqual([parent, root, child, grandchild]);
    for (const member of [root, child, grandchild]) expect(member.parentSection).toBe(destination);
    expect(outerSection.children).toEqual([destination, neighboringSection]);
    expect(rootSection.children).toEqual([outerSection, source, previousChildSection]);
    expect(source.children).toEqual([referenceOnly]);
    expect(previousChildSection.children).toEqual([]);
    const rootRect = root.collisionBox.getRectangle();
    const parentRect = parent.collisionBox.getRectangle();
    expect(rootRect.left - parentRect.right).toBeGreaterThanOrEqual(150);
    expect(rootRect.center.y).toBe(parentRect.center.y);
    expect(recordStep).toHaveBeenCalledOnce();
  });

  it.each([false, true])("updates the original section when the ghost leaves it: %s", (leavesSection) => {
    const { project, root, section, node, edges, recordStep } = setup();
    const child = node(-500, -300);
    const stationary = node(-500, -450);
    const group = section(root, child, stationary);
    const edge = new LineEdge(project, { associationList: [root, child] });
    edges.push(edge);
    const start = new Vector(-300, -300);
    const release = leavesSection ? new Vector(120, -150) : new Vector(-410, -355);

    new MindMapDrag(project, root, start).drop(release);

    expect(root.collisionBox.getRectangle().location).toEqual(release);
    expect(child.collisionBox.getRectangle().location).toEqual(new Vector(-500, -300).add(release.subtract(start)));
    expect(root.parentSection).toBe(leavesSection ? null : group);
    expect(child.parentSection).toBe(leavesSection ? null : group);
    expect(group.children).toEqual(leavesSection ? [stationary] : [root, child, stationary]);
    expect(edges).toEqual([edge]);
    expect(project.stageManager.updateReferences).toHaveBeenCalledOnce();
    expect(recordStep).toHaveBeenCalledOnce();
  });

  it.each([
    ["preserve", false],
    ["align", false],
    ["preserve", true],
    ["align", true],
  ] as const)("connects two sections on the outside in %s mode (nested parent: %s)", (mode, nested) => {
    const { project, parent, root, section, node, edges, recordStep } = setup();
    const source = section(root);
    const target = section(parent);
    const containingSection = nested ? section(target) : null;
    const child = node(-120, -260);
    const internal = new LineEdge(project, { associationList: [source, root] });
    const outgoing = new LineEdge(project, { associationList: [source, child] });
    edges.push(internal, outgoing);
    const start = source.rectangle.leftTop;
    const release = new Vector(target.rectangle.right + 2, target.rectangle.center.y - source.rectangle.height / 2);
    vi.mocked(project.stageManager.updateReferences).mockImplementation(() => {
      source.adjustLocationAndSize();
      target.adjustLocationAndSize();
      containingSection?.adjustLocationAndSize();
    });
    const targetBefore = target.rectangle;

    const drag = new MindMapDrag(project, source, start, mode);
    drag.update(release);
    expect(drag.preview?.contact).toEqual({ node: target, side: "right" });
    drag.drop(release);

    expect(edges).toHaveLength(3);
    const edge = edges.at(-1)!;
    expect(edge).toMatchObject({ source: target, target: source });
    expect(edge.bodyLine.start).toEqual(target.rectangle.rightCenter);
    expect(edge.bodyLine.end).toEqual(source.rectangle.leftCenter);
    expect(edge.bodyLine.end.x).toBeGreaterThan(edge.bodyLine.start.x);
    expect(target.rectangle).toEqual(targetBefore);
    expect(target.children).toEqual([parent]);
    expect(source.children).toEqual([root]);
    expect(source.parentSection).toBe(containingSection);
    expect(root.parentSection).toBe(source);
    expect(child.parentSection).toBe(containingSection);
    if (containingSection) expect(containingSection.children).toEqual([target, source, child]);
    expect(recordStep).toHaveBeenCalledOnce();
  });

  it.each([false, true])("connects into unlocked expanded sections and ignores locked ones (locked: %s)", (locked) => {
    const { project, root, section, node, edges, recordStep } = setup();
    const child = node(-450, -300);
    const source = section(root, child);
    const destination = section(node(100, 100), node(600, 400));
    const outer = section(destination);
    destination.locked = locked;
    const edge = new LineEdge(project, { associationList: [root, child] });
    edges.push(edge);
    const start = root.collisionBox.getRectangle().leftTop;
    const release = new Vector(250, 175);
    const drag = new MindMapDrag(project, root, start);
    drag.update(release);
    expect(drag.preview?.contact).toEqual(locked ? undefined : { node: destination, side: "left" });
    drag.drop(release);

    if (locked) {
      expect(root.collisionBox.getRectangle().location).toEqual(release);
      expect(child.collisionBox.getRectangle().location).toEqual(new Vector(-450, -300).add(release.subtract(start)));
      expect(root.parentSection).toBeNull();
      expect(child.parentSection).toBeNull();
      expect(outer.children).toEqual([destination]);
      expect(edges).toEqual([edge]);
    } else {
      expect(root.parentSection).toBe(outer);
      expect(child.parentSection).toBe(outer);
      expect(outer.children).toEqual([destination, root, child]);
      expect(edges).toHaveLength(2);
      expect(edges[1]).toMatchObject({ source: destination, target: root });
      expect(edges[1].isRightToLeft()).toBe(true);
    }
    expect(source.children).toEqual([]);
    expect(recordStep).toHaveBeenCalledOnce();
  });

  it("moves a section and its connected members once without dropping it into its own nested section", () => {
    const { project, root, section, edges } = setup();
    const nested = section(root);
    const group = section(nested);
    edges.push(new LineEdge(project, { associationList: [group, root] }));
    const before = root.collisionBox.getRectangle().location;
    const start = group.rectangle.leftTop;
    const offset = nested.rectangle.center.subtract(group.rectangle.center);
    const drag = new MindMapDrag(project, group, start);
    drag.update(start.add(offset));
    expect(drag.preview?.contact).toBeUndefined();
    drag.drop(start.add(offset));

    expect(group.rectangle.leftTop).toEqual(start.add(offset));
    expect(root.collisionBox.getRectangle().location).toEqual(before.add(offset));
    expect(group.parentSection).toBeNull();
    expect(nested.parentSection).toBe(group);
    expect(edges).toHaveLength(1);
  });

  it("keeps a moved section in its enclosing section when the ghost overlaps its original location", () => {
    const { project, root, section, node } = setup();
    const group = section(root);
    const outer = section(group, node(-800, -100));
    const start = group.rectangle.leftTop;
    const release = start.add(new Vector(-8, -6));

    new MindMapDrag(project, group, start).drop(release);

    expect(group.rectangle.location).toEqual(release);
    expect(group.parentSection).toBe(outer);
    expect(root.parentSection).toBe(group);
  });

  it("moves the branch to the preview position when dropped without a connection", () => {
    const { project, parent, root, node, edges, recordStep } = setup();
    const child = node(-185, -80);
    const grandchild = node(-130, -355);
    edges.push(
      new LineEdge(project, { associationList: [root, child] }),
      new LineEdge(project, { associationList: [child, grandchild] }),
    );
    const before = [root, child, grandchild].map((item) => item.collisionBox.getRectangle());
    const target = new Vector(120, -150);
    const offset = target.subtract(new Vector(-300, -300));

    new MindMapDrag(project, root, new Vector(-300, -300)).drop(target);

    expect([root, child, grandchild].map((item) => item.collisionBox.getRectangle())).toEqual(
      before.map((rect) => new Rectangle(rect.location.add(offset), rect.size)),
    );
    expect(parent.collisionBox.getRectangle()).toEqual(new Rectangle(new Vector(0, 0), new Vector(100, 80)));
    expect(edges).toHaveLength(2);
    expect(recordStep).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["left", -40, 25, "isRightToLeft", "leftCenter", "rightCenter"],
    ["right", 100, 25, "isLeftToRight", "rightCenter", "leftCenter"],
    ["top", 30, -30, "isBottomToTop", "topCenter", "bottomCenter"],
    ["bottom", 30, 80, "isTopToBottom", "bottomCenter", "topCenter"],
  ] as const)("previews and attaches the %s edge using the standard ports", (side, x, y, direction, from, to) => {
    const { project, parent, root, edges, recordStep } = setup();
    const originalRect = root.collisionBox.getRectangle();
    const drag = new MindMapDrag(project, root, originalRect.location);
    drag.update(new Vector(x, y));
    expect(drag.preview?.contact).toEqual({ node: parent, side });
    expect(root.collisionBox.getRectangle()).toEqual(originalRect);
    expect(edges).toHaveLength(0);

    drag.drop(new Vector(x, y));
    expect(edges).toHaveLength(1);
    const [edge] = edges;
    expect(edge.source).toBe(parent);
    expect(edge.target).toBe(root);
    expect(edge[direction]()).toBe(true);
    expect(edge.bodyLine.start).toEqual(parent.collisionBox.getRectangle()[from]);
    expect(edge.bodyLine.end).toEqual(root.collisionBox.getRectangle()[to]);
    expect(recordStep).toHaveBeenCalledTimes(1);
  });

  it("avoids unanchored siblings without moving them and retains existing branch edges", () => {
    const { project, parent, root, node, edges } = setup();
    const child = node(-185, -80);
    const grandchild = node(-130, -355);
    const sibling = node(250, 25);
    edges.push(new LineEdge(project, { associationList: [parent, sibling] }));
    const childEdge = new LineEdge(project, { associationList: [root, child] });
    const grandchildEdge = new LineEdge(project, { associationList: [child, grandchild] });
    edges.push(childEdge, grandchildEdge);
    const before = [parent, sibling].map((node) => node.collisionBox.getRectangle());

    new MindMapDrag(project, root, new Vector(-300, -300)).drop(new Vector(100, 25));

    expect(edges).toHaveLength(4);
    expect(edges[1]).toBe(childEdge);
    expect(edges[2]).toBe(grandchildEdge);
    expect([parent, sibling].map((node) => node.collisionBox.getRectangle())).toEqual(before);
    expect(root.collisionBox.getRectangle().isCollideWith(before[1])).toBe(false);
    expect(root.collisionBox.getRectangle().right).toBeLessThan(child.collisionBox.getRectangle().left);
    expect(child.collisionBox.getRectangle().right).toBeLessThan(grandchild.collisionBox.getRectangle().left);
  });

  it("keeps the cursor ghost moving independently while the insertion preview stays in the same slot", () => {
    const { project, parent, root } = setup();
    const start = root.collisionBox.getRectangle().location;
    const drag = new MindMapDrag(project, root, start);
    const first = drag.update(new Vector(103, 20));
    const second = drag.update(new Vector(106, 25));

    expect(first.contact).toEqual({ node: parent, side: "right" });
    expect(second.contact).toEqual(first.contact);
    expect(first.ghosts[0].rectangle.location).toEqual(new Vector(103, 20));
    expect(second.ghosts[0].rectangle.location).toEqual(new Vector(106, 25));
    expect(second.landing).toEqual(first.landing);
    expect(second.landing?.placements[0].rectangle.location).not.toEqual(second.ghosts[0].rectangle.location);
    expect(drag.update(new Vector(150, 150)).landing).toBeUndefined();
  });

  it.each([
    ["preserve", false],
    ["preserve", true],
    ["align", false],
    ["align", true],
  ] as const)("creates a child by right-drag in %s mode (pinned: %s)", async (mode, pinned) => {
    const { project, parent, root, node, edges, recordStep } = setup();
    const { stageManager } = project;
    const connect = (
      source: ConnectableEntity,
      target: ConnectableEntity,
      _text: string,
      targetRate: [number, number],
      sourceRate: [number, number],
    ) => {
      edges.push(
        new LineEdge(project, {
          associationList: [source, target],
          sourceRectangleRate: new Vector(...sourceRate),
          targetRectangleRate: new Vector(...targetRate),
        }),
      );
    };
    Object.assign(project, { nodeConnector: { connectConnectableEntity: connect } });
    Object.assign(stageManager, {
      findConnectableEntityByLocation: (point: Vector) =>
        stageManager.getConnectableEntity().find((entity) => entity.collisionBox.getRectangle().isPointIn(point)) ??
        null,
      getTextNodeByUUID: stageManager.getConnectableEntityByUUID,
      connectMultipleEntities: (
        sources: ConnectableEntity[],
        child: ConnectableEntity,
        _isCrEdge: boolean,
        from: [number, number],
        to: [number, number],
      ) => {
        for (const source of sources) connect(source, child, "", to, from);
      },
    });
    const startEditing = vi.fn((uuid: string) => {
      const rectangle = stageManager.getConnectableEntityByUUID(uuid)?.collisionBox.getRectangle();
      expect(rectangle?.center.y).toBe(pinned ? parent.collisionBox.getRectangle().center.y : 90);
      if (pinned) expect(recordStep).toHaveBeenCalledOnce();
    });
    Object.assign(project.controllerUtils, {
      addTextNodeByLocation: async (position: Vector) => node(position.x, position.y).uuid,
      textNodeInEditModeByUUID: startEditing,
    });
    Object.assign(project.controller, { setCursorName: vi.fn() });
    Object.assign(project.effects, { addEffect: vi.fn() });
    const color = { clone: () => color };
    Object.assign(project, {
      stageStyleManager: { currentStyle: { effects: { successShadow: color }, StageObjectBorder: color } },
      edgeRenderer: { getConnectedEffects: () => [] },
    });
    const originalTrack = Settings.autoAdjustLineEndpointsByMouseTrack;
    const originalEndpoints = Settings.autoAdjustLineEndpointsWhenRightDragToBlank;
    Settings.autoAdjustLineEndpointsByMouseTrack = !pinned;
    Settings.autoAdjustLineEndpointsWhenRightDragToBlank = !pinned;
    Settings.persistentDragToConnectMindMap = pinned && mode === "preserve";
    Settings.persistentDragToConnectMindMapAligned = pinned && mode === "align";
    vi.stubGlobal("window", new EventTarget());
    const rightDrag = new ControllerNodeConnectionClass(project);
    try {
      const at = (x: number, y: number) => ({ button: 2, clientX: x, clientY: y }) as MouseEvent;
      rightDrag.mousedown(at(50, 25));
      rightDrag.mouseup(at(300, 75));
      await Promise.resolve();

      expect(startEditing).toHaveBeenCalledOnce();
      expect(edges).toHaveLength(1);
      const [original] = edges;
      expect(original.source).toBe(parent);
      expect(original.isLeftToRight()).toBe(true);
      const child = original.target;
      const drag = new MindMapDrag(project, root, root.collisionBox.getRectangle().location, mode);
      const childRect = child.collisionBox.getRectangle();
      // Child inherits parent's rightward root edge, so left-side space inserts into parent's right corridor instead of attaching to child's left.
      expect(drag.update(new Vector(childRect.left - 40, childRect.top)).contact).toEqual({
        node: parent,
        side: "right",
      });
      const release = new Vector(childRect.right, childRect.top);
      expect(drag.update(release).contact).toEqual({ node: child, side: "right" });
      drag.drop(release);
      expect(edges).toHaveLength(2);
      expect(edges[0]).toBe(original);
      expect(edges[1]).toMatchObject({ source: child, target: root });
    } finally {
      rightDrag.dispose();
      vi.unstubAllGlobals();
      Settings.autoAdjustLineEndpointsByMouseTrack = originalTrack;
      Settings.autoAdjustLineEndpointsWhenRightDragToBlank = originalEndpoints;
      Settings.persistentDragToConnectMindMap = false;
      Settings.persistentDragToConnectMindMapAligned = false;
    }
  });

  it("uses the old side and the edited size to lay out a tree connected with center ports", () => {
    const { project, parent, node, edges, root } = setup();
    const child = node(210, 55);
    const size = new Vector(100, 80);
    const edited = node(30, 240, size);
    const descendant = node(250, 260);
    const dashed = new LineEdge(project, { associationList: [edited, root], lineType: "dashed" });
    const right = new LineEdge(project, { associationList: [parent, child] });
    const bottom = new LineEdge(project, { associationList: [parent, edited] });
    const editedRight = new LineEdge(project, { associationList: [edited, descendant] });
    edges.push(right, bottom, editedRight, dashed);
    const parentBefore = parent.collisionBox.getRectangle().location;
    const detachedBefore = root.collisionBox.getRectangle().location;
    const centerBeforeEdit = edited.collisionBox.getRectangle().center;
    size.x = 600;

    reflowMindMapTree(project, edited, centerBeforeEdit);

    expect(right.isLeftToRight()).toBe(true);
    expect(bottom.isTopToBottom()).toBe(true);
    expect(editedRight.isLeftToRight()).toBe(true);
    const editedRect = edited.collisionBox.getRectangle();
    const descendantRect = descendant.collisionBox.getRectangle();
    expect(descendantRect.left - editedRect.right).toBeGreaterThanOrEqual(150);
    expect(descendantRect.center.y).toBe(editedRect.center.y);
    expect(parent.collisionBox.getRectangle().location).toEqual(parentBefore);
    expect(root.collisionBox.getRectangle().location).toEqual(detachedBefore);
    expect(dashed.isUnknownDirection()).toBe(true);
  });

  it.each(["persistentDragToConnectMindMap", "persistentDragToConnectMindMapAligned", null] as const)(
    "groups a node and nested Section with drag setting %s",
    async (setting) => {
      const { project, node, section, edges, parent } = setup();
      const firstParent = node(180, -45);
      const secondParent = node(180, 110);
      const sibling = node(360, -45);
      const nestedNode = node(425, 110);
      const leaf = node(540, 110);
      const nested = section(nestedNode, leaf);
      const firstChild = node(790, -180);
      const secondChild = node(1030, 260);
      const connect = (source: ConnectableEntity, target: ConnectableEntity, lineType = "solid") => {
        const edge = new LineEdge(project, { associationList: [source, target], lineType });
        edges.push(edge);
        return edge;
      };
      connect(parent, firstParent);
      connect(parent, secondParent);
      const firstIn = connect(firstParent, sibling);
      const duplicateIn = connect(firstParent, nested);
      const secondIn = connect(secondParent, nested);
      const internal = connect(nestedNode, leaf);
      const firstOut = connect(sibling, firstChild);
      const secondOut = connect(leaf, secondChild);
      secondOut.rename("child branch");
      const reference = connect(nestedNode, firstChild, "dashed");
      sibling.isSelected = nested.isSelected = leaf.isSelected = true;

      if (setting) Settings[setting] = true;
      try {
        const group = await new SectionPackManager(project).packSelectedEntitiesToSection();
        expect(group?.children).toEqual([sibling, nested]);
        expect(internal.associationList).toEqual([nestedNode, leaf]);
        expect(reference.associationList).toEqual([nestedNode, firstChild]);
        expect(secondOut.text).toBe("child branch");
        if (!setting) {
          expect(firstIn.target).toBe(sibling);
          expect(duplicateIn.target).toBe(nested);
          expect(edges).toContain(duplicateIn);
          expect(secondIn.target).toBe(nested);
          expect(firstOut.source).toBe(sibling);
          expect(secondOut.source).toBe(leaf);
          return;
        }
        expect(firstIn.associationList).toEqual([firstParent, group]);
        expect(edges.filter((edge) => edge.source === firstParent && edge.target === group)).toEqual([firstIn]);
        expect(secondIn.associationList).toEqual([secondParent, group]);
        expect(firstOut.associationList).toEqual([group, firstChild]);
        expect(secondOut.associationList).toEqual([group, secondChild]);
        expect([firstIn, secondIn, firstOut, secondOut].every((edge) => edge.isLeftToRight())).toBe(true);

        const parentRects = [firstParent, secondParent].map((item) => item.collisionBox.getRectangle());
        const childBeforeEdit = firstChild.collisionBox.getRectangle();
        const inputEl = { style: {} as CSSStyleDeclaration } as HTMLInputElement;
        let submit!: (text: string) => void;
        Object.assign(project, {
          camera: { currentScale: 1, stopImmediately: vi.fn() },
          canvas: { viewToClientScale: () => Vector.same(1), viewToClient: (point: Vector) => point },
          renderer: { transformWorld2View: (point: Vector) => point },
          sectionRenderer: { render: vi.fn() },
          stageStyleManager: {
            currentStyle: { StageObjectBorder: Color.Transparent, effects: { successShadow: Color.Transparent } },
          },
          inputElement: {
            input: (_location: Vector, _text: string, onChange: (text: string, element: HTMLInputElement) => void) =>
              new Promise<string>((resolve) => {
                submit = (text) => {
                  onChange(text, inputEl);
                  expect(firstChild.collisionBox.getRectangle()).not.toEqual(childBeforeEdit);
                  expect(firstChild.collisionBox.getRectangle().left - group!.rectangle.right).toBeGreaterThanOrEqual(
                    150,
                  );
                  expect(inputEl.style.left).toBeDefined();
                  expect(inputEl.style.top).toBeDefined();
                  expect(inputEl.style.width).toBeDefined();
                  resolve(text);
                };
              }),
          },
        });
        const editing = new ControllerUtils(project).editSectionTitle(group!);
        submit("Branch group");
        await editing;

        expect(group!.text).toBe("Branch group");
        const firstRect = firstChild.collisionBox.getRectangle();
        const secondRect = secondChild.collisionBox.getRectangle();
        expect(firstRect.left).toBe(secondRect.left);
        expect(secondRect.top - firstRect.bottom).toBe(20);
        expect(firstRect.left - group!.rectangle.right).toBeGreaterThanOrEqual(150);
        expect([firstParent, secondParent].map((item) => item.collisionBox.getRectangle())).toEqual(parentRects);
      } finally {
        if (setting) Settings[setting] = false;
      }
    },
  );

  it("merges incoming edges only when their source and Section sides match, keeping their labels", async () => {
    const { project, parent, node, edges } = setup();
    const first = node(250, 0);
    const second = node(300, 15);
    const left = mindMapPorts.left.source;
    const right = mindMapPorts.right.source;
    const top = mindMapPorts.top.source;
    const connect = (child: ConnectableEntity, sourceRate: Vector, targetRate: Vector, text: string) => {
      const edge = new LineEdge(project, {
        associationList: [parent, child],
        sourceRectangleRate: sourceRate,
        targetRectangleRate: targetRate,
        text,
      });
      edges.push(edge);
      return edge;
    };
    const incoming = connect(first, right, left, "first label");
    incoming.isBranchCollapsed = true;
    connect(second, new Vector(right.x, 0.25), left, "second label");
    connect(second, right, left, "first label");
    const otherSourceSide = connect(first, top, left, "");
    const otherSectionSide = connect(second, right, top, "");

    const group = await new SectionPackManager(project).packEntityToSection([first, second], true);

    expect(group).toBeDefined();
    expect(edges).toEqual([incoming, otherSourceSide, otherSectionSide]);
    expect(edges.every((edge) => edge.target === group)).toBe(true);
    expect(incoming.isBranchCollapsed).toBe(false);
    expect(incoming.text).toBe("first label\nsecond label");
  });

  it("triggers across the parent-to-children corridor and adjacent child width while leaving far space free", () => {
    const { project, parent, root, node, edges } = setup();
    const port = mindMapPorts.right;
    for (const y of [-80, -15, 50, 125, 200]) {
      edges.push(
        new LineEdge(project, {
          associationList: [parent, node(y === 200 ? 600 : 250, y)],
          sourceRectangleRate: port.source,
          targetRectangleRate: port.target,
        }),
      );
    }
    const drag = new MindMapDrag(project, root, root.collisionBox.getRectangle().location);
    // Anywhere inside the corridor between parent.right (100) and children.left (250) triggers insertion.
    expect(drag.update(new Vector(120, 25)).contact).toEqual({ node: parent, side: "right" });
    expect(drag.update(new Vector(175, 25)).contact).toEqual({ node: parent, side: "right" });
    expect(drag.update(new Vector(250, 25)).contact).toEqual({ node: parent, side: "right" });
    // Reaching across adjacent children (x: 250..290) into the gap between them also triggers insertion.
    expect(drag.update(new Vector(295, 25)).contact).toEqual({ node: parent, side: "right" });
    // Far beyond adjacent children remains free canvas space.
    expect(drag.update(new Vector(400, 25)).contact).toBeUndefined();
  });

  it("does not use the far end of a tall ghost to snap to an adjacent row", () => {
    const { project, node } = setup();
    const tall = node(-300, -300, new Vector(40, 150));
    const drag = new MindMapDrag(project, tall, tall.collisionBox.getRectangle().center);
    expect(drag.update(new Vector(120, 150)).contact).toBeUndefined();
  });

  it.each(["preserve", "align"] as const)(
    "previews off-position nodes before reflowing the receiving tree in %s mode",
    (mode) => {
      const { project, parent, root, node, edges, recordStep } = setup();
      const ancestor = node(-500, -100);
      const sibling = node(390, -130);
      const rightEdge = (source: ConnectableEntity, target: ConnectableEntity) =>
        new LineEdge(project, {
          associationList: [source, target],
          sourceRectangleRate: new Vector(0.99, 0.5),
          targetRectangleRate: new Vector(0.01, 0.5),
        });
      const ancestorEdge = rightEdge(ancestor, parent);
      const siblingEdge = rightEdge(parent, sibling);
      edges.push(ancestorEdge, siblingEdge);
      const ancestorBefore = ancestor.collisionBox.getRectangle();
      const parentBefore = parent.collisionBox.getRectangle();
      const siblingBefore = sibling.collisionBox.getRectangle();
      const rootBefore = root.collisionBox.getRectangle();
      const nodesBefore = [...project.stageManager.getConnectableEntity()];
      const layout = vi.spyOn(project.autoLayoutFastTree, "autoLayoutFastTreeMode");
      const drag = new MindMapDrag(project, root, rootBefore.location, mode);
      const release = new Vector(100, 25);
      const preview = drag.update(release);

      expect(preview.contact).toEqual({ node: parent, side: "right" });
      expect(preview.landing?.parentRectangle).toEqual(parentBefore);
      expect(preview.landing?.placements[0].rectangle.location).toEqual(
        new Vector(siblingBefore.left, siblingBefore.bottom + 20),
      );
      expect(parent.collisionBox.getRectangle()).toEqual(parentBefore);
      expect(root.collisionBox.getRectangle()).toEqual(rootBefore);
      expect(edges).toEqual([ancestorEdge, siblingEdge]);
      expect(layout).not.toHaveBeenCalled();

      drag.drop(release);

      expect(project.stageManager.getConnectableEntity()).toEqual(nodesBefore);
      expect(edges.slice(0, -1)).toEqual([ancestorEdge, siblingEdge]);
      expect(edges.at(-1)).toMatchObject({ source: parent, target: root });
      const parentRect = parent.collisionBox.getRectangle();
      const siblingRect = sibling.collisionBox.getRectangle();
      const rootRect = root.collisionBox.getRectangle();
      expect(ancestor.collisionBox.getRectangle()).toEqual(ancestorBefore);
      expect(parentRect).not.toEqual(preview.landing?.parentRectangle);
      expect(parentRect.left - ancestorBefore.right).toBe(150);
      expect(siblingRect).not.toEqual(siblingBefore);
      expect(rootRect.left).toBe(siblingRect.left);
      expect(rootRect.top - siblingRect.bottom).toBe(20);
      expect((rootRect.bottom + siblingRect.top) / 2).toBe(parentRect.center.y);
      expect(project.stageManager.updateReferences).toHaveBeenCalledOnce();
      expect(recordStep).toHaveBeenCalledOnce();
    },
  );

  it.each(["left", "right", "top", "bottom"] as const)(
    "previews and inserts a batch on the %s side in original canvas-axis order",
    (side) => {
      const { project, parent, root, node, edges, recordStep } = setup();
      const horizontal = side === "left" || side === "right";
      // Oppose the X and Y orders so the test catches an axis swap.
      const peer = horizontal ? node(-450, -260) : node(-260, -450);
      const axis = horizontal ? "y" : "x";
      const [outbound, leading, middle, end] = horizontal
        ? [side === "left" ? -195 : 250, -60, 25, 120]
        : [side === "top" ? -180 : 230, -50, 30, 130];
      const first = horizontal ? node(outbound, leading) : node(leading, outbound);
      const last = horizontal ? node(outbound, end) : node(end, outbound);
      const port = mindMapPorts[side];
      for (const child of [first, last]) {
        edges.push(
          new LineEdge(project, {
            associationList: [parent, child],
            sourceRectangleRate: port.source,
            targetRectangleRate: port.target,
          }),
        );
      }
      const innerEdge = side === "left" ? outbound + 5 : side === "top" ? outbound + 5 : outbound - 5;
      const at = (position: number) => (horizontal ? new Vector(innerEdge, position) : new Vector(position, innerEdge));
      const drag = new MindMapDrag(project, peer, peer.collisionBox.getRectangle().location, "align", [peer, root]);
      const oldPositions = [root, peer, first, last].map((item) => item.collisionBox.getRectangle());

      const initial = drag.update(at(leading - 35));
      const preview = drag.update(at(middle));

      expect(preview.contact).toEqual({ node: parent, side });
      expect(preview.landing?.placements.map((placement) => placement.node)).toEqual([root, peer]);
      expect(preview.landing?.placements[0].rectangle).not.toEqual(initial.landing?.placements[0].rectangle);
      expect(preview.landing?.parentRectangle).toEqual(parent.collisionBox.getRectangle());
      const previewOrder = [
        oldPositions[2],
        ...preview.landing!.placements.map(({ rectangle }) => rectangle),
        oldPositions[3],
      ].map((rectangle) => rectangle.location[axis]);
      expect(previewOrder).toEqual([...previewOrder].sort((a, b) => a - b));
      expect([root, peer, first, last].map((item) => item.collisionBox.getRectangle())).toEqual(oldPositions);
      expect(edges).toHaveLength(2);
      expect(recordStep).not.toHaveBeenCalled();

      drag.drop(at(middle));

      expect(edges.slice(2).map((edge) => [edge.source, edge.target])).toEqual([
        [parent, root],
        [parent, peer],
      ]);
      const result = [first, root, peer, last].map((item) => item.collisionBox.getRectangle().location[axis]);
      expect(result).toEqual([...result].sort((a, b) => a - b));
      expect(new Set(result).size).toBe(4);
      expect(recordStep).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["left", -40, 25, Direction.Left, Direction.Right, "isRightToLeft", "leftCenter", "rightCenter"],
    ["right", 100, 25, Direction.Right, Direction.Left, "isLeftToRight", "rightCenter", "leftCenter"],
    ["top", 30, -30, Direction.Up, Direction.Down, "isBottomToTop", "topCenter", "bottomCenter"],
    ["bottom", 30, 80, Direction.Down, Direction.Up, "isTopToBottom", "bottomCenter", "topCenter"],
  ] as const)(
    "aligns the whole branch to the %s using the existing edge controls",
    (side, x, y, sourceDirection, targetDirection, direction, from, to) => {
      const { project, parent, root, node, edges, recordStep, changeEdgesConnectLocation } = setup();
      const child = node(-450, -195);
      const grandchild = node(-600, -190);
      const peer = node(700, -210);
      const childEdge = new LineEdge(project, {
        associationList: [root, child],
        sourceRectangleRate: new Vector(0.5, 0.01),
        targetRectangleRate: new Vector(0.5, 0.99),
      });
      const grandchildEdge = new LineEdge(project, {
        associationList: [child, grandchild],
        sourceRectangleRate: new Vector(0.99, 0.5),
        targetRectangleRate: new Vector(0.01, 0.5),
      });
      const reference = new LineEdge(project, { associationList: [root, grandchild], lineType: "dashed" });
      const otherEdge = new LineEdge(project, { associationList: [parent, peer] });
      edges.push(childEdge, grandchildEdge, reference, otherEdge);
      const drag = new MindMapDrag(project, root, new Vector(-300, -300), "align");
      const target = new Vector(x, y);
      drag.update(target);
      expect(drag.preview?.contact).toEqual({ node: parent, side });
      expect(changeEdgesConnectLocation).not.toHaveBeenCalled();

      drag.drop(target);

      expect(changeEdgesConnectLocation.mock.calls).toEqual([
        [[childEdge, grandchildEdge], sourceDirection, true],
        [[childEdge, grandchildEdge], targetDirection],
      ]);
      expect(edges.slice(0, -1)).toEqual([childEdge, grandchildEdge, reference, otherEdge]);
      for (const edge of [edges.at(-1)!, childEdge, grandchildEdge]) {
        expect(edge[direction]()).toBe(true);
        const source = edge.source.collisionBox.getRectangle()[from];
        const target = edge.target.collisionBox.getRectangle()[to];
        if (side === "left") expect(target.x).toBeLessThan(source.x);
        if (side === "right") expect(target.x).toBeGreaterThan(source.x);
        if (side === "top") expect(target.y).toBeLessThan(source.y);
        if (side === "bottom") expect(target.y).toBeGreaterThan(source.y);
      }
      expect(reference.isUnknownDirection()).toBe(true);
      expect(otherEdge.isUnknownDirection()).toBe(true);
      expect(recordStep).toHaveBeenCalledTimes(1);
    },
  );

  it("reconnects to the original parent and replaces all direct incoming edges in one step", () => {
    const { project, parent, root, node, edges, recordStep } = setup();
    const secondParent = node(-450, -50);
    const grandparent = node(-600, 50);
    const child = node(-185, -80);
    const grandchild = node(-130, -355);
    const oldIncoming = new LineEdge(project, { associationList: [parent, root] });
    const oldDashedIncoming = new LineEdge(project, { associationList: [secondParent, root], lineType: "dashed" });
    const unrelated = new LineEdge(project, { associationList: [grandparent, parent] });
    const childEdge = new LineEdge(project, { associationList: [root, child] });
    const grandchildEdge = new LineEdge(project, { associationList: [child, grandchild] });
    edges.push(oldIncoming, oldDashedIncoming, unrelated, childEdge, grandchildEdge);
    const drag = new MindMapDrag(project, root, new Vector(-300, -300));
    const release = new Vector(100, 25);
    drag.update(release);
    expect(drag.preview?.contact).toEqual({ node: parent, side: "right" });
    expect(edges).toContain(oldIncoming);
    expect(edges).toContain(oldDashedIncoming);
    drag.drop(release);
    expect(edges.slice(0, -1)).toEqual([unrelated, childEdge, grandchildEdge]);
    expect(edges.at(-1)?.source).toBe(parent);
    expect(edges.at(-1)?.target).toBe(root);
    expect(edges.at(-1)?.isLeftToRight()).toBe(true);
    expect(recordStep).toHaveBeenCalledTimes(1);
  });

  it.each(["child", "grandchild", "empty space"])(
    "moves the branch when released away from a connect target (%s)",
    (target) => {
      const { project, parent, root, node, edges, recordStep } = setup();
      const child = node(300, 0);
      const grandchild = node(600, 0);
      edges.push(new LineEdge(project, { associationList: [parent, root] }));
      edges.push(new LineEdge(project, { associationList: [root, child] }));
      edges.push(new LineEdge(project, { associationList: [child, grandchild] }));
      const initial = [...edges];
      const before = root.collisionBox.getRectangle();
      const release = target === "empty space" ? new Vector(600, 500) : new Vector(target === "child" ? 340 : 640, 0);
      const drag = new MindMapDrag(project, root, before.location);
      drag.update(release);
      expect(drag.preview?.contact).toBeUndefined();
      drag.drop(release);
      expect(edges).toEqual(initial);
      const offset = release.subtract(before.location);
      expect(root.collisionBox.getRectangle()).toEqual(new Rectangle(before.location.add(offset), before.size));
      expect(child.collisionBox.getRectangle().location).toEqual(new Vector(300, 0).add(offset));
      expect(grandchild.collisionBox.getRectangle().location).toEqual(new Vector(600, 0).add(offset));
      expect(recordStep).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["left", "right", "top", "bottom"] as const)(
    "restricts all descendants to the root's %s launch side while keeping the root unrestricted",
    (rootSide) => {
      const { project, parent: treeRoot, root: dragged, node, edges } = setup();
      const port = mindMapPorts[rootSide];
      const child = node(400, 300, new Vector(160, 120));
      const grandchild = node(800, 300, new Vector(160, 120));
      edges.push(
        new LineEdge(project, {
          associationList: [treeRoot, child],
          sourceRectangleRate: port.source.clone(),
          targetRectangleRate: port.target.clone(),
        }),
        new LineEdge(project, {
          associationList: [child, grandchild],
          sourceRectangleRate: mindMapPorts.right.source.clone(),
          targetRectangleRate: mindMapPorts.right.target.clone(),
        }),
      );

      const sideTargets = (target: ConnectableEntity) => {
        const rect = target.collisionBox.getRectangle();
        const draggedSize = dragged.collisionBox.getRectangle().size;
        return {
          left: new Vector(rect.left - draggedSize.x, rect.center.y - draggedSize.y / 2),
          right: new Vector(rect.right, rect.center.y - draggedSize.y / 2),
          top: new Vector(rect.center.x - draggedSize.x / 2, rect.top - draggedSize.y),
          bottom: new Vector(rect.center.x - draggedSize.x / 2, rect.bottom),
        };
      };

      const start = dragged.collisionBox.getRectangle().location;
      for (const mode of ["preserve", "align"] as const) {
        const drag = new MindMapDrag(project, dragged, start, mode);

        // Root itself accepts drag contact on all four sides.
        for (const [side, position] of Object.entries(sideTargets(treeRoot)) as [
          "left" | "right" | "top" | "bottom",
          Vector,
        ][]) {
          expect(drag.update(position).contact).toEqual({ node: treeRoot, side });
        }

        // Child and grandchild only trigger on the root's launch side (never on the other 3 sides).
        for (const descendant of [child, grandchild]) {
          for (const [side, position] of Object.entries(sideTargets(descendant)) as [
            "left" | "right" | "top" | "bottom",
            Vector,
          ][]) {
            const contact = drag.update(position).contact;
            if (side === rootSide) {
              expect(contact).toEqual({ node: descendant, side: rootSide });
            } else {
              expect(contact?.node).not.toBe(descendant);
            }
          }

          // Body contact inside the descendant also honors the root's launch side.
          const rect = descendant.collisionBox.getRectangle();
          const bodyDrag = new MindMapDrag(project, dragged, dragged.collisionBox.getRectangle().center, mode);
          const bodyOffsets = {
            left: new Vector(-rect.width * 0.2, 0),
            right: new Vector(rect.width * 0.2, 0),
            top: new Vector(0, -rect.height * 0.2),
            bottom: new Vector(0, rect.height * 0.2),
          };
          for (const [side, delta] of Object.entries(bodyOffsets) as ["left" | "right" | "top" | "bottom", Vector][]) {
            const contact = bodyDrag.update(rect.center.add(delta)).contact;
            if (side === rootSide) {
              expect(contact).toEqual({ node: descendant, side: rootSide });
            } else {
              expect(contact?.node).not.toBe(descendant);
            }
          }
        }
      }
    },
  );

  it("inherits each root branch's own direction independently on multi-sided roots", () => {
    const { project, parent: treeRoot, root: dragged, node, edges } = setup();
    const rightChild = node(400, 0, new Vector(100, 80));
    const leftChild = node(-400, 0, new Vector(100, 80));
    edges.push(
      new LineEdge(project, {
        associationList: [treeRoot, rightChild],
        sourceRectangleRate: mindMapPorts.right.source.clone(),
        targetRectangleRate: mindMapPorts.right.target.clone(),
      }),
      new LineEdge(project, {
        associationList: [treeRoot, leftChild],
        sourceRectangleRate: mindMapPorts.left.source.clone(),
        targetRectangleRate: mindMapPorts.left.target.clone(),
      }),
    );

    const drag = new MindMapDrag(project, dragged, dragged.collisionBox.getRectangle().location, "align");
    expect(drag.update(new Vector(500, 25)).contact).toEqual({ node: rightChild, side: "right" });
    expect(drag.update(new Vector(360, 25)).contact?.node).not.toBe(rightChild);
    expect(drag.update(new Vector(-440, 25)).contact).toEqual({ node: leftChild, side: "left" });
    expect(drag.update(new Vector(-300, 25)).contact?.node).not.toBe(leftChild);
  });

  it("updates a former root and all its descendants when a new parent connects to it", () => {
    const { project, parent: oldRoot, root: dragged, node, edges } = setup();
    const newRoot = node(0, -350, new Vector(100, 80));
    const child = node(400, 0, new Vector(100, 80));
    const grandchild = node(750, 0, new Vector(100, 80));
    const referenceSource = node(-350, 0, new Vector(100, 80));

    edges.push(
      new LineEdge(project, {
        associationList: [oldRoot, child],
        sourceRectangleRate: mindMapPorts.right.source.clone(),
        targetRectangleRate: mindMapPorts.right.target.clone(),
      }),
      new LineEdge(project, {
        associationList: [child, grandchild],
        sourceRectangleRate: mindMapPorts.right.source.clone(),
        targetRectangleRate: mindMapPorts.right.target.clone(),
      }),
      // Dashed reference edge should not make oldRoot lose its root status.
      new LineEdge(project, {
        associationList: [referenceSource, oldRoot],
        lineType: "dashed",
      }),
    );

    const start = dragged.collisionBox.getRectangle().location;
    const beforeDrag = new MindMapDrag(project, dragged, start, "align");
    // oldRoot is still a root (all 4 sides allowed), while child/grandchild are restricted to right.
    expect(beforeDrag.update(new Vector(100, 25)).contact).toEqual({ node: oldRoot, side: "right" });
    expect(beforeDrag.update(new Vector(30, 80)).contact).toEqual({ node: oldRoot, side: "bottom" });
    expect(beforeDrag.update(new Vector(500, 25)).contact).toEqual({ node: child, side: "right" });
    expect(beforeDrag.update(new Vector(430, 80)).contact?.node).not.toBe(child);
    expect(beforeDrag.update(new Vector(850, 25)).contact).toEqual({ node: grandchild, side: "right" });
    expect(beforeDrag.update(new Vector(780, 80)).contact?.node).not.toBe(grandchild);

    // Connect newRoot -> oldRoot from newRoot's bottom side.
    const incomingEdge = new LineEdge(project, {
      associationList: [newRoot, oldRoot],
      sourceRectangleRate: mindMapPorts.bottom.source.clone(),
      targetRectangleRate: mindMapPorts.bottom.target.clone(),
    });
    edges.push(incomingEdge);

    const afterDrag = new MindMapDrag(project, dragged, start, "align");
    // newRoot is now the root (all 4 sides allowed).
    expect(afterDrag.update(new Vector(100, -325)).contact).toEqual({ node: newRoot, side: "right" });
    expect(afterDrag.update(new Vector(30, -270)).contact).toEqual({ node: newRoot, side: "bottom" });
    // oldRoot, child, and grandchild all inherit newRoot's bottom rule (old right side no longer triggers).
    expect(afterDrag.update(new Vector(100, 25)).contact?.node).not.toBe(oldRoot);
    expect(afterDrag.update(new Vector(30, 80)).contact).toEqual({ node: oldRoot, side: "bottom" });
    expect(afterDrag.update(new Vector(500, 25)).contact).toBeUndefined();
    expect(afterDrag.update(new Vector(430, 80)).contact).toEqual({ node: child, side: "bottom" });
    expect(afterDrag.update(new Vector(850, 25)).contact).toBeUndefined();
    expect(afterDrag.update(new Vector(780, 80)).contact).toEqual({ node: grandchild, side: "bottom" });
    // Nearby insertion on oldRoot's disallowed right children column is also ignored.
    expect(afterDrag.update(new Vector(400, 40)).contact).toBeUndefined();

    // Removing the incoming edge restores oldRoot as a root again.
    edges.pop();
    const restoredDrag = new MindMapDrag(project, dragged, start, "align");
    expect(restoredDrag.update(new Vector(100, 25)).contact).toEqual({ node: oldRoot, side: "right" });
    expect(restoredDrag.update(new Vector(500, 25)).contact).toEqual({ node: child, side: "right" });
    expect(restoredDrag.update(new Vector(430, 80)).contact?.node).not.toBe(child);
  });

  it.each(["collapsed", "bigTitle"] as const)(
    "matches ordinary node detection for %s sections (body, edge, and child corridor)",
    (kind) => {
      const { project, root, section, node, edges } = setup();
      const innerA = node(0, 0);
      const innerB = node(200, 120);
      const group = section(innerA, innerB);
      if (kind === "collapsed") {
        group.isCollapsed = true;
        innerA.isHiddenBySectionCollapse = true;
        innerB.isHiddenBySectionCollapse = true;
      } else {
        Object.assign(project.sectionMethods, {
          isSectionBigTitleActive: (sec: Section) => sec === group,
          isEntityCoveredByBigTitleSection: (entity: ConnectableEntity) => entity === innerA || entity === innerB,
        });
      }
      const groupRect = group.collisionBox.getRectangle();
      const port = mindMapPorts.right;
      const firstChild = node(groupRect.right + 160, groupRect.center.y - 80);
      const secondChild = node(groupRect.right + 160, groupRect.center.y + 80);
      for (const child of [firstChild, secondChild]) {
        edges.push(
          new LineEdge(project, {
            associationList: [group, child],
            sourceRectangleRate: port.source,
            targetRectangleRate: port.target,
          }),
        );
      }

      const startCenter = root.collisionBox.getRectangle().center;
      const drag = new MindMapDrag(project, root, startCenter);
      // 1. Body contact inside the collapsed/big-title section works like a node.
      expect(drag.update(new Vector(groupRect.right - 2, groupRect.center.y)).contact).toEqual({
        node: group,
        side: "right",
      });
      expect(drag.update(new Vector(groupRect.center.x, groupRect.top + 2)).contact).toEqual({
        node: group,
        side: "top",
      });
      // 2. Child insertion corridor between the section and its outgoing children also triggers.
      expect(drag.update(new Vector(groupRect.right + 80, groupRect.center.y)).contact).toEqual({
        node: group,
        side: "right",
      });
    },
  );

  it("matches node-like detection across an expanded section body, borders, and child corridor", () => {
    const { project, root, section, node, edges } = setup();
    const innerTopLeft = node(100, 100);
    const innerBottomRight = node(500, 360);
    const group = section(innerTopLeft, innerBottomRight);
    const rect = group.collisionBox.getRectangle();
    const port = mindMapPorts.right;
    const childA = node(rect.right + 180, rect.center.y - 90);
    const childB = node(rect.right + 180, rect.center.y + 90);
    edges.push(
      new LineEdge(project, {
        associationList: [group, childA],
        sourceRectangleRate: port.source,
        targetRectangleRate: port.target,
      }),
      new LineEdge(project, {
        associationList: [group, childB],
        sourceRectangleRate: port.source,
        targetRectangleRate: port.target,
      }),
    );

    const drag = new MindMapDrag(project, root, root.collisionBox.getRectangle().center);
    // 1. Title bar triggers body contact on expanded section.
    expect(drag.update(new Vector(rect.center.x, rect.top + 25)).contact).toEqual({ node: group, side: "top" });
    // 2. Just inside the right/bottom/left border band triggers contact without dead zone.
    expect(drag.update(new Vector(rect.right - 6, rect.center.y)).contact).toEqual({ node: group, side: "right" });
    expect(drag.update(new Vector(rect.left + 6, rect.center.y)).contact).toEqual({ node: group, side: "left" });
    expect(drag.update(new Vector(rect.center.x, rect.bottom - 6)).contact).toEqual({ node: group, side: "bottom" });
    // 3. Corridor between expanded section and its children triggers insertion.
    expect(drag.update(new Vector(rect.right + 90, rect.center.y)).contact).toEqual({ node: group, side: "right" });
    // 4. Inner child node still takes priority over the enclosing section when overlapping.
    expect(drag.update(innerTopLeft.collisionBox.getRectangle().center).contact?.node).toBe(innerTopLeft);
    // 5. Blank interior area also triggers node-like quadrant contact on the expanded section.
    expect(drag.update(new Vector(rect.center.x, rect.top + 160)).contact).toEqual({ node: group, side: "top" });
    expect(drag.update(new Vector(rect.right - 80, rect.center.y)).contact).toEqual({ node: group, side: "right" });
    expect(drag.update(new Vector(rect.left + 80, rect.center.y)).contact).toEqual({ node: group, side: "left" });
    expect(drag.update(new Vector(rect.center.x, rect.bottom - 80)).contact).toEqual({ node: group, side: "bottom" });
  });

  it("yields to parent corridor when grazing an expanded sibling section's perpendicular edge", () => {
    const { project, parent, root, section, node, edges } = setup();
    const port = mindMapPorts.right;
    const siblingGroup = section(node(280, -80), node(420, -20));
    const lowerNode = node(280, 140);
    for (const child of [siblingGroup, lowerNode]) {
      edges.push(
        new LineEdge(project, {
          associationList: [parent, child],
          sourceRectangleRate: port.source,
          targetRectangleRate: port.target,
        }),
      );
    }
    const groupRect = siblingGroup.collisionBox.getRectangle();
    const drag = new MindMapDrag(project, root, root.collisionBox.getRectangle().location);
    const hit = drag.update(new Vector(groupRect.center.x - 20, groupRect.bottom + 4)).contact;
    expect(hit).toEqual({ node: parent, side: "right" });
  });

  it("isolates dragging inside a section to inner nodes and hides outside node/corridor previews", () => {
    const { project, root, section, node, edges } = setup();
    const innerA = node(100, 100);
    const innerB = node(320, 100);
    const innerDragged = node(200, 240);
    const group = section(innerA, innerB, innerDragged);
    const groupRect = group.collisionBox.getRectangle();
    const outsideNear = node(groupRect.right + 12, 240);
    const outsideParent = node(groupRect.left - 180, 240);
    const outsideChild = node(groupRect.right + 180, 240);
    const port = mindMapPorts.right;
    edges.push(
      new LineEdge(project, {
        associationList: [innerA, innerB],
        sourceRectangleRate: port.source,
        targetRectangleRate: port.target,
      }),
      new LineEdge(project, {
        associationList: [outsideParent, outsideChild],
        sourceRectangleRate: port.source,
        targetRectangleRate: port.target,
      }),
      new LineEdge(project, {
        associationList: [innerB, outsideChild],
        sourceRectangleRate: port.source,
        targetRectangleRate: port.target,
      }),
    );

    const drag = new MindMapDrag(project, innerDragged, innerDragged.collisionBox.getRectangle().center);
    // 1. Inside the section, hovering near an outside node or across an outside parent-child corridor does not trigger.
    expect(drag.update(new Vector(groupRect.right - 8, 255)).contact).toBeUndefined();
    // 2. Dragging an internal node onto its own section's title bar stays inside without external preview.
    expect(drag.update(new Vector(groupRect.center.x, groupRect.top + 25)).contact).toBeUndefined();
    // 3. Inside the section, nodes inside the same section and their internal corridor react normally.
    expect(drag.update(new Vector(230, 115)).contact).toEqual({ node: innerA, side: "right" });
    // 4. Moving the pointer outside the section restores interaction with outside nodes.
    expect(drag.update(new Vector(groupRect.right + 16, 255)).contact?.node).toBe(outsideNear);

    // 5. External node dragged into the section connects to the section on blank space, while inner corridors still take precedence.
    const externalDrag = new MindMapDrag(project, root, root.collisionBox.getRectangle().center);
    expect(externalDrag.update(new Vector(groupRect.right - 16, 255)).contact).toEqual({
      node: group,
      side: "right",
    });
    expect(externalDrag.update(new Vector(230, 115)).contact).toEqual({ node: innerA, side: "right" });
  });

  it("isolates dragging inside a nested inner section from outer-section siblings", () => {
    const { project, section, node } = setup();
    const innerA = node(200, 200);
    const innerDragged = node(200, 320);
    const innerGroup = section(innerA, innerDragged);
    const innerRect = innerGroup.collisionBox.getRectangle();
    const outerSibling = node(innerRect.right + 12, 320);
    section(innerGroup, outerSibling);

    const drag = new MindMapDrag(project, innerDragged, innerDragged.collisionBox.getRectangle().center);
    expect(drag.update(new Vector(innerRect.right - 6, 335)).contact).toBeUndefined();
    expect(drag.update(innerA.collisionBox.getRectangle().center).contact).toMatchObject({ node: innerA });
  });

  it("matches body quadrant sides and restricted-descendant sides when dragging a large expanded section by its title bar", () => {
    const { project, parent, node, section, edges } = setup();
    const draggedGroup = section(node(-600, -500), node(-280, -320));
    const draggedRect = draggedGroup.collisionBox.getRectangle();
    expect(draggedRect.width).toBeGreaterThanOrEqual(350);
    expect(draggedRect.height).toBeGreaterThanOrEqual(250);

    const startOnTitle = new Vector(draggedRect.center.x, draggedRect.top + 20);
    const parentRect = parent.collisionBox.getRectangle();
    const dragOnRoot = new MindMapDrag(project, draggedGroup, startOnTitle);
    expect(dragOnRoot.update(new Vector(parentRect.left + 15, parentRect.center.y)).contact).toEqual({
      node: parent,
      side: "left",
    });
    expect(dragOnRoot.update(new Vector(parentRect.right - 15, parentRect.center.y)).contact).toEqual({
      node: parent,
      side: "right",
    });
    expect(dragOnRoot.update(new Vector(parentRect.center.x, parentRect.top + 10)).contact).toEqual({
      node: parent,
      side: "top",
    });
    expect(dragOnRoot.update(new Vector(parentRect.center.x, parentRect.bottom - 10)).contact).toEqual({
      node: parent,
      side: "bottom",
    });

    const descendant = node(350, 0, new Vector(120, 80));
    edges.push(
      new LineEdge(project, {
        associationList: [parent, descendant],
        sourceRectangleRate: mindMapPorts.right.source.clone(),
        targetRectangleRate: mindMapPorts.right.target.clone(),
      }),
    );
    const descRect = descendant.collisionBox.getRectangle();
    const dragOnDescendant = new MindMapDrag(project, draggedGroup, startOnTitle);
    expect(dragOnDescendant.update(new Vector(descRect.right - 15, descRect.center.y)).contact).toEqual({
      node: descendant,
      side: "right",
    });
    expect(dragOnDescendant.update(new Vector(descRect.left + 15, descRect.center.y)).contact?.node).not.toBe(
      descendant,
    );
    expect(dragOnDescendant.update(new Vector(descRect.center.x, descRect.top + 10)).contact?.node).not.toBe(
      descendant,
    );
  });

  it("matches outer-edge snap range up to 2x tolerance and prefers the closer node when dragging an expanded section", () => {
    const { project, parent, node, section } = setup();
    const draggedGroup = section(node(-600, -500), node(-280, -320));
    const draggedRect = draggedGroup.collisionBox.getRectangle();
    const startOnTitle = new Vector(draggedRect.center.x, draggedRect.top + 20);
    const parentRect = parent.collisionBox.getRectangle();

    const drag = new MindMapDrag(project, draggedGroup, startOnTitle);
    for (const offset of [15, 40]) {
      expect(drag.update(new Vector(parentRect.left - offset, parentRect.center.y)).contact).toEqual({
        node: parent,
        side: "left",
      });
      expect(drag.update(new Vector(parentRect.right + offset, parentRect.center.y)).contact).toEqual({
        node: parent,
        side: "right",
      });
      expect(drag.update(new Vector(parentRect.center.x, parentRect.top - offset)).contact).toEqual({
        node: parent,
        side: "top",
      });
      expect(drag.update(new Vector(parentRect.center.x, parentRect.bottom + offset)).contact).toEqual({
        node: parent,
        side: "bottom",
      });
    }
    const rightDrag = new MindMapDrag(project, draggedGroup, new Vector(draggedRect.left + 10, draggedRect.top + 20));
    expect(rightDrag.update(new Vector(parentRect.right + 55, parentRect.center.y)).contact).toBeUndefined();
    const leftDrag = new MindMapDrag(project, draggedGroup, new Vector(draggedRect.right - 10, draggedRect.top + 20));
    expect(leftDrag.update(new Vector(parentRect.left - 55, parentRect.center.y)).contact).toBeUndefined();

    const second = node(200, 0, new Vector(100, 80));
    const secondRect = second.collisionBox.getRectangle();
    expect(drag.update(new Vector(parentRect.right + 12, parentRect.center.y)).contact).toEqual({
      node: parent,
      side: "right",
    });
    expect(drag.update(new Vector(secondRect.left - 12, secondRect.center.y)).contact).toEqual({
      node: second,
      side: "left",
    });
  });

  it("triggers corridor insertion and selects the cursor-aligned sibling slot when dragging an expanded section", () => {
    const { project, parent, node, section, edges } = setup();
    const draggedGroup = section(node(-600, -500), node(-280, -320));
    const draggedRect = draggedGroup.collisionBox.getRectangle();
    const startOnTitle = new Vector(draggedRect.center.x, draggedRect.top + 20);
    const first = node(250, -60);
    const second = node(250, 80);
    const port = mindMapPorts.right;
    for (const child of [first, second]) {
      edges.push(
        new LineEdge(project, {
          associationList: [parent, child],
          sourceRectangleRate: port.source.clone(),
          targetRectangleRate: port.target.clone(),
        }),
      );
    }

    const drag = new MindMapDrag(project, draggedGroup, startOnTitle);
    const above = drag.update(new Vector(175, -100));
    expect(above.contact).toEqual({ node: parent, side: "right" });
    expect(above.landing!.placements[0].rectangle.bottom).toBeLessThan(first.collisionBox.getRectangle().top);

    const middle = drag.update(new Vector(175, 25));
    expect(middle.contact).toEqual({ node: parent, side: "right" });
    const midY = middle.landing!.placements[0].rectangle.center.y;
    expect(midY).toBeGreaterThan(first.collisionBox.getRectangle().bottom);
    expect(midY).toBeLessThan(second.collisionBox.getRectangle().top);

    const below = drag.update(new Vector(175, 135));
    expect(below.contact).toEqual({ node: parent, side: "right" });
    expect(below.landing!.placements[0].rectangle.top).toBeGreaterThan(second.collisionBox.getRectangle().bottom);
  });

  it("snaps an expanded dragged section onto another expanded section's entire body and outside edges", () => {
    const { project, node, section } = setup();
    const draggedGroup = section(node(-600, -500), node(-280, -320));
    const draggedRect = draggedGroup.collisionBox.getRectangle();
    const startOnTitle = new Vector(draggedRect.center.x, draggedRect.top + 20);
    const targetGroup = section(node(100, 100), node(500, 360));
    const targetRect = targetGroup.collisionBox.getRectangle();

    const drag = new MindMapDrag(project, draggedGroup, startOnTitle);
    expect(drag.update(new Vector(targetRect.center.x, targetRect.top + 25)).contact).toEqual({
      node: targetGroup,
      side: "top",
    });
    expect(drag.update(new Vector(targetRect.right - 6, targetRect.center.y)).contact).toEqual({
      node: targetGroup,
      side: "right",
    });
    expect(drag.update(new Vector(targetRect.right + 20, targetRect.center.y)).contact).toEqual({
      node: targetGroup,
      side: "right",
    });
    expect(drag.update(new Vector(targetRect.center.x, targetRect.top + 160)).contact).toEqual({
      node: targetGroup,
      side: "top",
    });
    expect(drag.update(new Vector(targetRect.right - 80, targetRect.center.y)).contact).toEqual({
      node: targetGroup,
      side: "right",
    });
  });

  it("still triggers body contact when grabbing an expanded section slightly outside its border line", () => {
    const { project, parent, node, section } = setup();
    const draggedGroup = section(node(-600, -500), node(-280, -320));
    const draggedRect = draggedGroup.collisionBox.getRectangle();
    const startJustOutsideLeftBorder = new Vector(draggedRect.left - 6, draggedRect.center.y);
    const parentRect = parent.collisionBox.getRectangle();

    const drag = new MindMapDrag(project, draggedGroup, startJustOutsideLeftBorder);
    expect(drag.update(new Vector(parentRect.right - 2, parentRect.center.y)).contact).toEqual({
      node: parent,
      side: "right",
    });
    expect(drag.update(new Vector(parentRect.left + 2, parentRect.center.y)).contact).toEqual({
      node: parent,
      side: "left",
    });
  });

  it("uses the mouse pointer rather than the dragged node border for wide nodes and sibling slots", () => {
    const { project, parent, node, edges } = setup();
    const port = mindMapPorts.right;
    const child1 = node(250, -80);
    const child2 = node(250, 25);
    const child3 = node(250, 130);
    for (const child of [child1, child2, child3]) {
      edges.push(
        new LineEdge(project, {
          associationList: [parent, child],
          sourceRectangleRate: port.source.clone(),
          targetRectangleRate: port.target.clone(),
        }),
      );
    }
    const wide = node(-800, -400, new Vector(600, 30));
    const wideRect = wide.collisionBox.getRectangle();
    const grabPoints = [
      new Vector(wideRect.left + 10, wideRect.center.y),
      wideRect.center,
      new Vector(wideRect.right - 10, wideRect.center.y),
    ];
    const corridorCursor = new Vector(180, 95);
    const slotYs = grabPoints.map((start) => {
      const preview = new MindMapDrag(project, wide, start).update(corridorCursor);
      expect(preview.contact).toEqual({ node: parent, side: "right" });
      return preview.landing!.placements[0].rectangle.center.y;
    });
    expect(slotYs[0]).toBe(slotYs[1]);
    expect(slotYs[1]).toBe(slotYs[2]);
    expect(slotYs[0]).toBeGreaterThan(child2.collisionBox.getRectangle().bottom);
    expect(slotYs[0]).toBeLessThan(child3.collisionBox.getRectangle().top);

    // Even when grabbing the right end so the wide ghost overlaps parent and child2, an empty-space cursor stays detached.
    const emptyCursor = new Vector(520, 40);
    const rightEndDrag = new MindMapDrag(project, wide, grabPoints[2]);
    const emptyPreview = rightEndDrag.update(emptyCursor);
    expect(emptyPreview.ghosts[0].rectangle.isCollideWith(parent.collisionBox.getRectangle())).toBe(true);
    expect(emptyPreview.contact).toBeUndefined();
  });

  it.each(["node", "collapsedSection", "bigTitleSection", "expandedSection"] as const)(
    "detects target body, outer edges, corridor insertion, and section drops solely by mouse pointer for %s",
    (kind) => {
      const { project, parent, node, section, edges } = setup();
      const firstChild = node(250, -80);
      const secondChild = node(250, 100);
      const port = mindMapPorts.right;
      for (const child of [firstChild, secondChild]) {
        edges.push(
          new LineEdge(project, {
            associationList: [parent, child],
            sourceRectangleRate: port.source.clone(),
            targetRectangleRate: port.target.clone(),
          }),
        );
      }
      let dragged: ConnectableEntity;
      if (kind === "node") {
        dragged = node(-800, -500, new Vector(400, 200));
      } else {
        const innerA = node(-800, -500);
        const innerB = node(-460, -360);
        const group = section(innerA, innerB);
        if (kind === "collapsedSection") {
          group.isCollapsed = true;
          innerA.isHiddenBySectionCollapse = true;
          innerB.isHiddenBySectionCollapse = true;
        } else if (kind === "bigTitleSection") {
          Object.assign(project.sectionMethods, {
            isSectionBigTitleActive: (sec: Section) => sec === group,
            isEntityCoveredByBigTitleSection: (entity: ConnectableEntity) => entity === innerA || entity === innerB,
          });
        }
        dragged = group;
      }

      const draggedRect = dragged.collisionBox.getRectangle();
      const grabs = [
        new Vector(draggedRect.left + 4, draggedRect.top + 4),
        new Vector(draggedRect.right - 4, draggedRect.bottom - 4),
      ];
      const parentRect = parent.collisionBox.getRectangle();
      const bodyTargets = [
        [new Vector(parentRect.left + 12, parentRect.center.y), "left"],
        [new Vector(parentRect.right - 12, parentRect.center.y), "right"],
        [new Vector(parentRect.center.x, parentRect.top + 10), "top"],
        [new Vector(parentRect.center.x, parentRect.bottom - 10), "bottom"],
      ] as const;

      const corridorSlots: number[] = [];
      for (const start of grabs) {
        const drag = new MindMapDrag(project, dragged, start);
        for (const [point, side] of bodyTargets) {
          expect(drag.update(point).contact).toEqual({ node: parent, side });
        }
        // Within 2x tolerance (36px <= 48px) snaps; beyond 2x tolerance (60px > 48px) stays detached even if ghost overlaps.
        expect(drag.update(new Vector(parentRect.left - 36, parentRect.center.y)).contact).toEqual({
          node: parent,
          side: "left",
        });
        const farOutside = drag.update(new Vector(parentRect.left - 60, parentRect.center.y));
        expect(farOutside.contact).toBeUndefined();

        const corridor = drag.update(new Vector(175, 25));
        expect(corridor.contact).toEqual({ node: parent, side: "right" });
        corridorSlots.push(corridor.landing!.placements[0].rectangle.center.y);
      }
      expect(corridorSlots[0]).toBe(corridorSlots[1]);

      // Free-drop section membership follows pointer location rather than ghost center.
      const diamondA = node(-900, -700);
      const diamondB = node(-900, -640);
      const diamondJoin = node(-1000, -670);
      edges.push(
        new LineEdge(project, { associationList: [dragged, diamondA] }),
        new LineEdge(project, { associationList: [dragged, diamondB] }),
        new LineEdge(project, { associationList: [diamondA, diamondJoin] }),
        new LineEdge(project, { associationList: [diamondB, diamondJoin] }),
      );
      const dropSection = section(node(300, 300), node(500, 450));
      const dropRect = dropSection.rectangle;

      const outsidePointer = new Vector(dropRect.right + 15, dropRect.center.y);
      const currentRect1 = dragged.collisionBox.getRectangle();
      const rightGrab = new Vector(currentRect1.right - 4, currentRect1.center.y);
      const outsideDrop = new MindMapDrag(project, dragged, rightGrab);
      expect(outsideDrop.update(outsidePointer).ghosts[0].rectangle.center.x).toBeLessThan(dropRect.right);
      outsideDrop.drop(outsidePointer);
      expect(dragged.parentSection).toBeNull();

      const insidePointer = new Vector(dropRect.right - 10, dropRect.center.y);
      const currentRect2 = dragged.collisionBox.getRectangle();
      const leftGrab = new Vector(currentRect2.left + 4, currentRect2.center.y);
      const insideDrop = new MindMapDrag(project, dragged, leftGrab);
      expect(insideDrop.update(insidePointer).ghosts[0].rectangle.center.x).toBeGreaterThan(dropRect.right);
      insideDrop.drop(insidePointer);
      expect(dragged.parentSection).toBe(dropSection);
    },
  );

  it("prefers the closer peer expanded section over a farther adjacent node", () => {
    const { project, root, node, section } = setup();
    const peerGroup = section(node(120, 120), node(320, 260));
    const peerRect = peerGroup.rectangle;
    const adjacent = node(peerRect.right + 50, peerRect.center.y - 30, new Vector(80, 60));
    const adjacentRect = adjacent.collisionBox.getRectangle();
    const cursor = new Vector(peerRect.right + 5, peerRect.center.y);
    expect(adjacentRect.left - cursor.x).toBe(45);

    const drag = new MindMapDrag(project, root, root.collisionBox.getRectangle().center);
    expect(drag.update(cursor).contact).toEqual({ node: peerGroup, side: "right" });
  });

  it("snaps to an external expanded section rather than piercing to an inner node near its border", () => {
    const { project, root, node, section } = setup();
    const innerNode = node(400, 180, new Vector(60, 40));
    const targetGroup = section(node(200, 180), innerNode);
    const targetRect = targetGroup.rectangle;
    const cursorOutsideRight = new Vector(targetRect.right + 8, innerNode.collisionBox.getRectangle().center.y);
    expect(cursorOutsideRight.x - innerNode.collisionBox.getRectangle().right).toBe(38);

    const nodeDrag = new MindMapDrag(project, root, root.collisionBox.getRectangle().center);
    expect(nodeDrag.update(cursorOutsideRight).contact).toEqual({ node: targetGroup, side: "right" });

    const draggedGroup = section(node(-600, -500), node(-280, -320));
    const sectionDrag = new MindMapDrag(project, draggedGroup, draggedGroup.rectangle.center);
    expect(sectionDrag.update(cursorOutsideRight).contact).toEqual({ node: targetGroup, side: "right" });
  });

  it("prioritizes cursor-probe contact over ghost-box contact when dragging a large expanded section", () => {
    const { project, parent, node, section } = setup();
    const draggedGroup = section(node(-600, -500), node(-280, -320));
    const draggedRect = draggedGroup.collisionBox.getRectangle();
    const grabOffset = new Vector(draggedRect.width / 2, 20);
    const startOnTitle = draggedRect.location.add(grabOffset);
    const pointerTarget = node(200, -250, new Vector(80, 60));
    const pointerTargetRect = pointerTarget.collisionBox.getRectangle();
    const parentRect = parent.collisionBox.getRectangle();
    // Position ghost so its bottom/left overlaps parent while the cursor itself sits over pointerTarget.
    const pointer = new Vector(pointerTargetRect.right - 10, pointerTargetRect.center.y);
    const ghostLocation = pointer.subtract(grabOffset);
    expect(new Rectangle(ghostLocation, draggedRect.size).isCollideWith(parentRect)).toBe(true);

    const drag = new MindMapDrag(project, draggedGroup, startOnTitle);
    expect(drag.update(pointer).contact).toEqual({ node: pointerTarget, side: "right" });
  });

  it("does not pierce into inner nodes of an external expanded section via ghost-box contact while cursor is outside", () => {
    const { project, node, section } = setup();
    const draggedGroup = section(node(-600, -500), node(-280, -320));
    const draggedRect = draggedGroup.collisionBox.getRectangle();
    const grabOffset = new Vector(draggedRect.width / 2, 20);
    const startOnTitle = draggedRect.location.add(grabOffset);
    const innerNode = node(200, 180, new Vector(60, 40));
    const targetGroup = section(innerNode, node(460, 320));
    const targetRect = targetGroup.collisionBox.getRectangle();

    const drag = new MindMapDrag(project, draggedGroup, startOnTitle);
    // Ghost overlaps targetGroup (and even reaches innerNode), while pointer stays just outside targetGroup's top edge.
    const pointerOutsideTop = new Vector(innerNode.collisionBox.getRectangle().center.x, targetRect.top - 10);
    expect(targetRect.isPointIn(pointerOutsideTop)).toBe(false);
    expect(drag.update(pointerOutsideTop).contact).toEqual({ node: targetGroup, side: "top" });
  });
});

describe("mind-map drag shortcut", () => {
  const press = {
    button: 0,
    clientX: -300,
    clientY: -300,
    ctrlKey: false,
    altKey: false,
    shiftKey: true,
    metaKey: false,
  } as MouseEvent;
  const release = { ...press, clientX: 100, clientY: 25 } as MouseEvent;

  describe.each(["preserve", "align"] as const)("pinned %s mode", (mode) => {
    it.each(["empty canvas", "inside a new section", "outside a section border", "beside an ordinary node"] as const)(
      "uses the expected branch placement and membership when dropped %s",
      (drop) => {
        const { project, parent, root, section, node, edges, recordStep } = setup();
        const child = node(-500, -300);
        const origin = section(root, child);
        const destination = section(node(500, 0), node(900, 300));
        const existingEdge = new LineEdge(project, { associationList: [root, child] });
        edges.push(existingEdge);
        vi.mocked(KeyBindsUI.getUIKeyBind).mockImplementation(
          (id) =>
            ({ key: id === "dragToConnectMindMapAligned" ? "x" : "z", isEnabled: true }) as ReturnType<
              typeof KeyBindsUI.getUIKeyBind
            >,
        );
        const controller = new ControllerEntityClickSelectAndMoveClass(project);
        const before = root.collisionBox.getRectangle().location;
        const grabOffset = new Vector(5, 8);
        const start = before.add(grabOffset);
        const targetLocation = {
          "empty canvas": new Vector(200, -150),
          "inside a new section": new Vector(880, 125),
          "outside a section border": new Vector(destination.rectangle.right + 6, destination.rectangle.center.y - 15),
          "beside an ordinary node": new Vector(104, 25),
        }[drop];
        const dropPointer = targetLocation.add(grabOffset);
        const down = { ...press, clientX: start.x, clientY: start.y, shiftKey: false };
        const up = { ...down, clientX: dropPointer.x, clientY: dropPointer.y };
        const contact =
          drop === "inside a new section" || drop === "outside a section border"
            ? destination
            : drop === "beside an ordinary node"
              ? parent
              : null;

        Settings.persistentDragToConnectMindMap = mode === "preserve";
        Settings.persistentDragToConnectMindMapAligned = mode === "align";
        try {
          controller.mousedown(down);
          controller.mousemove(up);
          expect(controller.mindMapDragPreview).toMatchObject({ node: root, offset: targetLocation.subtract(before) });
          expect(controller.mindMapDragPreview?.contact).toEqual(
            contact ? { node: contact, side: "right" } : undefined,
          );
          expect(root.collisionBox.getRectangle().location).toEqual(before);
          controller.mouseup(up);
        } finally {
          Settings.persistentDragToConnectMindMap = false;
          Settings.persistentDragToConnectMindMapAligned = false;
        }

        const membership = null;
        const rootRect = root.collisionBox.getRectangle();
        expect(origin.children).toEqual([]);
        expect(root.parentSection).toBe(membership);
        expect(child.parentSection).toBe(membership);
        expect(edges[0]).toBe(existingEdge);
        if (contact) {
          expect(edges).toHaveLength(2);
          expect(edges[1]).toMatchObject({ source: contact, target: root });
          const contactRect = contact.collisionBox.getRectangle();
          expect(rootRect.left - contactRect.right).toBeGreaterThanOrEqual(150);
          expect(rootRect.center.y).toBe(contactRect.center.y);
        } else {
          expect(rootRect.location).toEqual(targetLocation);
          expect(edges).toHaveLength(1);
        }
        expect(recordStep).toHaveBeenCalledOnce();
      },
    );
  });

  it("keeps Ctrl-selected nodes together when starting a pinned branch drag", () => {
    const { project, parent, root, node, edges, pressingKeySet, recordStep } = setup();
    const peer = node(-450, -250);
    let clicked = peer;
    project.controllerUtils.getClickedStageObject = () => clicked;
    const controller = new ControllerEntityClickSelectAndMoveClass(project);
    Settings.persistentDragToConnectMindMap = true;
    root.isSelected = true;
    try {
      pressingKeySet.add("control");
      controller.mousedown({ ...press, ctrlKey: true, shiftKey: false, clientX: -450, clientY: -250 });
      expect(root.isSelected && peer.isSelected).toBe(true);
      pressingKeySet.clear();

      clicked = root;
      controller.mousedown({ ...press, shiftKey: false });
      const release = { ...press, shiftKey: false, clientX: 100, clientY: 25 };
      controller.mousemove(release);
      expect(controller.mindMapDragPreview?.landing?.placements.map((placement) => placement.node)).toEqual([
        root,
        peer,
      ]);
      controller.mouseup(release);
      expect(edges.map((edge) => [edge.source, edge.target])).toEqual([
        [parent, root],
        [parent, peer],
      ]);
      expect(recordStep).toHaveBeenCalledOnce();
    } finally {
      Settings.persistentDragToConnectMindMap = false;
    }
  });

  it("starts branch dragging from a section title and connects to a plain node", () => {
    const { project, parent, root, section, edges, pressingKeySet } = setup();
    const group = section(root);
    project.controllerUtils.getClickedStageObject = () => group;
    project.stageManager.findBranchDragNodeByLocation = () => group;
    vi.mocked(KeyBindsUI.getUIKeyBind).mockReturnValue({ key: "z", isEnabled: true } as ReturnType<
      typeof KeyBindsUI.getUIKeyBind
    >);
    pressingKeySet.add("z");
    const controller = new ControllerEntityClickSelectAndMoveClass(project);
    const down = { ...press, clientX: group.rectangle.left, clientY: group.rectangle.top, shiftKey: false };
    const up = { ...release, clientY: 0, shiftKey: false };
    controller.mousedown(down);
    controller.mousemove(up);
    expect(controller.mindMapDragPreview).toMatchObject({ node: group, contact: { node: parent, side: "right" } });
    controller.mouseup(up);

    expect(edges.at(-1)).toMatchObject({ source: parent, target: group });
    expect(root.parentSection).toBe(group);
  });

  it("can start on a visible node when the ordinary hit is a section", () => {
    const { project, parent, root, section, edges, pressingKeySet } = setup();
    const group = section(parent, root);
    project.controllerUtils.getClickedStageObject = () => group;
    project.stageManager.findBranchDragNodeByLocation = () => root;
    vi.mocked(KeyBindsUI.getUIKeyBind).mockImplementation(
      (id) =>
        ({
          isEnabled: true,
          key: id === "dragToConnectMindMapAligned" ? "x" : "z",
        }) as ReturnType<typeof KeyBindsUI.getUIKeyBind>,
    );
    pressingKeySet.add("z");
    const controller = new ControllerEntityClickSelectAndMoveClass(project);
    controller.mousedown({ ...press, shiftKey: false });
    controller.mousemove({ ...release, shiftKey: false });
    expect(controller.mindMapDragPreview).toMatchObject({ node: root, contact: { node: parent, side: "right" } });
    controller.mouseup({ ...release, shiftKey: false });
    expect(edges.at(-1)).toMatchObject({ associationList: [parent, root] });
    expect(group.children).toEqual([parent, root]);
  });

  it.each([
    ["x", "x", true],
    ["S-k", "k", true],
    ["S-k", "x", false],
  ] as const)("uses the configured alignment binding %s when holding %s", (binding, heldKey, enabled) => {
    const { project, root, edges, node, pressingKeySet, changeEdgesConnectLocation } = setup();
    const child = node(-450, -450);
    const edge = new LineEdge(project, { associationList: [root, child] });
    edges.push(edge);
    const controller = new ControllerEntityClickSelectAndMoveClass(project);
    vi.mocked(KeyBindsUI.getUIKeyBind).mockImplementation((id) => {
      const key = id === "dragToConnectMindMapAligned" ? binding : "z";
      return { key, isEnabled: true } as ReturnType<typeof KeyBindsUI.getUIKeyBind>;
    });
    const shiftKey = binding === "S-k" && heldKey === "k";
    pressingKeySet.add(heldKey);
    controller.mousedown({ ...press, shiftKey } as MouseEvent);
    controller.mouseup({ ...release, shiftKey } as MouseEvent);
    expect(changeEdgesConnectLocation).toHaveBeenCalledTimes(enabled ? 2 : 0);
    expect(edge.isLeftToRight()).toBe(enabled);
  });

  it.each(["key first", "mouse first", "during movement"])("uses the same branch drag with %s", (order) => {
    const { project, parent, root, edges, pressingKeySet, recordStep } = setup();
    const controller = new ControllerEntityClickSelectAndMoveClass(project);
    vi.mocked(KeyBindsUI.getUIKeyBind).mockReturnValue({ key: "z", isEnabled: true } as ReturnType<
      typeof KeyBindsUI.getUIKeyBind
    >);
    const down = { ...press, shiftKey: false } as MouseEvent;
    const up = { ...release, shiftKey: false } as MouseEvent;
    const before = root.collisionBox.getRectangle();
    if (order === "key first") pressingKeySet.add("z");
    controller.mousedown(down);
    if (order === "during movement") {
      controller.mousemove({ ...down, clientX: -200 } as MouseEvent);
      expect(root.collisionBox.getRectangle().left).toBe(-200);
    }
    if (order !== "key first") {
      pressingKeySet.add("z");
      controller.keydown({ ...down, key: "z" } as unknown as KeyboardEvent);
    }
    controller.mousemove(up);
    expect(root.collisionBox.getRectangle()).toEqual(before);
    expect(controller.mindMapDragPreview).toMatchObject({ node: root, contact: { node: parent, side: "right" } });
    controller.mouseup(up);
    expect(edges).toHaveLength(1);
    expect(root.collisionBox.getRectangle().left).toBe(250);
    expect(recordStep).toHaveBeenCalledTimes(1);
  });

  it("temporarily suspends a pinned mode while its configured shortcut is held", () => {
    const { project, parent, root, edges, pressingKeySet } = setup();
    const controller = new ControllerEntityClickSelectAndMoveClass(project);
    Settings.persistentDragToConnectMindMap = true;
    Settings.persistentDragToConnectMindMapAligned = false;
    vi.mocked(KeyBindsUI.getUIKeyBind).mockImplementation(
      (id) =>
        ({
          key: id === "dragToConnectMindMapAligned" ? "x" : "z",
          isEnabled: true,
        }) as ReturnType<typeof KeyBindsUI.getUIKeyBind>,
    );
    const down = { ...press, shiftKey: false } as MouseEvent;
    const release = { ...down, clientX: 100, clientY: 25 } as MouseEvent;

    controller.mousedown(down);
    controller.mousemove(release);
    expect(controller.mindMapDragPreview).toMatchObject({ node: root, contact: { node: parent, side: "right" } });

    pressingKeySet.add("z");
    controller.keydown({ key: "z", ...release } as unknown as KeyboardEvent);
    expect(controller.mindMapDragPreview).toBeNull();
    controller.mousemove({ ...release, clientX: 95 });

    pressingKeySet.delete("z");
    controller.keyup({ key: "z", ...release } as unknown as KeyboardEvent);
    expect(controller.mindMapDragPreview).toMatchObject({ node: root, contact: { node: parent, side: "right" } });
    controller.mouseup(release);

    expect(edges).toHaveLength(1);
    Settings.persistentDragToConnectMindMap = false;
  });

  it.each([true, false])("uses the remapped chord and requires it at release (%s)", (holdUntilDrop) => {
    const { project, parent, root, edges, pressingKeySet } = setup();
    const controller = new ControllerEntityClickSelectAndMoveClass(project);
    vi.mocked(KeyBindsUI.getUIKeyBind).mockReturnValue({ key: "S-k", isEnabled: true } as ReturnType<
      typeof KeyBindsUI.getUIKeyBind
    >);
    pressingKeySet.add("shift");
    pressingKeySet.add("k");
    controller.mousedown(press);
    controller.mousemove(release);
    expect(controller.mindMapDragPreview).toMatchObject({ node: root, contact: { node: parent, side: "right" } });

    if (!holdUntilDrop) {
      pressingKeySet.delete("k");
      controller.keyup({ key: "K", ...release } as unknown as KeyboardEvent);
      expect(controller.mindMapDragPreview).toBeNull();
    }

    controller.mouseup(release);
    expect(controller.mindMapDragPreview).toBeNull();
    expect(edges).toHaveLength(holdUntilDrop ? 1 : 0);
  });

  it.each(["preserve", "align"] as const)(
    "disables auto-connect and keeps selection intact when Alt is held for projection in pinned %s mode",
    (mode) => {
      const { project, parent, root, edges, pressingKeySet, recordStep } = setup();
      const controller = new ControllerEntityClickSelectAndMoveClass(project);
      parent.isSelected = true;
      root.isSelected = false;
      Settings.persistentDragToConnectMindMap = mode === "preserve";
      Settings.persistentDragToConnectMindMapAligned = mode === "align";
      pressingKeySet.add("alt");
      try {
        const down = { ...press, shiftKey: false, altKey: true };
        const up = { ...release, shiftKey: false, altKey: true };
        controller.mousedown(down);
        controller.mousemove(up);
        expect(controller.mindMapDragPreview).toBeNull();
        expect(parent.isSelected).toBe(true);
        expect(root.isSelected).toBe(false);
        controller.mouseup(up);
        expect(edges).toHaveLength(0);
        expect(recordStep).not.toHaveBeenCalled();
      } finally {
        pressingKeySet.clear();
        Settings.persistentDragToConnectMindMap = false;
        Settings.persistentDragToConnectMindMapAligned = false;
      }
    },
  );

  it("cancels pinned auto-connect preview when Alt is pressed mid-drag", () => {
    const { project, parent, root, edges, pressingKeySet, recordStep } = setup();
    const controller = new ControllerEntityClickSelectAndMoveClass(project);
    Settings.persistentDragToConnectMindMap = true;
    try {
      const down = { ...press, shiftKey: false, altKey: false };
      const mid = { ...release, shiftKey: false, altKey: false };
      controller.mousedown(down);
      controller.mousemove(mid);
      expect(controller.mindMapDragPreview).toMatchObject({ node: root, contact: { node: parent, side: "right" } });

      pressingKeySet.add("alt");
      controller.keydown({ ...mid, key: "Alt", altKey: true } as unknown as KeyboardEvent);
      expect(controller.mindMapDragPreview).toBeNull();

      controller.mouseup({ ...mid, altKey: true } as MouseEvent);
      expect(edges).toHaveLength(0);
      expect(recordStep).not.toHaveBeenCalled();
    } finally {
      pressingKeySet.clear();
      Settings.persistentDragToConnectMindMap = false;
    }
  });

  it.each(["preserve", "align"] as const)(
    "auto-aligns tree after left-button node-to-node and node-to-blank connections in pinned %s mode",
    async (mode) => {
      const { project, parent, root, node, edges, recordStep } = setup();
      const { stageManager } = project;
      const child = node(240, 140);
      const grandchild = node(240, 260);
      const subEdge = new LineEdge(project, {
        associationList: [child, grandchild],
        sourceRectangleRate: new Vector(0.5, 0.99),
        targetRectangleRate: new Vector(0.5, 0.01),
      });
      edges.push(subEdge);
      const connect = (
        source: ConnectableEntity,
        target: ConnectableEntity,
        _text: string,
        targetRate: [number, number],
        sourceRate: [number, number],
      ) => {
        edges.push(
          new LineEdge(project, {
            associationList: [source, target],
            sourceRectangleRate: new Vector(...sourceRate),
            targetRectangleRate: new Vector(...targetRate),
          }),
        );
      };
      Object.assign(project, { nodeConnector: { connectConnectableEntity: connect } });
      Object.assign(stageManager, {
        findConnectableEntityByLocation: (point: Vector) =>
          stageManager.getConnectableEntity().find((entity) => entity.collisionBox.getRectangle().isPointIn(point)) ??
          null,
        getTextNodeByUUID: stageManager.getConnectableEntityByUUID,
        connectMultipleEntities: (
          sources: ConnectableEntity[],
          target: ConnectableEntity,
          _isCrEdge: boolean,
          from: [number, number],
          to: [number, number],
        ) => {
          for (const source of sources) connect(source, target, "", to, from);
        },
      });
      Object.assign(project.controllerUtils, {
        addTextNodeByLocation: async (position: Vector) => node(position.x, position.y).uuid,
        textNodeInEditModeByUUID: vi.fn(),
      });
      Object.assign(project.controller, { setCursorName: vi.fn(), isMouseDown: [false, false, false] });
      Object.assign(project.effects, { addEffect: vi.fn() });
      const color = { clone: () => color };
      Object.assign(project, {
        stageStyleManager: { currentStyle: { effects: { successShadow: color }, StageObjectBorder: color } },
        edgeRenderer: { getConnectedEffects: () => [] },
      });

      const originalLeftMode = Settings.mouseLeftMode;
      Settings.mouseLeftMode = "connectAndCut";
      Settings.persistentDragToConnectMindMap = mode === "preserve";
      Settings.persistentDragToConnectMindMapAligned = mode === "align";
      vi.stubGlobal("window", new EventTarget());
      const conn = new ControllerNodeConnectionClass(project);
      try {
        // 1. Left-button drag from parent to existing child -> connects with clean side ports & auto-aligns tree
        conn.mousedown({ button: 0, clientX: 50, clientY: 40 } as MouseEvent);
        conn.mouseup({ button: 0, clientX: 255, clientY: 150 } as MouseEvent);

        expect(edges).toHaveLength(2);
        const parentToChild = edges[1];
        expect(parentToChild.source).toBe(parent);
        expect(parentToChild.target).toBe(child);
        expect(parentToChild.isLeftToRight()).toBe(true);
        // Auto-layout aligns child horizontally to the right of parent
        expect(child.collisionBox.getRectangle().center.y).toBe(parent.collisionBox.getRectangle().center.y);
        // In align mode, child->grandchild edge is also unified to left-to-right; in preserve mode, it stays top-to-bottom
        expect(subEdge.isLeftToRight()).toBe(mode === "align");
        expect(recordStep).toHaveBeenCalledTimes(1);

        // 2. Left-button drag from root to blank space -> creates child & auto-aligns
        const rootCenter = root.collisionBox.getRectangle().center;
        conn.mousedown({ button: 0, clientX: rootCenter.x, clientY: rootCenter.y } as MouseEvent);
        conn.mouseup({ button: 0, clientX: rootCenter.x + 220, clientY: rootCenter.y + 60 } as MouseEvent);
        await Promise.resolve();

        expect(edges).toHaveLength(3);
        const created = edges[2].target;
        expect(edges[2].source).toBe(root);
        expect(edges[2].isLeftToRight()).toBe(true);
        expect(created.collisionBox.getRectangle().center.y).toBe(root.collisionBox.getRectangle().center.y);
      } finally {
        conn.dispose();
        vi.unstubAllGlobals();
        Settings.mouseLeftMode = originalLeftMode;
        Settings.persistentDragToConnectMindMap = false;
        Settings.persistentDragToConnectMindMapAligned = false;
      }
    },
  );

  it("auto-reflows trees after Alt-projection entering and leaving a Section in pinned drag mode", () => {
    const { project, parent, node, section, edges, pressingKeySet, recordStep } = setup();
    const innerSeed = node(250, 20, new Vector(40, 30));
    const group = section(innerSeed);
    const child = node(500, 20, new Vector(60, 40));
    const largePayload = node(-400, 300, new Vector(320, 200));

    edges.push(
      new LineEdge(project, {
        associationList: [parent, group],
        sourceRectangleRate: new Vector(0.99, 0.5),
        targetRectangleRate: new Vector(0.01, 0.5),
      }),
      new LineEdge(project, {
        associationList: [group, child],
        sourceRectangleRate: new Vector(0.99, 0.5),
        targetRectangleRate: new Vector(0.01, 0.5),
      }),
    );

    Object.assign(project.stageManager, {
      findEntityByLocation: () => null,
      getSelectedEntities: () => project.stageManager.getConnectableEntity().filter((e) => e.isSelected),
    });
    Object.assign(project.effects, { addEffect: vi.fn() });

    // Initial tidy tree layout
    Settings.persistentDragToConnectMindMap = true;
    reflowMindMapTreesForEntities(project, [group]);
    const childLeftBeforeEnter = child.collisionBox.getRectangle().left;

    const layerMoving = new ControllerLayerMovingClass(project);
    pressingKeySet.add("alt");
    try {
      // 1. Alt-project largePayload INTO group -> group expands, child auto-reflows further right with no overlap
      largePayload.isSelected = true;
      const groupCenter = group.collisionBox.getRectangle().center;
      layerMoving.mouseup({ button: 0, clientX: groupCenter.x, clientY: groupCenter.y, altKey: true } as MouseEvent);

      expect(largePayload.parentSection).toBe(group);
      const groupRectAfterEnter = group.collisionBox.getRectangle();
      const childRectAfterEnter = child.collisionBox.getRectangle();
      expect(childRectAfterEnter.left).toBeGreaterThan(childLeftBeforeEnter);
      expect(childRectAfterEnter.left).toBeGreaterThanOrEqual(groupRectAfterEnter.right + 100);
      expect(recordStep).toHaveBeenCalledTimes(1);

      // 2. Alt-project largePayload OUT of group onto blank canvas -> group shrinks, child auto-reflows back left
      largePayload.isSelected = true;
      layerMoving.mouseup({ button: 0, clientX: -500, clientY: 500, altKey: true } as MouseEvent);

      expect(largePayload.parentSection).toBeNull();
      const childRectAfterExit = child.collisionBox.getRectangle();
      expect(childRectAfterExit.left).toBeLessThan(childRectAfterEnter.left);
      expect(recordStep).toHaveBeenCalledTimes(2);
    } finally {
      pressingKeySet.clear();
      Settings.persistentDragToConnectMindMap = false;
    }
  });

  it("ignores ancestor section border/title when right-dragging out a child near section edge in drag mode", async () => {
    const { project, parent, root, node, section, edges } = setup();
    const { stageManager } = project;
    const withHit = (entity: ConnectableEntity) => {
      Object.assign(entity.collisionBox, {
        isContainsPoint: (point: Vector) => entity.collisionBox.getRectangle().isPointIn(point),
      });
      return entity;
    };
    const innerParent = withHit(node(200, 100, new Vector(60, 40)));
    const group = section(innerParent);
    const outerChild = withHit(node(460, 100, new Vector(60, 40)));
    withHit(parent);
    withHit(root);
    edges.push(
      new LineEdge(project, {
        associationList: [parent, group],
        sourceRectangleRate: mindMapPorts.right.source.clone(),
        targetRectangleRate: mindMapPorts.right.target.clone(),
      }),
      new LineEdge(project, {
        associationList: [group, outerChild],
        sourceRectangleRate: mindMapPorts.right.source.clone(),
        targetRectangleRate: mindMapPorts.right.target.clone(),
      }),
    );
    Object.assign(project, {
      nodeConnector: {
        connectConnectableEntity: (
          source: ConnectableEntity,
          target: ConnectableEntity,
          _text: string,
          targetRate: [number, number],
          sourceRate: [number, number],
        ) => {
          edges.push(
            new LineEdge(project, {
              associationList: [source, target],
              sourceRectangleRate: new Vector(...sourceRate),
              targetRectangleRate: new Vector(...targetRate),
            }),
          );
        },
      },
    });
    Object.assign(stageManager, {
      findConnectableEntityByLocation: (point: Vector) =>
        [...stageManager.getConnectableEntity()]
          .reverse()
          .find((entity) => entity.collisionBox.isContainsPoint(point)) ?? null,
      getTextNodeByUUID: stageManager.getConnectableEntityByUUID,
    });
    Object.assign(project.controllerUtils, {
      addTextNodeByLocation: async (position: Vector) => withHit(node(position.x, position.y)).uuid,
      textNodeInEditModeByUUID: vi.fn(),
    });
    Object.assign(project.controller, { setCursorName: vi.fn(), isMouseDown: [false, false, false] });
    Object.assign(project.effects, { addEffect: vi.fn() });
    const color = { clone: () => color };
    Object.assign(project, {
      stageStyleManager: { currentStyle: { effects: { successShadow: color }, StageObjectBorder: color } },
      edgeRenderer: { getConnectedEffects: () => [] },
    });

    Settings.persistentDragToConnectMindMapAligned = true;
    vi.stubGlobal("window", new EventTarget());
    const rightDrag = new ControllerNodeConnectionClass(project);
    try {
      const innerCenter = innerParent.collisionBox.getRectangle().center;
      const groupRect = group.collisionBox.getRectangle();
      // Release directly on the enclosing section's top title bar (would previously hit group instead of blank space)
      rightDrag.mousedown({ button: 2, clientX: innerCenter.x, clientY: innerCenter.y } as MouseEvent);
      rightDrag.mousemove({ button: 2, clientX: innerCenter.x, clientY: groupRect.top + 15 } as MouseEvent);
      expect(rightDrag.connectToEntity).toBeNull();
      rightDrag.mouseup({ button: 2, clientX: innerCenter.x, clientY: groupRect.top + 15 } as MouseEvent);
      await Promise.resolve();

      expect(edges).toHaveLength(3);
      const topEdge = edges[2];
      expect(topEdge.source).toBe(innerParent);
      expect(topEdge.target).not.toBe(group);
      expect(topEdge.isBottomToTop()).toBe(true);
      expect(topEdge.target.parentSection).toBe(group);
      expect(topEdge.target.collisionBox.getRectangle().center.x).toBe(
        innerParent.collisionBox.getRectangle().center.x,
      );

      // Release just outside the section's right edge -> stays in group, aligns horizontally, and reflows outerChild
      const updatedInnerCenter = innerParent.collisionBox.getRectangle().center;
      const groupRightBefore = group.collisionBox.getRectangle().right;
      const outerLeftBefore = outerChild.collisionBox.getRectangle().left;
      rightDrag.mousedown({ button: 2, clientX: updatedInnerCenter.x, clientY: updatedInnerCenter.y } as MouseEvent);
      rightDrag.mouseup({
        button: 2,
        clientX: groupRightBefore + 20,
        clientY: updatedInnerCenter.y,
      } as MouseEvent);
      await Promise.resolve();

      expect(edges).toHaveLength(4);
      const rightEdge = edges[3];
      expect(rightEdge.source).toBe(innerParent);
      expect(rightEdge.isLeftToRight()).toBe(true);
      expect(rightEdge.target.parentSection).toBe(group);
      expect(rightEdge.target.collisionBox.getRectangle().center.y).toBe(
        innerParent.collisionBox.getRectangle().center.y,
      );
      expect(outerChild.collisionBox.getRectangle().left).toBeGreaterThan(outerLeftBefore);
    } finally {
      rightDrag.dispose();
      vi.unstubAllGlobals();
      Settings.persistentDragToConnectMindMapAligned = false;
    }
  });
});

describe("persistent drag mode collapse and expand reflow", () => {
  function setupCollapseReflow() {
    const stage: object[] = [];
    const nodes: ConnectableEntity[] = [];
    const recordStep = vi.fn();
    const project = {
      stage,
      sectionMoveDepth: 0,
      camera: { currentScale: 1 },
      controller: { camera: {}, pressingKeySet: new Set<string>(), rectangleSelect: {}, cutting: {} },
      renderer: {
        transformWorld2View: (p: Vector) => p,
        transformView2World: (p: Vector) => p,
      },
      effects: { addMoveShadow: vi.fn(), addEffect: vi.fn() },
      historyManager: { recordStep },
      stageUtils: { replaceAutoNameTemplate: () => "Section_0" },
    } as unknown as Project;

    const stageManager = new StageManager(project);
    Object.assign(project, {
      stageManager,
      graphMethods: new GraphMethods(project),
      autoLayoutFastTree: new AutoLayoutFastTree(project),
      entityMoveManager: new EntityMoveManager(project),
      sectionMethods: new SectionMethods(project),
      sectionInOutManager: new SectionInOutManager(project),
      sectionPackManager: new SectionPackManager(project),
    });

    const node = (x: number, y: number, size = new Vector(60, 40)) => {
      const rect = new Rectangle(new Vector(x, y), size);
      const collisionBox = new CollisionBox([rect]);
      const entity = Object.assign(Object.create(ConnectableEntity.prototype), {
        uuid: `collapse-node-${nodes.length}`,
        collisionBox,
        move: (offset: Vector) => {
          rect.location = rect.location.add(offset);
        },
        moveTo: (location: Vector) => {
          rect.location = location.clone();
        },
        parentSection: null,
        sectionDepth: 0,
        isHiddenBySectionCollapse: false,
        isSelected: false,
        unknown: false,
      }) as ConnectableEntity;
      nodes.push(entity);
      stageManager.add(entity);
      return entity;
    };

    const section = (...children: ConnectableEntity[]) => {
      const group = new Section(project, { text: "Group", children });
      stageManager.add(group);
      return group;
    };

    const connectRight = (source: ConnectableEntity, target: ConnectableEntity) => {
      const edge = new LineEdge(project, {
        associationList: [source, target],
        sourceRectangleRate: mindMapPorts.right.source.clone(),
        targetRectangleRate: mindMapPorts.right.target.clone(),
      });
      stageManager.add(edge);
      return edge;
    };

    return { project, stageManager, node, section, connectRight };
  }

  it("indexes both ends of inherited edges immediately after packing a section", async () => {
    const { project, node, connectRight } = setupCollapseReflow();
    const parent = node(0, 0);
    const middle = node(200, 0);
    const child = node(400, 0);
    const incoming = connectRight(parent, middle);
    const outgoing = connectRight(middle, child);
    const group = await new SectionPackManager(project).packEntityToSection([middle], true);
    expect(group).toBeDefined();
    expect(project.graphMethods.getIncomingEdges(group!).map((edge) => edge.uuid)).toEqual([incoming.uuid]);
    expect(project.graphMethods.getOutgoingEdges(group!).map((edge) => edge.uuid)).toEqual([outgoing.uuid]);
    expect(project.stageManager.getIncidentAssociations(middle.uuid)).toHaveLength(0);
  });

  it("compacts and restores sibling spacing when collapsing and expanding an external branch with a tall child", () => {
    const { project, stageManager, node, connectRight } = setupCollapseReflow();
    const root = node(0, 0, new Vector(80, 40));
    const sib1 = node(200, -100, new Vector(60, 40));
    const mid = node(200, 0, new Vector(60, 40));
    const tallChild = node(400, 0, new Vector(80, 220));
    const sib2 = node(200, 260, new Vector(60, 40));
    connectRight(root, sib1);
    connectRight(root, mid);
    connectRight(root, sib2);
    connectRight(mid, tallChild);

    Settings.persistentDragToConnectMindMap = true;
    try {
      reflowMindMapTreesForEntities(project, [root]);
      const sib2BeforeCollapse = sib2.collisionBox.getRectangle();
      expect(sib2BeforeCollapse.top).toBeGreaterThanOrEqual(tallChild.collisionBox.getRectangle().bottom + 20);

      stageManager.toggleBranchCollapse({ source: mid, side: Direction.Right });
      expect(stageManager.isHiddenByBranchCollapse(tallChild)).toBe(true);
      const midCollapsed = mid.collisionBox.getRectangle();
      const sib2Collapsed = sib2.collisionBox.getRectangle();
      expect(sib2Collapsed.top - midCollapsed.bottom).toBe(20);
      expect(sib2Collapsed.top).toBeLessThan(sib2BeforeCollapse.top);

      stageManager.toggleBranchCollapse({ source: mid, side: Direction.Right });
      expect(stageManager.isHiddenByBranchCollapse(tallChild)).toBe(false);
      const sib1After = sib1.collisionBox.getRectangle();
      const midAfter = mid.collisionBox.getRectangle();
      const tallAfter = tallChild.collisionBox.getRectangle();
      const sib2After = sib2.collisionBox.getRectangle();
      expect(sib1After.top).toBeLessThan(midAfter.top);
      expect(midAfter.top).toBeLessThan(sib2After.top);
      expect(sib2After.top).toBeGreaterThanOrEqual(tallAfter.bottom + 20);
      expect(sib1After.isCollideWith(tallAfter)).toBe(false);
      expect(sib2After.isCollideWith(tallAfter)).toBe(false);
    } finally {
      Settings.persistentDragToConnectMindMap = false;
    }
  });

  it("preserves sibling order and moves internal children cleanly when collapsing and expanding a middle Section", () => {
    const { project, stageManager, node, section, connectRight } = setupCollapseReflow();
    const parent = node(0, 0, new Vector(80, 40));
    const node0 = node(220, -100, new Vector(60, 40));
    const tallInside = node(220, 0, new Vector(120, 260));
    tallInside.isSelected = true;
    const group = section(tallInside);
    const node1 = node(220, 320, new Vector(60, 40));
    connectRight(parent, node0);
    connectRight(parent, group);
    connectRight(parent, node1);

    Settings.persistentDragToConnectMindMap = true;
    try {
      reflowMindMapTreesForEntities(project, [parent]);

      stageManager.toggleSectionCollapse(group);
      expect(group.isCollapsed).toBe(true);
      expect(tallInside.isHiddenBySectionCollapse).toBe(true);
      expect(tallInside.isSelected).toBe(false);
      const groupCollapsedRect = group.rectangle;
      const node0CollapsedRect = node0.collisionBox.getRectangle();
      const node1CollapsedRect = node1.collisionBox.getRectangle();
      expect(node0CollapsedRect.bottom).toBeLessThan(groupCollapsedRect.top);
      expect(node1CollapsedRect.top - groupCollapsedRect.bottom).toBe(20);

      // Re-select internal child to ensure atomic Section move still carries it cleanly on expand
      tallInside.isSelected = true;
      stageManager.toggleSectionCollapse(group);
      expect(group.isCollapsed).toBe(false);
      expect(tallInside.isHiddenBySectionCollapse).toBe(false);
      const node0After = node0.collisionBox.getRectangle();
      const groupAfter = group.rectangle;
      const node1After = node1.collisionBox.getRectangle();
      const tallAfter = tallInside.collisionBox.getRectangle();
      expect(node0After.top).toBeLessThan(groupAfter.top);
      expect(groupAfter.top).toBeLessThan(node1After.top);
      expect(groupAfter.top).toBeGreaterThanOrEqual(node0After.bottom + 20);
      expect(node1After.top).toBeGreaterThanOrEqual(groupAfter.bottom + 20);
      expect(tallAfter.left).toBeGreaterThanOrEqual(groupAfter.left);
      expect(tallAfter.right).toBeLessThanOrEqual(groupAfter.right);
      expect(tallAfter.top).toBeGreaterThanOrEqual(groupAfter.top);
      expect(tallAfter.bottom).toBeLessThanOrEqual(groupAfter.bottom);
    } finally {
      Settings.persistentDragToConnectMindMap = false;
    }
  });

  it("reflows both inner section bounds and outer tree when collapsing/expanding an internal branch inside a Section", () => {
    const { project, stageManager, node, section, connectRight } = setupCollapseReflow();
    const outerRoot = node(0, 0, new Vector(80, 40));
    const outerSib1 = node(200, -100, new Vector(60, 40));
    const innerParent = node(200, 0, new Vector(60, 40));
    const tallInnerChild = node(400, 0, new Vector(160, 260));
    const group = section(innerParent, tallInnerChild);
    const outerSib2 = node(200, 350, new Vector(60, 40));
    connectRight(innerParent, tallInnerChild);
    connectRight(outerRoot, outerSib1);
    connectRight(outerRoot, group);
    connectRight(outerRoot, outerSib2);

    Settings.persistentDragToConnectMindMap = true;
    try {
      reflowMindMapTreesForEntities(project, [innerParent, group]);
      const expandedWidth = group.rectangle.width;
      const expandedHeight = group.rectangle.height;

      stageManager.toggleBranchCollapse({ source: innerParent, side: Direction.Right });
      expect(stageManager.isHiddenByBranchCollapse(tallInnerChild)).toBe(true);
      expect(group.rectangle.width).toBeLessThan(expandedWidth);
      expect(group.rectangle.height).toBeLessThan(expandedHeight);
      expect(outerSib2.collisionBox.getRectangle().top - group.rectangle.bottom).toBe(20);

      stageManager.toggleBranchCollapse({ source: innerParent, side: Direction.Right });
      expect(stageManager.isHiddenByBranchCollapse(tallInnerChild)).toBe(false);
      const groupAfter = group.rectangle;
      const tallAfter = tallInnerChild.collisionBox.getRectangle();
      const sib1After = outerSib1.collisionBox.getRectangle();
      const sib2After = outerSib2.collisionBox.getRectangle();
      expect(sib1After.top).toBeLessThan(groupAfter.top);
      expect(groupAfter.top).toBeLessThan(sib2After.top);
      expect(sib2After.top).toBeGreaterThanOrEqual(groupAfter.bottom + 20);
      expect(tallAfter.left).toBeGreaterThanOrEqual(groupAfter.left);
      expect(tallAfter.right).toBeLessThanOrEqual(groupAfter.right);
      expect(tallAfter.top).toBeGreaterThanOrEqual(groupAfter.top);
      expect(tallAfter.bottom).toBeLessThanOrEqual(groupAfter.bottom);
    } finally {
      Settings.persistentDragToConnectMindMap = false;
    }
  });

  it("reflows outer tree when collapsing and expanding an external branch outgoing from a Section", () => {
    const { project, stageManager, node, section, connectRight } = setupCollapseReflow();
    const root = node(0, 0, new Vector(80, 40));
    const sib1 = node(200, -100, new Vector(60, 40));
    const seed = node(200, 0, new Vector(60, 40));
    const group = section(seed);
    const tallChild = node(450, 0, new Vector(80, 260));
    const sib2 = node(200, 300, new Vector(60, 40));
    connectRight(root, sib1);
    connectRight(root, group);
    connectRight(root, sib2);
    connectRight(group, tallChild);

    Settings.persistentDragToConnectMindMap = true;
    try {
      reflowMindMapTreesForEntities(project, [root]);
      const sib2ExpandedTop = sib2.collisionBox.getRectangle().top;
      expect(sib2ExpandedTop).toBeGreaterThanOrEqual(tallChild.collisionBox.getRectangle().bottom + 20);

      stageManager.toggleBranchCollapse({ source: group, side: Direction.Right });
      expect(stageManager.isHiddenByBranchCollapse(tallChild)).toBe(true);
      expect(sib2.collisionBox.getRectangle().top - group.rectangle.bottom).toBe(20);

      stageManager.toggleBranchCollapse({ source: group, side: Direction.Right });
      expect(stageManager.isHiddenByBranchCollapse(tallChild)).toBe(false);
      expect(sib1.collisionBox.getRectangle().top).toBeLessThan(group.rectangle.top);
      expect(group.rectangle.top).toBeLessThan(sib2.collisionBox.getRectangle().top);
      expect(sib2.collisionBox.getRectangle().top).toBeGreaterThanOrEqual(
        tallChild.collisionBox.getRectangle().bottom + 20,
      );
    } finally {
      Settings.persistentDragToConnectMindMap = false;
    }
  });
});

describe("section drag-connect outer tree reflow", () => {
  function setupStageWithSections() {
    const stage: object[] = [];
    const nodes: ConnectableEntity[] = [];
    const recordStep = vi.fn();
    const color = { clone: () => color };
    const project = {
      stage,
      sectionMoveDepth: 0,
      camera: { currentScale: 1 },
      controller: {
        camera: {},
        pressingKeySet: new Set<string>(),
        rectangleSelect: {},
        cutting: {},
        setCursorName: vi.fn(),
        isMouseDown: [false, false, false],
      },
      renderer: {
        transformWorld2View: (p: Vector) => p,
        transformView2World: (p: Vector) => p,
      },
      effects: { addMoveShadow: vi.fn(), addEffect: vi.fn() },
      historyManager: { recordStep },
      stageUtils: { replaceAutoNameTemplate: () => "Section_0" },
      stageStyleManager: { currentStyle: { effects: { successShadow: color }, StageObjectBorder: color } },
      edgeRenderer: { getConnectedEffects: () => [] },
    } as unknown as Project;

    const stageManager = new StageManager(project);
    Object.assign(project, {
      stageManager,
      graphMethods: new GraphMethods(project),
      autoLayoutFastTree: new AutoLayoutFastTree(project),
      entityMoveManager: new EntityMoveManager(project),
      sectionMethods: new SectionMethods(project),
      sectionInOutManager: new SectionInOutManager(project),
      sectionPackManager: new SectionPackManager(project),
      nodeConnector: {
        connectConnectableEntity: (
          source: ConnectableEntity,
          target: ConnectableEntity,
          _text: string,
          targetRate: [number, number],
          sourceRate: [number, number],
        ) => {
          stageManager.add(
            new LineEdge(project, {
              associationList: [source, target],
              sourceRectangleRate: new Vector(...sourceRate),
              targetRectangleRate: new Vector(...targetRate),
            }),
          );
        },
      },
    });

    const node = (x: number, y: number, size = new Vector(60, 40)) => {
      const rect = new Rectangle(new Vector(x, y), size);
      const collisionBox = new CollisionBox([rect]);
      const entity = Object.assign(Object.create(ConnectableEntity.prototype), {
        uuid: `sec-reflow-node-${nodes.length}`,
        collisionBox,
        move: (offset: Vector) => {
          rect.location = rect.location.add(offset);
        },
        moveTo: (location: Vector) => {
          rect.location = location.clone();
        },
        parentSection: null,
        sectionDepth: 0,
        isHiddenBySectionCollapse: false,
        isSelected: false,
        unknown: false,
      }) as ConnectableEntity;
      nodes.push(entity);
      stageManager.add(entity);
      return entity;
    };

    const section = (...children: ConnectableEntity[]) => {
      const group = new Section(project, { text: "Group", children });
      stageManager.add(group);
      return group;
    };

    const connectRight = (source: ConnectableEntity, target: ConnectableEntity) => {
      const edge = new LineEdge(project, {
        associationList: [source, target],
        sourceRectangleRate: mindMapPorts.right.source.clone(),
        targetRectangleRate: mindMapPorts.right.target.clone(),
      });
      stageManager.add(edge);
      return edge;
    };

    return { project, stageManager, node, section, connectRight };
  }

  function expectNoOverlap(items: ConnectableEntity[]) {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        expect(items[i].collisionBox.getRectangle().isCollideWith(items[j].collisionBox.getRectangle())).toBe(false);
      }
    }
  }

  it.each(["preserve", "align"] as const)(
    "reflows the outer tree when drag-connecting two nodes inside a Section (%s mode)",
    (mode) => {
      const { project, node, section, connectRight } = setupStageWithSections();
      const outerRoot = node(0, 0, new Vector(80, 40));
      const outerSib1 = node(200, -140, new Vector(60, 40));
      const innerA = node(200, 0, new Vector(80, 40));
      const innerB = node(200, 80, new Vector(100, 40));
      const group = section(innerA, innerB);
      const outerChild = node(500, 0, new Vector(60, 40));
      const outerSib2 = node(200, 240, new Vector(60, 40));

      connectRight(outerRoot, outerSib1);
      connectRight(outerRoot, group);
      connectRight(group, outerChild);
      connectRight(outerRoot, outerSib2);

      Settings.persistentDragToConnectMindMap = mode === "preserve";
      Settings.persistentDragToConnectMindMapAligned = mode === "align";
      try {
        reflowMindMapTreesForEntities(project, [outerRoot]);
        const groupBefore = group.rectangle.clone();
        const outerChildBefore = outerChild.collisionBox.getRectangle();

        const start = innerB.collisionBox.getRectangle().center;
        const release = innerA.collisionBox.getRectangle().rightCenter.add(new Vector(10, 0));
        const drag = new MindMapDrag(project, innerB, start, mode);
        drag.update(release);
        expect(drag.preview?.contact).toEqual({ node: innerA, side: "right" });
        drag.drop(release);

        expect(innerB.parentSection).toBe(group);
        expect(group.rectangle.width).toBeGreaterThan(groupBefore.width);
        const outerChildAfter = outerChild.collisionBox.getRectangle();
        const sib1After = outerSib1.collisionBox.getRectangle();
        const sib2After = outerSib2.collisionBox.getRectangle();
        expect(outerChildAfter.left).toBeGreaterThan(outerChildBefore.left);
        expect(outerChildAfter.left - group.rectangle.right).toBeGreaterThanOrEqual(150);
        expect(sib1After.bottom).toBeLessThanOrEqual(group.rectangle.top - 20);
        expect(sib2After.top).toBeGreaterThanOrEqual(group.rectangle.bottom + 20);
        expectNoOverlap([outerRoot, outerSib1, group, outerChild, outerSib2]);
      } finally {
        Settings.persistentDragToConnectMindMap = false;
        Settings.persistentDragToConnectMindMapAligned = false;
      }
    },
  );

  it("reflows both source and target Section outer trees when drag-connecting across Sections", () => {
    const { project, node, section, connectRight } = setupStageWithSections();
    const rootA = node(0, 0, new Vector(80, 40));
    const stayA = node(200, 0, new Vector(60, 40));
    const movingNode = node(400, 0, new Vector(180, 40));
    const groupA = section(stayA, movingNode);
    const outChildA = node(760, 0, new Vector(60, 40));
    connectRight(rootA, groupA);
    connectRight(groupA, outChildA);

    const rootB = node(0, 500, new Vector(80, 40));
    const targetB = node(200, 500, new Vector(80, 40));
    const groupB = section(targetB);
    const outChildB = node(500, 500, new Vector(60, 40));
    connectRight(rootB, groupB);
    connectRight(groupB, outChildB);

    Settings.persistentDragToConnectMindMap = true;
    try {
      reflowMindMapTreesForEntities(project, [rootA, rootB]);
      const groupABefore = groupA.rectangle.clone();
      const groupBBefore = groupB.rectangle.clone();
      const outChildABefore = outChildA.collisionBox.getRectangle();
      const outChildBBefore = outChildB.collisionBox.getRectangle();

      const start = movingNode.collisionBox.getRectangle().center;
      const release = targetB.collisionBox.getRectangle().rightCenter.add(new Vector(10, 0));
      const drag = new MindMapDrag(project, movingNode, start, "preserve");
      drag.update(release);
      expect(drag.preview?.contact).toEqual({ node: targetB, side: "right" });
      drag.drop(release);

      expect(movingNode.parentSection).toBe(groupB);
      expect(groupA.rectangle.width).toBeLessThan(groupABefore.width);
      expect(groupB.rectangle.width).toBeGreaterThan(groupBBefore.width);
      expect(outChildA.collisionBox.getRectangle().left).toBeLessThan(outChildABefore.left);
      expect(outChildB.collisionBox.getRectangle().left).toBeGreaterThan(outChildBBefore.left);
      expect(outChildB.collisionBox.getRectangle().left - groupB.rectangle.right).toBeGreaterThanOrEqual(150);
      expectNoOverlap([rootA, groupA, outChildA]);
      expectNoOverlap([rootB, groupB, outChildB]);
    } finally {
      Settings.persistentDragToConnectMindMap = false;
    }
  });

  it("reflows the outer tree after right-click drag-connecting two nodes inside a Section", () => {
    const { project, node, section, connectRight } = setupStageWithSections();
    const outerRoot = node(0, 0, new Vector(80, 40));
    const outerSib1 = node(200, -140, new Vector(60, 40));
    const innerA = node(200, 0, new Vector(80, 40));
    const innerB = node(280, 30, new Vector(100, 40));
    const group = section(innerA, innerB);
    const outerChild = node(600, 0, new Vector(60, 40));
    const outerSib2 = node(200, 240, new Vector(60, 40));

    connectRight(outerRoot, outerSib1);
    connectRight(outerRoot, group);
    connectRight(group, outerChild);
    connectRight(outerRoot, outerSib2);

    Settings.persistentDragToConnectMindMap = true;
    vi.stubGlobal("window", new EventTarget());
    const conn = new ControllerNodeConnectionClass(project);
    try {
      reflowMindMapTreesForEntities(project, [outerRoot]);
      const groupBefore = group.rectangle.clone();
      const outerChildBefore = outerChild.collisionBox.getRectangle();

      const fromPt = innerA.collisionBox.getRectangle().center;
      const toPt = innerB.collisionBox.getRectangle().center;
      conn.mousedown({ button: 2, clientX: fromPt.x, clientY: fromPt.y } as MouseEvent);
      conn.mouseup({ button: 2, clientX: toPt.x, clientY: toPt.y } as MouseEvent);

      expect(innerA.parentSection).toBe(group);
      expect(innerB.parentSection).toBe(group);
      expect(group.rectangle.width).toBeGreaterThan(groupBefore.width);
      const outerChildAfter = outerChild.collisionBox.getRectangle();
      expect(outerChildAfter.left).toBeGreaterThan(outerChildBefore.left);
      expect(outerChildAfter.left - group.rectangle.right).toBeGreaterThanOrEqual(150);
      expect(outerSib1.collisionBox.getRectangle().bottom).toBeLessThanOrEqual(group.rectangle.top - 20);
      expect(outerSib2.collisionBox.getRectangle().top).toBeGreaterThanOrEqual(group.rectangle.bottom + 20);
      expectNoOverlap([outerRoot, outerSib1, group, outerChild, outerSib2]);
    } finally {
      conn.dispose();
      vi.unstubAllGlobals();
      Settings.persistentDragToConnectMindMap = false;
    }
  });
});
