import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import type { HeaderTableNode } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { ImageNode } from "@/core/stage/stageObject/entity/ImageNode";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import z from "zod/v4";
import type { Review } from "./FastEdits";

const title = z.string().max(1000);
const labels = z.array(title).min(1).max(200);
const index = z.number().int().positive().max(10000);
const cell = z.strictObject({
  row: index,
  column: index,
  part: z.int().min(0).max(3).optional().describe("拆分格内从左到右、从上到下，编号从0开始"),
  text: z.string().max(10000),
});
const axis = z.enum(["row", "column"]);
const dimension = z.int().min(1).max(2);
export const headerSchema = z.strictObject({
  id: z.string().min(1).optional(),
  ticket: z.string().min(1).optional(),
  from: z.string().trim().min(1).max(1000).optional().describe("复制思维导图。传中心标题、UUID 或 selected"),
  create: z.strictObject({ title, rows: labels, columns: labels }).optional(),
  title: title.optional(),
  appendRows: labels.optional(),
  appendColumns: labels.optional(),
  structure: z
    .array(
      z.discriminatedUnion("op", [
        z.strictObject({ op: z.literal("insert"), axis, index, title }),
        z.strictObject({ op: z.literal("move"), axis, index, to: index }),
        z.strictObject({ op: z.literal("removeEmpty"), axis, index }),
      ]),
    )
    .min(1)
    .max(100)
    .optional()
    .describe("先追加，再按顺序插入、移动或删除空行列，最后按新编号填内容。"),
  splits: z
    .array(z.strictObject({ row: index, column: index, rows: dimension, columns: dimension }))
    .min(1)
    .max(100)
    .optional()
    .describe("拆分空单元格，最多2×2，1×1合并空格"),
  headers: z
    .array(
      z.strictObject({
        axis,
        index,
        title: title.optional(),
        size: z.number().min(44).max(10000).optional(),
      }),
    )
    .min(1)
    .max(200)
    .optional(),
  cells: z.array(cell).min(1).max(1000).optional(),
  borderStyle: z.enum(["solid", "dashed", "none"]).optional(),
});

export function headerInfo(t: HeaderTableNode) {
  return {
    id: t.uuid,
    title: t.grid.title,
    rowCount: t.grid.rows.length - 1,
    columnCount: t.grid.columns.length - 1,
    tool: "header_table",
  };
}

function treeIndex(project: Project) {
  const stage = project.stageManager;
  const incoming = new Map<string, number>();
  const children = new Map<string, TextNode[]>();
  const mixed = new Set<string>();
  for (const { source, target } of stage.getEdges()) {
    incoming.set(target.uuid, (incoming.get(target.uuid) ?? 0) + 1);
    if (!(target instanceof TextNode)) {
      mixed.add(source.uuid);
      continue;
    }
    const list = children.get(source.uuid) ?? [];
    list.push(target);
    children.set(source.uuid, list);
  }
  const members = new Set(stage.getHeaderTables().flatMap((t) => t.grid.members.map((m) => m.uuid)));
  const roots = stage
    .getEntities()
    .filter(
      (n): n is TextNode =>
        n instanceof TextNode && children.has(n.uuid) && !incoming.has(n.uuid) && !members.has(n.uuid),
    );
  return { roots, children, incoming, mixed, members };
}

function copyTree(project: Project, from: string, selectionOnly: boolean) {
  const stage = project.stageManager;
  const { roots, children, incoming, mixed, members } = treeIndex(project);
  const query = from.toLowerCase();
  let matches = roots.filter((n) =>
    from === "selected" ? n.isSelected : n.uuid === from || n.text.trim().toLowerCase() === query,
  );
  if (!matches.length && /^(?:刚才的|刚生成的|这张|这个)?(?:思维)?导图$/.test(query)) {
    const selected = roots.filter((n) => n.isSelected);
    matches = selected.length ? selected : roots;
  }
  if (!matches.length && from !== "selected") {
    const tokens = query.replace(/(?:的)?思维导图$/, "").match(/[a-z0-9]+|[\u4e00-\u9fff]+/g);
    if (tokens?.length) matches = roots.filter((n) => tokens.every((word) => n.text.toLowerCase().includes(word)));
  }
  if (matches.length !== 1)
    throw new Error(
      "找不到唯一导图中心。用 header_table({}) 查看 mindMaps 后传中心 UUID，或选中中心用 from:'selected'。",
    );
  const root = matches[0];
  const seen = new Set<TextNode>();
  function visit(n: TextNode): TextNode[] {
    if (
      seen.size >= 201 ||
      seen.has(n) ||
      mixed.has(n.uuid) ||
      (incoming.get(n.uuid) ?? 0) > 1 ||
      members.has(n.uuid) ||
      n.isHiddenBySectionCollapse ||
      stage.isHiddenByBranchCollapse(n) ||
      n.nearestLockedAncestorSection ||
      (selectionOnly && !n.isSelected)
    )
      throw new Error("仅支持范围内可见、无共享分支的文本导图，最多 201 个节点。");
    seen.add(n);
    return (children.get(n.uuid) ?? []).sort((a, b) => a.rectangle.center.y - b.rectangle.center.y);
  }
  function leaves(n: TextNode, path: string[]): string[] {
    const next = visit(n);
    const parts = [...path, n.text];
    return next.length ? next.flatMap((child) => leaves(child, parts)) : [parts.join(" › ")];
  }
  const headings = visit(root);
  const lines = headings.map((n) => visit(n).flatMap((child) => leaves(child, [])));
  const columns = Array.from({ length: Math.max(1, ...lines.map((row) => row.length)) }, (_, i) => "要点" + (i + 1));
  return {
    create: { title: root.text, rows: headings.map((n) => n.text), columns },
    cells: lines.flatMap((line, r) => line.map((text, c) => ({ row: r + 1, column: c + 1, text }))),
    bounds: Rectangle.getBoundingRectangle([...seen].map((n) => n.rectangle)),
    count: seen.size,
  };
}

const tickets = new WeakMap<HeaderTableNode, { ticket: string; revision: number; expires: number }>();
function read(t: HeaderTableNode, p: Project) {
  const ticket = crypto.randomUUID();
  tickets.set(t, { ticket, revision: p.stageRevision, expires: Date.now() + 120000 });
  return {
    ...headerInfo(t),
    ticket,
    borderStyle: t.borderStyle,
    rows: t.grid.rows.slice(1),
    columns: t.grid.columns.slice(1),
    activeCell: t.activeCell,
    selectedHeaders: t.selectedHeaders,
    splits: t.grid.splits,
    cells: t.grid.members.map((m) => {
      const n = p.stageManager.get(m.uuid);
      return { ...m, text: n instanceof TextNode ? n.text : undefined, textCell: n instanceof TextNode };
    }),
  };
}

export async function headerTable(
  p: Project,
  input: Record<string, unknown>,
  review: Review,
  valid: () => boolean,
  selectionOnly = false,
) {
  const args = headerSchema.parse(input);
  const { id, from, create, ticket, headers, appendRows, appendColumns, borderStyle } = args;
  const stage = p.stageManager;
  const revision = p.stageRevision;
  const current = stage.getHeaderTables().find((t) => t.uuid === id);
  if (id && !current) throw new Error("找不到该表头节点，请用 header_table({}) 读取 id。");
  if (!Object.keys(args).some((k) => k !== "id")) {
    if (current) return read(current, p);
    return {
      headerTables: stage.getHeaderTables().map(headerInfo),
      mindMaps: treeIndex(p)
        .roots.slice(0, 100)
        .map((n) => ({ id: n.uuid, title: n.text })),
    };
  }
  if (Settings.viewerMode) throw new Error("Read-only");
  if (
    [id, from, create].filter(Boolean).length !== 1 ||
    (!current && ticket) ||
    (from && (args.cells || headers || appendRows || appendColumns || args.structure || args.splits))
  )
    throw new Error("请选择 from 复制导图、create 新建或 id 和 ticket 修改其中一种操作，复制后再改行列和内容。");
  const check = () => {
    if (!valid() || p.stageRevision !== revision || Settings.viewerMode)
      throw new Error("目标画布或选区已变化，未写入。");
    if (current) {
      const token = tickets.get(current);
      if (
        !token ||
        token.ticket !== ticket ||
        token.expires < Date.now() ||
        token.revision !== revision ||
        stage.get(current.uuid) !== current
      )
        throw new Error("表头节点已变化或凭证失效，请重新用 {id} 读取 ticket。");
    }
  };
  check();
  const { HeaderTableNode } = await import("@/core/stage/stageObject/entity/HeaderTableNode");
  check();
  const tree = from ? copyTree(p, from, selectionOnly) : undefined;
  const source = tree?.create ?? create;
  const cells: z.infer<typeof cell>[] = tree?.cells ?? args.cells ?? [];
  const grid: HeaderTableNode["grid"] = current
    ? structuredClone(current.grid)
    : {
        title: source!.title,
        rows: [{ title: "", size: 64 }],
        columns: [{ title: "", size: 160 }],
        members: [],
      };
  if (
    current &&
    (current.isHiddenBySectionCollapse ||
      current.nearestLockedAncestorSection ||
      stage.isHiddenByBranchCollapse(current))
  )
    throw new Error("不能修改隐藏或锁定的表头节点。");
  if (args.title !== undefined) grid.title = args.title;
  if (borderStyle) grid.borderStyle = borderStyle;
  for (const label of [...(source?.rows ?? []), ...(appendRows ?? [])]) grid.rows.push({ title: label, size: 100 });
  for (const label of [...(source?.columns ?? []), ...(appendColumns ?? [])])
    grid.columns.push({ title: label, size: 220 });
  for (const action of args.structure ?? []) {
    const { axis, index } = action;
    const entries = axis === "row" ? grid.rows : grid.columns;
    const order = entries.map((_, i) => i);
    if (action.op === "insert") {
      if (index > entries.length) throw new Error("插入位置越界。");
      order.splice(index, 0, -1);
      entries.splice(index, 0, { title: action.title, size: axis === "row" ? 100 : 220 });
    } else {
      if (!entries[index]) throw new Error("行列编号越界。");
      if (action.op === "removeEmpty") {
        if (
          entries.length <= 2 ||
          grid.members.some((m) => m[axis] === index) ||
          grid.splits?.some((m) => m[axis] === index)
        )
          throw new Error("只能删除未拆分且没有成员的空行列，至少保留一行一列。");
        entries.splice(index, 1);
        order.splice(index, 1);
      } else {
        if (!entries[action.to]) throw new Error("移动位置越界。");
        entries.splice(action.to, 0, ...entries.splice(index, 1));
        order.splice(action.to, 0, ...order.splice(index, 1));
      }
    }
    const remap = new Map(order.map((prev, next) => [prev, next]));
    for (const address of [...grid.members, ...(grid.splits ?? [])]) address[axis] = remap.get(address[axis])!;
  }
  for (const s of args.splits ?? []) {
    const same = (m: { row: number; column: number }) => m.row === s.row && m.column === s.column;
    if (!grid.rows[s.row] || !grid.columns[s.column] || grid.members.some(same))
      throw new Error("仅可拆分、合并网格范围内的空单元格。");
    grid.splits = (grid.splits ?? []).filter((old) => !same(old));
    if (s.rows * s.columns > 1) grid.splits.push(s);
  }
  if (
    grid.rows.length > 10001 ||
    grid.columns.length > 10001 ||
    (grid.rows.length - 1) * (grid.columns.length - 1) > 10000
  )
    throw new Error("表头节点最多 10000 格。");
  for (const h of headers ?? []) {
    const entry = (h.axis === "row" ? grid.rows : grid.columns)[h.index];
    if (!entry || (h.title === undefined && !h.size)) throw new Error("请指定存在的行列及新标题或尺寸。");
    if (h.title !== undefined) entry.title = h.title;
    if (h.size) {
      entry.size = h.size;
      delete entry.minimum;
    }
  }
  const originals = grid.members.map((m, i) => {
    const n = stage.get(m.uuid);
    if (
      !(n instanceof TextNode || n instanceof ImageNode) ||
      n.nearestLockedAncestorSection ||
      n.isHiddenBySectionCollapse ||
      stage.isHiddenByBranchCollapse(n) ||
      stage.tableFor(n) !== current
    )
      throw new Error("表内含不支持、锁定或不可用的成员，未修改。");
    const point = n.collisionBox.getRectangle().location.clone();
    const offset = point.subtract(current!.bounds(current!.grid.members[i]).location);
    return {
      n,
      m,
      point,
      offset,
      original: n instanceof TextNode ? { node: n, text: n.text, runs: n.textRuns } : undefined,
    };
  });
  const updates = new Map<TextNode, string>();
  const added: TextNode[] = [];
  const used = new Set<string>();
  for (const { row, column, text, part } of cells) {
    const key = row + "/" + column + "/" + (part ?? 0);
    const same = (m: { row: number; column: number }) => m.row === row && m.column === column;
    const split = grid.splits?.find(same);
    if (split ? part === undefined || part >= split.rows * split.columns : !!part)
      throw new Error("请检查拆分格 part 编号，从 0 开始。");
    const members = grid.members.filter((m) => same(m) && (m.part ?? 0) === (part ?? 0));
    if (!grid.rows[row] || !grid.columns[column] || used.has(key) || members.length > 1)
      throw new Error("单元格 " + key + " 越界、重复或包含多个节点。请检查行列号，均从 1 开始。");
    used.add(key);
    const old = originals.find((o) => o.n.uuid === members[0]?.uuid);
    if (old) {
      if (!(old.n instanceof TextNode)) throw new Error("不能用文本覆盖图片。");
      if (p.syncAssociationManager.getSyncSiblings(old.n).length) throw new Error("不能单独改写同步节点。");
      if (old.n.text !== text) updates.set(old.n, text);
    } else {
      const n = new TextNode(p, { text });
      added.push(n);
      grid.members.push({ row, column, ...(part ? { part } : {}), uuid: n.uuid });
    }
  }
  if (current && !updates.size && JSON.stringify(current.grid) === JSON.stringify(grid))
    return { ...read(current, p), updated: 0 };
  // Measure headers without live members. Native resize would otherwise move existing nodes during preview.
  const plan = new HeaderTableNode(p, { grid: { ...grid, members: [] } });
  for (const [i, entry] of grid.rows.entries()) plan.resize("row", i, entry.size, true);
  for (const [i, entry] of grid.columns.entries()) plan.resize("column", i, entry.size, true);
  grid.rows = plan.grid.rows;
  grid.columns = plan.grid.columns;
  const table = current ?? plan;
  const prior = table.grid;
  const oldBounds = table.rectangle;
  const rendered = p.getService?.("renderer") && p.getService("camera") && p.renderer.w && p.renderer.h;
  const center = rendered ? p.renderer.getCoverWorldRectangle().center : Vector.getZero();
  const origin =
    current?.origin ??
    (tree ? new Vector(tree.bounds.right + 120, tree.bounds.top) : center.subtract(plan.rectangle.size.multiply(0.5)));
  const own = new Set([table.uuid, ...grid.members.map((m) => m.uuid)]);
  const obstacles = stage
    .getEntities()
    .filter((n) => !own.has(n.uuid))
    .map((n) => n.collisionBox.getRectangle());
  const overlaps = (a: Rectangle, b: Rectangle) =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  if (!(await review("header_table", p.title + "\n" + grid.title + "\n" + JSON.stringify(args, null, 2))))
    throw new Error("Cancelled by user");
  check();
  const inserted: (TextNode | HeaderTableNode)[] = [];
  try {
    table.restore(origin, grid);
    if (!current) {
      stage.add(table, true);
      inserted.push(table);
    }
    for (const [n, text] of updates) n.rename(text);
    originals.forEach(({ n, m, offset }) => n.moveTo(table.bounds(m).location.add(offset)));
    for (const [i, n] of added.entries()) {
      n.moveTo(table.bounds(grid.members[originals.length + i]).location.add(Vector.same(12)));
      stage.add(n, true);
      inserted.push(n);
    }
    table.fitContents();
    if (!current) {
      for (const other of obstacles.sort((a, b) => a.left - b.left)) {
        if (overlaps(table.rectangle, other)) table.move(new Vector(other.right + 80 - table.rectangle.left, 0));
      }
    } else if (obstacles.some((r) => overlaps(table.rectangle, r) && !overlaps(oldBounds, r)))
      throw new Error("扩展表格会遮挡其它节点，请先留出空间。");
    for (const { n } of originals) p.docCommandBus?.markGeometryDirty(n);
    p.docCommandBus?.markSemanticDirty(table);
    p.docCommandBus?.markGeometryDirty(table);
    stage.updateReferences();
    p.stageTable.notifyChange();
    p.historyManager.recordStep();
  } catch (error) {
    for (const n of inserted.reverse()) stage.delete(n);
    if (current) {
      current.restore(origin, prior);
      for (const { n, point, original } of originals) {
        if (original && original.node.text !== original.text) {
          original.node.rename(original.text);
          original.node.textRuns = original.runs;
        }
        n.moveTo(point);
      }
      stage.updateReferences();
    }
    throw error;
  }
  if (current) tickets.delete(current);
  await p.docCommandBus?.flush();
  if (!current && rendered && valid()) p.camera.resetByRectangle(Rectangle.getBoundingRectangle([table.rectangle], 48));
  return {
    ...headerInfo(table),
    uuid: table.uuid,
    updated: 1 + added.length + updates.size,
    sourceCount: tree?.count,
    cellCount: table.grid.members.length,
    message: current ? "已更新表头节点。" : "已新建独立表头节点，保留原内容。",
  };
}
