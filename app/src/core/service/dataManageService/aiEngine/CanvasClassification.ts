import type { Project } from "@/core/Project";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import z from "zod/v4";
import { ReadTickets } from "./ReadTickets";

const index = z.number().int().min(1).max(120);
const intervalSchema = z
  .object({
    start: z.number().int(),
    step: z.number().int().positive(),
    end: z.number().int().optional().describe("最终上限，含端点。省略时取覆盖最大值的最小整档上限"),
  })
  .strict();
export const classificationSchema = z
  .object({
    interval: intervalSchema
      .optional()
      .describe("独立数字分组，只传 interval 和可选的 selectedOnly。按升序放入分组框。"),
    ticket: z.string().optional().describe("从第一次调用原样复制，绑定当前画布和这批节点"),
    root: index.optional().describe("沿用返回的中心编号，除非用户另有指定。中心不参与分组。"),
    groups: z
      .array(z.array(index).min(2))
      .min(1)
      .max(30)
      .optional()
      .describe("每组第一个编号为已有的类别节点，其余为成员，例如 [[2,5,6],[3,7,8]]。中心和每个节点只出现一次。"),
    color: z.boolean().optional().describe("默认只给透明节点配色。要求保留原色时传 false"),
    frames: z.boolean().optional().describe("明确要求分组框时传 true，在同一撤销步骤创建各类别的分组框。"),
    selectedOnly: z.boolean().optional().describe("只整理选中的顶层文本，读取与提交都要传 true"),
  })
  .strict();

const tickets = new ReadTickets();
const palette = [
  [new Color(191, 219, 254), new Color(239, 246, 255)],
  [new Color(187, 247, 208), new Color(240, 253, 244)],
  [new Color(254, 215, 170), new Color(255, 247, 237)],
  [new Color(233, 213, 255), new Color(250, 245, 255)],
  [new Color(254, 205, 211), new Color(255, 241, 242)],
];

export async function classifyCanvas(
  project: Project,
  input: Record<string, unknown>,
  readOnly: boolean,
  recentNumbers?: ReadonlyMap<string, string>,
) {
  const args = classificationSchema.parse(input);
  const manager = project.stageManager;
  const entities = manager.getEntities();
  if (args.interval) {
    if (readOnly) throw new Error("Read-only");
    if (Object.keys(args).some((key) => key !== "interval" && key !== "selectedOnly"))
      throw new Error("数字区间分类只传 interval 和 selectedOnly。");
    if (!args.selectedOnly && !recentNumbers?.size)
      throw new Error(
        "本会话没有可确认的新建数字批次。请选中数字，发送「把选中的数字进行分类，0-100一组，100-200一组，以此类推」，按需调整区间。",
      );
  }
  const nodes = entities.filter(
    (node): node is TextNode =>
      node instanceof TextNode &&
      (!args.selectedOnly || node.isSelected) &&
      (!args.interval || args.selectedOnly || recentNumbers?.get(node.uuid) === node.text) &&
      !node.parentSection &&
      !node.isHiddenBySectionCollapse &&
      !node.nearestLockedAncestorSection &&
      !manager.isHiddenByBranchCollapse?.(node),
  );
  if (args.interval) {
    const count = args.selectedOnly ? manager.getSelectedStageObjects().length : recentNumbers!.size;
    if (nodes.length !== count || nodes.length < 2 || nodes.length > 200)
      throw new Error("数字批次不完整或包含不可移动的对象，未分组。请重新选中 2–200 个独立数字节点。");
    return { ...(await groupNumbers(project, nodes, args.interval)) };
  }
  if (nodes.length > 120 && !args.ticket && !args.groups && !args.root) {
    const selected = nodes.filter((n) => n.isSelected).length;
    return {
      projectId: project.id,
      scopeRequired: true,
      eligible: nodes.length,
      selected,
      recentNumbers: recentNumbers?.size,
      next: "导图分类每批最多 120 个顶层文本。已明确选区可用 selectedOnly:true 读取和提交。否则用 get_all_nodes 按 nextOffset 分页读取，选定目标后调用 select_objects({projectId,refs,clearOthers:true})。按数字分组无需导图标题，可直接用 interval。",
    };
  }
  if (nodes.length < 3 || nodes.length > 120)
    throw new Error(
      `当前范围有 ${nodes.length} 个可编辑顶层文本，导图分类每批需 3–120 个。请用 select_objects 选定目标后传 selectedOnly:true。数字分组直接传 interval:{start:0,step:100}。`,
    );
  const moving = new Set(nodes.map((n) => n.uuid));
  const fixed = entities.filter((n) => !moving.has(n.uuid) && !n.parentSection);
  const obstacles = fixed.map((n) => n.collisionBox.getRectangle().clone());
  const rects = nodes.map((n) => n.collisionBox.getRectangle().clone());
  const allEdges = manager.getEdges();
  const edges = allEdges.filter((e) => moving.has(e.source.uuid) && moving.has(e.target.uuid));
  const signature = JSON.stringify([
    !!args.selectedOnly,
    fixed.map((n, i) => [n.uuid, obstacles[i].location, obstacles[i].size]),
    nodes.map((n, i) => [
      n.uuid,
      n.text,
      rects[i].left,
      rects[i].top,
      rects[i].width,
      rects[i].height,
      n.color.toArray(),
    ]),
    allEdges.map((e) => [e.uuid, e.source.uuid, e.target.uuid, e.sourceRectangleRate, e.targetRectangleRate]),
  ]);
  if (!args.ticket && !args.groups && !args.root) {
    const id = tickets.issue(project, signature);
    const sources = new Set(edges.map((e) => e.source.uuid));
    const targets = new Set(edges.map((e) => e.target.uuid));
    const roots = nodes.filter((n) => sources.has(n.uuid) && !targets.has(n.uuid));
    const center = roots.length === 1 ? roots[0] : nodes[0];
    const root = nodes.indexOf(center) + 1;
    return {
      ticket: id,
      skipped: entities.length - nodes.length,
      selectedOnly: !!args.selectedOnly,
      root,
      centerText: center.text,
      nodes: nodes.flatMap((n, i) => (n === center ? [] : [[i + 1, n.text]])),
      links: edges.map((e) => [nodes.findIndex((n) => n === e.source) + 1, nodes.findIndex((n) => n === e.target) + 1]),
      next: `保留中心 root=${root}，只需把 nodes 中的编号各用一次。直接提交 classify_canvas({ticket:"${id}",selectedOnly:${!!args.selectedOnly},root:${root},groups:[[类别编号,成员编号,...],...]})。`,
    };
  }
  if (readOnly) throw new Error("Read-only");
  tickets.check(project, args.ticket, signature, "请保持 selectedOnly 一致，重新读取 classify_canvas 后再提交。");
  if (!args.root || !args.groups) throw new Error("缺少 root 或 groups。");
  const ids = [args.root, ...args.groups.flat()];
  if (ids.length !== nodes.length || new Set(ids).size !== nodes.length || ids.some((i) => i > nodes.length))
    throw new Error("请将所有节点编号恰好使用一次，包括中心和分类标题。");
  const root = args.root - 1;
  const groups = args.groups.map(([header, ...items]) => ({ header: header - 1, items: items.map((i) => i - 1) }));
  const pairs = groups.flatMap(({ header, items }) => [[root, header], ...items.map((i) => [header, i])]);
  const missing = new Map(pairs.map(([a, b]) => [nodes[b].uuid, nodes[a].uuid]));
  for (const edge of edges) {
    if (missing.get(edge.target.uuid) !== edge.source.uuid)
      throw new Error("已有连线与分类冲突，已保留原图。请确认是否要替换现有关系。");
    missing.delete(edge.target.uuid);
  }
  const rootRect = rects[root];
  const headerX = rootRect.right + 170;
  const itemX = headerX + Math.max(...groups.map((g) => rects[g.header].width)) + 170;
  const plans = new Map<number, { point: Vector; color: Color }>();
  plans.set(root, { point: rootRect.location.clone(), color: new Color(30, 58, 138) });
  const gap = 24;
  const padding = args.frames ? Section.AUTO_PADDING : 0;
  const titleHeight = args.frames ? 50 : 0;
  const groupGap = 2 * (gap + padding) + titleHeight;
  const heights = groups.map(({ header, items }) =>
    Math.max(rects[header].height, items.reduce((sum, i) => sum + rects[i].height, 0) + gap * (items.length - 1)),
  );
  const total = heights.reduce((sum, h) => sum + h, 0) + groupGap * (groups.length - 1);
  let top = rootRect.top + (rootRect.height - total) / 2;
  const minY = top - padding - titleHeight - gap;
  const maxY = top + total + padding + gap;
  groups.forEach(({ header, items }, g) => {
    const [groupColor, leafColor] = palette[g % palette.length];
    plans.set(header, { point: new Vector(headerX, top + (heights[g] - rects[header].height) / 2), color: groupColor });
    const itemHeight = items.reduce((sum, i) => sum + rects[i].height + gap, -gap);
    let y = top + (heights[g] - itemHeight) / 2;
    for (const i of items) {
      plans.set(i, { point: new Vector(itemX, y), color: leafColor });
      y += rects[i].height + gap;
    }
    top += heights[g] + groupGap;
  });
  // Keep the root in place and shift the two right-hand columns together past obstacles.
  const right = Math.max(...Array.from(plans, ([i, p]) => p.point.x + rects[i].width));
  let shift = 0;
  for (const r of obstacles.sort((a, b) => a.left - b.left)) {
    if (r.bottom < minY || r.top > maxY || r.right + gap + padding <= headerX + shift) continue;
    if (r.left >= right + shift + gap + padding) break;
    shift = r.right + gap + padding - headerX;
  }
  for (const [i, plan] of plans) if (i !== root) plan.point.x += shift;
  const beforeColors = nodes.map((n) => n.color);
  const content = nodes.map((n) => [n.uuid, n.text] as const);
  const oldEdges = new Set(allEdges);
  const frames: Section[] = [];
  const anchors = edges.map((edge) => ({ edge, source: edge.sourceRectangleRate, target: edge.targetRectangleRate }));
  const touch = (node: TextNode) => {
    project.docCommandBus?.markGeometryDirty(node);
    project.docCommandBus?.markStyleDirty(node);
  };
  try {
    for (const [i, plan] of plans) {
      const node = nodes[i];
      node.moveTo(plan.point);
      if (args.color !== false && node.color.a === 0) node.color = plan.color.clone();
      touch(node);
    }
    for (const edge of edges) {
      edge.sourceRectangleRate = new Vector(0.99, 0.5);
      edge.targetRectangleRate = new Vector(0.01, 0.5);
      project.docCommandBus?.markEdgeStyleDirty(edge);
    }
    for (const [a, b] of pairs) {
      if (missing.has(nodes[b].uuid))
        project.nodeConnector.connectConnectableEntity(nodes[a], nodes[b], "", [0.01, 0.5], [0.99, 0.5], true);
    }
    if (args.frames) {
      for (const { header, items } of groups) {
        const frame = new Section(project, { text: nodes[header].text, borderStyle: "dashed" });
        manager.add(frame, true);
        frames.push(frame);
        for (const i of [header, ...items]) {
          if (!project.sectionInOutManager.attachEntityToSection(nodes[i], frame))
            throw new Error("分组关系未生效，已恢复原图。");
        }
        frame.adjustLocationAndSize();
      }
    }
    manager.updateReferences({ skipSectionAdjust: true });
    const actual = new Map(manager.getEntities().map((n) => [n.uuid, n]));
    if (content.some(([id, text], i) => actual.get(id) !== nodes[i] || nodes[i].text !== text))
      throw new Error("分类后节点内容校验失败。");
    const after = manager.getEdges().filter((e) => moving.has(e.source.uuid) && moving.has(e.target.uuid));
    const parents = new Map(after.map((e) => [e.target.uuid, e.source.uuid]));
    if (after.length !== pairs.length || pairs.some(([a, b]) => parents.get(nodes[b].uuid) !== nodes[a].uuid))
      throw new Error("连线校验未通过，已恢复原图。");
    const placed = nodes.map((n) => n.collisionBox.getRectangle());
    if (
      placed.some(
        (r, i) =>
          placed.slice(i + 1).some((other) => r.isCollideWith(other)) ||
          (i !== root && obstacles.some((other) => r.isCollideWith(other))),
      )
    )
      throw new Error("节点重叠，已恢复原图。");
    const frameRects = frames.map((f) => f.collisionBox.getRectangle());
    if (
      frameRects.some((rect, i) =>
        [placed[root], ...obstacles, ...frameRects.slice(i + 1)].some((r) => r.isCollideWith(rect)),
      )
    )
      throw new Error("分组框重叠，已恢复原图。");
    placed.push(...frameRects);
    const left = Math.min(...placed.map((r) => r.left)) - 60;
    const upper = Math.min(...placed.map((r) => r.top)) - 60;
    project.camera.resetByRectangle(
      new Rectangle(
        new Vector(left, upper),
        new Vector(
          Math.max(...placed.map((r) => r.right)) - left + 60,
          Math.max(...placed.map((r) => r.bottom)) - upper + 60,
        ),
      ),
    );
    project.historyManager.recordStep();
  } catch (error) {
    for (const frame of frames) {
      for (const child of [...frame.children]) project.sectionInOutManager.entityDropParent(child, false);
      manager.delete(frame);
    }
    for (const { edge, source, target } of anchors) {
      edge.sourceRectangleRate = source;
      edge.targetRectangleRate = target;
      project.docCommandBus?.markEdgeStyleDirty(edge);
    }
    for (const edge of manager.getEdges()) if (!oldEdges.has(edge)) manager.delete(edge);
    nodes.forEach((node, i) => {
      node.moveTo(rects[i].location);
      node.color = beforeColors[i];
      touch(node);
    });
    manager.updateReferences({ skipSectionAdjust: true });
    throw error;
  }
  tickets.consume(project, args.ticket);
  await project.docCommandBus?.flush();
  return {
    success: true,
    center: nodes[root].text,
    groups: groups.map((g) => [nodes[g.header].text, g.items.length]),
    frames: frames.map((f) => f.uuid),
    nodes: nodes.length,
    skipped: entities.length - nodes.length,
    edges: pairs.length,
    overlaps: 0,
    verified: true,
    message: "已校验节点、文字、连线与包围盒。视觉效果请按需用截图复核。",
  };
}

async function groupNumbers(project: Project, nodes: TextNode[], { start, step, end }: z.infer<typeof intervalSchema>) {
  const stage = project.stageManager;
  const moving = new Set(nodes.map((node) => node.uuid));
  if (stage.getEdges().some((edge) => moving.has(edge.source.uuid) || moving.has(edge.target.uuid)))
    throw new Error("数字包含已有连线，未移动。请只选择独立数字节点。");
  const items = nodes
    .map((node) => {
      const value = Number(node.text.trim());
      if (!/^-?\d+$/.test(node.text.trim()) || !Number.isSafeInteger(value) || value < start)
        throw new Error("存在非整数或小于起点的数字，未分组。请核对范围。");
      return { node, value, box: node.collisionBox.getRectangle().clone() };
    })
    .sort((a, b) => a.value - b.value);
  const max = items[items.length - 1].value;
  const upper = end ?? start + Math.max(1, Math.ceil((max - start) / step)) * step;
  const span = upper - start;
  if (
    !Number.isSafeInteger(upper) ||
    !Number.isSafeInteger(span) ||
    upper < max ||
    span <= 0 ||
    span % step ||
    span / step > 30
  )
    throw new Error("区间需等宽、覆盖所有数字且不超过 30 组。最后一组包含上限。");
  const bins = Array.from({ length: span / step }, () => [] as typeof items);
  for (const item of items) bins[Math.min(bins.length - 1, Math.floor((item.value - start) / step))].push(item);
  const intervals = bins.map((bin, i) => ({
    from: start + i * step,
    to: start + (i + 1) * step,
    count: bin.length,
  }));
  const padding = Section.AUTO_PADDING;
  const gap = 24;
  const cellWidth = Math.max(...items.map((item) => item.box.width)) + gap;
  const cellHeight = Math.max(...items.map((item) => item.box.height)) + gap;
  const columns = Math.min(6, Math.ceil(Math.sqrt(Math.max(...bins.map((bin) => bin.length)))));
  const groups = bins.flatMap((bin, i) => {
    if (!bin.length) return [];
    const { from, to } = intervals[i];
    // Dashed frames keep the title above the numbers even at overview zoom.
    const frame = new Section(project, {
      text: `${from}–${to}（${bin.length}个）`,
      color: palette[i % palette.length][0].clone(),
      borderStyle: "dashed",
    });
    return [{ bin, frame }];
  });
  const across = Math.min(5, Math.ceil(Math.sqrt(groups.length * 1.6)));
  const width = Math.max(columns * cellWidth + padding * 2, ...groups.map((g) => g.frame.rectangle.width)) + 64;
  const height = Math.max(...groups.map((g) => Math.ceil(g.bin.length / columns))) * cellHeight + padding * 2 + 50 + 64;
  const w = Math.min(groups.length, across) * width;
  const h = Math.ceil(groups.length / across) * height;
  let left = Math.min(...items.map((item) => item.box.left));
  const top = Math.min(...items.map((item) => item.box.top));
  const obstacles = stage
    .getEntities()
    .filter((n) => !moving.has(n.uuid) && !n.parentSection)
    .map((n) => n.collisionBox.getRectangle().clone())
    .sort((a, b) => a.left - b.left);
  for (const rect of obstacles) {
    if (rect.left > left + w) break;
    if (rect.right >= left && rect.bottom >= top && rect.top <= top + h) left = rect.right + 64;
  }
  const added: Section[] = [];
  try {
    for (const [i, { bin, frame }] of groups.entries()) {
      const x = left + (i % across) * width + padding;
      const y = top + Math.floor(i / across) * height + padding + 50;
      stage.add(frame, true);
      added.push(frame);
      for (const [j, { node, box }] of bin.entries()) {
        node.moveTo(
          new Vector(
            x + (j % columns) * cellWidth + (cellWidth - box.width) / 2,
            y + Math.floor(j / columns) * cellHeight + (cellHeight - box.height) / 2,
          ),
        );
        project.docCommandBus?.markGeometryDirty(node);
        if (!project.sectionInOutManager.attachEntityToSection(node, frame)) throw new Error("分组失败。");
      }
      frame.adjustLocationAndSize();
    }
    stage.updateReferences({ skipSectionAdjust: true });
    const occupied = [...obstacles];
    for (const { bin, frame } of groups) {
      const rect = frame.rectangle;
      if (
        occupied.some((other) => rect.isCollideWith(other)) ||
        frame.children.length !== bin.length ||
        bin.some(({ node, value }) => node.parentSection !== frame || Number(node.text) !== value)
      )
        throw new Error("分组位置或成员校验失败，已恢复原图。");
      occupied.push(rect);
    }
    project.camera.resetByRectangle(new Rectangle(new Vector(left - 32, top - 32), new Vector(w + 32, h + 32)));
    project.historyManager.recordStep();
  } catch (error) {
    for (const frame of added) {
      for (const child of [...frame.children]) project.sectionInOutManager.entityDropParent(child, false);
      stage.delete(frame);
    }
    for (const { node, box } of items) {
      node.moveTo(box.location);
      project.docCommandBus?.markGeometryDirty(node);
    }
    stage.updateReferences({ skipSectionAdjust: true });
    throw error;
  }
  await project.docCommandBus?.flush();
  return { success: true, nodes: nodes.length, intervals, upper, frames: added.map((f) => f.uuid), verified: true };
}
