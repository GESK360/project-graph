import type { Project } from "@/core/Project";
import type { ConnectableEntity } from "@/core/stage/stageObject/abstract/ConnectableEntity";
import type { Edge } from "@/core/stage/stageObject/association/Edge";
import type { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { layoutPositions, treePorts, type TreeDirection } from "./CanvasDesign";
import { edgeDirection, orderSiblings } from "./TreeOrientation";
import { branchTarget } from "./BranchTarget";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import z from "zod/v4";

const label = z.string().trim().min(1).max(10000);
export const branchSchema = z
  .object({
    title: label.optional().describe("从图片创建独立思维导图时的中心标题"),
    branches: z
      .array(z.object({ text: label, children: z.array(label).max(100).optional() }).strict())
      .min(1)
      .max(100)
      .optional()
      .describe("一次创建多层导图，按顺序传一级分支及各自的二级文字。不能同时传 texts 或 perChild"),
    reflow: z.boolean().optional().describe("沿原方向整理以该文本节点为中心的已有思维导图，不创建节点"),
    parent: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("父节点原文或完整 prg://open 链接。省略时要求只选中一个文本节点"),
    perChild: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe("沿现有分支给每个直接子节点各加几个空白子节点，与 texts 互斥"),
    texts: z
      .array(label)
      .min(1)
      .max(100)
      .optional()
      .describe("按从上到下的顺序提供全部新子节点内容，省略时只整理现有子节点"),
  })
  .strict();

export function expandBranch(project: Project, input: unknown, selectionOnly = false) {
  const { parent, texts = [], perChild, branches, title, reflow } = branchSchema.parse(input);
  const anchor = branchTarget(project, parent);
  if ([!!texts.length, !!perChild, !!branches, !!reflow].filter(Boolean).length > 1)
    throw new Error("texts、branches、reflow 和 perChild 只能使用一种。");
  if (title && !(anchor instanceof ImageNode)) throw new Error("只有图片生成导图时可提供 title。");
  if (anchor instanceof ImageNode && !branches && !texts.length)
    throw new Error("请提供 title 和 branches，在原图旁建立独立思维导图。");
  const result: { added: TextNode[]; children: ConnectableEntity[]; focus?: TextNode[] } =
    arrangeMap(project, anchor, branches, texts, title, !!reflow, selectionOnly, perChild) ??
    (anchor instanceof TextNode && perChild
      ? extendBranches(project, anchor, perChild)
      : arrangeChildren(project, anchor, texts, selectionOnly));
  if (project.getService?.("renderer") && project.getService("camera") && project.renderer.w && project.renderer.h) {
    const view = project.renderer.getCoverWorldRectangle();
    const bounds = Rectangle.getBoundingRectangle(
      [anchor, ...result.children, ...(result.focus ?? [])].map((node) => node.collisionBox.getRectangle()),
      48,
    );
    if (bounds.left < view.left || bounds.right > view.right || bounds.top < view.top || bounds.bottom > view.bottom)
      project.camera.resetByRectangle(bounds);
  }
  return {
    created: result.added.length,
    arranged: result.children.length,
    message: "已完成连线和排版。只回复完成数量，不复述清单，不再调用其他工具。",
  };
}

// A branch expanded on a later tool call needs the space occupied by its entire
// subtree. Keep the center fixed, then recompute all rows and columns together.
function arrangeMap(
  project: Project,
  anchor: TextNode | ImageNode,
  branches: z.infer<typeof branchSchema>["branches"],
  texts: string[],
  title: string | undefined,
  reflow: boolean,
  selectionOnly: boolean,
  perChild?: number,
) {
  const stage = project.stageManager;
  const box = (n: ConnectableEntity) => n.collisionBox.getRectangle();
  const section = anchor.parentSection;
  const image = anchor instanceof ImageNode;
  const explicit = image || !!branches || reflow;
  const safe = (n: ConnectableEntity) =>
    n.parentSection === section &&
    !n.nearestLockedAncestorSection &&
    !n.isHiddenBySectionCollapse &&
    !stage.isHiddenByBranchCollapse(n) &&
    !("locked" in n && n.locked);
  if (!safe(anchor)) throw new Error("目标已锁定或隐藏。");
  const incoming = new Map<ConnectableEntity, Edge[]>(),
    outgoing = new Map<ConnectableEntity, Edge[]>();
  const append = (map: Map<ConnectableEntity, Edge[]>, n: ConnectableEntity, e: Edge) => {
    const list = map.get(n);
    if (list) list.push(e);
    else map.set(n, [e]);
  };
  if (!image)
    for (const edge of stage.getEdges()) {
      append(incoming, edge.target, edge);
      append(outgoing, edge.source, edge);
    }
  // Preserve the original leaf-only behavior for mixed graphs, selections,
  // nonstandard ports, shared nodes and other manually arranged structures.
  const unsupported = () => {
    if (explicit) throw new Error("只支持同组内、无共享节点、未锁定且无环的同向文本树。");
    return undefined;
  };
  let direction: TreeDirection | undefined;
  const normal = (e: Edge) => {
    const current = edgeDirection(e);
    if (!current || ("lineType" in e && e.lineType === "dashed")) return false;
    direction ??= current;
    return current === direction;
  };
  const center = image ? new TextNode(project, { text: title ?? "思维导图" }) : anchor;
  let root = center;
  if (!reflow && !selectionOnly) {
    const seen = new Set<TextNode>();
    while (incoming.has(root)) {
      const parents = incoming.get(root)!;
      const edge = parents[0];
      if (seen.has(root) || parents.length !== 1 || !normal(edge) || !(edge.source instanceof TextNode))
        return unsupported();
      seen.add(root);
      root = edge.source;
    }
  }
  if (perChild && !outgoing.has(center)) throw new Error("没有可扩展的直接子节点。");
  const needsTree = outgoing.get(root)?.some((e) => {
    const axis = edgeDirection(e);
    return outgoing.has(e.target) || (axis && axis !== "right");
  });
  if (!explicit && (selectionOnly || (!perChild && root === center && !needsTree))) return undefined;
  const nodes = [root];
  const members = new Set<Entity>(nodes);
  const existing: Edge[] = [];
  for (const parent of nodes) {
    if (!safe(parent) && !image) return unsupported();
    const edges = outgoing.get(parent) ?? [];
    orderSiblings(edges);
    for (const edge of edges) {
      const child = edge.target;
      if (
        !(child instanceof TextNode) ||
        members.has(child) ||
        incoming.get(child)?.length !== 1 ||
        !normal(edge) ||
        nodes.length >= 500 ||
        selectionOnly
      )
        return unsupported();
      nodes.push(child);
      members.add(child);
      existing.push(edge);
    }
  }
  const groups = branches ?? texts.map((text) => ({ text, children: [] }));
  if (perChild && (outgoing.get(center)?.length ?? 0) * perChild > 100)
    throw new Error("单次新增的导图节点不能超过 100 个。");
  if (groups.reduce((sum, g) => sum + 1 + (g.children?.length ?? 0), image ? 1 : 0) > 100)
    throw new Error("单次新增的导图节点不能超过 100 个。");
  if (!groups.length && !existing.length) throw new Error("没有可整理的右侧子节点。");
  const added: TextNode[] = image ? [root] : [];
  const links: { source: TextNode; target: TextNode }[] = [];
  const add = (source: TextNode, text: string) => {
    const target = new TextNode(project, { text });
    links.push({ source, target });
    nodes.push(target);
    added.push(target);
    return target;
  };
  for (const group of groups) {
    const parent = add(center, group.text);
    for (const child of group.children ?? []) add(parent, child);
  }
  if (perChild) {
    for (const edge of outgoing.get(center) ?? []) {
      for (let i = 0; i < perChild; i++) add(edge.target as TextNode, "");
    }
  }
  const scale = 2 ** (root.fontScaleLevel / 2);
  const gap = 36 * scale;
  const facing = direction ?? "right";
  const [from, to] = treePorts[facing];
  const points = layoutPositions(
    nodes,
    { mode: "tree", gap, origin: [0, 0] },
    [...existing, ...links],
    150 * scale,
    facing,
  );
  const dy = box(image ? anchor : root).center.y - points.get(root)!.y - box(root).height / 2;
  const dx = (image ? box(anchor).right + 150 * scale : box(root).left) - points.get(root)!.x;
  const movers = image ? nodes : nodes.slice(1);
  const area = Rectangle.getBoundingRectangle(movers.map((n) => new Rectangle(points.get(n)!, box(n).size)));
  // Shift a whole column block together. Shifting individual leaves creates
  // long edges that cut through neighboring subtrees.
  let shift = 0;
  const vertical = facing === "down" || facing === "up";
  const sign = facing === "left" || facing === "up" ? -1 : 1;
  const start = (r: Rectangle) => (vertical ? (sign > 0 ? r.top : -r.bottom) : sign > 0 ? r.left : -r.right);
  const end = (r: Rectangle) => start(r) + (vertical ? r.height : r.width);
  const origin = (vertical ? dy : dx) * sign;
  const obstacles = stage
    .getEntities()
    .filter((n) => !members.has(n) && n.parentSection === section)
    .map((n) => n.collisionBox.getRectangle())
    .filter((r) =>
      vertical
        ? r.left < area.right + dx + gap && r.right > area.left + dx - gap
        : r.top < area.bottom + dy + gap && r.bottom > area.top + dy - gap,
    )
    .sort((a, b) => start(a) - start(b));
  for (const r of obstacles) {
    if (start(r) >= end(area) + origin + shift + gap) break;
    shift = Math.max(shift, end(r) + gap - start(area) - origin);
  }
  const before = image
    ? []
    : nodes.slice(1, existing.length + 1).map((n) => ({ n, location: box(n).location.clone() }));
  const inserted: TextNode[] = [],
    connections: Edge[] = [];
  try {
    for (const n of movers) {
      const p = points.get(n)!;
      n.moveTo(new Vector(p.x + dx + (vertical ? 0 : sign * shift), p.y + dy + (vertical ? sign * shift : 0)));
    }
    for (const { n } of before) project.docCommandBus?.markGeometryDirty(n);
    for (const n of added) {
      stage.add(n, true);
      inserted.push(n);
      if (section) project.sectionInOutManager.attachEntityToSection(n, section);
    }
    for (const { source, target } of links) {
      const edge = project.nodeConnector.connectConnectableEntity(source, target, "", to, from, true);
      if (!edge) throw new Error("无法创建导图连线。");
      connections.push(edge);
    }
    stage.updateReferences();
    if (added.length && project.getService?.("stageTable")) project.stageTable.notifyChange();
    project.historyManager.recordStep();
  } catch (error) {
    for (const edge of connections) stage.delete(edge);
    for (const n of inserted) {
      if (n.parentSection) project.sectionInOutManager.entityDropParent(n, false);
      stage.delete(n);
    }
    for (const { n, location } of before) n.moveTo(location);
    stage.updateReferences();
    throw error;
  }
  return { added, children: movers, focus: [root] };
}

// Plan the entire fan before changing the stage. Each spoke gets its own local
// coordinate system with the original edge as the outward direction.
function extendBranches(project: Project, root: TextNode, count: number) {
  const stage = project.stageManager;
  const parents = stage
    .getEdges()
    .filter((e) => e.source === root)
    .map((e) => e.target);
  if (!parents.length || parents.length * count > 100 || new Set(parents).size !== parents.length)
    throw new Error("需要明确的直接子节点，单次最多新增 100 个节点。");
  const section = root.parentSection;
  const box = (n: ConnectableEntity) => n.collisionBox.getRectangle();
  for (const n of [root, ...parents]) {
    if (
      !(n instanceof TextNode) ||
      n.parentSection !== section ||
      n.nearestLockedAncestorSection ||
      n.isHiddenBySectionCollapse ||
      stage.isHiddenByBranchCollapse(n) ||
      ("locked" in n && n.locked)
    )
      throw new Error("分支包含跨组、锁定、隐藏或非文本节点。");
  }
  const occupied = stage
    .getEntities()
    .filter((n) => n.parentSection === section)
    .map((n) => n.collisionBox.getRectangle());
  const origin = box(root).center;
  const plan: { parent: ConnectableEntity; node: TextNode; source: [number, number]; target: [number, number] }[] = [];
  const anchor = (r: Rectangle, dx: number, dy: number): [number, number] => {
    const x = dx / Math.max(1, r.width),
      y = dy / Math.max(1, r.height);
    const k = 0.49 / Math.max(Math.abs(x), Math.abs(y));
    return [0.5 + k * x, 0.5 + k * y];
  };
  for (const parent of parents) {
    const center = box(parent).center;
    const dx = center.x - origin.x,
      dy = center.y - origin.y;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || length < 1) throw new Error("父子节点重叠，无法判断延伸方向。");
    const nodes = Array.from({ length: count }, () => new TextNode(project, { text: "" }));
    const step = Math.hypot(box(nodes[0]).width, box(nodes[0]).height) + 32;
    for (let attempt = 0; ; attempt++) {
      if (attempt >= 40) throw new Error("分支周围空间不足，请先整理画布。");
      const distance = Math.max(length, step * 2, (count * step) / 2) + attempt * step;
      nodes.forEach((node, i) => {
        const offset = (i - (count - 1) / 2) * step;
        node.moveTo(
          new Vector(
            center.x + (dx * distance - dy * offset) / length - box(node).width / 2,
            center.y + (dy * distance + dx * offset) / length - box(node).height / 2,
          ),
        );
      });
      const free = nodes.every((node) => {
        const r = box(node);
        return occupied.every(
          (b) => b.right + 12 < r.left || b.left > r.right + 12 || b.bottom + 12 < r.top || b.top > r.bottom + 12,
        );
      });
      if (free) break;
    }
    for (const node of nodes) {
      const r = box(node);
      occupied.push(r);
      const x = r.center.x - center.x,
        y = r.center.y - center.y;
      plan.push({ parent, node, source: anchor(box(parent), x, y), target: anchor(r, -x, -y) });
    }
  }
  const added: TextNode[] = [];
  const edges: Edge[] = [];
  try {
    for (const { parent, node, source, target } of plan) {
      stage.add(node, true);
      added.push(node);
      if (section) project.sectionInOutManager.attachEntityToSection(node, section);
      const edge = project.nodeConnector.connectConnectableEntity(parent, node, "", target, source, true);
      if (!edge) throw new Error("无法创建分支连线。");
      edges.push(edge);
    }
    stage.updateReferences();
    if (project.getService?.("stageTable")) project.stageTable.notifyChange();
    project.historyManager.recordStep();
  } catch (error) {
    for (const edge of edges) stage.delete(edge);
    for (const node of added) {
      if (node.parentSection) project.sectionInOutManager.entityDropParent(node, false);
      stage.delete(node);
    }
    stage.updateReferences();
    throw error;
  }
  return { added, children: added };
}

export function arrangeChildren(project: Project, parent: ConnectableEntity, texts: string[], selectionOnly = false) {
  const stage = project.stageManager;
  const section = parent.parentSection;
  if (parent.nearestLockedAncestorSection || parent.isHiddenBySectionCollapse || stage.isHiddenByBranchCollapse(parent))
    throw new Error("父节点已锁定或隐藏。");
  const edges = stage.getEdges();
  const outgoing = edges.filter((edge) => edge.source === parent);
  const targets = new Set(outgoing.map((edge) => edge.target));
  // Only reposition independent leaves. A shared node may belong to another tree.
  const linked = new Set<ConnectableEntity>();
  for (const edge of edges) {
    if (targets.has(edge.source)) linked.add(edge.source);
    if (edge.source !== parent && targets.has(edge.target)) linked.add(edge.target);
  }
  const existing = outgoing.filter(
    (edge) =>
      edge.target instanceof TextNode &&
      (!selectionOnly || edge.target.isSelected) &&
      !edge.target.isHiddenBySectionCollapse &&
      !("locked" in edge.target && edge.target.locked) &&
      edge.target.parentSection === section &&
      !linked.has(edge.target) &&
      !edge.target.nearestLockedAncestorSection &&
      !stage.isHiddenByBranchCollapse(edge.target) &&
      !("lineType" in edge && edge.lineType === "dashed") &&
      (edge.isUnknownDirection() || edge.isLeftToRight()),
  );
  if (new Set(existing.map((edge) => edge.target)).size !== existing.length)
    throw new Error("包含重复连线，无法确定子节点顺序。");
  if (!texts.length && !existing.length) throw new Error("没有可整理的右侧子节点。");
  const box = (node: ConnectableEntity) => node.collisionBox.getRectangle();
  existing.sort((a, b) => box(a.target).center.y - box(b.target).center.y);
  const added = texts.map((text) => new TextNode(project, { text }));
  const children = [...existing.map((edge) => edge.target), ...added];
  const scale = parent instanceof TextNode ? 2 ** (parent.fontScaleLevel / 2) : 1;
  const gap = 20 * scale;
  const height = children.reduce((sum, child) => sum + box(child).height, gap * (children.length - 1));
  const width = children.reduce((max, child) => Math.max(max, box(child).width), 0);
  let left = box(parent).right + 150 * scale;
  let top = box(parent).center.y - height / 2;
  const moving = new Set(existing.map((edge) => edge.target.uuid));
  const obstacles = stage
    .getEntities()
    .filter((item) => item !== parent && item.parentSection === section && !moving.has(item.uuid))
    .map((item) => item.collisionBox.getRectangle())
    .filter((r) => r.top < top + height + gap && r.bottom > top - gap && r.right + gap > left)
    .sort((a, b) => a.left - b.left);
  for (const r of obstacles) {
    if (r.left >= left + width + gap) break;
    left = Math.max(left, r.right + gap);
  }
  const before = existing.map((edge) => ({
    edge,
    location: box(edge.target).location.clone(),
    source: edge.sourceRectangleRate,
    target: edge.targetRectangleRate,
  }));
  const inserted: TextNode[] = [];
  const connections: Edge[] = [];
  try {
    for (const child of children) {
      child.moveTo(new Vector(left, top));
      top += box(child).height + gap;
    }
    for (const edge of existing) {
      edge.sourceRectangleRate = new Vector(0.99, 0.5);
      edge.targetRectangleRate = new Vector(0.01, 0.5);
      project.docCommandBus?.markEdgeStyleDirty(edge);
      project.docCommandBus?.markGeometryDirty(edge.target);
    }
    for (const child of added) {
      stage.add(child, true);
      inserted.push(child);
      if (section) project.sectionInOutManager.attachEntityToSection(child, section);
      const edge = project.nodeConnector.connectConnectableEntity(parent, child, "", [0.01, 0.5], [0.99, 0.5], true);
      if (!edge) throw new Error("无法创建子节点连线。");
      connections.push(edge);
    }
    stage.updateReferences();
    if (added.length && project.getService?.("stageTable")) project.stageTable.notifyChange();
    project.historyManager.recordStep();
  } catch (error) {
    for (const edge of connections) stage.delete(edge);
    for (const child of inserted) {
      if (child.parentSection) project.sectionInOutManager.entityDropParent(child, false);
      stage.delete(child);
    }
    for (const { edge, location, source, target } of before) {
      edge.target.moveTo(location);
      edge.sourceRectangleRate = source;
      edge.targetRectangleRate = target;
    }
    stage.updateReferences();
    throw error;
  }
  return { added, children };
}
