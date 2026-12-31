import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import { WorkspaceManager, type WorkspaceNode } from "@/core/service/workspace/WorkspaceManager";
import { copyWorkspaceNode, moveWorkspaceNode, renameWorkspaceNode } from "@/core/service/workspace/WorkspacePageOps";
import { WorkspaceClient } from "@/core/sqlite/WorkspaceClient";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { formatText } from "@/core/stage/stageObject/entity/TextFormatting";
import type { TableCellValue, TableColumnSchema } from "@/types/table";
import { Color, Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { layoutPositions } from "./CanvasDesign";
import z from "zod/v4";
import type { TableDataSource } from "../stageTableService/TableDataSource";
import type { TableSelectionState } from "@/components/stage-table-selection-store";
import { tableSignature } from "../stageTableService/TablePanelContext";
import { ReadTickets } from "./ReadTickets";
import { PathString } from "@/utils/pathString";

const ticket = z.string().min(1).optional();
const canvasPageSize = 200;
const workspacePageSize = 50;
const rowIds = z.array(z.number().int().positive()).min(1).max(200);
const name = z.string().trim().min(1);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);
const textStyle = z
  .object({
    fontFamily: z.string().max(128).optional(),
    fontWeight: z
      .string()
      .regex(/^(normal|bold|[1-9]00|)$/)
      .optional(),
    size: z.number().int().min(1).max(4096).optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    strikethrough: z.boolean().optional(),
    hyperlink: z
      .string()
      .max(4096)
      .refine((s) => !s || PathString.isNodeLink(s))
      .optional(),
  })
  .strict()
  .refine((style) => Object.keys(style).length > 0);
const design = {
  style: textStyle.optional(),
  borderStyle: z.enum(["solid", "dashed", "none"]).optional(),
  ranges: z
    .array(
      z.object({ from: z.number().int().nonnegative(), to: z.number().int().positive(), style: textStyle }).strict(),
    )
    .min(1)
    .max(100)
    .optional()
    .describe("对修改后的文字按 UTF-16 偏移设置局部样式，[from,to)"),
};
const editNodes = z
  .object({
    ticket,
    selectedOnly: z.boolean().optional().describe("只改选中节点时，读取和提交都传 true"),
    apply: z
      .object({
        scope: z.enum(["selected", "all"]),
        ...design,
        find: z.string().min(1).optional(),
        replacement: z.string().optional(),
        prefix: z.string().optional(),
        suffix: z.string().optional(),
        color: hex.optional(),
        dx: z.number().optional(),
        dy: z.number().optional(),
      })
      .strict()
      .optional()
      .describe("一次完成统一操作。find 为字面子串，replacement 替换全部匹配。无需先读。"),
    changes: z
      .array(
        z
          .object({
            ids: rowIds,
            ...design,
            text: z.string().optional(),
            color: hex.optional(),
            dx: z.number().optional(),
            dy: z.number().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(200)
      .optional(),
  })
  .strict();
const editTable = z
  .object({
    ticket,
    selectedOnly: z
      .boolean()
      .default(false)
      .describe("仅写入发送时选中的行、列或单元格。读写均传 true，行号仍是筛选后本页编号。"),
    offset: z
      .number()
      .int()
      .nonnegative()
      .default(0)
      .describe("读取下一页用 {offset:nextOffset}，不传 ticket。写入传本页的 offset 和 ticket。"),
    add: z
      .array(
        z
          .object({
            name,
            type: z.enum(["text", "number", "date", "select", "multi_select"]),
            options: z.array(name).max(100).optional(),
          })
          .strict(),
      )
      .max(12)
      .optional(),
    rename: z.record(name, name).optional().describe("旧列名到新列名"),
    updates: z
      .array(
        z
          .object({
            rows: rowIds,
            cells: z.record(name, z.union([z.string(), z.number(), z.array(z.string()), z.null()])),
          })
          .strict(),
      )
      .min(1)
      .max(canvasPageSize)
      .optional(),
  })
  .strict();
const organizeTree = z
  .object({
    ticket,
    folders: z.array(name).max(20).optional().describe("相对路径，先列父目录再列子目录"),
    pages: z.array(name).max(20).optional().describe("新建空白页，含 .prg 后缀"),
    moveDirectPages: z
      .strictObject({ from: name, to: name })
      .optional()
      .describe("只移动 from 目录直属散落页面，不含子目录。需先读 ticket，根目录用 ."),
    copies: z
      .array(z.object({ paths: z.array(name).min(1).max(50), to: name }).strict())
      .max(50)
      .optional(),
    resume: name.optional().describe("仅传中断后返回的 resume，跳过已完成项"),
    moves: z
      .array(z.object({ paths: z.array(name).min(1).max(50), to: name }).strict())
      .max(50)
      .optional()
      .describe("相对路径，保留 .prg 后缀。to 可用新文件夹名或 . 表示根目录"),
    renames: z.record(name, name).optional().describe("原相对路径到新名称，不带扩展名"),
  })
  .strict();

const deleteTree = z.strictObject({
  ticket: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1).max(50).describe("文件树中的准确相对路径，页面含 .prg 后缀"),
});

const clearEdges = z.object({ scope: z.enum(["all", "selected", "between_selected"]) }).strict();
const arrange = z.strictObject({
  scope: z.enum(["all", "selected"]),
  order: z.enum(["created", "updated", "text", "position"]).default("created"),
  layout: z.enum(["row", "column", "grid", "timeline"]).default("row"),
  descending: z.boolean().optional(),
  groupEmpty: z.boolean().optional(),
  disconnect: z
    .boolean()
    .optional()
    .describe("仅用户明确要求解除连线时传 true，all 清除画布可编辑连线，selected 清除所选节点之间的线"),
});
export const fastTools = [
  {
    name: "arrange_nodes",
    description:
      "一次排列顶层文本节点，无需读图。按创建时间排在坐标轴并把空节点放同组用 {scope:'all',order:'created',layout:'row',groupEmpty:true}。同时解除全部连线再加 disconnect:true。保留已有分组、表格与笔迹的位置，可单步撤销。",
    inputSchema: arrange,
  },
  {
    name: "clear_edges",
    description:
      "删除普通连线，无需查编号或 projectId。明确全部用 all，只删选中的线用 selected，只删选中节点之间的线用 between_selected。可撤销。",
    inputSchema: clearEdges,
  },
  {
    name: "edit_nodes",
    description:
      "改字、颜色、字体、边框、超链接、局部富文本、平移。直接 {apply:{scope:'selected',style:{size:40},borderStyle:'dashed'}}。分别润色先 {} 取编号，再 {ticket,changes:[{ids:[3],ranges:[{from:0,to:2,style:{fontWeight:'bold'}}]}]}。无需 projectId。",
    inputSchema: editNodes,
  },
  {
    name: "edit_table",
    description: `画布表只建列直接 {add:[{name:'状态',type:'select'}]}。填值、改列名先 {} 取当前视图（画布每页${canvasPageSize}行），再 {ticket,add:[{name:'状态',type:'select'}],updates:[{rows:[1,2],cells:{状态:'完成'}}]}。用列名和选项名。工作空间表每页${workspacePageSize}行，只改现有单元格。`,
    inputSchema: editTable,
  },
  {
    name: "organize_tree",
    description:
      "文件树批量归档。先 {} 取相对路径和 ticket，再 {ticket,folders:['归档','归档/旧'],pages:['归档/索引.prg'],moves:[{paths:['A.prg'],to:'归档/旧'}]}。copies 同 moves。中断后 {} 查看 interrupted，核对后只传 {resume}。删除用 workspace_delete。",
    inputSchema: organizeTree,
  },
  {
    name: "workspace_delete",
    description:
      "仅按用户明确要求删除文件树页面或文件夹（含其内容）。先 organize_tree({}) 核对路径，再传 {ticket,paths:['随笔/01','随笔/02']}，每批最多 50 项。移入工作空间回收站，可用 organize_tree 移回。",
    inputSchema: deleteTree,
  },
];

export type Review = (
  operation: string,
  details: string,
  edges?: { scope: z.infer<typeof clearEdges>["scope"] | "refs"; count: number },
) => Promise<boolean>;

export async function arrangeNodes(project: Project, input: unknown, review: Review, valid: () => boolean) {
  const args = arrange.parse(input);
  if (Settings.viewerMode) throw new Error("Read-only");
  const stage = project.stageManager;
  const revision = project.stageRevision;
  const all = stage.getEntities();
  const grid = new Set(stage.getHeaderTables?.().flatMap((t) => t.grid.members.map((m) => m.uuid)));
  const editable = (n: (typeof all)[number]) =>
    !n.nearestLockedAncestorSection &&
    !n.isHiddenBySectionCollapse &&
    !stage.isHiddenByBranchCollapse?.(n) &&
    !("locked" in n && n.locked);
  const nodes = all.filter(
    (n): n is TextNode =>
      n instanceof TextNode &&
      (args.scope === "all" || n.isSelected) &&
      !n.parentSection &&
      !grid.has(n.uuid) &&
      editable(n),
  );
  if (!nodes.length || nodes.length > 1000) throw new Error("需要 1 至 1000 个可移动的顶层文本节点。");
  const edges = args.disconnect
    ? stage
        .getEdges()
        .filter(
          (e) =>
            (args.scope === "all" || (e.source.isSelected && e.target.isSelected)) &&
            editable(e.source) &&
            editable(e.target),
        )
    : [];
  const before = new Map(nodes.map((n) => [n, n.collisionBox.getRectangle().location.clone()]));
  nodes.sort((a, b) => {
    const delta =
      args.order === "text"
        ? a.text.localeCompare(b.text, undefined, { numeric: true })
        : args.order === "updated"
          ? a.updatedAt - b.updatedAt
          : args.order === "position"
            ? before.get(a)!.x - before.get(b)!.x
            : a.createdAt - b.createdAt;
    return args.descending ? -delta : delta;
  });
  const empty = nodes.filter((n) => args.groupEmpty && /^(?:\.{3}|…)?$/.test(n.text.trim()) && !n.details?.length);
  const blanks = new Set(empty);
  const content = nodes.filter((n) => !blanks.has(n));
  const frame = empty.length
    ? new Section(project, { text: "空节点 · " + empty.length, borderStyle: "dashed" })
    : undefined;
  const gap = 48;
  const points = content.length
    ? layoutPositions(content, { mode: args.layout, gap, origin: [0, 0] }, [])
    : new Map<TextNode, Vector>();
  const bounds = () =>
    Rectangle.getBoundingRectangle([...points].map(([n, p]) => new Rectangle(p, n.collisionBox.getRectangle().size)));
  if (frame) {
    const y = content.length ? bounds().bottom + gap * 4 : 0;
    for (const [n, p] of layoutPositions(empty, { mode: "grid", gap: 24, origin: [0, y] }, [])) points.set(n, p);
  }
  const area = bounds();
  let x = Math.min(...nodes.map((n) => before.get(n)!.x));
  const y = Math.min(...nodes.map((n) => before.get(n)!.y));
  const obstacles = all
    .filter((n) => !points.has(n) && !n.parentSection)
    .map((n) => n.collisionBox.getRectangle())
    .sort((a, b) => a.left - b.left);
  for (const r of obstacles) {
    if (r.left > x + area.width + 160) break;
    if (r.bottom >= y - 160 && r.top <= y + area.height + 160 && r.right >= x - 160) x = r.right + 160;
  }
  const shift = new Vector(x - area.left, y - area.top);
  const preview = { ...args, arranged: nodes.length, grouped: empty.length, deleteEdges: edges.length };
  if (!(await review("arrange_nodes", project.title + "\n" + JSON.stringify(preview))))
    throw new Error("Cancelled by user");
  if (!valid() || Settings.viewerMode || revision !== project.stageRevision)
    throw new Error("画布或选区已变化，未执行。");
  let added = false;
  let deletedCount = 0;
  try {
    if (frame) {
      stage.add(frame, true);
      added = true;
    }
    for (const [n, p] of points) {
      n.moveTo(p.add(shift));
      project.docCommandBus?.markGeometryDirty(n);
    }
    if (frame) {
      for (const n of empty)
        if (!project.sectionInOutManager.attachEntityToSection(n, frame)) throw new Error("空节点分组失败。");
      frame.adjustLocationAndSize();
      if (obstacles.some((r) => r.isCollideWith(frame.rectangle))) throw new Error("空节点分组会覆盖原有对象。");
    }
    if (edges.length) deletedCount = project.deleteManager.deleteEdges(edges);
    stage.updateReferences({ skipSectionAdjust: true });
    project.historyManager.recordStep();
  } catch (error) {
    if (added && frame) {
      for (const n of [...frame.children]) project.sectionInOutManager.entityDropParent(n, false);
      stage.delete(frame);
    }
    const remaining = new Set(stage.getEdges());
    for (const edge of edges) if (!remaining.has(edge)) stage.add(edge, true);
    for (const [n, p] of before) {
      n.moveTo(p);
      project.docCommandBus?.markGeometryDirty(n);
    }
    stage.updateReferences({ skipSectionAdjust: true });
    throw error;
  }
  project.camera.resetByRectangle(
    Rectangle.getBoundingRectangle(
      [...nodes.map((n) => n.collisionBox.getRectangle()), ...(frame ? [frame.rectangle] : [])],
      48,
    ),
  );
  await project.docCommandBus?.flush();
  return {
    success: true,
    arranged: nodes.length,
    grouped: empty.length,
    deletedCount,
    remainingEdges: stage.getEdges().length,
    skipped: edges.length - deletedCount,
    order: args.order,
    layout: args.layout,
    message: "顶层文本节点已排版，未移动手绘、表格或已有分组。按计数回答，无需再读图。",
  };
}

export async function clearCanvasEdges(project: Project, input: unknown, review: Review, valid: () => boolean) {
  const { scope } = clearEdges.parse(input);
  if (Settings.viewerMode) throw new Error("Read-only");
  const read = () =>
    project.stageManager
      .getEdges()
      .filter(
        (edge) =>
          (scope === "all" ||
            (scope === "selected" ? edge.isSelected : edge.source.isSelected && edge.target.isSelected)) &&
          ![edge.source, edge.target].some(
            (n) =>
              n.nearestLockedAncestorSection ||
              n.isHiddenBySectionCollapse ||
              project.stageManager.isHiddenByBranchCollapse?.(n) ||
              ("locked" in n && n.locked),
          ),
      );
  const edges = read();
  if (!edges.length) throw new Error("范围内没有普通连线，请检查选择范围。");
  const endpoints = edges.map((edge) => [edge.source, edge.target]);
  if (!(await review("clear_edges", "", { scope, count: edges.length }))) throw new Error("Cancelled by user");
  if (!valid() || Settings.viewerMode) throw new Error("画布已关闭或只读，未删除。");
  const current = read();
  if (
    current.length !== edges.length ||
    current.some((edge, i) => edge !== edges[i] || edge.source !== endpoints[i][0] || edge.target !== endpoints[i][1])
  )
    throw new Error("确认期间连线已变化，未删除。");
  const deletedCount = project.deleteManager.deleteEdges(edges);
  if (deletedCount) {
    project.historyManager.recordStep();
    await project.docCommandBus?.flush();
  }
  return { deletedCount, skipped: edges.length - deletedCount };
}

const pending = new ReadTickets();
function consume(owner: object, id: string | undefined, signature: string) {
  if (Settings.viewerMode) throw new Error("Read-only");
  pending.check(owner, id, signature, "请用同一工具重新读取后再提交。");
  pending.consume(owner, id);
}
const done = { success: true, message: "操作完成。按需检查结果。" };
const unpack =
  "run_code: const data = JSON.parse(result.content[0].text); 使用 data.ticket 及 data.nodes 或 data.rows。";
function nodeStyle(n: TextNode) {
  return {
    fontFamily: n.fontFamily,
    fontWeight: n.fontWeight,
    italic: n.italic,
    underline: n.underline,
    strikethrough: n.strikethrough,
    hyperlink: n.hyperlink,
    borderStyle: n.borderStyle,
  };
}
export async function editTextNodes(project: Project, input: unknown) {
  const { ticket, selectedOnly, apply, changes } = editNodes.parse(input);
  if (apply && (ticket || changes || selectedOnly !== undefined)) throw new Error("apply 必须单独使用");
  const selected = apply ? apply.scope === "selected" : !!selectedOnly;
  const candidates = project.stageManager
    .getEntities()
    .filter(
      (n): n is TextNode =>
        n instanceof TextNode && (!selected || n.isSelected) && (!apply?.find || n.text.includes(apply.find)),
    );
  const nodes = candidates.filter(
    (n) =>
      !n.nearestLockedAncestorSection &&
      !n.isHiddenBySectionCollapse &&
      !project.stageManager.isHiddenByBranchCollapse?.(n),
  );
  const skipped = candidates.length - nodes.length;
  if (nodes.length > 200) throw new Error("节点超过200个，请缩小选择范围并使用 selectedOnly 或用常规工具。");
  if (apply) {
    if (Settings.viewerMode) throw new Error("Read-only");
    const { find, replacement, prefix, suffix, color, dx, dy } = apply;
    if (replacement !== undefined && !find) throw new Error("请指定 find");
    if (!nodes.length) throw new Error("没有匹配的文本节点，请检查选择范围。");
    if (
      !prefix &&
      !suffix &&
      replacement === undefined &&
      !color &&
      !dx &&
      !dy &&
      !apply.style &&
      !apply.ranges &&
      !apply.borderStyle
    )
      throw new Error("没有修改内容");
    const patches = nodes.map((node, i) => {
      let length = node.text.length + (prefix?.length ?? 0) + (suffix?.length ?? 0);
      const next =
        find && replacement !== undefined
          ? node.text.replaceAll(find, () => {
              length += replacement.length - find.length;
              if (length > 100000) throw new Error("替换后文字过长");
              return replacement;
            })
          : node.text;
      const text = (prefix ?? "") + next + (suffix ?? "");
      if (text.length > 100000) throw new Error("替换后文字过长");
      return {
        ids: [i + 1],
        text,
        color,
        dx,
        dy,
        style: apply.style,
        ranges: apply.ranges,
        borderStyle: apply.borderStyle,
      };
    });
    return { ...(await patchNodes(project, nodes, patches)), skipped };
  }
  const snapshot = nodes.map((n, i) => {
    const rect = n.collisionBox.getRectangle();
    const color =
      n.color.toHexStringWithoutAlpha() +
      (n.color.a === 1
        ? ""
        : Math.round(n.color.a * 255)
            .toString(16)
            .padStart(2, "0"));
    return {
      id: i + 1,
      text: n.text,
      selected: !!n.isSelected,
      color,
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      style: { ...nodeStyle(n), size: n.getFontSize?.() },
      ranges: n.textRuns,
      parent: n.parentSection?.uuid,
    };
  });
  const signature = JSON.stringify(["nodes", selected, nodes.map((n) => n.uuid), snapshot]);
  if (!changes && !ticket)
    return {
      runCode: unpack,
      ticket: pending.issue(project.stageManager, signature),
      selectedOnly: selected,
      skipped,
      nodes: snapshot,
      next: "已读取全部目标，直接提交一次 edit_nodes({ticket,selectedOnly,changes:[{ids:[编号],text,color,dx,dy}]})，没改的字段省略。无需再查询节点或项目。",
    };
  consume(project.stageManager, ticket, signature);
  if (!changes) throw new Error("缺少 changes");
  return { ...(await patchNodes(project, nodes, changes)), skipped };
}

async function patchNodes(
  project: Project,
  nodes: TextNode[],
  changes: NonNullable<z.infer<typeof editNodes>["changes"]>,
) {
  const used = new Set<number>();
  const edits = changes.flatMap(({ ids, ...patch }) =>
    ids.map((id) => {
      const node = nodes[id - 1];
      if (!node || used.has(id) || !Object.values(patch).some((v) => v !== undefined))
        throw new Error("节点编号无效、重复或修改为空");
      used.add(id);
      const updated = patch.text ?? node.text;
      for (const { from, to } of patch.ranges ?? []) {
        if (from >= to || to > updated.length || [from, to].some((i) => /[\uDC00-\uDFFF]/.test(updated.charAt(i))))
          throw new Error("富文本范围超出文字或拆分了字符，请重新读取。");
      }
      return {
        node,
        patch,
        style: nodeStyle(node),
        level: node.fontScaleLevel,
        rect: node.collisionBox.getRectangle().clone(),
        text: node.text,
        runs: node.textRuns,
        placeholder: node.gridPlaceholder,
        color: node.color,
      };
    }),
  );
  const parents = new Set(edits.map((e) => e.node.parentSection));
  try {
    for (const { node, patch } of edits) {
      if (patch.text !== undefined && node.text !== patch.text) node.rename(patch.text);
      if (patch.style) formatText(node, patch.style);
      for (const range of patch.ranges ?? []) formatText(node, range.style, range);
      if (patch.borderStyle) node.borderStyle = patch.borderStyle;
      if (patch.style || patch.ranges || patch.borderStyle) project.docCommandBus?.markStyleDirty(node);
      if (patch.color) {
        const color = Color.fromHex(patch.color.slice(0, 7));
        if (patch.color.length === 9) color.a = parseInt(patch.color.slice(7), 16) / 255;
        node.color = color;
        project.docCommandBus?.markStyleDirty(node);
      }
      if (patch.dx || patch.dy)
        node.moveTo(node.collisionBox.getRectangle().location.add(new Vector(patch.dx ?? 0, patch.dy ?? 0)));
      project.docCommandBus?.markGeometryDirty(node);
    }
    for (const parent of parents) parent?.adjustLocationAndSize();
    project.historyManager.recordStep();
  } catch (error) {
    for (const { node, rect, text, runs, placeholder, color, style, level } of edits) {
      node.text = text;
      node.textRuns = runs;
      node.gridPlaceholder = placeholder;
      node.color = color;
      Object.assign(node, style);
      if (node.fontScaleLevel !== level) node.setFontScaleLevel(level);
      node.collisionBox.updateShapeList([rect]);
      project.stageManager.updateSpatialIndex?.(node);
      project.docCommandBus?.markStyleDirty(node);
      project.docCommandBus?.markGeometryDirty(node);
      project.docCommandBus?.markSemanticDirty(node);
    }
    for (const parent of parents) parent?.adjustLocationAndSize();
    throw error;
  }
  await project.docCommandBus?.flush();
  return { ...done, updated: edits.length, uuid: edits[0]?.node.uuid };
}

function displayCell(col: TableColumnSchema, value: TableCellValue) {
  const label = (id: string) => col.options?.find((o) => o.id === id)?.name ?? id;
  if (col.type === "select" && typeof value === "string") return label(value);
  if (col.type === "multi_select" && Array.isArray(value)) return value.map(label);
  return value;
}
export function validateValue(col: TableColumnSchema, value: TableCellValue) {
  if (col.protectedRole) throw new Error("受保护列：" + col.name);
  if (
    (col.type === "select" && typeof value === "string" && value !== "" && !value.trim()) ||
    (col.type === "multi_select" && Array.isArray(value) && value.some((v) => !v.trim()))
  )
    throw new Error("选项名不能为空");
  if (
    col.type === "formula" ||
    (value !== null &&
      (col.type === "multi_select"
        ? !Array.isArray(value)
        : typeof value !== (col.type === "number" ? "number" : "string")))
  )
    throw new Error("列类型不支持此值：" + col.name);
}
export async function editCells(
  project: Project | undefined,
  workspace: TableDataSource | undefined,
  input: unknown,
  review: Review,
  active: () => boolean,
  dockSource?: TableDataSource | null,
  steps: OperationStep[] = [],
  selection?: TableSelectionState,
) {
  const { ticket, offset, selectedOnly, add = [], rename = {}, updates = [] } = editTable.parse(input);
  if (!project && !workspace) throw new Error("请打开多维表格");
  if (selectedOnly && (!selection || selection.mode === "none" || add.length || Object.keys(rename).length))
    throw new Error("请先选择表格区域。仅选区写入不能修改表结构。");
  const root = workspace ? WorkspaceManager.root : undefined;
  const source: TableDataSource =
    workspace ??
    dockSource ??
    new (await import("../stageTableService/TableDataSource")).SingleFileTableSource(project!);
  const check = () => {
    if (!active() || (workspace && (!root || root !== WorkspaceManager.root))) throw new Error("表格已切换");
    if (ticket && Settings.viewerMode) throw new Error("Read-only");
  };
  const read = async () => {
    check();
    const view = source.getActiveView().id;
    const request = {
      offset,
      limit: workspace ? workspacePageSize : canvasPageSize,
      filters: source.getFilters(),
      filterGroup: source.getFilterGroup(),
      sort: source.getSort(),
    };
    const before = tableSignature([source.getScope?.(), source.getColumns(), request]);
    const page = await source.queryPage(request);
    check();
    if (
      view !== source.getActiveView().id ||
      before !==
        tableSignature([
          source.getScope?.(),
          source.getColumns(),
          {
            ...request,
            filters: source.getFilters(),
            filterGroup: source.getFilterGroup(),
            sort: source.getSort(),
          },
        ])
    )
      throw new Error("视图或字段已变化，请重新读取。");
    const columns = source.getColumns();
    const signature = tableSignature([
      "table",
      selectedOnly,
      selectedOnly && selection && [selection.mode, [...selection.rowIds], [...selection.colIds], [...selection.cells]],
      page.totalCount,
      root,
      source.getScope?.(),
      view,
      request,
      columns,
      page.rows.map((r) => [r.docId, r.uuid, r.primaryText, r.updatedAt, r.tableFields, r.formulaValues]),
    ]);
    return { columns, signature, rows: page.rows, total: page.totalCount };
  };
  const addOnly = !ticket && add.length > 0 && !updates.length && !Object.keys(rename).length;
  check();
  const { columns, signature, rows, total } = addOnly
    ? { columns: source.getColumns(), signature: "", rows: [], total: 0 }
    : await read();
  const owner = workspace ?? project!;
  const inSelection = (uuid: string, columnId: string) =>
    !selectedOnly ||
    selection?.mode === "all" ||
    (selection?.mode === "rows" && selection.rowIds.has(uuid)) ||
    (selection?.mode === "columns" && selection.colIds.has(columnId)) ||
    (selection?.mode === "cells" && selection.cells.has(uuid + "\0" + columnId));
  if (
    selectedOnly &&
    workspace &&
    (selection?.mode === "rows" || selection?.mode === "cells") &&
    (total > rows.length || new Set(rows.map((r) => r.uuid)).size !== rows.length)
  )
    throw new Error("工作空间选区跨页或行 UUID 重复，请缩小筛选范围后重试。");
  if (!ticket && !add.length && !Object.keys(rename).length && !updates.length) {
    return {
      runCode: unpack,
      ticket: pending.issue(owner, signature),
      selectedOnly,
      offset,
      total,
      nextOffset: rows.length && offset + rows.length < total ? offset + rows.length : null,
      workspace: !!workspace,
      scope: source.getScope?.(),
      viewId: source.getActiveView().id,
      columnIds: columns.map((c) => c.id),
      columns: columns.map((c) => [c.name, c.type, c.options?.map((o) => o.name)]),
      rows: rows.flatMap((r, i) => {
        const fields = selectedOnly ? columns.filter((c) => inSelection(r.uuid, c.id)) : columns;
        if (selectedOnly && !fields.length) return [];
        return [
          {
            // Updates address the original query page, including gaps between selected rows.
            id: i + 1,
            selectedColumnIds: selectedOnly ? fields.map((c) => c.id) : undefined,
            uuid: r.uuid,
            docId: r.docId,
            text: r.primaryText,
            file: r.sourceRelPath,
            cells: Object.fromEntries(
              fields
                .filter((c) => r.tableFields[c.id] != null)
                .map((c) => [c.name, displayCell(c, r.tableFields[c.id])]),
            ),
          },
        ];
      }),
      next: "按行号分组，整页一次提交 edit_table({ticket,offset,selectedOnly,updates:[{rows:[编号,...],cells:{列名:值}}]})。仅当 nextOffset 非空且需要更多行时再用 {offset:nextOffset} 读取。",
    };
  }
  if (addOnly) {
    if (Settings.viewerMode) throw new Error("Read-only");
  } else consume(owner, ticket, signature);
  if (workspace && (add.length || Object.keys(rename).length)) throw new Error("工作空间表仅支持编辑已有列的单元格");
  const byName = new Map<string, TableColumnSchema>();
  for (const col of columns) {
    if (byName.has(col.name)) throw new Error("有同名列，请使用常规工具按列 ID 修改。");
    byName.set(col.name, col);
  }
  const renames = Object.entries(rename).map(([from, to]) => {
    const col = byName.get(from);
    if (!col || byName.has(to) || col.protectedRole) throw new Error("无效的列名或受保护列：" + from);
    byName.delete(from);
    byName.set(to, { ...col, name: to });
    return { id: col.id, name: to };
  });
  for (const { name, type, options } of add) {
    if (options?.length && type !== "select" && type !== "multi_select") throw new Error("只有选择列可以设置选项");
    const col = { name, type };
    if (byName.has(col.name)) throw new Error("列名已存在：" + col.name);
    byName.set(col.name, { ...col, id: "" });
  }
  const planned = new Map<number, Map<string, TableCellValue>>();
  for (const update of updates) {
    if (!Object.keys(update.cells).length) throw new Error("缺少单元格内容");
    for (const id of update.rows) {
      const row = rows[id - 1];
      if (!row || (workspace && !row.docId)) throw new Error("无效行号：" + id);
      if (
        !workspace &&
        (row.entity?.nearestLockedAncestorSection || (row.entity && "locked" in row.entity && row.entity.locked))
      )
        throw new Error("该行位于锁定分组内：" + id);
      const cells = planned.get(id) ?? new Map<string, TableCellValue>();
      for (const [key, value] of Object.entries(update.cells)) {
        const col = byName.get(key);
        if (!col || cells.has(key)) throw new Error("列不存在或单元格重复：" + key);
        if (!inSelection(row.uuid, col.id)) throw new Error("单元格超出选区：" + id + " / " + key);
        validateValue(col, value);
        cells.set(key, value);
      }
      planned.set(id, cells);
    }
  }
  if (!planned.size && !add.length && !renames.length) throw new Error("没有修改内容");
  const changes = Array.from(planned, ([id, cells]) => ({ row: rows[id - 1], cells }));
  if (workspace) {
    const preview = changes
      .map(({ row, cells }) =>
        [
          row.sourceRelPath ?? row.docId,
          row.primaryText,
          ...Array.from(cells, ([key, value]) => {
            const col = byName.get(key)!;
            return (
              key +
              " " +
              JSON.stringify(displayCell(col, row.tableFields[col.id] ?? null)) +
              " → " +
              JSON.stringify(value)
            );
          }),
        ].join("\n"),
      )
      .join("\n\n");
    if (!(await review("workspace_table", preview))) throw new Error("Cancelled by user");
    if ((await read()).signature !== signature) throw new Error("确认期间表格已变化，未写入。");
    steps.push(...changes.map(({ row }) => ({ docId: row.docId, uuid: row.uuid, status: "pending" as const })));
    for (const [i, { row, cells }] of changes.entries()) {
      check();
      steps[i].status = "failed";
      const patch = Object.fromEntries(Array.from(cells, ([key, v]) => [byName.get(key)!.id, v]));
      if (!(await workspace.updateRowCustomFields(row.uuid, patch, row.docId)))
        throw new Error("写入中断，已更新行数 " + i);
      steps[i].status = "ok";
    }
  } else if (project) {
    if (!Settings.aiHarnessFullAccess) {
      const before = tableSignature(columns);
      if (!(await review("edit_table", project.title + "\n" + JSON.stringify(input, null, 2))))
        throw new Error("Cancelled by user");
      if (
        Settings.viewerMode ||
        (addOnly ? tableSignature(source.getColumns()) !== before : (await read()).signature !== signature)
      )
        throw new Error("确认期间表格已变化，未写入。");
    }
    check();
    const table = project.stageTable;
    for (const { id, name } of renames) if (!table.updateColumn(id, { name })) throw new Error("无法重命名列：" + name);
    for (const { name, type, options } of add) {
      const col = table.addCustomColumn({ name, type });
      byName.set(name, col);
      for (const option of options ?? []) table.createOrGetSelectOption(col.id, option);
    }
    const patches = changes.map(({ row, cells }) => {
      const patch: Record<string, TableCellValue> = {};
      for (const [key, value] of cells) {
        const col = byName.get(key)!;
        const option = (s: string) => {
          const opt = table.createOrGetSelectOption(col.id, s);
          if (!opt) throw new Error("无效选项：" + s);
          return opt.id;
        };
        patch[col.id] =
          col.type === "select" && typeof value === "string" && value
            ? option(value)
            : col.type === "multi_select" && Array.isArray(value)
              ? [...new Set(value.map(option))]
              : value;
      }
      return { uuid: row.uuid, patch };
    });
    if (patches.length) table.updateRowsCustomFields(patches);
    await project.docCommandBus?.flush();
  }
  return { ...done, rows: changes.length, added: add.length, renamed: renames.length };
}

type Step = {
  action: "move" | "copy" | "rename" | "create_folder" | "create_page";
  path: string;
  value: string;
  target: string;
};
type Tree = Map<string, "dir" | "page">;
type Journal = { root: string; resume: string; steps: Step[]; next: number; expected: string; log: OperationStep[] };
const interrupted = new WeakMap<object, Journal>();
const treeOwners = new WeakMap<object, object>();
const busy = new Set<string>();
export type OperationStep = Partial<Omit<Step, "value">> & {
  status: "pending" | "ok" | "failed" | "partial";
  actual?: string;
  docId?: string | null;
  uuid?: string;
};
function validName(s: string) {
  if (
    !s ||
    s !== s.trim() ||
    ["node_modules", "dist", "__pycache__", "target"].includes(s) ||
    /^[.]|[\\/:*?"<>|]|[. ]$|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s) ||
    [...s].some((c) => c.charCodeAt(0) < 32)
  )
    throw new Error("无效名称：" + s);
}
export async function readWorkspaceTree(root: string) {
  const base = root.endsWith("/") ? root : root + "/";
  const entries: Tree = new Map([[".", "dir"]]);
  const visit = (items: WorkspaceNode[]) => {
    for (const item of items) {
      if (!item.path.startsWith(base)) throw new Error("Invalid workspace path");
      const relative = item.path.slice(base.length);
      if (entries.has(relative) || relative.split("/").some((p) => !p || p === "." || p === ".." || p.includes("\\")))
        throw new Error("文件路径重复或无效：" + relative);
      entries.set(relative, item.kind);
      if (item.kind === "dir") visit(item.children);
    }
  };
  visit(await WorkspaceManager.readTree());
  if (root !== WorkspaceManager.root) throw new Error("Workspace changed");
  return entries;
}

function advanceTree(entries: Tree, step: Step) {
  if (step.action === "create_folder" || step.action === "create_page") {
    entries.set(step.target, step.action === "create_page" ? "page" : "dir");
    return;
  }
  for (const [path, kind] of [...entries]) {
    if (path !== step.path && !path.startsWith(step.path + "/")) continue;
    entries.set(step.target + path.slice(step.path.length), kind);
    if (step.action !== "copy") entries.delete(path);
  }
}

export async function organizeFiles(
  input: unknown,
  review: Review,
  active: () => boolean = () => true,
  log: OperationStep[] = [],
  owner: object = WorkspaceManager,
  boundPath?: string,
  tool: "organize_tree" | "workspace_delete" = "organize_tree",
) {
  const deletion = tool === "workspace_delete" ? deleteTree.parse(input) : undefined;
  const args = organizeTree.parse(deletion ? { ticket: deletion.ticket } : input);
  const { ticket, folders = [], pages = [], copies = [], moves = [], renames = {}, resume } = args;
  const root = WorkspaceManager.root;
  if (!root) throw new Error("请先打开工作空间");
  const base = root.endsWith("/") ? root : root + "/";
  const writing = !!(
    ticket ||
    args.moveDirectPages ||
    resume ||
    folders.length ||
    pages.length ||
    copies.length ||
    moves.length ||
    Object.keys(renames).length
  );
  const check = () => {
    if (!active() || root !== WorkspaceManager.root) throw new Error("Workspace changed");
    if (writing && Settings.viewerMode) throw new Error("Read-only");
  };
  const read = async () => {
    const entries = await readWorkspaceTree(root);
    check();
    return entries;
  };
  const entries = await read();
  const signature = (items: typeof entries) =>
    JSON.stringify([root, [...items].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]);
  const indexed = WorkspaceClient.isAvailable();
  const identities = async () =>
    new Map(indexed ? (await WorkspaceClient.listDocs()).map((d) => [d.relPath, d.docId] as const) : []);
  const identity = (docs: Map<string, string>) => JSON.stringify([...docs].sort(([a], [b]) => a.localeCompare(b)));
  let docs = await identities();
  const before = signature(entries) + identity(docs);
  check();
  const prior = interrupted.get(owner);
  const ticketOwner = treeOwners.get(owner) ?? {};
  treeOwners.set(owner, ticketOwner);
  if (!writing)
    return {
      ticket: pending.issue(ticketOwner, before),
      interrupted:
        prior?.root === root
          ? { resume: prior.resume, completed: prior.next, steps: prior.log, canResume: prior.expected === before }
          : undefined,
      folders: [...entries].filter(([, v]) => v === "dir").map(([k]) => k),
      pages: [...entries].filter(([, v]) => v === "page").map(([k]) => k),
      next: "提交 organize_tree({ticket,folders,moves:[{paths,to}],renames})。散落页面用 {ticket,moveDirectPages:{from,to}}，只移动直属页。删除用 workspace_delete({ticket,paths})。",
    };
  if (
    resume &&
    (Object.keys(args).length !== 1 || prior?.resume !== resume || prior.expected !== before || prior.root !== root)
  )
    throw new Error("续跑凭据无效或文件树已变化。先读取 organize_tree({}) 并逐项核对，勿重复提交。");
  if (ticket) consume(ticketOwner, ticket, before);
  const reserved = new Set([...entries.keys()].map((p) => p.toLowerCase()));
  const steps: Step[] = [];
  const sources: string[] = [];
  const destinations = new Set<string>();
  function plan(step: Step) {
    const key = step.target.toLowerCase();
    if (reserved.has(key)) throw new Error("目标已存在：" + step.target);
    reserved.add(key);
    if (step.action !== "create_folder" && step.action !== "create_page") {
      const p = step.path;
      if (
        p === "." ||
        !entries.has(p) ||
        sources.some((s) => p === s || p.startsWith(s + "/") || s.startsWith(p + "/"))
      )
        throw new Error("路径不存在或重复、嵌套：" + p);
      if (
        entries.get(p) === "page" &&
        step.action !== "copy" &&
        (reserved.has(p.slice(0, -4).toLowerCase()) || reserved.has(key.slice(0, -4)))
      )
        throw new Error("页面存在同名子目录，请单独整理子目录后重试：" + p);
      sources.push(p);
    }
    steps.push(step);
  }
  const dirs = new Set([...entries].filter(([, v]) => v === "dir").map(([k]) => k));
  if (deletion) {
    const trash = "回收站";
    if (!dirs.has(trash)) folders.push(trash);
    const targets = new Set(reserved);
    for (const path of deletion.paths) {
      if (path === "." || !entries.has(path)) throw new Error("请使用文件树里准确的相对路径。");
      if (path === trash || path.startsWith(trash + "/") || WorkspaceManager.isProtectedTempDraftDir(base + path))
        throw new Error("不能移除受保护目录或回收站中的内容。");
      const leaf = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
      let to = trash;
      if (targets.has(trash + "/" + leaf)) {
        let suffix = 1;
        do {
          to = trash + "/批次-" + suffix++;
        } while (reserved.has(to) || targets.has(to + "/" + leaf) || (targets.has(to) && !folders.includes(to)));
        if (!folders.includes(to)) folders.push(to);
        targets.add(to);
      }
      targets.add(to + "/" + leaf);
      moves.push({ paths: [path], to });
    }
  }
  if (args.moveDirectPages) {
    const { from, to } = args.moveDirectPages;
    if (!ticket || !dirs.has(from) || from === to) throw new Error("请读取文件树凭据，核对来源和目标文件夹。");
    const paths = [...entries]
      .filter(
        ([path, kind]) => kind === "page" && (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".") === from,
      )
      .map(([path]) => path);
    if (!paths.length) throw new Error("该文件夹下没有直属页面。");
    moves.push({ paths, to });
  }
  for (const [action, paths] of [
    ["create_folder", folders],
    ["create_page", pages],
  ] as const) {
    for (const target of paths) {
      const parts = target.split("/");
      const file = parts.pop()!;
      const parent = parts.length ? parts.join("/") : ".";
      if (!dirs.has(parent) || target.startsWith("./")) throw new Error("父目录不存在：" + target);
      if (action === "create_page" && !file.endsWith(".prg")) throw new Error("新页面请带 .prg 后缀");
      const value = action === "create_page" ? file.slice(0, -4) : file;
      validName(value);
      if (/\.prg$/i.test(value)) throw new Error("名称包含多余扩展名");
      plan({ action, path: parent, value, target });
      destinations.add(parent);
      if (action === "create_folder") dirs.add(target);
    }
  }
  for (const [action, groups] of [
    ["copy", copies],
    ["move", moves],
  ] as const)
    for (const { paths, to } of groups) {
      if (!dirs.has(to)) throw new Error("目标文件夹不存在：" + to);
      destinations.add(to);
      for (const path of paths)
        plan({
          action,
          path,
          value: to,
          target: (to === "." ? "" : to + "/") + path.slice(path.lastIndexOf("/") + 1),
        });
    }
  for (const [path, raw] of Object.entries(renames)) {
    const page = entries.get(path) === "page";
    const value = page ? raw.replace(/\.prg$/i, "") : raw;
    if (!value) throw new Error("名称为空");
    validName(value);
    plan({
      action: "rename",
      path,
      value,
      target: path.slice(0, path.lastIndexOf("/") + 1) + value + (page ? ".prg" : ""),
    });
  }
  if (
    (!resume && !steps.length) ||
    steps.length > 60 ||
    sources.some((s) => [...destinations].some((d) => s === d || d.startsWith(s + "/")))
  )
    throw new Error("请分批操作，每批最多60项，目标目录不能同时移动或改名。");
  const job: Journal = resume
    ? prior!
    : { root, resume: crypto.randomUUID(), steps, next: 0, expected: before, log: [] };
  const remaining = job.steps.slice(job.next);
  const full = (path: string) => (path === "." ? root : base + path);
  if (
    boundPath &&
    remaining.some(
      (s) =>
        (s.action === "rename" || s.action === "move") &&
        (boundPath === full(s.path) || boundPath.startsWith(full(s.path) + "/")),
    )
  )
    throw new Error("不能移动或改名本次绑定的画布，请先改绑到其他画布。");
  const preview = remaining.map((s) => s.action + "  " + s.path + " → " + s.target).join("\n");
  if (!(await review(tool, root + "\n\n" + preview))) throw new Error("Cancelled by user");
  check();
  if (busy.has(root) || (resume && interrupted.get(owner) !== job))
    throw new Error("文件任务正在执行或已完成，请重读。");
  busy.add(root);
  try {
    const verifyTree = async (expected: string) => {
      const current = signature(await read()) + identity(await identities());
      if (current !== expected) throw new Error("文件树已变化，请重新核对路径与文档身份。");
    };
    await verifyTree(before);
    check();
    log.push(
      ...job.log.slice(0, job.next),
      ...remaining.map(({ action, path, target }) => ({ action, path, target, status: "pending" as const })),
    );
    job.log = log;
    interrupted.set(owner, job);
    for (const step of remaining) {
      if (step !== remaining[0]) await verifyTree(job.expected);
      check();
      const entry = log[job.next];
      entry.status = "failed";
      const result =
        step.action === "create_folder"
          ? await WorkspaceManager.createFolder(full(step.path), step.value)
          : step.action === "create_page"
            ? await WorkspaceManager.createPage(full(step.path), step.value, undefined, { empty: true })
            : step.action === "copy"
              ? await copyWorkspaceNode(full(step.path), full(step.value))
              : step.action === "rename"
                ? await renameWorkspaceNode(full(step.path), step.value)
                : await moveWorkspaceNode(full(step.path), full(step.value));
      entry.actual = result;
      entry.status = result === full(step.target) ? "ok" : "partial";
      if (result !== full(step.target)) {
        job.expected = "";
        throw new Error("实际路径与预览不同：" + result);
      }
      job.next++;
      advanceTree(entries, step);
      if (indexed && step.action !== "create_folder") {
        job.expected = "";
        check();
        if (step.action === "create_page" || step.action === "copy") await WorkspaceClient.syncIncremental();
        const next = await identities();
        for (const [path, id] of docs) {
          const moved =
            (step.action === "move" || step.action === "rename") &&
            (path === step.path || path.startsWith(step.path + "/"));
          const expected = moved ? step.target + path.slice(step.path.length) : path;
          if (next.get(expected) !== id) throw new Error("文档身份未能验证：" + expected);
        }
        const oldIds = new Set(docs.values());
        if (step.action === "create_page" || step.action === "copy") {
          for (const [path, kind] of entries) {
            if (kind !== "page" || (path !== step.target && !path.startsWith(step.target + "/"))) continue;
            const id = next.get(path);
            if (!id || oldIds.has(id)) throw new Error("新页面身份未确认：" + path);
            oldIds.add(id);
          }
        }
        docs = next;
      }
      job.expected = signature(entries) + identity(docs);
    }
    await verifyTree(job.expected);
    check();
    interrupted.delete(owner);
    return { ...done, completed: job.next, steps: log, ...(deletion && { deletedCount: deletion.paths.length }) };
  } catch (err) {
    if (!log.length) throw err;
    if (log[job.next]?.status === "failed" && root === WorkspaceManager.root && active()) {
      const step = job.steps[job.next];
      const current = await readWorkspaceTree(root);
      if (current.has(step.target) || !current.has(step.path)) {
        log[job.next].status = "partial";
        if (current.has(step.target)) log[job.next].actual = full(step.target);
        job.expected = "";
      }
    }
    throw new Error(
      "操作中断，已执行 " +
        job.next +
        " 项。先用 organize_tree({}) 核对 interrupted，再按 canResume 续跑。" +
        String(err),
      { cause: err },
    );
  } finally {
    busy.delete(root);
  }
}
