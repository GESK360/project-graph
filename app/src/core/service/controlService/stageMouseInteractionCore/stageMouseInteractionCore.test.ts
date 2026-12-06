import { describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";
vi.mock("@/core/Project", () => ({ Project: class {}, service: () => (value: unknown) => value }));
vi.mock("@/core/stage/stageObject/association/MutiTargetUndirectedEdge", () => ({
  MultiTargetUndirectedEdge: class {},
}));
import { MouseInteraction } from "./stageMouseInteractionCore";

describe("hover coalescing", () => {
  it("tests only the latest location and shares results across renderers and edit actions", () => {
    const contains = vi.fn((location: Vector) => location.x === 99);
    const edge = { collisionBox: { isContainsPoint: contains } };
    const project = {
      stageManager: {
        isHiddenByBranchCollapse: () => false,
        getEdges: () => [edge],
        getAssociations: () => [],
        getSections: () => [],
        getConnectPoints: () => [],
      },
      sectionMethods: { isAssociationCoveredByBigTitleSection: () => false },
    };
    const interaction = new MouseInteraction(project as never);
    for (let i = 0; i < 100; i++) interaction.updateByMouseMove(new Vector(i, 0));
    expect(contains).not.toHaveBeenCalled();
    expect(interaction.firstHoverEdge).toBe(edge);
    expect(interaction.hoverEdges).toEqual([edge]);
    expect(interaction.hoverSections).toEqual([]);
    expect(contains).toHaveBeenCalledTimes(1);
    interaction.updateByMouseMove(new Vector(0, 0));
    expect(interaction.firstHoverEdge).toBeUndefined();
    expect(contains).toHaveBeenCalledTimes(2);
  });

  it("suppresses edge hover while mind-map dragging", () => {
    const edge = { collisionBox: { isContainsPoint: () => true } };
    const entityClickSelectAndMove = { isMindMapDragging: true };
    const project = {
      controller: { entityClickSelectAndMove },
      stageManager: {
        isHiddenByBranchCollapse: () => false,
        getEdges: () => [edge],
        getAssociations: () => [],
        getSections: () => [],
        getConnectPoints: () => [],
      },
      sectionMethods: { isAssociationCoveredByBigTitleSection: () => false },
    };
    const interaction = new MouseInteraction(project as never);
    interaction.updateByMouseMove(new Vector(10, 10));
    expect(interaction.hoverEdges).toEqual([]);
    expect(interaction.firstHoverEdge).toBeUndefined();

    entityClickSelectAndMove.isMindMapDragging = false;
    interaction.updateByMouseMove(new Vector(10, 10));
    expect(interaction.hoverEdges).toEqual([edge]);
    expect(interaction.firstHoverEdge).toBe(edge);
  });

  it("suppresses edge hover while nodeConnection is using", () => {
    const edge = { collisionBox: { isContainsPoint: () => true } };
    const nodeConnection = { isUsing: true };
    const project = {
      controller: { nodeConnection },
      stageManager: {
        isHiddenByBranchCollapse: () => false,
        getEdges: () => [edge],
        getAssociations: () => [],
        getSections: () => [],
        getConnectPoints: () => [],
      },
      sectionMethods: { isAssociationCoveredByBigTitleSection: () => false },
    };
    const interaction = new MouseInteraction(project as never);
    interaction.updateByMouseMove(new Vector(10, 10));
    expect(interaction.hoverEdges).toEqual([]);
    expect(interaction.firstHoverEdge).toBeUndefined();

    nodeConnection.isUsing = false;
    interaction.updateByMouseMove(new Vector(10, 10));
    expect(interaction.hoverEdges).toEqual([edge]);
    expect(interaction.firstHoverEdge).toBe(edge);
  });

  it("ignores branch-collapsed sections and section/branch-collapsed connect points", () => {
    const visibleSection = { isHiddenBySectionCollapse: false, collisionBox: { isContainsPoint: () => true } };
    const branchCollapsedSection = { isHiddenBySectionCollapse: false, collisionBox: { isContainsPoint: () => true } };
    const visiblePoint = { isHiddenBySectionCollapse: false, collisionBox: { isContainsPoint: () => true } };
    const sectionCollapsedPoint = { isHiddenBySectionCollapse: true, collisionBox: { isContainsPoint: () => true } };
    const branchCollapsedPoint = { isHiddenBySectionCollapse: false, collisionBox: { isContainsPoint: () => true } };
    const hiddenByBranch = new Set<unknown>([branchCollapsedSection, branchCollapsedPoint]);
    const project = {
      stageManager: {
        isHiddenByBranchCollapse: (obj: unknown) => hiddenByBranch.has(obj),
        getEdges: () => [],
        getAssociations: () => [],
        getSections: () => [visibleSection, branchCollapsedSection],
        getConnectPoints: () => [visiblePoint, sectionCollapsedPoint, branchCollapsedPoint],
      },
      sectionMethods: {
        isAssociationCoveredByBigTitleSection: () => false,
        isEntityCoveredByBigTitleSection: () => false,
      },
    };
    const interaction = new MouseInteraction(project as never);
    interaction.updateByMouseMove(new Vector(10, 10));
    expect(interaction.hoverSections).toEqual([visibleSection]);
    expect(interaction.hoverConnectPoints).toEqual([visiblePoint]);
  });
});
