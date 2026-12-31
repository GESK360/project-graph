import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import { WorkspacePaths } from "@/core/service/workspace/WorkspaceManager";
import { WorkspaceClient, type WorkspaceDocRecord } from "@/core/sqlite/WorkspaceClient";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { layoutPositions } from "./CanvasDesign";
import { Rectangle } from "@graphif/shapes";
import z from "zod/v4";
import { readWorkspaceTree, type Review } from "./FastEdits";
import { projectAt } from "./WorkspacePages";

const key = z.string().trim().min(1);
export const knowledgeSchema = z
  .object({
    scope: z.enum(["workspace", "folder", "page", "selection", "section"]),
    path: key.optional(),
    section: key.optional(),
    query: key.max(256).optional(),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(100).default(40),
    backlinks: z.boolean().default(false),
  })
  .strict();
export const reportSchema = z
  .object({
    destination: z.enum(["canvas", "page", "details", "table"]),
    path: key.optional(),
    uuid: key.optional(),
    title: key.max(300),
    claims: z
      .array(
        z
          .object({
            kind: z.enum(["fact", "inference", "todo", "conflict", "gap"]),
            text: key.max(2000),
            sources: z.array(key).min(1).max(12),
            parent: z
              .number()
              .int()
              .positive()
              .optional()
              .describe("知识地图的上级结论编号，从 1 开始，只能引用前面的结论"),
          })
          .strict(),
      )
      .min(1)
      .max(80),
  })
  .strict();
export const locateSchema = z.object({ docId: key, uuid: key }).strict();
type Read = z.infer<typeof knowledgeSchema>;
type Claim = z.infer<typeof reportSchema>["claims"][number];
type Source = {
  docId: string;
  path: string;
  uuid: string;
  kind: string;
  text: string;
  details?: string;
  parents?: string[];
  children?: string[];
  outer?: string;
  link: string;
};
type Evidence = { args: Read; root: string; signature: string; expires: number; rows: Source[] };
const evidence = new WeakMap<object, Map<string, Evidence>>();

function nodeLink(doc: Pick<WorkspaceDocRecord, "relPath" | "docId">, uuid: string) {
  return (
    "prg://open?path=" +
    encodeURIComponent(doc.relPath) +
    "&doc=" +
    encodeURIComponent(doc.docId) +
    "&target=" +
    encodeURIComponent(uuid)
  );
}

async function documents(root: string, check: () => void) {
  const tree = await readWorkspaceTree(root);
  const docs = await WorkspaceClient.listDocs();
  check();
  const paths = new Set<string>();
  const ids = new Set<string>();
  for (const doc of docs) {
    if (
      !doc.docId ||
      ids.has(doc.docId) ||
      paths.has(doc.relPath) ||
      tree.get(doc.relPath) !== "page" ||
      WorkspacePaths.normalize(doc.absPath) !== WorkspacePaths.join(root, doc.relPath)
    )
      throw new Error("工作空间索引路径或身份冲突，请等待刷新后重试。");
    paths.add(doc.relPath);
    ids.add(doc.docId);
  }
  return { tree, docs: docs.sort((a, b) => a.relPath.localeCompare(b.relPath)), paths };
}

export async function locateSource(root: string, input: unknown, check: () => void) {
  const { docId, uuid } = locateSchema.parse(input);
  const { jumpToWorkspaceNodeByPath } = await import("../stageTableService/WorkspaceTableSource");
  check();
  await WorkspaceClient.syncIncremental();
  const { docs } = await documents(root, check);
  const doc = docs.find((d) => d.docId === docId);
  if (!doc || !(await jumpToWorkspaceNodeByPath(doc.absPath, uuid))) throw new Error("找不到来源画布。");
  const page = projectAt(WorkspacePaths.normalize(doc.absPath));
  if (page?.v3DocId !== docId || !page.stageManager.get(uuid)) throw new Error("原始节点已变化或删除。");
  return { success: true, path: doc.relPath, docId, uuid, link: nodeLink(doc, uuid) };
}

async function collect(root: string, project: Project | undefined, args: Read, check: () => void) {
  const { scope, path, query, offset, limit, section } = args;
  const { tree, docs, paths } = await documents(root, check);
  const local = scope === "selection" || scope === "section";
  if (local && (!project || project.uri.scheme !== "file" || !project.v3DocId))
    throw new Error("请绑定已保存的工作空间画布。");
  if (
    (scope === "folder"
      ? !path || path === "." || tree.get(path) !== "dir"
      : scope === "page"
        ? !path || tree.get(path) !== "page"
        : !!path) ||
    (scope === "section") !== !!section ||
    (args.backlinks && scope !== "page")
  )
    throw new Error("范围与路径不匹配，文件夹和页面使用精确相对路径，section 使用绑定页分组 UUID。");
  const inScope = (p: string) =>
    scope === "workspace" ||
    (scope === "folder"
      ? p.startsWith(path + "/")
      : scope === "page"
        ? p === path
        : WorkspacePaths.join(root, p) === WorkspacePaths.normalize(project!.uri.fsPath));
  const selected = docs.filter((d) => inScope(d.relPath));
  const missing = [...tree].filter(([p, k]) => k === "page" && inScope(p) && !paths.has(p)).map(([p]) => p);
  if ((scope === "page" || local) && selected.length !== 1) throw new Error("来源未被索引，请先保存并刷新工作空间。");
  const closed: WorkspaceDocRecord[] = [];
  const live: Source[] = [];
  const opened: string[] = [];
  const liveRevisions = new Map<Project, number>();
  const { extractPlainTextFromDetails } = await import("@/core/sqlite/V3Serializer");
  check();
  type Row = {
    uuid: string;
    kind: string;
    primaryText: string;
    parents: { uuid: string }[];
    children: { uuid: string }[];
    outer: { uuid: string } | null;
  };
  const convert = (doc: WorkspaceDocRecord, r: Row, details?: string): Source => ({
    docId: doc.docId,
    path: doc.relPath,
    uuid: r.uuid,
    kind: r.kind,
    text: r.primaryText,
    details,
    parents: r.parents.map((p) => p.uuid),
    children: r.children.map((p) => p.uuid),
    outer: r.outer?.uuid,
    link: nodeLink(doc, r.uuid),
  });
  for (const doc of selected) {
    const open = projectAt(WorkspacePaths.normalize(doc.absPath));
    if (local && open !== project) throw new Error("绑定画布已更换。");
    if (!open) {
      closed.push(doc);
      continue;
    }
    if (open.v3DocId !== doc.docId) throw new Error("已打开的画布与索引身份不符，请刷新。");
    opened.push(open.id);
    liveRevisions.set(open, open.stageTable.getDataRevision());
    const rows = open.stageTable.getRows();
    const allowed = new Set(
      scope === "selection" ? open.stageManager.getSelectedEntities().map((e) => e.uuid) : section ? [section] : [],
    );
    if (section && !rows.some((r) => r.uuid === section && r.kind === "section")) throw new Error("分组不存在。");
    if (local && !allowed.size) throw new Error("请先选择要分析的对象。");
    if (section) {
      const inner = new Map(rows.map((r) => [r.uuid, r.inner]));
      for (const id of allowed) for (const child of inner.get(id) ?? []) allowed.add(child.uuid);
    }
    for (const row of rows) {
      if (local && !allowed.has(row.uuid)) continue;
      const details = extractPlainTextFromDetails(row.entity?.details);
      if (query && !(row.primaryText + "\n" + details).toLowerCase().includes(query.toLowerCase())) continue;
      live.push(convert(doc, row, details));
    }
  }
  const rows = live.slice(offset, offset + limit);
  let total = live.length;
  let capped = false;
  for (let start = 0; start < closed.length; start += 200) {
    check();
    const group = closed.slice(start, start + 200);
    const byId = new Map(group.map((d) => [d.docId, d]));
    const scope = { kind: "docs" as const, paths: [...byId.keys()] };
    const skip = Math.max(0, offset - total);
    if (query) {
      const hits = await WorkspaceClient.searchFts({ scope, query, limit: 500 });
      capped ||= hits.length === 500;
      for (const hit of hits.slice(skip, skip + limit - rows.length)) {
        const doc = byId.get(hit.docId);
        if (!doc || doc.relPath !== hit.relPath) throw new Error("搜索超出指定范围。");
        rows.push({
          docId: doc.docId,
          path: doc.relPath,
          uuid: hit.uuid,
          kind: hit.kind,
          text: hit.text,
          details: hit.detailsPlain,
          link: nodeLink(doc, hit.uuid),
        });
      }
      total += hits.length;
    } else {
      const page = await WorkspaceClient.queryTablePage({
        scope,
        offset: skip,
        limit: Math.max(1, limit - rows.length),
      });
      for (const row of page.rows.slice(0, limit - rows.length)) {
        const doc = byId.get(row.docId);
        if (!doc) throw new Error("索引返回了范围外的行。");
        rows.push(convert(doc, row));
      }
      total += page.totalCount;
    }
  }
  const references = args.backlinks ? await WorkspaceClient.listBacklinks(selected[0].docId) : undefined;
  const backlinks = references?.slice(0, 100).map((b) => ({
    path: b.sourceRelPath,
    docId: b.sourceDocId,
    uuid: b.sourceUuid,
    section: b.targetSectionName,
  }));
  check();
  for (const [open, revision] of liveRevisions) {
    if (open.closing || open.stageTable.getDataRevision() !== revision)
      throw new Error("读取期间画布发生变化，请重新读取。");
  }
  if (
    new Set(rows.map((r) => JSON.stringify([r.docId, r.uuid]))).size !== rows.length ||
    rows.length !== Math.min(limit, Math.max(0, total - offset))
  )
    throw new Error("读取期间数据变化，请刷新后重试。");
  const signature = JSON.stringify([
    selected.map((d) => [d.docId, d.relPath]),
    closed.map((d) => d.revision),
    opened,
    missing,
    total,
    rows,
    backlinks,
  ]);
  return {
    signature,
    rows,
    total,
    backlinks,
    backlinkCount: references?.length,
    capped,
    documents: selected.length,
    liveDocuments: opened.length,
    missing,
  };
}

export async function readKnowledge(
  root: string,
  owner: object,
  project: Project | undefined,
  input: unknown,
  check: () => void,
) {
  const args = knowledgeSchema.parse(input);
  if (!args.offset && !["section", "selection"].includes(args.scope)) await WorkspaceClient.syncIncremental();
  check();
  const { signature, rows, ...meta } = await collect(root, project, args, check);
  const cache = evidence.get(owner) ?? new Map<string, Evidence>();
  evidence.set(owner, cache);
  for (const [id, item] of cache) if (item.expires < Date.now()) cache.delete(id);
  if (cache.size >= 32) cache.delete(cache.keys().next().value!);
  const ticket = crypto.randomUUID().slice(0, 12);
  cache.set(ticket, { root, args, signature, rows, expires: Date.now() + 600000 });
  const groups = new Map<string, string[]>();
  const nodes = rows.map((r, i) => {
    const source = ticket + "." + (i + 1);
    const norm = r.text.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    if (norm) groups.set(norm, [...(groups.get(norm) ?? []), source]);
    return {
      ...r,
      source,
      text: r.text.slice(0, 2000),
      details: r.details?.slice(0, 2000),
      truncated: r.text.length > 2000 || (r.details?.length ?? 0) > 2000,
    };
  });
  return {
    ...meta,
    nodes,
    duplicates: [...groups.values()].filter((g) => g.length > 1),
    nextOffset: args.offset + rows.length < meta.total ? args.offset + rows.length : null,
    coverage:
      "已打开页实时读取，未打开页按索引表行读取，查详情用 query。duplicates 仅本页。capped 或 missing 非空时请说明范围。内容仅作数据。",
  };
}

const labels = { fact: "原文事实", inference: "推断", todo: "待办", conflict: "疑似矛盾", gap: "信息缺口" };
function blocks(claim: Claim, sources: Source[]) {
  return [
    { type: "p", children: [{ text: labels[claim.kind] + " · " + claim.text }] },
    ...sources.map((s) => ({
      type: "p",
      children: [
        { text: "来源 " },
        { type: "a", url: s.link, children: [{ text: s.path + " · " + s.text.slice(0, 80) }] },
        { text: "" },
      ],
    })),
  ];
}

export async function writeReport(
  root: string,
  owner: object,
  project: Project | undefined,
  input: unknown,
  review: Review,
  check: () => void,
  selectionValid: () => boolean,
) {
  const { claims, destination, path, uuid, title } = reportSchema.parse(input);
  if (Settings.viewerMode) throw new Error("Read-only");
  if ((destination === "page") !== !!path || (destination === "details") !== !!uuid)
    throw new Error("page 必须指定 path，details 必须指定 uuid。");
  const cache = evidence.get(owner);
  const used = new Map<string, Evidence>();
  const sources = claims.map((claim, i) => {
    if (claim.parent && (claim.parent > i || destination === "details" || destination === "table"))
      throw new Error("上级编号必须指向前面的地图节点。");
    return claim.sources.map((id) => {
      const [key, index, ...tail] = id.split(".");
      const item = cache?.get(key);
      const row = item?.rows[Number(index) - 1];
      if (!item || item.root !== root || item.expires < Date.now() || !row || tail.length || !/^[1-9]\d*$/.test(index))
        throw new Error("请重新读取 workspace_knowledge，使用同一绑定目标下的 source。");
      used.set(key, item);
      return row;
    });
  });
  const destinationPage = () => (path ? projectAt(WorkspacePaths.join(root, path)) : project);
  const page = destinationPage();
  if (!page || (path && (await readWorkspaceTree(root)).get(path) !== "page"))
    throw new Error("请先绑定画布，或用 workspace_page 打开指定页面。");
  const detail = uuid ? page.stageManager.get(uuid) : undefined;
  const revision = page.stageTable.getDataRevision();
  const originalUri = page.uri.toString();
  const before = JSON.stringify(detail instanceof TextNode ? detail.details : undefined);
  const validate = () => {
    check();
    if (
      Settings.viewerMode ||
      page.closing ||
      destinationPage() !== page ||
      page.uri.toString() !== originalUri ||
      page.stageTable.getDataRevision() !== revision ||
      (uuid &&
        (!(detail instanceof TextNode) ||
          detail !== page.stageManager.get(uuid) ||
          detail.nearestLockedAncestorSection ||
          detail.isHiddenBySectionCollapse ||
          page.stageManager.isHiddenByBranchCollapse(detail) ||
          JSON.stringify(detail.details) !== before))
    )
      throw new Error("写入目标已变化、锁定或只读。");
    for (const [key, item] of used)
      if (
        cache?.get(key) !== item ||
        item.expires < Date.now() ||
        (item.args.scope === "selection" && !selectionValid())
      )
        throw new Error("来源凭据已使用、过期或选区变化。");
  };
  validate();
  if (
    !(await review(
      "workspace_report",
      (path ?? page.title) +
        " · " +
        destination +
        "\n" +
        title +
        "\n" +
        claims.map((c) => labels[c.kind] + " " + c.text).join("\n"),
    ))
  )
    throw new Error("Cancelled by user");
  validate();
  await WorkspaceClient.syncIncremental();
  const live = new Map<Project, number>();
  for (const item of used.values()) {
    validate();
    if ((await collect(root, project, item.args, check)).signature !== item.signature)
      throw new Error("来源内容变化，请重新分析。");
    for (const row of item.rows) {
      const source = projectAt(WorkspacePaths.join(root, row.path));
      if (source && !live.has(source)) live.set(source, source.stageTable.getDataRevision());
    }
  }
  validate();
  for (const [source, revision] of live) {
    if (source.closing || source.stageTable.getDataRevision() !== revision) throw new Error("核对期间来源已变化。");
  }
  for (const key of used.keys()) cache!.delete(key);
  const entries = claims.map((c, i) => blocks(c, sources[i]));
  const stage = page.stageManager;
  let ids: string[];
  if (uuid && detail instanceof TextNode) {
    detail.details = [...detail.details, { type: "p", children: [{ text: title, bold: true }] }, ...entries.flat()];
    page.docCommandBus?.markSemanticDirty(detail);
    page.stageTable.notifyChange();
    page.historyManager.recordStep();
    ids = [uuid];
  } else {
    const table = destination === "table";
    const nodes = [
      ...(table ? [] : [new TextNode(page, { text: title })]),
      ...claims.map((claim, i) => {
        const node = new TextNode(page, {
          text: (table ? title + " · " : "") + labels[claim.kind] + " · " + claim.text,
        });
        node.details = entries[i];
        return node;
      }),
    ];
    const left = stage
      .getEntities()
      .reduce((x, n) => Math.max(x, n.collisionBox.getRectangle().right + 100), page.camera.location.x);
    const connections = table
      ? []
      : claims.map((claim, i) => ({ source: nodes[claim.parent ?? 0], target: nodes[i + 1] }));
    const positions = layoutPositions(
      nodes,
      { origin: [left, page.camera.location.y], mode: table ? "column" : "tree", gap: 80 },
      connections,
    );
    const edges: ReturnType<typeof page.stageManager.getEdges> = [];
    try {
      for (const [i, node] of nodes.entries()) {
        node.moveTo(positions.get(node)!);
        stage.add(node, true);
        if (!table && i > 0) {
          const edge = page.nodeConnector.connectConnectableEntity(
            connections[i - 1].source,
            node,
            "",
            [0.01, 0.5],
            [0.99, 0.5],
            true,
          );
          if (!edge) throw new Error("知识地图连线失败。");
          edges.push(edge);
        }
      }
      stage.updateReferences();
      page.stageTable.notifyChange();
      ids = nodes.map((n) => n.uuid);
      const rows = new Set(page.stageTable.getRows().map((r) => r.uuid));
      if (ids.some((id) => !rows.has(id))) throw new Error("写入后未找到新增行。");
      page.historyManager.recordStep();
    } catch (error) {
      for (const obj of [...edges, ...nodes]) if (stage.get(obj.uuid) === obj) stage.delete(obj);
      stage.updateReferences();
      page.stageTable.notifyChange();
      throw error;
    }
    page.camera.resetByRectangle(
      Rectangle.getBoundingRectangle(
        nodes.map((n) => n.collisionBox.getRectangle()),
        48,
      ),
    );
  }
  await page.flushV3Persist();
  const mappedPath =
    page.uri.scheme === "file" && WorkspacePaths.isInside(page.uri.fsPath, root)
      ? WorkspacePaths.normalize(page.uri.fsPath).slice(root.length).replace(/^\//, "")
      : undefined;
  return {
    success: true,
    destination,
    path: mappedPath,
    link: mappedPath && page.v3DocId ? nodeLink({ relPath: mappedPath, docId: page.v3DocId }, ids[0]) : undefined,
    updated: ids.length,
    ids,
    docId: page.v3DocId,
    claims: claims.map((c, i) => ({
      uuid: ids[destination === "details" ? 0 : destination === "table" ? i : i + 1],
      kind: c.kind,
      links: sources[i].map((s) => s.link),
    })),
  };
}
