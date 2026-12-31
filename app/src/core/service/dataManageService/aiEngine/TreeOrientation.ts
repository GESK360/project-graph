import type { Project } from "@/core/Project";
import type { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import type { Edge } from "@/core/stage/stageObject/association/Edge";
import type { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import type { Section } from "@/core/stage/stageObject/entity/Section";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import z from "zod/v4";
import { layoutPositions, treePorts, type TreeDirection } from "./CanvasDesign";
import { branchTarget } from "./BranchTarget";

export const orientationSchema = z
  .object({
    scope: z.enum(["all", "between_selected", "branch"]),
    parent: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .optional()
      .describe("仅 branch 用，完整节点链接或原文。省略时取唯一选中的节点"),
    direction: z.enum(["up", "down", "left", "right"]),
    anchorsOnly: z.boolean().optional().describe("仅在明确要求不移动节点时使用，可能保留回绕"),
  })
  .strict();

const box = (node: Entity) => node.collisionBox.getRectangle();
export function edgeDirection(edge: Edge) {
  const a = edge.sourceRectangleRate,
    b = edge.targetRectangleRate;
  if (!a || !b) return undefined;
  return (Object.keys(treePorts) as TreeDirection[]).find((key) => {
    const [[x, y], [u, v]] = treePorts[key];
    return a.x === x && a.y === y && b.x === u && b.y === v;
  });
}

// Use the current row or column, even if an earlier edit has already changed
// the ports. Sorting by the requested direction loses the original order.
export function orderSiblings(edges: Edge[]) {
  if (edges.length < 2) return;
  const boxes = edges.map((e) => box(e.target));
  const spread = (side: "left" | "right" | "top" | "bottom") => {
    const values = boxes.map((r) => r[side]);
    return Math.max(...values) - Math.min(...values);
  };
  const axis = Math.min(spread("left"), spread("right")) > Math.min(spread("top"), spread("bottom")) ? "x" : "y";
  edges.sort((a, b) => box(a.target).center[axis] - box(b.target).center[axis]);
}

// Reserve the whole subtree rectangle, including the corridors between levels.
// Find the nearest free shift on the sibling axis, keeping an unobstructed root fixed.
function clearance(area: Rectangle, obstacles: Rectangle[], vertical: boolean, gap: number) {
  const intervals = obstacles
    .filter((r) =>
      vertical
        ? r.top < area.bottom + gap && r.bottom > area.top - gap
        : r.left < area.right + gap && r.right > area.left - gap,
    )
    .map((r) =>
      vertical
        ? [r.left - area.right - gap, r.right - area.left + gap]
        : [r.top - area.bottom - gap, r.bottom - area.top + gap],
    )
    .sort((a, b) => a[0] - b[0]);
  let high = 0,
    low = 0;
  for (const [start, end] of intervals) {
    if (start >= high) break;
    high = Math.max(high, end);
  }
  if (!high) return 0;
  for (let i = intervals.length - 1; i >= 0; --i) {
    const [start, end] = intervals[i];
    if (end > low) low = Math.min(low, start);
  }
  return high <= -low ? high : low;
}

function branchEdges(all: Edge[], root: TextNode) {
  const children = new Map<Entity, Edge[]>();
  for (const e of all) {
    const list = children.get(e.source) ?? [];
    list.push(e);
    children.set(e.source, list);
  }
  const members = new Set<Entity>([root]);
  const edges = new Set<Edge>();
  for (const node of members) {
    for (const edge of children.get(node) ?? []) {
      if (members.has(edge.target)) throw new Error("分支存在环、多父节点或重复连线，未做修改。");
      members.add(edge.target);
      edges.add(edge);
      if (edges.size > 500) throw new Error("分支超过 500 条连线，请指定更小的分支。");
    }
  }
  if (!edges.size) throw new Error("该节点没有下游连线，请指定分支的父节点。");
  return edges;
}

function planForest(project: Project, edges: LineEdge[], direction: TreeDirection, anchor?: TextNode, allowed = edges) {
  const stage = project.stageManager;
  const members = new Set<Entity>(edges.flatMap((e) => [e.source, e.target]));
  const selected = new Set(allowed.map((e) => e.uuid));
  let attached = false;
  for (const e of stage.getAssociations()) {
    if (selected.has(e.uuid) || !e.associationList.some((n) => n instanceof TextNode && members.has(n))) continue;
    // A subtree may have one incoming edge. Keep that junction and its incoming ports fixed.
    if (anchor && !attached && "target" in e && e.target === anchor) {
      attached = true;
      continue;
    }
    throw new Error("请选中完整的树，避免移动节点时影响范围外的连线。");
  }
  const grid = new Set(stage.getHeaderTables().flatMap((t) => t.grid.members.map((m) => m.uuid)));
  const children = new Map<Entity, LineEdge[]>();
  const targets = new Set<Entity>();
  for (const edge of edges) {
    const { source, target } = edge;
    if (
      source.parentSection !== target.parentSection ||
      source.parentSection?.gridCell ||
      source.parentSection?.headerGrid ||
      grid.has(source.uuid) ||
      grid.has(target.uuid)
    )
      throw new Error("请选中同组内完整的文本树，排除表格成员、跨组及特殊节点。");
    if (targets.has(target)) throw new Error("存在多父节点或重复连线，无法按树形重排。");
    targets.add(target);
    const list = children.get(source) ?? [];
    list.push(edge);
    children.set(source, list);
  }
  const vertical = direction === "down" || direction === "up";
  const points = new Map<Entity, Vector>();
  const obstacles = new Map<TextNode["parentSection"], Rectangle[]>();
  for (const node of stage.getEntities()) {
    if (members.has(node)) continue;
    const list = obstacles.get(node.parentSection) ?? [];
    list.push(box(node));
    obstacles.set(node.parentSection, list);
  }
  for (const root of children.keys()) {
    if (targets.has(root)) continue;
    const nodes = [root],
      links: LineEdge[] = [];
    for (const node of nodes) {
      const outgoing = children.get(node) ?? [];
      orderSiblings(outgoing);
      for (const e of outgoing) {
        links.push(e);
        nodes.push(e.target);
      }
    }
    const scale = root instanceof TextNode ? 2 ** (root.fontScaleLevel / 2) : 1;
    const local = layoutPositions(
      nodes,
      { mode: "tree", gap: 36 * scale, origin: [0, 0] },
      links,
      150 * scale,
      direction,
    );
    const offset = box(root).location.subtract(local.get(root)!);
    const area = Rectangle.getBoundingRectangle(
      nodes.map((n) => new Rectangle(local.get(n)!.add(offset), box(n).size)),
    );
    const blocked = obstacles.get(root.parentSection) ?? [];
    const shift = attached ? 0 : clearance(area, blocked, vertical, 24);
    if (
      attached &&
      nodes.some((n) => {
        if (n === root) return false;
        const rect = new Rectangle(local.get(n)!.add(offset), box(n).size);
        return blocked.some((r) => rect.isCollideWith(r));
      })
    )
      throw new Error("下游分支排版会与其它节点重叠，请先留出空间。");
    const delta = vertical ? new Vector(shift, 0) : new Vector(0, shift);
    blocked.push(new Rectangle(area.location.add(delta), area.size));
    obstacles.set(root.parentSection, blocked);
    for (const n of nodes) points.set(n, local.get(n)!.add(offset).add(delta));
  }
  if (points.size !== members.size) throw new Error("存在环，无法让所有连线沿同一方向前进。");
  return points;
}

export function orientEdges(project: Project, input: unknown) {
  const { scope, parent, direction, anchorsOnly } = orientationSchema.parse(input);
  const stage = project.stageManager;
  if (parent && scope !== "branch") throw new Error("指定节点时必须使用 branch 范围。");
  const anchor = scope === "branch" ? branchTarget(project, parent) : undefined;
  if (anchor && !(anchor instanceof TextNode)) throw new Error("请指定文本节点作为分支起点。");
  const all = stage.getEdges();
  const branch = anchor && branchEdges(all, anchor);
  const inScope = (e: Edge) =>
    branch ? branch.has(e) : scope === "all" || (e.source.isSelected && e.target.isSelected);
  const edges = stage.getLineEdges().filter(inScope);
  if (edges.length !== (branch?.size ?? all.filter(inScope).length))
    throw new Error("范围包含特殊曲线，请选择仅含普通连线的文本树。");
  if (!edges.length || edges.length > 500) throw new Error("请指定包含 1 到 500 条普通连线的范围。");
  for (const e of edges) {
    if (
      e.isBranchCollapsed ||
      [e.source, e.target].some(
        (n) =>
          n.nearestLockedAncestorSection ||
          n.isHiddenBySectionCollapse ||
          stage.isHiddenByBranchCollapse(n) ||
          ("locked" in n && n.locked),
      )
    )
      throw new Error("范围内包含锁定、隐藏或折叠的节点，未做修改。");
  }
  // Moving a section already translates its contents. Never lay out its children twice.
  const grid = new Set(stage.getHeaderTables().flatMap((t) => t.grid.members.map((m) => m.uuid)));
  const containers = new Set<Entity>(edges.flatMap((e) => [e.source, e.target]).filter((n) => "children" in n));
  const fixed = (n: Entity) => {
    if (grid.has(n.uuid) || n.parentSection?.gridCell || n.parentSection?.headerGrid) return true;
    for (let p = n.parentSection; p; p = p.parentSection) if (containers.has(p)) return true;
    return false;
  };
  const movable = anchorsOnly
    ? []
    : scope !== "all"
      ? edges
      : edges.filter((e) => e.source.parentSection === e.target.parentSection && !fixed(e.source) && !fixed(e.target));
  const points = movable.length ? planForest(project, movable, direction, anchor, edges) : new Map<Entity, Vector>();
  const moves = [...points]
    .filter(([n, p]) => !box(n).location.equals(p))
    .map(([node, point]) => ({ node, point, before: box(node).location.clone() }));
  const changes = edges
    .filter((e) => edgeDirection(e) !== direction)
    .map((edge) => ({ edge, source: edge.sourceRectangleRate, target: edge.targetRectangleRate }));
  const [source, target] = treePorts[direction];
  const updated = moves.length + changes.length;
  if (updated) {
    // Resizing the parent after each child move can push unrelated sections
    // away from intermediate positions. Recompute once in updateReferences.
    const place = (restore: boolean) => {
      const depth = project.sectionMoveDepth;
      project.sectionMoveDepth = depth + 1;
      try {
        for (const { node, point, before } of moves) {
          const target = restore ? before : point;
          if ("children" in node) (node as Section).move(target.subtract(box(node).location), false);
          else node.moveTo(target);
          project.docCommandBus?.markGeometryDirty(node);
        }
      } finally {
        project.sectionMoveDepth = depth;
      }
    };
    try {
      place(false);
      for (const { edge } of changes) {
        edge.sourceRectangleRate = new Vector(...source);
        edge.targetRectangleRate = new Vector(...target);
        project.docCommandBus?.markEdgeStyleDirty(edge);
      }
      stage.updateReferences();
      project.historyManager.recordStep();
    } catch (error) {
      place(true);
      for (const { edge, source, target } of changes) {
        edge.sourceRectangleRate = source;
        edge.targetRectangleRate = target;
      }
      stage.updateReferences();
      throw error;
    }
  }
  if (
    points.size &&
    project.getService?.("renderer") &&
    project.getService("camera") &&
    project.renderer.w &&
    project.renderer.h
  ) {
    const area = Rectangle.getBoundingRectangle([...points.keys()].map(box), 48);
    const view = project.renderer.getCoverWorldRectangle();
    if (area.left < view.left || area.right > view.right || area.top < view.top || area.bottom > view.bottom)
      project.camera.resetByRectangle(area);
  }
  return {
    success: true,
    orientation: { up: "上", down: "下", left: "左", right: "右" }[direction],
    edges: edges.length,
    layoutEdges: movable.length,
    portsOnly: edges.length - movable.length,
    verified: edges.every((e) => edgeDirection(e) === direction),
    message: "已批量检查端点。portsOnly 仅修改锚点，保留表格或跨组位置。无需再次枚举或调整视口。",
    moved: moves.length,
    updated,
    anchorsOnly: !!anchorsOnly,
  };
}
