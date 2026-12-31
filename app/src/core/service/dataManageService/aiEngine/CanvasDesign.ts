import type { Project } from "@/core/Project";
import type { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import type { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { headerInfo } from "./HeaderTableTool";
import { ReadTickets } from "./ReadTickets";
import { Color, Vector } from "@graphif/data-structures";
import { getOriginalNameOf } from "virtual:original-class-name";
import z from "zod/v4";

const rate = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);
const edgePatch = z
  .object({
    id: z.string().min(1),
    reverse: z.boolean().optional(),
    sourceRate: rate.optional(),
    targetRate: rate.optional(),
    text: z.string().max(4096).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    lineType: z.enum(["solid", "dashed", "double"]).optional(),
    arrowType: z.enum(["default", "hollow-triangle", "filled-triangle", "hollow-diamond", "filled-diamond"]).optional(),
  })
  .strict();
const layoutSchema = z
  .object({
    ids: z.union([z.array(z.string().min(1)).min(1).max(200), z.enum(["all", "selected"])]),
    mode: z.enum([
      "row",
      "column",
      "grid",
      "left",
      "top",
      "centerX",
      "centerY",
      "snap",
      "flow",
      "network",
      "tree",
      "timeline",
    ]),
    gap: z.number().min(1).max(5000).default(48),
    columns: z.number().int().min(1).max(200).optional(),
    origin: z.tuple([z.number(), z.number()]).optional(),
  })
  .strict();
export const designSchema = z
  .object({
    ticket: z.string().optional(),
    selectedOnly: z.boolean().optional(),
    layout: layoutSchema.optional(),
    object: z
      .object({
        id: z.string().min(1),
        primaryText: z.string().max(100000).optional(),
        scale: z.number().min(0.1).max(10).optional(),
        widgetId: z.string().min(1).optional(),
      })
      .strict()
      .optional()
      .describe(
        "单独修改一个对象。primaryText 改公式、媒体、分组或仪表标题，scale 为图片、SVG 或引用的绝对比例，widgetId 套用画布表仪表盘组件。",
      ),
    edges: z.array(edgePatch).min(1).max(200).optional(),
  })
  .strict();
const tickets = new ReadTickets();
const box = (node: Entity) => node.collisionBox.getRectangle();
function placeNode(node: Entity, point: Vector) {
  // TextNode.move applies interactive collision pushing, which can displace unrelated nodes.
  if (node instanceof TextNode) node.moveTo(point);
  else node.move(point.subtract(box(node).location));
}

export const treePorts = {
  right: [
    [0.99, 0.5],
    [0.01, 0.5],
  ],
  left: [
    [0.01, 0.5],
    [0.99, 0.5],
  ],
  down: [
    [0.5, 0.99],
    [0.5, 0.01],
  ],
  up: [
    [0.5, 0.01],
    [0.5, 0.99],
  ],
} satisfies Record<string, [[number, number], [number, number]]>;
export type TreeDirection = keyof typeof treePorts;

export function layoutPositions(
  nodes: Entity[],
  layout: Omit<z.infer<typeof layoutSchema>, "ids">,
  edges: { source: Entity; target: Entity }[],
  treeColumnGap = layout.gap,
  direction: TreeDirection = "right",
) {
  const { mode, gap } = layout;
  const rects = nodes.map(box);
  const [x, y] = layout.origin ?? [Math.min(...rects.map((r) => r.left)), Math.min(...rects.map((r) => r.top))];
  const width = Math.max(...rects.map((r) => r.width)),
    height = Math.max(...rects.map((r) => r.height));
  const points = new Map<Entity, Vector>();
  if (mode === "tree") {
    // Measure along the growth axis and the sibling axis independently.
    // Rotating the final coordinates alone would overlap wide text nodes.
    const vertical = direction === "up" || direction === "down";
    const backward = direction === "left" || direction === "up";
    const span = (n: Entity) => (vertical ? box(n).width : box(n).height);
    const depth = (n: Entity) => (vertical ? box(n).height : box(n).width);
    const children = new Map(nodes.map((n) => [n, [] as Entity[]]));
    const targets = new Set<Entity>();
    for (const { source, target } of edges) {
      if (!children.has(source) || !children.has(target)) continue;
      if (targets.has(target)) throw new Error("树形布局要求每个子节点只有一个父节点。");
      targets.add(target);
      children.get(source)!.push(target);
    }
    const roots = nodes.filter((n) => !targets.has(n));
    const heights = new Map<Entity, number>();
    const levels: number[] = [];
    const measure = (n: Entity, level: number): number => {
      const branch = children.get(n)!;
      const h = Math.max(
        span(n),
        branch.reduce((s, c) => s + measure(c, level + 1) + gap, -gap),
      );
      heights.set(n, h);
      levels[level] = Math.max(levels[level] ?? 0, depth(n));
      return h;
    };
    roots.forEach((n) => measure(n, 0));
    if (heights.size !== nodes.length) throw new Error("树形布局中存在环，请改用 network。");
    function place(list: Entity[], left: number, top: number, level: number) {
      for (const n of list) {
        const h = heights.get(n)!;
        const along = backward ? -left - depth(n) : left;
        const across = top + (h - span(n)) / 2;
        points.set(n, vertical ? new Vector(x + across, y + along) : new Vector(x + along, y + across));
        const branch = children.get(n)!;
        const inner = branch.reduce((s, c) => s + heights.get(c)! + gap, -gap);
        place(branch, left + levels[level] + treeColumnGap, top + (h - inner) / 2, level + 1);
        top += h + gap;
      }
    }
    place(roots, 0, 0, 0);
    return points;
  }
  if (mode === "flow") {
    const byId = new Map(nodes.map((n) => [n.uuid, n]));
    const incoming = new Map(nodes.map((n) => [n, new Set<Entity>()]));
    for (const e of edges) {
      const a = byId.get(e.source.uuid),
        b = byId.get(e.target.uuid);
      if (a && b) incoming.get(b)!.add(a);
    }
    let left = x;
    while (incoming.size) {
      const layer = Array.from(incoming.keys()).filter((n) => !incoming.get(n)!.size);
      if (!layer.length) throw new Error("流程图中有环，请先处理环或改用 network。");
      let top = y + (height - layer.reduce((s, n) => s + box(n).height + gap, 0) + gap) / 2;
      for (const n of layer) {
        points.set(n, new Vector(left, top));
        top += box(n).height + gap;
        incoming.delete(n);
        for (const parents of incoming.values()) parents.delete(n);
      }
      left += Math.max(...layer.map((n) => box(n).width)) + gap;
    }
    return points;
  }
  const cols = layout.columns ?? Math.ceil(Math.sqrt(nodes.length));
  const radius = (Math.hypot(width, height) + gap) / (2 * Math.sin(Math.PI / Math.max(2, nodes.length)));
  let cursor = 0;
  nodes.forEach((node, i) => {
    const r = rects[i],
      angle = (i * 2 * Math.PI) / nodes.length;
    let p: Vector;
    switch (mode) {
      case "row":
        p = new Vector(x + cursor, y + (height - r.height) / 2);
        cursor += r.width + gap;
        break;
      case "timeline":
        p = new Vector(x + cursor, i % 2 ? y + gap / 2 : y - gap / 2 - r.height);
        cursor += r.width + gap;
        break;
      case "column":
        p = new Vector(x + (width - r.width) / 2, y + cursor);
        cursor += r.height + gap;
        break;
      case "grid":
        p = new Vector(x + (i % cols) * (width + gap), y + Math.floor(i / cols) * (height + gap));
        break;
      case "snap":
        p = new Vector(Math.round(r.left / gap) * gap, Math.round(r.top / gap) * gap);
        break;
      case "left":
        p = new Vector(x, r.top);
        break;
      case "top":
        p = new Vector(r.left, y);
        break;
      case "centerX":
        p = new Vector(x + (width - r.width) / 2, r.top);
        break;
      case "centerY":
        p = new Vector(r.left, y + (height - r.height) / 2);
        break;
      case "network":
        p = new Vector(
          x + radius * (1 + Math.cos(angle)) + (width - r.width) / 2,
          y + radius * (1 + Math.sin(angle)) + (height - r.height) / 2,
        );
        break;
    }
    points.set(node, p);
  });
  return points;
}

export async function designCanvas(project: Project, input: unknown, readOnly: boolean, lineClass: typeof LineEdge) {
  const { ticket, selectedOnly = false, layout, edges, object } = designSchema.parse(input);
  const stage = project.stageManager;
  const all = stage.getEntities();
  const protectedNode = (n: Entity) =>
    !!(
      n.nearestLockedAncestorSection ||
      n.isHiddenBySectionCollapse ||
      stage.isHiddenByBranchCollapse?.(n) ||
      ("locked" in n && n.locked) ||
      ("isBackground" in n && n.isBackground)
    );
  const nodes = all.filter((n) => !selectedOnly || n.isSelected);
  const lines = stage.getEdges().filter((e): e is LineEdge => e instanceof lineClass);
  const available = lines.filter((e) => !selectedOnly || e.isSelected || (e.source.isSelected && e.target.isSelected));
  if (nodes.length > 300 || available.length > 500) throw new Error("请缩小选区并传 selectedOnly:true。");
  const grids = new Map(stage.getHeaderTables?.().map((t) => [t.uuid, t]));
  const objects = nodes.map((n) => ({
    id: n.uuid,
    type: getOriginalNameOf(n.constructor),
    ...(grids.has(n.uuid) ? headerInfo(grids.get(n.uuid)!) : {}),
    label:
      grids.get(n.uuid)?.grid.title ??
      ("text" in n
        ? n.text
        : "title" in n
          ? n.title
          : "latexSource" in n
            ? n.latexSource
            : "sectionName" in n
              ? n.sectionName
              : undefined),
    scale: "scale" in n ? n.scale : undefined,
    fileName: "fileName" in n ? n.fileName : undefined,
    locked: "locked" in n ? n.locked : undefined,
    collapsed: "isCollapsed" in n ? n.isCollapsed : undefined,
    mediaKind: "mediaKind" in n ? n.mediaKind : undefined,
    chart: "configVersion" in n && "config" in n ? n.config : undefined,
    protected: protectedNode(n),
    stageIndex: project.stage.indexOf(n),
    movable: !protectedNode(n) && !n.parentSection && !("children" in n),
    parent: n.parentSection?.uuid,
    x: box(n).left,
    y: box(n).top,
    width: box(n).width,
    height: box(n).height,
  }));
  const connections = available.map((e) => ({
    id: e.uuid,
    source: e.source.uuid,
    target: e.target.uuid,
    text: e.text,
    editable: !protectedNode(e.source) && !protectedNode(e.target),
    sourceRate: [e.sourceRectangleRate.x, e.sourceRectangleRate.y],
    targetRate: [e.targetRectangleRate.x, e.targetRectangleRate.y],
    color: e.color.toArray(),
    lineType: e.lineType,
    arrowType: e.arrowType,
  }));
  const widgets = project.table?.views.flatMap((v) => v.dashboard?.widgets ?? []) ?? [];
  const signature = JSON.stringify([
    selectedOnly,
    objects,
    connections,
    all.map((n) => [n.uuid, box(n).location, box(n).size]),
    widgets,
  ]);
  if (!ticket && !layout && !edges && !object) {
    const id = tickets.issue(project, signature);
    return { ticket: id, selectedOnly, objects, edges: connections };
  }
  if (readOnly) throw new Error("Read-only");
  const direct = typeof layout?.ids === "string";
  if (direct) {
    if (ticket || edges || object || layout.ids !== (selectedOnly ? "selected" : "all"))
      throw new Error("整批布局请单独传 layout，选区用 selectedOnly:true 和 ids:'selected'，全图用 ids:'all'。");
    if (!nodes.length || nodes.length > 200) throw new Error("整批布局需 1 至 200 个节点，请缩小范围。");
  } else {
    tickets.check(project, ticket, signature, "请保持 selectedOnly 一致，重新读取 design_canvas 后再提交。");
  }
  if (object) {
    const i = objects.findIndex((n) => n.id === object.id);
    if (layout || edges || !objects[i] || objects[i].protected || Object.keys(object).length !== 2)
      throw new Error("单独提交一个可编辑对象和一项修改。");
    const node = nodes[i];
    if (object.scale !== undefined) {
      if (
        !objects[i].movable ||
        !(
          "scale" in node &&
          typeof node.scale === "number" &&
          "scaleUpdate" in node &&
          typeof node.scaleUpdate === "function"
        ) ||
        !(
          ("bitmap" in node && node.bitmap) ||
          ("originalSize" in node && node.originalSize instanceof Vector && node.originalSize.x > 0)
        )
      )
        throw new Error("请指定已加载的顶层图片、SVG 或引用。");
      const before = box(node).clone(),
        previous = node.scale;
      node.scaleUpdate(object.scale - previous);
      if (
        all.some(
          (n) => n !== node && !n.parentSection && !before.isCollideWith(box(n)) && box(node).isCollideWith(box(n)),
        )
      ) {
        node.scaleUpdate(previous - node.scale);
        stage.updateReferences({ skipSectionAdjust: true });
        throw new Error("缩放会产生重叠，已恢复。");
      }
      stage.updateReferences({ skipSectionAdjust: true });
      project.historyManager.recordStep();
    } else if (
      "updateConfig" in node &&
      typeof node.updateConfig === "function" &&
      "config" in node &&
      "title" in node
    ) {
      const widget = widgets.find((w) => w.id === object.widgetId);
      if (object.widgetId && !widget) throw new Error("未找到仪表盘组件，请重新读取 manage_views。");
      node.updateConfig(object.primaryText ?? node.title, widget?.config ?? node.config);
    } else if (
      object.primaryText === undefined ||
      !("latexSource" in node || "mediaKind" in node || "children" in node) ||
      !project.stageTable.updateRowPrimaryText(node.uuid, object.primaryText)
    ) {
      throw new Error("目标不支持该修改或文字没有变化。");
    }
    tickets.consume(project, ticket);
    await project.docCommandBus?.flush();
    return { success: true, updated: 1, id: node.uuid };
  }
  if (!layout && !edges) throw new Error("缺少 layout、object 或 edges。");
  const used = new Set<string>();
  const changes = (edges ?? []).map((patch) => {
    const i = connections.findIndex((e) => e.id === patch.id);
    if (!connections[i]?.editable || used.has(patch.id) || Object.keys(patch).length === 1)
      throw new Error("连线不可编辑、重复或缺少修改。");
    used.add(patch.id);
    const edge = available[i];
    const { source, target, sourceRectangleRate, targetRectangleRate, lineType, arrowType, text, color } = edge;
    return {
      edge,
      patch,
      before: { source, target, sourceRectangleRate, targetRectangleRate, lineType, arrowType, text, color },
    };
  });
  const ids = typeof layout?.ids === "string" ? nodes.map((n) => n.uuid) : (layout?.ids ?? []);
  const moving = ids.map((id) => {
    const i = objects.findIndex((n) => n.id === id);
    if (!objects[i]?.movable || used.has(id)) throw new Error("对象受保护、在分组中、重复或超出选区。");
    used.add(id);
    return nodes[i];
  });
  const original = new Map(moving.map((n) => [n, box(n).clone()]));
  const fixed = all.filter((n) => !original.has(n) && !n.parentSection);
  if (!direct) tickets.consume(project, ticket);
  try {
    const reverse = changes.filter((c) => c.patch.reverse).map((c) => c.edge);
    if (reverse.length) project.nodeConnector.reverseEdges(reverse);
    for (const { edge, patch } of changes) {
      if (patch.text !== undefined) edge.rename(patch.text);
      if (patch.color) edge.color = Color.fromHex(patch.color);
      if (patch.lineType) edge.lineType = patch.lineType;
      if (patch.arrowType) edge.arrowType = patch.arrowType;
      if (patch.sourceRate) edge.sourceRectangleRate = new Vector(...patch.sourceRate);
      if (patch.targetRate) edge.targetRectangleRate = new Vector(...patch.targetRate);
      project.docCommandBus?.markEdgeStyleDirty(edge);
    }
    if (layout) {
      for (const [n, p] of layoutPositions(moving, layout, lines)) {
        placeNode(n, p);
        project.docCommandBus?.markGeometryDirty(n);
      }
      for (const [i, n] of moving.entries()) {
        for (const other of [...moving.slice(i + 1), ...fixed]) {
          if (box(n).isCollideWith(box(other)) && (original.has(other) || !original.get(n)!.isCollideWith(box(other))))
            throw new Error("布局与其他对象重叠，已恢复。请调整 origin 或 gap。");
        }
      }
    }
    stage.updateReferences({ skipSectionAdjust: true });
    project.historyManager.recordStep();
  } catch (error) {
    for (const [node, r] of original) {
      placeNode(node, r.location);
      project.docCommandBus?.markGeometryDirty(node);
    }
    for (const { edge, before } of changes) {
      if (edge.source !== before.source)
        project.docCommandBus?.markEdgeTopologyDirty(edge, edge.source.uuid, edge.target.uuid);
      Object.assign(edge, before);
      edge.rename(before.text);
      project.docCommandBus?.markEdgeStyleDirty(edge);
    }
    stage.updateReferences({ skipSectionAdjust: true });
    throw error;
  }
  await project.docCommandBus?.flush();
  return {
    success: true,
    updated: changes.length + moving.length,
    edges: changes.length,
    moved: moving.length,
    newOverlaps: 0,
  };
}
