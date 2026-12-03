import { describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";

vi.mock("@/core/Project", () => ({
  Project: class {},
  service: () => (value: unknown) => value,
}));
vi.mock("@/core/service/Settings", () => ({
  Settings: {
    rectangleSelectWhenRight: "contain",
    rectangleSelectWhenLeft: "intersect",
  },
}));
vi.mock("@/utils/font", () => ({
  getMultiLineTextSize: () => new Vector(20, 20),
  getTextSize: () => new Vector(20, 20),
}));
vi.mock("@/utils/platform", () => ({ isMac: false }));

import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { Association } from "@/core/stage/stageObject/abstract/Association";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { RectangleSelect } from "./rectangleSelectEngine";

function createTextNode(uuid: string, rect: Rectangle): TextNode {
  return Object.assign(Object.create(TextNode.prototype), {
    uuid,
    isSelected: false,
    isHiddenBySectionCollapse: false,
    collisionBox: new CollisionBox([rect]),
  }) as TextNode;
}

function createSection(uuid: string, rect: Rectangle, children: Entity[]): Section {
  return Object.assign(Object.create(Section.prototype), {
    uuid,
    children,
    _isSelected: false,
    isCollapsed: false,
    isHiddenBySectionCollapse: false,
    _collisionBoxNormal: new CollisionBox([rect]),
    _collisionBoxWhenCollapsed: new CollisionBox([rect]),
  }) as Section;
}

describe("RectangleSelect with big-title sections", () => {
  it("never selects covered inner nodes or edges and selects only the outermost big-title section", () => {
    const innerNode1 = createTextNode("n1", new Rectangle(new Vector(20, 20), new Vector(40, 30)));
    const innerNode2 = createTextNode("n2", new Rectangle(new Vector(100, 20), new Vector(40, 30)));
    const innerSection = createSection("inner", new Rectangle(new Vector(10, 10), new Vector(150, 80)), [
      innerNode1,
      innerNode2,
    ]);
    const outerSection = createSection("outer", new Rectangle(new Vector(0, 0), new Vector(400, 300)), [innerSection]);
    const innerEdge = new LineEdge({} as never, {
      associationList: [innerNode1, innerNode2],
      uuid: "e1",
    });
    const covered = new Set<Entity>([innerSection, innerNode1, innerNode2]);
    const stageObjects = [outerSection, innerSection, innerNode1, innerNode2, innerEdge];

    const project = {
      stageManager: {
        getAssociations: () => [innerEdge],
        getEntities: () => [outerSection, innerSection, innerNode1, innerNode2],
        getStageObjects: () => stageObjects,
        getLineEdges: () => [innerEdge],
        queryEntitiesInRect: () => [outerSection, innerSection, innerNode1, innerNode2],
        queryAssociationsInRect: () => [innerEdge],
        isHiddenByBranchCollapse: () => false,
      },
      sectionMethods: {
        getSectionsByInnerLocation: () => [],
        getInnermostSectionByLocation: () => null,
        isSectionBigTitleActive: (sec: Section) => sec === outerSection || sec === innerSection,
        isEntityCoveredByBigTitleSection: (entity: Entity) => covered.has(entity),
        isAssociationCoveredByBigTitleSection: (assoc: Association) => assoc === innerEdge,
      },
      controller: {
        pressingKeySet: new Set<string>(),
        lastSelectedEntityUUID: new Set<string>(),
        lastSelectedEdgeUUID: new Set<string>(),
        isMovingEdge: false,
      },
      controllerUtils: {
        selectedEntityNormalizing: vi.fn(),
      },
      stageStyleManager: {
        currentStyle: {
          SelectRectangleFill: { clone: () => ({}) },
          SelectRectangleBorder: { toNewAlpha: () => ({}) },
        },
      },
      effects: {
        addEffect: vi.fn(),
      },
    };

    const rectSelect = new RectangleSelect(project as never);
    // 左上向右下拖拽（contain 模式）仅框住内部区域，不足以完全包含 outerSection
    rectSelect.startSelecting(new Vector(-5, -5));
    rectSelect.moveSelecting(new Vector(200, 150));

    expect(innerNode1.isSelected).toBe(false);
    expect(innerNode2.isSelected).toBe(false);
    expect(innerSection.isSelected).toBe(false);
    expect(innerEdge.isSelected).toBe(false);
    expect(outerSection.isSelected).toBe(false);

    // 向左拖拽（intersect 模式）碰撞到 outerSection，应只选中 outerSection
    rectSelect.startSelecting(new Vector(500, 500));
    rectSelect.moveSelecting(new Vector(-10, -10));
    expect(outerSection.isSelected).toBe(true);
    expect(innerSection.isSelected).toBe(false);
    expect(innerNode1.isSelected).toBe(false);
    expect(innerEdge.isSelected).toBe(false);
  });
});
