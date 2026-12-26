import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import type { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import type { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import { Edge } from "@/core/stage/stageObject/association/Edge";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { dropTableBranch, HeaderTableNode, tableAt } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { Direction } from "@/types/directions";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";

export type MindMapSide = "left" | "right" | "top" | "bottom";
export type MindMapDragMode = "preserve" | "align";

type NodePlacement = { node: ConnectableEntity; rectangle: Rectangle };
type LandingPreview = { placements: NodePlacement[]; parentRectangle: Rectangle };

type MindMapDragPreview = {
  offset: Vector;
  contact?: MindMapContact;
  ghosts: NodePlacement[];
  landing?: LandingPreview;
};

type MindMapContact = { node: ConnectableEntity; side: MindMapSide };
type Attachment = MindMapContact & { roots: ConnectableEntity[]; children: ConnectableEntity[] };

const isHorizontal = (side: MindMapSide) => side === "left" || side === "right";
const sides = ["left", "right", "top", "bottom"] as const;
const allSides: ReadonlySet<MindMapSide> = new Set(sides);
const edgeOnSide = {
  left: (edge: Edge) => edge.isRightToLeft(),
  right: (edge: Edge) => edge.isLeftToRight(),
  top: (edge: Edge) => edge.isBottomToTop(),
  bottom: (edge: Edge) => edge.isTopToBottom(),
};

export const mindMapPorts = {
  left: { source: new Vector(0.01, 0.5), target: new Vector(0.99, 0.5), outward: new Vector(-1, 0) },
  right: { source: new Vector(0.99, 0.5), target: new Vector(0.01, 0.5), outward: new Vector(1, 0) },
  top: { source: new Vector(0.5, 0.01), target: new Vector(0.5, 0.99), outward: new Vector(0, -1) },
  bottom: { source: new Vector(0.5, 0.99), target: new Vector(0.5, 0.01), outward: new Vector(0, 1) },
};

const edgeDirections = {
  left: [Direction.Left, Direction.Right],
  right: [Direction.Right, Direction.Left],
  top: [Direction.Up, Direction.Down],
  bottom: [Direction.Down, Direction.Up],
} as const;

export function getMindMapPort(rect: Rectangle, rate: Vector): Vector {
  return Edge.getExactEdgePositionByRate(rect, rate) ?? rect.getInnerLocationByRateVector(rate);
}

export function isPersistentMindMapDragEnabled() {
  return (
    !Settings.viewerMode && (Settings.persistentDragToConnectMindMap || Settings.persistentDragToConnectMindMapAligned)
  );
}

export function getMindMapSide(delta: Vector): MindMapSide {
  if (Math.abs(delta.x) >= Math.abs(delta.y)) return delta.x < 0 ? "left" : "right";
  return delta.y < 0 ? "top" : "bottom";
}

function isMovableBranch(branch: ConnectableEntity[]) {
  return branch.every(
    (node) => node.nearestLockedAncestorSection === null && !(node instanceof Section && node.locked),
  );
}

function getMovedBranchEntities(branch: ConnectableEntity[]): Set<Entity> {
  const moved = new Set<Entity>(branch);
  for (const node of moved) {
    if (node instanceof Section) {
      for (const member of node.children) moved.add(member);
    }
  }
  return moved;
}

function moveWithoutSectionReflow(project: Project, move: () => void) {
  // Intermediate positions must not resize containing sections while the branches are being moved.
  project.sectionMoveDepth++;
  try {
    move();
  } finally {
    project.sectionMoveDepth--;
  }
}

function isDashedEdge(edge: Edge): boolean {
  return "lineType" in edge && (edge as { lineType?: string }).lineType === "dashed";
}

function getBranchSide(edge: Edge): MindMapSide {
  const anchoredSide = sides.find((side) => edgeOnSide[side](edge));
  if (anchoredSide) return anchoredSide;
  const { x, y } = edge.sourceRectangleRate;
  if (x !== 0.5 || y !== 0.5) {
    return getMindMapSide(new Vector(x - 0.5, y - 0.5));
  }
  return getMindMapSide(
    edge.target.collisionBox.getRectangle().center.subtract(edge.source.collisionBox.getRectangle().center),
  );
}

export function getMindMapAllowedSides(
  node: ConnectableEntity,
  incomingByTarget: Map<ConnectableEntity, Edge[]>,
  cache = new Map<ConnectableEntity, ReadonlySet<MindMapSide>>(),
): ReadonlySet<MindMapSide> {
  const cached = cache.get(node);
  if (cached) return cached;
  const path = new Set<ConnectableEntity>();
  let current = node;
  let result: ReadonlySet<MindMapSide> = allSides;
  while (!path.has(current)) {
    const incoming = incomingByTarget.get(current);
    if (!incoming?.length) break;
    path.add(current);
    if (incoming.length > 1) {
      result = getAncestorSides(current, incomingByTarget);
      break;
    }
    const edge = incoming[0];
    if (!incomingByTarget.get(edge.source)?.length) {
      result = new Set([getBranchSide(edge)]);
      break;
    }
    current = edge.source;
    const inherited = cache.get(current);
    if (inherited) {
      result = inherited;
      break;
    }
  }
  // 单父节点链共享方向。多父节点上游的各分支可能有不同方向，不能复用合并后的结果。
  for (const member of path) cache.set(member, result);
  return result;
}

function getAncestorSides(node: ConnectableEntity, incomingByTarget: Map<ConnectableEntity, Edge[]>) {
  const allowed = new Set<MindMapSide>();
  const visited = new Set<ConnectableEntity>([node]);
  const queue: ConnectableEntity[] = [node];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    const incoming = incomingByTarget.get(current);
    if (!incoming || incoming.length === 0) continue;
    for (const edge of incoming) {
      const parent = edge.source;
      const parentIncoming = incomingByTarget.get(parent);
      if (!parentIncoming || parentIncoming.length === 0) {
        allowed.add(getBranchSide(edge));
      } else if (!visited.has(parent)) {
        visited.add(parent);
        queue.push(parent);
      }
    }
  }
  return allowed.size > 0 ? allowed : allSides;
}

export function moveMindMapSibling(project: Project, node: ConnectableEntity, direction: -1 | 1) {
  const { graphMethods, stageManager, sectionMethods, entityMoveManager, historyManager } = project;
  const isTreeEdge = (edge: Edge): edge is LineEdge => edge instanceof LineEdge && edge.lineType !== "dashed";
  const parents = graphMethods.getIncomingEdges(node).filter(isTreeEdge);
  if (parents.length !== 1) return;
  const [incoming] = parents;
  const parent = incoming.source;
  const side = getBranchSide(incoming);
  const axis = isHorizontal(side) ? "y" : "x";
  const center = (member: ConnectableEntity) => member.collisionBox.getRectangle().center[axis];
  const siblings = [
    ...new Set(
      graphMethods
        .getOutgoingEdges(parent)
        .filter(isTreeEdge)
        .filter((edge) => getBranchSide(edge) === side)
        .map((edge) => edge.target),
    ),
  ]
    .filter(
      (member) =>
        !stageManager.isHiddenByBranchCollapse(member) && !sectionMethods.isEntityHiddenByBigTitleSection(member),
    )
    .sort((a, b) => center(a) - center(b));
  const index = siblings.indexOf(node);
  const neighbor = siblings[index + direction];
  if (index < 0 || !neighbor || center(neighbor) === center(node)) return;

  const [first, second] = direction < 0 ? [neighbor, node] : [node, neighbor];
  const firstBranch = graphMethods.getSuccessorSet(first, true, true);
  const secondBranch = graphMethods.getSuccessorSet(second, true, true);
  if (!isMovableBranch(firstBranch) || !isMovableBranch(secondBranch)) return;
  const firstMoved = getMovedBranchEntities(firstBranch);
  const secondMoved = getMovedBranchEntities(secondBranch);
  if (firstMoved.has(parent) || secondMoved.has(parent) || [...firstMoved].some((entity) => secondMoved.has(entity)))
    return;

  const bounds = (members: ConnectableEntity[]) =>
    Rectangle.getBoundingRectangle(members.map((member) => member.collisionBox.getRectangle()));
  const firstBounds = bounds(firstBranch);
  const secondBounds = bounds(secondBranch);
  const firstEnd = firstBounds.location[axis] + firstBounds.size[axis];
  const secondStart = secondBounds.location[axis];
  const gap = center(second) - center(first);
  // Swap the two occupied intervals when they are disjoint so branches of different sizes keep their spacing.
  const firstDelta = firstEnd <= secondStart ? secondStart + secondBounds.size[axis] - firstEnd : gap;
  const secondDelta = firstEnd <= secondStart ? firstBounds.location[axis] - secondStart : -gap;
  const offset = (delta: number) => (axis === "y" ? new Vector(0, delta) : new Vector(delta, 0));
  moveWithoutSectionReflow(project, () => {
    entityMoveManager.moveWithChildren(first, offset(firstDelta), true);
    entityMoveManager.moveWithChildren(second, offset(secondDelta), true);
  });
  if ([...firstMoved, ...secondMoved].some((entity) => entity instanceof Section || entity.parentSection)) {
    stageManager.updateReferences();
  }
  historyManager.recordStep();
}

export function alignMindMapSubtreeEdges(project: Project, root: ConnectableEntity, side: MindMapSide) {
  const { graphMethods, stageManager } = project;
  const branch = graphMethods.getSuccessorSet(root, true, true);
  if (!isMovableBranch(branch)) return;
  const branchNodes = new Set(branch);
  const treeEdges = stageManager
    .getLineEdges()
    .filter((edge) => edge.lineType !== "dashed" && branchNodes.has(edge.source) && branchNodes.has(edge.target));
  if (treeEdges.length > 0) {
    const [sourceDirection, targetDirection] = edgeDirections[side];
    stageManager.changeEdgesConnectLocation(treeEdges, sourceDirection, true);
    stageManager.changeEdgesConnectLocation(treeEdges, targetDirection);
  }
}

export function reflowMindMapTree(project: Project, node: ConnectableEntity, previousCenter?: Vector) {
  const [root] = project.graphMethods.getRoots(node, true);
  if (!root) return;
  const previousCenters = previousCenter ? new Map([[node.uuid, previousCenter]]) : undefined;
  if (!reflowBranch(project, root, node, previousCenters) && node instanceof Section) {
    reflowBranch(project, node, node, previousCenters, true);
  }
}

export function collectTreeCenters(
  project: Project,
  entities: Iterable<Entity | null | undefined>,
): Map<string, Vector> {
  const centers = new Map<string, Vector>();
  const seeds = new Set<ConnectableEntity>();

  const recordCenter = (entity: Entity) => {
    if (!centers.has(entity.uuid)) {
      centers.set(entity.uuid, entity.collisionBox.getRectangle().center);
    }
  };

  for (const entity of entities) {
    if (!entity) continue;
    const live = project.stageManager.getConnectableEntityByUUID?.(entity.uuid) ?? entity;
    recordCenter(live);
    if (live instanceof ConnectableEntity) {
      seeds.add(live);
    }
    for (let sec = live.parentSection; sec; sec = sec.parentSection) {
      const liveSec = project.stageManager.getConnectableEntityByUUID?.(sec.uuid) ?? sec;
      recordCenter(liveSec);
      if (liveSec instanceof ConnectableEntity) {
        seeds.add(liveSec);
      }
    }
  }

  const visitedTrees = new Set<ConnectableEntity>();
  for (const seed of seeds) {
    const [root] = project.graphMethods.getRoots(seed, true);
    const treeKey = root ?? seed;
    if (!visitedTrees.has(treeKey)) {
      visitedTrees.add(treeKey);
      for (const member of project.graphMethods.getSuccessorSet(treeKey, true, true)) {
        recordCenter(member);
      }
    }
    if (seed instanceof Section && !visitedTrees.has(seed)) {
      visitedTrees.add(seed);
      for (const member of project.graphMethods.getSuccessorSet(seed, true, true)) {
        recordCenter(member);
      }
    }
  }

  return centers;
}

function getSectionDepth(entity: Entity): number {
  let depth = 0;
  for (let current = entity.parentSection; current; current = current.parentSection) {
    depth++;
  }
  return depth;
}

export function reflowTreesForEntities(
  project: Project,
  entities: Iterable<Entity | null | undefined>,
  previousCenters?: ReadonlyMap<string, Vector>,
  options?: { anchorUnanchoredEdges?: boolean },
): boolean {
  const anchorUnanchoredEdges = options?.anchorUnanchoredEdges ?? true;
  const candidates = new Set<ConnectableEntity>();
  for (const entity of entities) {
    if (!entity) continue;
    const live = project.stageManager.getConnectableEntityByUUID?.(entity.uuid) ?? entity;
    if (live instanceof ConnectableEntity) {
      candidates.add(live);
    }
    for (let sec = live.parentSection; sec; sec = sec.parentSection) {
      const liveSec = project.stageManager.getConnectableEntityByUUID?.(sec.uuid) ?? sec;
      if (liveSec instanceof ConnectableEntity) {
        candidates.add(liveSec);
      }
    }
  }
  if (candidates.size === 0) return false;

  const orderedCandidates = [...candidates].sort((a, b) => getSectionDepth(b) - getSectionDepth(a));
  for (const candidate of orderedCandidates) {
    if (candidate instanceof Section) {
      candidate.adjustLocationAndSize();
    }
  }

  const reflowedRoots = new Set<ConnectableEntity>();
  for (const candidate of orderedCandidates) {
    if (candidate instanceof Section) {
      candidate.adjustLocationAndSize();
    }
    const [root] = project.graphMethods.getRoots(candidate, true);
    const treeKey = root ?? candidate;
    if (reflowedRoots.has(treeKey)) continue;
    if (reflowBranch(project, treeKey, candidate, previousCenters, false, anchorUnanchoredEdges)) {
      reflowedRoots.add(treeKey);
    } else if (candidate instanceof Section && !reflowedRoots.has(candidate)) {
      if (reflowBranch(project, candidate, candidate, previousCenters, true, anchorUnanchoredEdges)) {
        reflowedRoots.add(candidate);
      }
    }
  }
  return reflowedRoots.size > 0;
}

export function reflowMindMapTreesForEntities(
  project: Project,
  entities: Iterable<Entity | null | undefined>,
  previousCenters?: ReadonlyMap<string, Vector>,
) {
  if (!isPersistentMindMapDragEnabled()) return;
  reflowTreesForEntities(project, entities, previousCenters, { anchorUnanchoredEdges: true });
}

function reflowBranch(
  project: Project,
  root: ConnectableEntity,
  node: ConnectableEntity,
  previousCenters: ReadonlyMap<string, Vector> | undefined,
  allowExternalParents = false,
  anchorUnanchoredEdges = true,
): boolean {
  const { graphMethods, autoLayoutFastTree, stageManager } = project;
  const tree = graphMethods.getSuccessorSet(root, true, true);
  if (tree.length < 2 || !tree.includes(node) || !isMovableBranch(tree)) return false;
  const treeNodes = new Set(tree);
  const connected = new Set<ConnectableEntity>();
  const unanchored: LineEdge[] = [];
  // The tree traversal follows LineEdges, but the layout also reads other directed edges.
  for (const edge of stageManager.getEdges()) {
    const { source, target } = edge;
    const sourceInTree = treeNodes.has(source);
    const targetInTree = treeNodes.has(target);
    if (!sourceInTree && !targetInTree) continue;
    // A grouped Section can have several external parents. They can stay fixed while its outgoing subtree reflows.
    if (allowExternalParents && target === root && !sourceInTree) continue;
    if (!(edge instanceof LineEdge)) return false;
    if (edge.lineType === "dashed") continue;
    if (!sourceInTree || !targetInTree || target === root || connected.has(target)) return false;
    connected.add(target);
    if (edge.isUnknownDirection()) unanchored.push(edge);
  }

  if (anchorUnanchoredEdges) {
    const centerOf = (member: ConnectableEntity) =>
      previousCenters?.get(member.uuid) ?? member.collisionBox.getRectangle().center;
    // Resolve center-to-center edges once so densely spaced siblings keep their sides on later edits.
    for (const edge of unanchored) {
      const { source, target } = mindMapPorts[getMindMapSide(centerOf(edge.target).subtract(centerOf(edge.source)))];
      edge.sourceRectangleRate = source.clone();
      edge.targetRectangleRate = target.clone();
    }
  }
  moveWithoutSectionReflow(project, () =>
    autoLayoutFastTree.autoLayoutFastTreeMode(root, undefined, undefined, previousCenters),
  );
  if (
    (anchorUnanchoredEdges && unanchored.length > 0) ||
    tree.some((member) => member instanceof Section || member.parentSection)
  ) {
    stageManager.updateReferences();
  }
  return true;
}

function getMindMapContact(
  pointer: Vector,
  target: Rectangle,
  tolerance: number,
  allowedSides: ReadonlySet<MindMapSide> = allSides,
) {
  const targetCenter = target.center;
  const maxDistance = tolerance * 2;
  let closest: { side: MindMapSide; distance: number; crossDistance: number } | undefined;
  for (const side of allowedSides) {
    const { source, outward } = mindMapPorts[side];
    const normal = isHorizontal(side) ? "x" : "y";
    const cross = normal === "x" ? "y" : "x";
    if ((pointer[normal] - targetCenter[normal]) * outward[normal] <= 0) continue;
    const crossDistance = Math.abs(pointer[cross] - targetCenter[cross]);
    const overhang = Math.max(0, crossDistance - target.size[cross] / 2);
    if (overhang > tolerance / 3) continue;
    const gap = pointer[normal] - getMindMapPort(target, source)[normal];
    if (gap * outward[normal] < 0) continue;
    const distance = Math.hypot(gap, overhang);
    if (
      distance <= maxDistance &&
      (!closest ||
        distance < closest.distance ||
        (distance === closest.distance && crossDistance < closest.crossDistance))
    ) {
      closest = { side, distance, crossDistance };
    }
  }
  return closest;
}

function isEntityInSection(entity: Entity, section: Section): boolean {
  for (let current = entity.parentSection; current; current = current.parentSection) {
    if (current === section) return true;
  }
  return false;
}

function getBodyContact(pointer: Vector, target: Rectangle, offset: Vector) {
  if (!target.isPointIn(pointer)) return;
  const delta = pointer.subtract(target.center);
  const heading = delta.isZero() ? offset.multiply(-1) : delta;
  const x = heading.x / Math.max(1, target.width);
  const y = heading.y / Math.max(1, target.height);
  const side = getMindMapSide(new Vector(x, y));
  return { side, distance: 0, crossDistance: pointer.distance(target.center) };
}

function getInsertionDistance(
  pointer: Vector,
  parent: Rectangle,
  children: Rectangle[],
  side: MindMapSide,
  tolerance: number,
) {
  if (children.length === 0) return;
  const { source, target, outward } = mindMapPorts[side];
  const normal = isHorizontal(side) ? "x" : "y";
  const cross = normal === "x" ? "y" : "x";
  const sign = outward[normal];
  const pointerNormal = pointer[normal];
  const start = getMindMapPort(parent, source)[normal];
  const center = pointer[cross];
  const padding = 2 * tolerance;
  let low = parent.center[cross];
  let high = low;
  let nearestChild = Infinity;
  let beforeChild: Rectangle | undefined;
  let afterChild: Rectangle | undefined;
  let beforeDist = Infinity;
  let afterDist = Infinity;
  const overlapping: Rectangle[] = [];
  for (const child of children) {
    const crossStart = child.location[cross];
    const crossEnd = crossStart + child.size[cross];
    const entrance = getMindMapPort(child, target)[normal];
    if ((entrance - start) * sign <= 0) continue;
    low = Math.min(low, crossStart);
    high = Math.max(high, crossEnd);
    const crossDistance = Math.max(0, crossStart - center, center - crossEnd);
    if (crossDistance < nearestChild) nearestChild = crossDistance;
    if (crossDistance === 0) {
      overlapping.push(child);
    } else if (crossEnd < center) {
      const d = center - crossEnd;
      if (d < beforeDist) {
        beforeDist = d;
        beforeChild = child;
      }
    } else {
      const d = crossStart - center;
      if (d < afterDist) {
        afterDist = d;
        afterChild = child;
      }
    }
  }
  if (center < low - padding || center > high + padding || nearestChild === Infinity) return;

  const localChildren =
    overlapping.length > 0 ? overlapping : ([beforeChild, afterChild].filter(Boolean) as Rectangle[]);
  if (localChildren.length === 0) return;

  let localEntrance = Infinity;
  let localFar = 0;
  for (const child of localChildren) {
    const entranceOffset = (getMindMapPort(child, target)[normal] - start) * sign;
    const farOffset = (getMindMapPort(child, source)[normal] - start) * sign;
    localEntrance = Math.min(localEntrance, entranceOffset);
    localFar = Math.max(localFar, farOffset);
  }

  const pointerOffset = (pointerNormal - start) * sign;
  const farTolerance = tolerance * 2;
  // Cover the entire fan-out corridor between parent and children, and extend across adjacent children up to their far edge.
  if (pointerOffset < 0) return;
  if (pointerOffset > localFar + farTolerance) return;

  const corridorDist = pointerOffset > localEntrance ? pointerOffset - localEntrance : 0;
  return { distance: corridorDist, crossDistance: nearestChild };
}

export class MindMapDrag {
  public preview: MindMapDragPreview | null = null;
  public readonly roots: ConnectableEntity[];
  private readonly blockedTargets: Set<StageObject>;
  private readonly canLayOut: boolean;
  private readonly startRectangles: Map<ConnectableEntity, Rectangle>;
  private attachment?: Attachment;

  constructor(
    private readonly project: Project,
    public readonly node: ConnectableEntity,
    private readonly startWorld: Vector,
    public readonly mode: MindMapDragMode = "preserve",
    selectedNodes: ConnectableEntity[] = [node],
  ) {
    const { graphMethods } = project;
    const candidates = [...new Set([node, ...selectedNodes])];
    const carried = new Map(
      candidates.map((candidate) => [
        candidate,
        getMovedBranchEntities(graphMethods.getSuccessorSet(candidate, true, true)),
      ]),
    );
    this.roots = candidates.filter(
      (candidate) =>
        !candidates.some(
          (other) =>
            other !== candidate &&
            carried.get(other)!.has(candidate) &&
            (!carried.get(candidate)!.has(other) || candidates.indexOf(other) < candidates.indexOf(candidate)),
        ),
    );
    this.startRectangles = new Map(candidates.map((candidate) => [candidate, candidate.collisionBox.getRectangle()]));
    this.blockedTargets = this.getBlockedTargets();
    const branches = this.roots.flatMap((root) => graphMethods.getSuccessorSet(root, true, true));
    this.canLayOut =
      isMovableBranch(branches) &&
      new Set(branches).size === branches.length &&
      this.roots.every(
        (root) =>
          graphMethods.validateTreeStructure(root, true).isValid &&
          this.canReplaceIncomingEdges(graphMethods.getIncomingEdges(root)),
      );
  }

  private getBlockedTargets(): Set<StageObject> {
    const { stageManager } = this.project;
    const children = new Map<Entity, ConnectableEntity[]>();
    for (const edge of stageManager.getEdges()) {
      const siblings = children.get(edge.source);
      if (siblings) siblings.push(edge.target);
      else children.set(edge.source, [edge.target]);
    }
    const descendants = new Set<Entity>(this.roots);
    for (const node of descendants) {
      for (const child of children.get(node) ?? []) descendants.add(child);
      if (node instanceof Section) {
        for (const member of node.children) descendants.add(member);
      }
    }

    const blocked = new Set<StageObject>(descendants);
    for (const association of stageManager.getAssociations()) {
      if (association instanceof Edge) continue;
      const { associationList } = association;
      if (this.roots.some((root) => associationList.includes(root))) {
        for (const neighbor of associationList) blocked.add(neighbor);
      }
    }
    return blocked;
  }

  private canEnterSection(section: Section, blocked: Set<StageObject>) {
    return !section.locked && section.nearestLockedAncestorSection === null && !blocked.has(section);
  }

  private setBranchSection(branch: ConnectableEntity[], section: Section | null) {
    const branchNodes = new Set(branch);
    const members = branch.filter((node) => {
      // A moved Section takes its own members along without changing their direct parent.
      for (let parent = node.parentSection; parent; parent = parent.parentSection) {
        if (branchNodes.has(parent)) return false;
      }
      return node.parentSection !== section;
    });
    const { sectionInOutManager } = this.project;
    for (const member of members) {
      if (section) sectionInOutManager.attachEntityToSection(member, section);
      else sectionInOutManager.entityDropParent(member);
    }
  }

  private getDropSection(pointer: Vector, branch: ConnectableEntity[]): Section | null {
    const { sectionMethods, stageManager } = this.project;
    const movedEntities = getMovedBranchEntities(branch);
    return (
      sectionMethods
        .getSectionsByInnerLocation(pointer, movedEntities)
        .find(
          (section) =>
            this.canEnterSection(section, movedEntities) &&
            !stageManager.isHiddenByBranchCollapse(section) &&
            !sectionMethods.isEntityHiddenByBigTitleSection(section),
        ) ?? null
    );
  }

  private getActiveContainerSection(world: Vector): Section | null {
    const { sectionMethods, stageManager } = this.project;
    const movedEntities = getMovedBranchEntities(this.roots);
    for (const hit of sectionMethods.getSectionsByInnerLocation(world, movedEntities)) {
      if (hit.locked || hit.nearestLockedAncestorSection !== null) {
        return null;
      }
      let candidate: Section | null = hit;
      while (candidate) {
        const isBigTitle = sectionMethods.isSectionBigTitleActive?.(candidate) ?? false;
        const isCovered =
          sectionMethods.isEntityCoveredByBigTitleSection?.(candidate) ??
          sectionMethods.isEntityHiddenByBigTitleSection(candidate);
        if (
          !isBigTitle &&
          !isCovered &&
          !stageManager.isHiddenByBranchCollapse(candidate) &&
          this.canEnterSection(candidate, movedEntities)
        ) {
          return candidate;
        }
        candidate = candidate.parentSection;
      }
    }
    return null;
  }

  private canReplaceIncomingEdges(edges: Edge[]) {
    return edges.every((edge) => !this.project.sectionMethods.isObjectBeLockedBySection(edge));
  }

  public update(world: Vector) {
    this.attachment = undefined;
    const offset = world.subtract(this.startWorld);
    const preview: MindMapDragPreview = {
      offset,
      ghosts: this.roots.map((node) => {
        const rectangle = this.startRectangles.get(node)!.clone();
        rectangle.location = rectangle.location.add(offset);
        return { node, rectangle };
      }),
    };
    this.preview = preview;
    if (!this.canLayOut) return preview;

    const { stageManager } = this.project;
    const edgesByParent = new Map<ConnectableEntity, LineEdge[]>();
    const incomingByTarget = new Map<ConnectableEntity, Edge[]>();
    const draggedRoots = new Set(this.roots);
    for (const edge of stageManager.getEdges()) {
      if (isDashedEdge(edge)) continue;
      if (edge.source !== edge.target) {
        const incoming = incomingByTarget.get(edge.target);
        if (incoming) incoming.push(edge);
        else incomingByTarget.set(edge.target, [edge]);
      }
      if (!(edge instanceof LineEdge) || draggedRoots.has(edge.target)) continue;
      const siblings = edgesByParent.get(edge.source);
      if (siblings) siblings.push(edge);
      else edgesByParent.set(edge.source, [edge]);
    }
    const allowedSidesCache = new Map<ConnectableEntity, ReadonlySet<MindMapSide>>();
    const tolerance = 24 / this.project.camera.currentScale;
    const reach = 2 * tolerance;
    const pointerInLockedSection = this.project.sectionMethods
      .getSectionsByInnerLocation(world, getMovedBranchEntities(this.roots))
      .some((sec) => sec.locked || sec.nearestLockedAncestorSection !== null);
    const activeSection = this.getActiveContainerSection(world);
    const activeTable = tableAt(this.project, world);
    const targetCell = activeTable?.cellAt(world);
    const draggedFromInsideActiveSection =
      activeSection !== null && this.roots.some((root) => isEntityInSection(root, activeSection));
    const isTargetAllowedInActiveSection = (entity: ConnectableEntity, allowContainerShell = false) => {
      if (entity === activeSection) return allowContainerShell && !draggedFromInsideActiveSection;
      return entity.parentSection === activeSection;
    };
    let direct:
      | (MindMapContact & {
          priority: number;
          distance: number;
          crossDistance: number;
          isBody: boolean;
        })
      | undefined;
    let nearby: { contact: MindMapContact; distance: number; crossDistance: number } | undefined;
    const visible = new Map<ConnectableEntity, Rectangle>();
    const isVisible = (node: ConnectableEntity) =>
      !node.isHiddenBySectionCollapse &&
      !stageManager.isHiddenByBranchCollapse(node) &&
      !(
        this.project.sectionMethods.isEntityCoveredByBigTitleSection?.(node) ??
        this.project.sectionMethods.isEntityHiddenByBigTitleSection(node)
      );
    for (const node of stageManager.getConnectableEntity()) {
      if (isVisible(node)) visible.set(node, node.collisionBox.getRectangle());
    }
    for (const [node, targetRect] of visible) {
      if (node instanceof HeaderTableNode) continue;
      const outgoing = edgesByParent.get(node);
      const withinReach =
        world.x >= targetRect.left - reach &&
        world.x <= targetRect.right + reach &&
        world.y >= targetRect.top - reach &&
        world.y <= targetRect.bottom + reach;
      // 远处的父节点仍可能通过它和子节点之间的空隙命中插入位置。
      if (!withinReach && !outgoing) continue;
      const owner = stageManager.tableFor?.(node);
      if (
        owner !== activeTable ||
        (owner &&
          !owner.grid.members.some(
            (m) =>
              m.uuid === node.uuid &&
              m.row === targetCell?.row &&
              m.column === targetCell?.column &&
              (m.part ?? 0) === (targetCell?.part ?? 0),
          ))
      )
        continue;
      const targetSection = node instanceof Section ? node : node.parentSection;
      if (
        this.blockedTargets.has(node) ||
        (targetSection && !this.canEnterSection(targetSection, this.blockedTargets)) ||
        !isTargetAllowedInActiveSection(node, true)
      ) {
        continue;
      }
      const isSection = node instanceof Section;
      const allowedSides = getMindMapAllowedSides(node, incomingByTarget, allowedSidesCache);
      const rawBody =
        !withinReach || (isSection && pointerInLockedSection) ? undefined : getBodyContact(world, targetRect, offset);
      const edge = withinReach ? getMindMapContact(world, targetRect, tolerance, allowedSides) : undefined;
      const resolvedSide = edge?.side ?? rawBody?.side;
      const body =
        rawBody && resolvedSide && allowedSides.has(resolvedSide) ? { ...rawBody, side: resolvedSide } : undefined;
      const contact = body ?? edge;
      if (contact) {
        const priority = node === activeSection ? 2 : body ? 0 : 1;
        const depth = node.sectionDepth ?? 0;
        const directDepth = direct ? (direct.node.sectionDepth ?? 0) : 0;
        if (
          !direct ||
          priority < direct.priority ||
          (priority === direct.priority &&
            (contact.distance < direct.distance ||
              (contact.distance === direct.distance &&
                (depth > directDepth || (depth === directDepth && contact.crossDistance < direct.crossDistance)))))
        ) {
          direct = { node, priority, isBody: contact === body, ...contact };
        }
      }
      if (!outgoing || !isTargetAllowedInActiveSection(node, false)) continue;
      for (const side of allowedSides) {
        const children = this.getSideChildren(outgoing, side).flatMap((child) => {
          if (!isTargetAllowedInActiveSection(child, false)) return [];
          const rect = visible.get(child);
          return rect ? [rect] : [];
        });
        const hit = getInsertionDistance(world, targetRect, children, side, tolerance);
        if (
          hit &&
          (!nearby ||
            hit.distance < nearby.distance ||
            (hit.distance === nearby.distance && hit.crossDistance < nearby.crossDistance))
        ) {
          nearby = { contact: { node, side }, ...hit };
        }
      }
    }
    // A pointer in the gap between siblings may touch their perpendicular edges without targeting either sibling.
    const gapBetweenChildren =
      direct &&
      !direct.isBody &&
      nearby &&
      isHorizontal(direct.side) !== isHorizontal(nearby.contact.side) &&
      this.getSideChildren(edgesByParent.get(nearby.contact.node), nearby.contact.side).includes(direct.node);
    const innerCorridorBeatsContainer =
      direct &&
      activeSection !== null &&
      direct.node === activeSection &&
      nearby &&
      isEntityInSection(nearby.contact.node, activeSection);
    if (direct && !gapBetweenChildren && !innerCorridorBeatsContainer) {
      preview.contact = { node: direct.node, side: direct.side };
    } else if (nearby) {
      preview.contact = nearby.contact;
    }
    if (preview.contact) {
      this.attachment = this.getAttachment(preview.contact, world, edgesByParent.get(preview.contact.node));
      preview.landing = this.getLandingPreview(this.attachment, visible);
    }
    return preview;
  }

  private getSideChildren(outgoing: LineEdge[] = [], side: MindMapSide) {
    return outgoing.filter(edgeOnSide[side]).map((edge) => edge.target);
  }

  private getAttachment(contact: MindMapContact, anchor: Vector, outgoing: LineEdge[] | undefined): Attachment {
    const axis = isHorizontal(contact.side) ? "y" : "x";
    const roots = [...this.roots].sort(
      (a, b) => this.startRectangles.get(a)!.location[axis] - this.startRectangles.get(b)!.location[axis],
    );
    const children = this.getSideChildren(outgoing, contact.side).sort(
      (a, b) => a.collisionBox.getRectangle().location[axis] - b.collisionBox.getRectangle().location[axis],
    );
    const next = children.findIndex((child) => child.collisionBox.getRectangle().center[axis] > anchor[axis]);
    children.splice(next === -1 ? children.length : next, 0, ...roots);
    return { ...contact, roots, children };
  }

  private getLandingPreview(
    { node: parent, side, roots, children }: Attachment,
    visible: Map<ConnectableEntity, Rectangle>,
  ): LandingPreview {
    const parentRectangle = parent.collisionBox.getRectangle();
    const { source, target, outward } = mindMapPorts[side];
    const normal = isHorizontal(side) ? "x" : "y";
    const cross = normal === "x" ? "y" : "x";
    const start = getMindMapPort(parentRectangle, source);
    const fontScale = parent instanceof TextNode ? 2 ** (parent.fontScaleLevel / 2) : 1;
    const gap = 20 * fontScale;
    const slot = children.indexOf(roots[0]);
    const before = children
      .slice(0, slot)
      .reverse()
      .map((child) => visible.get(child))
      .find(Boolean);
    const after = children
      .slice(slot + roots.length)
      .map((child) => visible.get(child))
      .find(Boolean);
    const placements = roots.map((node) => ({ node, rectangle: this.startRectangles.get(node)!.clone() }));
    const span = placements.reduce((sum, { rectangle }) => sum + rectangle.size[cross], (roots.length - 1) * gap);

    // Anchor the preview to the live canvas; the tree is only laid out after the drop.
    const row = after ?? before;
    let entrance = start[normal] + outward[normal] * (normal === "x" ? 150 : 50) * fontScale;
    if (row) {
      const visibleEntrance = getMindMapPort(row, target)[normal];
      if ((visibleEntrance - start[normal]) * outward[normal] > 0) entrance = visibleEntrance;
    }

    let position = start[cross] - span / 2;
    if (before && after) position = (before.location[cross] + before.size[cross] + after.location[cross] - span) / 2;
    else if (before) position = before.location[cross] + before.size[cross] + gap;
    else if (after) position = after.location[cross] - gap - span;

    for (const { rectangle } of placements) {
      rectangle.location[normal] += entrance - getMindMapPort(rectangle, target)[normal];
      rectangle.location[cross] = position;
      position += rectangle.size[cross] + gap;
    }
    return { placements, parentRectangle };
  }

  public drop(world: Vector) {
    const { offset } = this.update(world);
    const attachment = this.attachment;
    const { stageManager, graphMethods, entityMoveManager, historyManager } = this.project;
    if (this.roots.some((root) => !stageManager.isEntityExists(root.uuid))) return;
    const branch = [...new Set(this.roots.flatMap((root) => graphMethods.getSuccessorSet(root, true, true)))];
    if (!isMovableBranch(branch)) return;
    const table = tableAt(this.project, world);
    const cell = table?.cellAt(world);
    if (
      table &&
      (!cell?.row ||
        !cell.column ||
        table.nearestLockedAncestorSection ||
        branch.some((n) => n instanceof HeaderTableNode))
    )
      return;
    for (let parent = table?.parentSection; parent; parent = parent.parentSection) if (branch.includes(parent)) return;
    const collectChangedContainers = (section: Section | null) => {
      const changed = new Set<Section>();
      const branchNodes = new Set(branch);
      for (const member of branch) {
        if (member.parentSection && !branchNodes.has(member.parentSection)) {
          changed.add(member.parentSection);
        }
      }
      if (section) changed.add(section);
      return changed;
    };
    if (!attachment) {
      if (offset.isZero()) return;
      // 同格平移不改变归属或分组框边界，重排外层树会把其他格里的节点一起带走。
      if (table && cell && table.moveBranchWithinCell(cell, this.roots, offset)) {
        table.activeCell = cell;
        historyManager.recordStep("", { withinTableCell: true });
        return;
      }
      const targetSection = table ? table.parentSection : this.getDropSection(world, branch);
      const changedContainers = collectChangedContainers(targetSection);
      const prevCenters = changedContainers.size > 0 ? collectTreeCenters(this.project, changedContainers) : undefined;
      const refreshSections = targetSection || branch.some((node) => node instanceof Section || node.parentSection);
      moveWithoutSectionReflow(this.project, () => entityMoveManager.moveWithChildrenOf(this.roots, offset, true));
      if (targetSection || this.roots.some((root) => root.parentSection)) this.setBranchSection(branch, targetSection);
      if (refreshSections) stageManager.updateReferences();
      if (changedContainers.size > 0) {
        reflowMindMapTreesForEntities(this.project, changedContainers, prevCenters);
      }
      dropTableBranch(this.project, world, branch);
      historyManager.recordStep();
      return;
    }

    const { node: parent } = attachment;
    const targetSection = parent.parentSection;
    const sectionToCheck = parent instanceof Section ? parent : targetSection;
    const blocked = this.getBlockedTargets();
    if (blocked.has(parent) || (sectionToCheck && !this.canEnterSection(sectionToCheck, blocked))) return;
    if (
      !this.roots.every(
        (root) =>
          graphMethods.validateTreeStructure(root, true).isValid &&
          this.canReplaceIncomingEdges(graphMethods.getIncomingEdges(root)),
      )
    )
      return;
    const changedContainers = collectChangedContainers(targetSection);
    const prevCenters = changedContainers.size > 0 ? collectTreeCenters(this.project, changedContainers) : undefined;
    this.attach(attachment);
    stageManager.updateReferences();
    if (changedContainers.size > 0) {
      reflowTreesForEntities(this.project, changedContainers, prevCenters, { anchorUnanchoredEdges: true });
    }
    dropTableBranch(this.project, world, branch);
    historyManager.recordStep();
  }

  private attach(attachment: Attachment) {
    const { node: parent, side, roots } = attachment;
    const { graphMethods, stageManager } = this.project;
    const targetSection = parent.parentSection;
    const branches = roots.map((root) => graphMethods.getSuccessorSet(root, true, true));
    const incoming = roots.flatMap((root) => graphMethods.getIncomingEdges(root));
    moveWithoutSectionReflow(this.project, () => {
      roots.forEach((root, index) => this.positionBranch(root, branches[index], parent, side));
    });
    this.setBranchSection(branches.flat(), targetSection);

    const { source, target } = mindMapPorts[side];
    for (const edge of incoming) stageManager.delete(edge);
    for (const root of roots) {
      stageManager.add(
        new LineEdge(this.project, {
          associationList: [parent, root],
          sourceRectangleRate: source.clone(),
          targetRectangleRate: target.clone(),
          arrowType: Settings.defaultEdgeArrowType,
        }),
        true,
      );
    }
    moveWithoutSectionReflow(this.project, () => {
      const laidOut = this.layoutDestinationTree(attachment);
      const excluded = new Set(roots);
      for (const [index, root] of roots.entries()) {
        this.avoidSiblingOverlap(root, branches[index], parent, side, excluded);
        if (!laidOut) excluded.delete(root);
      }
    });
  }

  private layoutDestinationTree({ node: parent, side, children }: Attachment) {
    const { graphMethods, autoLayoutFastTree } = this.project;
    const roots = graphMethods.getRoots(parent, true);
    if (roots.length !== 1) return false;

    const [root] = roots;
    const tree = graphMethods.getSuccessorSet(root, true, true);
    // The tree validator follows LineEdges, but the default layout also traverses other directed edges.
    if (tree.some((node) => graphMethods.getOutgoingEdges(node).some((edge) => !(edge instanceof LineEdge))))
      return false;
    if (!isMovableBranch(tree) || !graphMethods.validateTreeStructure(root, true).isValid) return false;

    autoLayoutFastTree.autoLayoutFastTreeMode(root, undefined, { parent, side, children });
    return true;
  }

  private positionBranch(
    root: ConnectableEntity,
    branch: ConnectableEntity[],
    parent: ConnectableEntity,
    side: MindMapSide,
  ) {
    const { stageManager, autoLayoutFastTree, entityMoveManager } = this.project;
    const branchNodes = new Set(branch);
    if (this.mode === "align") {
      const treeEdges = stageManager
        .getLineEdges()
        .filter((edge) => edge.lineType !== "dashed" && branchNodes.has(edge.source) && branchNodes.has(edge.target));
      if (treeEdges.length > 0) {
        const [sourceDirection, targetDirection] = edgeDirections[side];
        stageManager.changeEdgesConnectLocation(treeEdges, sourceDirection, true);
        stageManager.changeEdgesConnectLocation(treeEdges, targetDirection);
      }
    }
    autoLayoutFastTree.autoLayoutFastTreeMode(root, side);
    const sections = branch.filter((node) => node instanceof Section).sort((a, b) => b.sectionDepth - a.sectionDepth);
    for (const section of sections) section.adjustLocationAndSize();
    const rootRect = root.collisionBox.getRectangle();
    const parentRect = parent.collisionBox.getRectangle();
    const visibleBranch = branch.filter((node) => !stageManager.isHiddenByBranchCollapse(node));
    const branchBounds = Rectangle.getBoundingRectangle(
      (visibleBranch.length > 0 ? visibleBranch : [root]).map((node) => node.collisionBox.getRectangle()),
    );
    const { source, target, outward } = mindMapPorts[side];
    const horizontal = outward.x !== 0;
    const gap = (horizontal ? 150 : 50) * (parent instanceof TextNode ? 2 ** (parent.fontScaleLevel / 2) : 1);
    const rootPort = getMindMapPort(rootRect, target);
    const branchNearPort = getMindMapPort(branchBounds, target);
    const clearance = horizontal ? Math.abs(branchNearPort.x - rootPort.x) : Math.abs(branchNearPort.y - rootPort.y);
    const offset = getMindMapPort(parentRect, source)
      .subtract(rootPort)
      .add(outward.multiply(gap + clearance));
    entityMoveManager.moveWithChildren(root, offset, true);
  }

  private avoidSiblingOverlap(
    root: ConnectableEntity,
    branch: ConnectableEntity[],
    parent: ConnectableEntity,
    side: MindMapSide,
    excluded: Set<ConnectableEntity>,
  ) {
    const { graphMethods, entityMoveManager, stageManager } = this.project;
    const horizontal = side === "left" || side === "right";
    const branchNodes = new Set(branch);
    const visibleBranch = branch.filter((node) => !stageManager.isHiddenByBranchCollapse(node));
    const branchBounds = Rectangle.getBoundingRectangle(
      (visibleBranch.length > 0 ? visibleBranch : [root]).map((node) => node.collisionBox.getRectangle()),
    );
    // The Tab layout leaves children with unanchored or nonstandard edges in place.
    const siblings = graphMethods
      .nodeChildrenArray(parent, true)
      .filter((node) => node !== root && !excluded.has(node));
    const siblingBounds = siblings
      .flatMap((node) => graphMethods.getSuccessorSet(node, true, true))
      .filter(
        (node) =>
          !branchNodes.has(node) && !node.isHiddenBySectionCollapse && !stageManager.isHiddenByBranchCollapse(node),
      )
      .map((node) => node.collisionBox.getRectangle())
      .sort((a, b) => (horizontal ? a.top - b.top : a.left - b.left));
    let offset = Vector.getZero();
    for (const sibling of siblingBounds) {
      const placed = new Rectangle(branchBounds.location.add(offset), branchBounds.size);
      if (placed.isCollideWith(sibling)) {
        offset = offset.add(
          horizontal
            ? new Vector(0, sibling.bottom + 20 - placed.top)
            : new Vector(sibling.right + 20 - placed.left, 0),
        );
      }
    }
    if (!offset.isZero()) entityMoveManager.moveWithChildren(root, offset, true);
  }
}
