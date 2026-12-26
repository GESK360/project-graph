import type { Project } from "@/core/Project";
import { AutoLayoutFastTree } from "@/core/service/controlService/autoLayoutEngine/autoLayoutFastTreeMode";
import { Settings } from "@/core/service/Settings";
import { GraphMethods } from "@/core/stage/stageManager/basicMethods/GraphMethods";
import { SectionMethods } from "@/core/stage/stageManager/basicMethods/SectionMethods";
import { EntityMoveManager } from "@/core/stage/stageManager/concreteMethods/StageEntityMoveManager";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import type { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { Color, Vector } from "@graphif/data-structures";
import { describe, expect, it, vi } from "vitest";
import { mindMapPorts } from "./MindMapDrag";
import { ControllerUtils } from "./utilsControl";

vi.mock("@/core/Project", () => ({ Project: class {}, service: () => () => {} }));
vi.mock("@/core/TabWorkspace", () => ({ TabWorkspace: { close: vi.fn() } }));
vi.mock("./utilsControlTools", () => ({
  autoChangeTextNodeToReferenceBlock: vi.fn(),
  autoChangeTextNodeToLatexNode: vi.fn(),
  AutoCompleteManager: class {
    handle = vi.fn();
  },
  LatexPreviewManager: class {
    static getInlineLatexAtCursor = () => null;
    nextRequestId = () => 1;
    currentRequestId = () => 1;
    isDismissed = () => false;
    update = vi.fn();
    remove = vi.fn();
    dismiss = vi.fn();
  },
}));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    defaultEdgeArrowType: "default",
    mouseLeftMode: "selectAndMove",
    persistentDragToConnectMindMap: false,
    persistentDragToConnectMindMapAligned: false,
    textNodeAutoFormatTreeWhenInput: true,
    textNodeExitEditModeOnWheel: true,
    isEnableEntityCollision: false,
    sectionInitBorderStyle: "solid",
  },
}));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/RectangleLittleNoteEffect", () => ({
  RectangleLittleNoteEffect: { fromUtilsLittleNote: vi.fn() },
}));
vi.mock("@/utils/platform", () => ({ isMac: false, isWeb: false, isDesktop: true, isMobile: false }));
vi.mock("@/core/render/canvas2d/renderer", () => ({
  Renderer: { FONT_SIZE: 32, NODE_PADDING: 14, NODE_ROUNDED_RADIUS: 8 },
}));
vi.mock("@/utils/font", () => {
  const measureLine = (line: string, fontSize: number) => new Vector(line.length * fontSize * 0.6, fontSize);
  const splitLines = (text: string, fontSize: number, limitWidth: number) => {
    const paragraphs = text.split("\n");
    const lines: string[] = [];
    for (const paragraph of paragraphs) {
      if (paragraph.length === 0) {
        lines.push("");
        continue;
      }
      if (!Number.isFinite(limitWidth) || limitWidth <= 0) {
        lines.push(paragraph);
        continue;
      }
      const chars = Array.from(paragraph);
      const maxChars = Math.max(1, Math.floor(limitWidth / (fontSize * 0.6)));
      for (let i = 0; i < chars.length; i += maxChars) {
        lines.push(chars.slice(i, i + maxChars).join(""));
      }
    }
    return lines;
  };
  return {
    getTextSize: (text: string, fontSize: number) => measureLine(text, fontSize),
    getMultiLineTextSize: (text: string, fontSize: number, lineHeight: number) => {
      const lines = text.split("\n");
      let width = 0;
      let height = 0;
      for (const line of lines) {
        const size = measureLine(line, fontSize);
        width = Math.max(width, size.x);
        height += size.y * lineHeight;
      }
      return new Vector(width, height);
    },
    textToTextArray: splitLines,
    resolveFontFamily: () => "sans-serif",
  };
});

function setupEditingTree() {
  const entities: Entity[] = [];
  const sections: Section[] = [];
  const edges: LineEdge[] = [];

  let emitInput!: (text: string) => void;
  let finishEdit!: () => void;
  let currentElement!: HTMLTextAreaElement;

  const project = {
    sectionMoveDepth: 0,
    camera: { currentScale: 1, stopImmediately: vi.fn(), isDefaultZoom: () => false },
    canvas: { viewToClientScale: () => Vector.same(1), viewToClient: (point: Vector) => point },
    controller: { isCameraLocked: false },
    renderer: { transformWorld2View: (point: Vector) => point },
    textNodeRenderer: { renderTextNode: vi.fn() },
    sectionRenderer: { render: vi.fn() },
    textRenderer: {
      measureMultiLineTextSize: (text: string, fontSize: number, limitWidth: number, lineHeight = 1.2) => {
        const paragraphs = text.split("\n");
        const lines: string[] = [];
        for (const paragraph of paragraphs) {
          if (paragraph.length === 0) {
            lines.push("");
            continue;
          }
          const maxChars = Math.max(1, Math.floor(limitWidth / (fontSize * 0.6)));
          const chars = Array.from(paragraph);
          for (let i = 0; i < chars.length; i += maxChars) {
            lines.push(chars.slice(i, i + maxChars).join(""));
          }
        }
        let maxWidth = 0;
        let totalHeight = 0;
        for (const line of lines) {
          maxWidth = Math.max(maxWidth, line.length * fontSize * 0.6);
          totalHeight += fontSize * lineHeight;
        }
        return new Vector(maxWidth, totalHeight);
      },
    },
    stageStyleManager: {
      currentStyle: {
        Background: Color.Black,
        StageObjectBorder: Color.White,
        effects: { successShadow: Color.Transparent },
      },
    },
    effects: { addEffect: vi.fn(), addMoveShadow: vi.fn() },
    historyManager: { recordStep: vi.fn() },
    docCommandBus: { markSemanticDirty: vi.fn(), markGeometryDirty: vi.fn(), markStyleDirty: vi.fn() },
    syncAssociationManager: { syncFrom: vi.fn() },
    emit: vi.fn(),
    stageManager: {
      getStageObjects: () => [...entities, ...edges],
      getEntities: () => entities,
      getSections: () => sections,
      getTextNodes: () => entities.filter((e): e is TextNode => e instanceof TextNode),
      getConnectableEntity: () => entities.filter((e): e is ConnectableEntity => e instanceof ConnectableEntity),
      getConnectableEntityByUUID: (uuid: string) =>
        entities.find((e): e is ConnectableEntity => e instanceof ConnectableEntity && e.uuid === uuid),
      getTextNodeByUUID: (uuid: string) =>
        entities.find((e): e is TextNode => e instanceof TextNode && e.uuid === uuid) ?? null,
      getSectionByUUID: (uuid: string) => sections.find((s) => s.uuid === uuid) ?? null,
      get: (uuid: string) => entities.find((e) => e.uuid === uuid),
      getEdges: () => edges,
      getLineEdges: () => edges,
      getIncidentAssociations: (id: string) =>
        edges.filter((edge) => edge.source.uuid === id || edge.target.uuid === id),
      getAssociations: () => edges,
      getMultiTargetNonLineEdges: () => [],
      isHiddenByBranchCollapse: () => false,
      clearSelectAll: () => {
        for (const entity of entities) entity.isSelected = false;
      },
      updateSpatialIndex: vi.fn(),
      updateReferences: () => {
        for (const sec of sections) sec.adjustLocationAndSize();
      },
    },
    inputElement: {
      textarea: (
        defaultValue: string,
        onChange: (value: string, element: HTMLTextAreaElement) => void,
        style: Partial<CSSStyleDeclaration> = {},
      ) =>
        new Promise<string>((resolve) => {
          currentElement = {
            value: defaultValue,
            selectionStart: defaultValue.length,
            style: { ...style } as CSSStyleDeclaration,
          } as HTMLTextAreaElement;
          emitInput = (text: string) => {
            currentElement.value = text;
            currentElement.selectionStart = text.length;
            onChange(text, currentElement);
          };
          finishEdit = () => resolve(currentElement.value);
        }),
    },
  } as unknown as Project;

  project.graphMethods = new GraphMethods(project);
  project.sectionMethods = new SectionMethods(project);
  project.entityMoveManager = new EntityMoveManager(project);
  project.autoLayoutFastTree = new AutoLayoutFastTree(project);

  const createTextNode = (text: string, x: number, y: number, sizeAdjust: "auto" | "manual" = "auto") => {
    const node = new TextNode(project, { text, sizeAdjust });
    node.moveTo(new Vector(x, y));
    entities.push(node);
    return node;
  };

  const createSection = (...children: Entity[]) => {
    const sec = new Section(project, { text: "Group", children });
    for (const child of children) child.parentSection = sec;
    sections.push(sec);
    entities.push(sec);
    sec.adjustLocationAndSize();
    return sec;
  };

  const connect = (source: ConnectableEntity, target: ConnectableEntity, side: "right" | "left" = "right") => {
    const edge = new LineEdge(project, {
      associationList: [source, target],
      sourceRectangleRate: mindMapPorts[side].source.clone(),
      targetRectangleRate: mindMapPorts[side].target.clone(),
    });
    edges.push(edge);
    return edge;
  };

  return {
    project,
    createTextNode,
    createSection,
    connect,
    utils: new ControllerUtils(project),
    get element() {
      return currentElement;
    },
    emitInput: (text: string) => emitInput(text),
    finishEdit: () => finishEdit(),
  };
}

function expectNoCollisions(nodes: Entity[]) {
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      expect(nodes[i].collisionBox.getRectangle().isCollideWith(nodes[j].collisionBox.getRectangle())).toBe(false);
    }
  }
}

describe("ControllerUtils real-time tree editing", () => {
  it("resizes edited node and reflows siblings and children in real time without overlapping or scrambling order", async () => {
    const setup = setupEditingTree();
    const { project, createTextNode, connect, utils, emitInput, finishEdit } = setup;
    const root = createTextNode("浮动主题", 0, 0);
    const sib1 = createTextNode("浮动主题", 250, -160);
    const sib2 = createTextNode("浮动主题", 250, -80);
    const edited = createTextNode("1", 250, 0);
    const child = createTextNode("浮动主题", 500, 0);
    const sib4 = createTextNode("浮动主题", 250, 80);

    connect(root, sib1, "right");
    connect(root, sib2, "right");
    connect(root, edited, "right");
    connect(edited, child, "right");
    connect(root, sib4, "right");
    project.autoLayoutFastTree.autoLayoutFastTreeMode(root);

    const rootBefore = root.rectangle.clone();
    const sib1Before = sib1.rectangle.clone();
    const sib2Before = sib2.rectangle.clone();
    const childBefore = child.rectangle.clone();
    const sib4Before = sib4.rectangle.clone();

    const editPromise = utils.editTextNode(edited);

    // Grow edited node into 4 long lines while STILL editing (before finishEdit)
    emitInput("1111111111111111111\n222222222222222222\n3333333333333\n444444444444444444444444444444");

    expect(root.rectangle).toEqual(rootBefore);
    expect(edited.rectangle.width).toBeGreaterThan(200);
    expect(edited.rectangle.height).toBeGreaterThan(150);
    expect(sib1.rectangle.top).toBeLessThan(sib1Before.top);
    expect(sib2.rectangle.top).toBeLessThan(sib2Before.top);
    expect(sib4.rectangle.top).toBeGreaterThan(sib4Before.top);
    expect(child.rectangle.left).toBeGreaterThan(childBefore.left);
    expect(child.rectangle.left - edited.rectangle.right).toBeCloseTo(150, 6);
    expect(sib1.rectangle.bottom).toBeLessThan(sib2.rectangle.top);
    expect(sib2.rectangle.bottom).toBeLessThan(edited.rectangle.top);
    expect(edited.rectangle.bottom).toBeLessThan(sib4.rectangle.top);
    expectNoCollisions([root, sib1, sib2, edited, child, sib4]);

    // Verify textarea overlay tracks the reflowed node box in real time
    const viewAfterGrow = edited.collisionBox.getRectangle();
    expect(setup.element.style.left).toBe(`${viewAfterGrow.left.toFixed(2)}px`);
    expect(setup.element.style.top).toBe(`${viewAfterGrow.top.toFixed(2)}px`);
    expect(setup.element.style.height).toBe(`${viewAfterGrow.height.toFixed(2)}px`);

    // Shrink back while still editing and ensure layout contracts cleanly
    emitInput("1");
    expect(child.rectangle.left).toBeCloseTo(childBefore.left, 6);
    expect(sib1.rectangle.top).toBeCloseTo(sib1Before.top, 6);
    expect(sib2.rectangle.top).toBeCloseTo(sib2Before.top, 6);
    expect(sib4.rectangle.top).toBeCloseTo(sib4Before.top, 6);

    finishEdit();
    await editPromise;
  });

  it("syncs textarea position and style with the reflowed node rectangle", async () => {
    const setup = setupEditingTree();
    const root = setup.createTextNode("Root", 0, 0);
    const sib1 = setup.createTextNode("Top", 250, -80);
    const edited = setup.createTextNode("A", 250, 0);
    const child = setup.createTextNode("Child", 450, 0);
    setup.connect(root, sib1, "right");
    setup.connect(root, edited, "right");
    setup.connect(edited, child, "right");
    setup.project.autoLayoutFastTree.autoLayoutFastTreeMode(root);

    const editPromise = setup.utils.editTextNode(edited);
    setup.emitInput("Line 1\nLine 2\nLine 3\nLine 4");

    const rect = edited.collisionBox.getRectangle();
    expect(setup.element.style.left).toBe(`${rect.left.toFixed(2)}px`);
    expect(setup.element.style.top).toBe(`${rect.top.toFixed(2)}px`);
    expect(setup.element.style.minWidth).toBe(`${rect.width.toFixed(2)}px`);
    expect(setup.element.style.minHeight).toBe(`${rect.height.toFixed(2)}px`);
    expect(setup.element.style.height).toBe(`${rect.height.toFixed(2)}px`);
    expect(setup.element.style.lineHeight).toBe("1.5");
    expect(setup.element.style.whiteSpace).toBe("pre");

    setup.finishEdit();
    await editPromise;
  });

  it("reflows left-side children leftward and syncs textarea left coordinate", async () => {
    const setup = setupEditingTree();
    const root = setup.createTextNode("Root", 500, 0);
    const edited = setup.createTextNode("L", 250, 0);
    const leaf = setup.createTextNode("Leaf", 0, 0);
    setup.connect(root, edited, "left");
    setup.connect(edited, leaf, "left");
    setup.project.autoLayoutFastTree.autoLayoutFastTreeMode(root);

    const editedRightBefore = edited.rectangle.right;
    const leafLeftBefore = leaf.rectangle.left;
    const editPromise = setup.utils.editTextNode(edited);

    setup.emitInput("Much longer left node text");

    expect(edited.rectangle.right).toBeCloseTo(editedRightBefore, 6);
    expect(leaf.rectangle.left).toBeLessThan(leafLeftBefore);
    expect(edited.rectangle.left - leaf.rectangle.right).toBeCloseTo(150, 6);
    expect(setup.element.style.left).toBe(`${edited.rectangle.left.toFixed(2)}px`);
    expectNoCollisions([root, edited, leaf]);

    setup.finishEdit();
    await editPromise;
  });

  it("reflows containing Section bounds and outer tree siblings in real time", async () => {
    const setup = setupEditingTree();
    const outerRoot = setup.createTextNode("Root", 0, 0);
    const outerTop = setup.createTextNode("Top", 250, -120);
    const innerNode = setup.createTextNode("In", 250, 0);
    const group = setup.createSection(innerNode);
    const outerChild = setup.createTextNode("Out", 550, 0);
    const outerBottom = setup.createTextNode("Bottom", 250, 200);

    setup.connect(outerRoot, outerTop, "right");
    setup.connect(outerRoot, group, "right");
    setup.connect(group, outerChild, "right");
    setup.connect(outerRoot, outerBottom, "right");
    setup.project.autoLayoutFastTree.autoLayoutFastTreeMode(outerRoot);

    const outerChildBefore = outerChild.rectangle.clone();
    const outerBottomBefore = outerBottom.rectangle.clone();
    const editPromise = setup.utils.editTextNode(innerNode);

    setup.emitInput("Wide inner content line\nSecond inner line\nThird inner line");

    expect(outerChild.rectangle.left).toBeGreaterThan(outerChildBefore.left);
    expect(outerChild.rectangle.left - group.rectangle.right).toBe(150);
    expect(outerBottom.rectangle.top).toBeGreaterThan(outerBottomBefore.top);
    expectNoCollisions([outerRoot, outerTop, group, outerChild, outerBottom]);

    setup.finishEdit();
    await editPromise;
  });

  it("grows manual-width node height and reflows siblings immediately on trailing newline", async () => {
    const setup = setupEditingTree();
    const root = setup.createTextNode("Root", 0, 0);
    const edited = setup.createTextNode("line1", 250, 0, "manual");
    const sib2 = setup.createTextNode("Next", 250, 100);
    setup.connect(root, edited, "right");
    setup.connect(root, sib2, "right");
    setup.project.autoLayoutFastTree.autoLayoutFastTreeMode(root);

    const heightBefore = edited.rectangle.height;
    const sib2TopBefore = sib2.rectangle.top;
    const editPromise = setup.utils.editTextNode(edited);

    setup.emitInput("line1\n");

    expect(edited.rectangle.height).toBeGreaterThan(heightBefore);
    expect(sib2.rectangle.top).toBeGreaterThan(sib2TopBefore);
    expectNoCollisions([root, edited, sib2]);

    setup.finishEdit();
    await editPromise;
  });

  it("respects textNodeAutoFormatTreeWhenInput=false unless persistent MindMapDrag is enabled", async () => {
    const setup = setupEditingTree();
    const root = setup.createTextNode("Root", 0, 0);
    const edited = setup.createTextNode("1", 250, 0);
    const sib2 = setup.createTextNode("Sib", 250, 80);
    setup.connect(root, edited, "right");
    setup.connect(root, sib2, "right");
    setup.project.autoLayoutFastTree.autoLayoutFastTreeMode(root);

    const sib2Before = sib2.rectangle.clone();
    Settings.textNodeAutoFormatTreeWhenInput = false;
    try {
      const edit1 = setup.utils.editTextNode(edited);
      setup.emitInput("Line1\nLine2\nLine3");
      expect(sib2.rectangle).toEqual(sib2Before);
      setup.finishEdit();
      await edit1;

      Settings.persistentDragToConnectMindMap = true;
      const edit2 = setup.utils.editTextNode(edited);
      setup.emitInput("Line1\nLine2\nLine3\nLine4");
      expect(sib2.rectangle.top).toBeGreaterThan(sib2Before.top);
      expectNoCollisions([root, edited, sib2]);
      setup.finishEdit();
      await edit2;
    } finally {
      Settings.textNodeAutoFormatTreeWhenInput = true;
      Settings.persistentDragToConnectMindMap = false;
    }
  });
});
