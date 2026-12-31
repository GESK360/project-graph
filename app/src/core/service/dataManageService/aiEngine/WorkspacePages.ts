import { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import { WorkspaceManager, WorkspacePaths } from "@/core/service/workspace/WorkspaceManager";
import { openWorkspacePage, openVersionAsCopy, reloadWorkspacePage } from "@/core/service/workspace/WorkspacePageOps";
import { store, tabsAtom } from "@/state";
import { stat } from "@tauri-apps/plugin-fs";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import z from "zod/v4";
import { organizeFiles, readWorkspaceTree, type OperationStep, type Review } from "./FastEdits";

const path = z.string().min(1);
export const pageSchema = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["versions", "snapshot", "open", "trash"]), path }).strict(),
  z
    .object({
      action: z.enum(["preview", "restore"]),
      path,
      version: z.string().regex(/^\d{8}-\d{6}$/),
      ticket: path.optional(),
    })
    .strict(),
  z.object({ action: z.enum(["up", "down"]), path }).strict(),
]);
export const transferSchema = z
  .object({
    to: path,
    ids: z.array(path).min(1).max(200),
    mode: z.enum(["copy", "move"]).default("copy"),
    ticket: path.optional(),
  })
  .strict();

export function projectAt(absolute: string) {
  const matches = store
    .get(tabsAtom)
    .filter(
      (t): t is Project =>
        t instanceof Project &&
        !t.closing &&
        t.uri?.scheme === "file" &&
        WorkspacePaths.normalize(t.uri.fsPath) === absolute,
    );
  if (matches.length > 1) throw new Error("同一路径有多个打开的标签。");
  return matches[0] as Project | undefined;
}

const pending = new WeakMap<object, { ticket: string; signature: string; expires: number }>();
function issue(owner: object, signature: string) {
  const ticket = crypto.randomUUID();
  pending.set(owner, { ticket, signature, expires: Date.now() + 300000 });
  return ticket;
}
function verify(owner: object, ticket: string | undefined, signature: string) {
  const saved = pending.get(owner);
  if (!saved || saved.ticket !== ticket || saved.signature !== signature || Date.now() > saved.expires)
    throw new Error("页面或数据已变化，请重新读取。");
}

export async function workspacePage(
  root: string,
  owner: object,
  boundPath: string | undefined,
  input: unknown,
  review: Review,
  check: () => void,
  log: OperationStep[],
) {
  const args = pageSchema.parse(input);
  const { path, action } = args;
  const absolute = WorkspacePaths.join(root, path);
  const entries = await readWorkspaceTree(root);
  check();
  if (path === "." || !entries.has(path) || (entries.get(path) !== "page" && !["up", "down", "trash"].includes(action)))
    throw new Error("请使用文件树里准确的相对路径。");
  if (action === "open") {
    await openWorkspacePage(absolute);
    if (!projectAt(absolute)) throw new Error("页面未能打开。");
    return { success: true, path };
  }
  if (action === "trash") {
    if (WorkspaceManager.isProtectedTempDraftDir(absolute) || path === "回收站" || path.startsWith("回收站/"))
      throw new Error("不能移除受保护目录或回收站中的内容。");
    return organizeFiles(
      { folders: entries.has("回收站") ? [] : ["回收站"], moves: [{ paths: [path], to: "回收站" }] },
      review,
      () => {
        check();
        return true;
      },
      log,
      owner,
      boundPath,
    );
  }
  const versions = async () => (await WorkspaceManager.listVersions(absolute)).filter((v) => v.time > 0);
  const fingerprint = async () => {
    const info = await stat(absolute);
    const files = await versions();
    const signature = JSON.stringify([root, path, info.size, info.mtime, projectAt(absolute)?.id, files]);
    return { files, signature };
  };
  if (action === "versions") {
    const { files, signature } = await fingerprint();
    check();
    return {
      path,
      ticket: issue(owner, signature),
      versions: files.map(({ id, time }) => ({ id, time })),
      historyEnabled: Settings.workspaceVersionHistory,
    };
  }
  if (action === "preview") {
    const version = (await versions()).find((v) => v.id === args.version);
    check();
    if (!version) throw new Error("历史版本不存在。");
    await openVersionAsCopy(version.filePath);
    return { success: true, draft: true };
  }
  if (Settings.viewerMode) throw new Error("Read-only");
  const restore = action === "restore";
  if (restore && projectAt(absolute)) throw new Error("请关闭目标页，在其他画布上重新读取 versions 后恢复。");
  if (restore) verify(owner, args.ticket, (await fingerprint()).signature);
  if (!(await review(action, absolute + (restore ? "\n覆盖为历史版本 " + args.version + "，覆盖前保存快照" : ""))))
    throw new Error("Cancelled by user");
  const current = await readWorkspaceTree(root);
  check();
  if (Settings.viewerMode || JSON.stringify([...current]) !== JSON.stringify([...entries]))
    throw new Error("文件树或权限变化。");
  if (action === "up" || action === "down") {
    const siblings = (tree: typeof current) =>
      [...tree.keys()].filter(
        (p) => p !== "." && p.slice(0, p.lastIndexOf("/") + 1) === path.slice(0, path.lastIndexOf("/") + 1),
      );
    const index = siblings(current).indexOf(path) + (action === "up" ? -1 : 1);
    if (Settings.workspaceSortMode !== "custom" || !siblings(current)[index])
      throw new Error("请使用自定义排序并检查是否已到边界。");
    if (action === "up") await WorkspaceManager.moveUp(absolute);
    else await WorkspaceManager.moveDown(absolute);
    if (siblings(await readWorkspaceTree(root))[index] !== path) throw new Error("排序结果与预期不符，请重读文件树。");
    return { success: true, path, index };
  }
  if (!Settings.workspaceVersionHistory) throw new Error("请先启用历史版本。");
  if (action === "snapshot") {
    const project = projectAt(absolute);
    if (project) await project.save({ includeThumbnail: false });
    else await WorkspaceManager.snapshotPage(absolute);
    const latest = (await versions())[0];
    if (!latest) throw new Error("未发现快照，请检查历史设置。");
    return { success: true, path, latest: latest.id, notice: "相邻快照可能合并，请以版本时间为准。" };
  }
  if (!restore) throw new Error("未知页面操作。");
  const { loadWithProjectOwnership } = await import("@/core/ProjectOwnership");
  const result = await loadWithProjectOwnership(absolute, async (lease) => {
    const { files, signature } = await fingerprint();
    verify(owner, args.ticket, signature);
    const version = files.find((v) => v.id === args.version);
    check();
    if (
      lease?.peerWindowLabel ||
      !version ||
      projectAt(absolute) ||
      !Settings.workspaceVersionHistory ||
      Settings.viewerMode ||
      Date.now() - (files[0]?.time ?? 0) < 1000
    )
      throw new Error("版本或权限变化、目标已打开或刚写入快照。请稍后重读 versions。");
    pending.delete(owner);
    await WorkspaceManager.restoreVersion(absolute, version.id);
    return lease;
  });
  if (result.status === "already_open") throw new Error("目标已在其他窗口打开，请关闭后重新读取。");
  await result.value?.dispose();
  await reloadWorkspacePage(absolute);
  return { success: true, path, restored: args.version, backup: (await versions())[0]?.id };
}

export async function transferCanvas(
  root: string,
  from: Project,
  input: unknown,
  review: Review,
  check: () => void,
  log: OperationStep[],
) {
  const { to, ids, mode, ticket } = transferSchema.parse(input);
  const tree = await readWorkspaceTree(root);
  const sourcePath = WorkspacePaths.normalize(from.uri.fsPath);
  if (
    from.uri.scheme !== "file" ||
    !WorkspacePaths.isInside(sourcePath, root) ||
    tree.get(to) !== "page" ||
    new Set(ids).size !== ids.length
  )
    throw new Error("请指定同一工作空间内的画布及不重复的对象 UUID。");
  const absolute = WorkspacePaths.join(root, to);
  const target = projectAt(absolute);
  if (!target || target === from) throw new Error("请先用 workspace_page 打开另一张目标画布。");
  const { hydrateStageSubgraphFromV3 } = await import("@/core/sqlite/V3Serializer");
  const capture = () => {
    check();
    if (
      Settings.viewerMode ||
      target !== projectAt(absolute) ||
      from !== projectAt(sourcePath) ||
      !from.v3DocId ||
      !target.v3DocId ||
      from.v3DocId === target.v3DocId
    )
      throw new Error("只读、画布关闭或身份冲突。");
    const nodes = from.stageManager.getEntities().filter((n) => ids.includes(n.uuid));
    if (nodes.length !== ids.length || nodes.some((n) => n.parentSection))
      throw new Error("请选择顶层节点或整个分组。");
    const { document, copiedStageObjects } = from.copyEngine.captureSubgraph(nodes);
    const included = new Set(document.entities.map((e) => e.record.uuid));
    if (
      included.size > 500 ||
      document.associations.length ||
      document.entities.length + document.edges.length !== copiedStageObjects.length ||
      document.entities.some(
        (e) => !["text", "section"].includes(e.record.kind) || Object.keys(e.tableFields).length,
      ) ||
      from.stageManager
        .getEntities()
        .some(
          (n) =>
            included.has(n.uuid) &&
            (n.nearestLockedAncestorSection ||
              ("locked" in n && n.locked) ||
              n.isHiddenBySectionCollapse ||
              from.stageManager.isHiddenByBranchCollapse(n)),
        )
    )
      throw new Error("仅支持可见、未锁定、无自定义表格值的文本和分组及内部连线。");
    if (
      mode === "move" &&
      (from.stageManager.getAssociations().length !== from.stageManager.getEdges().length ||
        from.stageManager.getEdges().some((e) => included.has(e.source.uuid) !== included.has(e.target.uuid)))
    )
      throw new Error("存在外部连线或特殊关系，请改用复制。");
    const bounds = Rectangle.getBoundingRectangle(
      from.stageManager
        .getEntities()
        .filter((n) => included.has(n.uuid))
        .map((n) => n.collisionBox.getRectangle()),
    );
    const existing = target.stageManager.getEntities().map((n) => n.collisionBox.getRectangle());
    const delta = new Vector(
      existing.reduce((x, r) => Math.max(x, r.right + 80), target.camera.location.x) - bounds.left,
      target.camera.location.y - bounds.center.y,
    );
    const signature = JSON.stringify([
      root,
      from.id,
      from.v3DocId,
      target.id,
      target.v3DocId,
      mode,
      to,
      ids,
      document,
      existing,
      target.stageTable.getDataRevision(),
    ]);
    return { document, signature, delta, copiedStageObjects };
  };
  const before = capture();
  if (!ticket)
    return {
      ticket: issue(from, before.signature),
      mode,
      to,
      nodes: before.document.entities.length,
      edges: before.document.edges.length,
      warning: mode === "move" ? "源节点将被移除，外部深链接可能失效。两页分别撤销。" : undefined,
    };
  verify(from, ticket, before.signature);
  if (!(await review("transfer_canvas", mode + " " + sourcePath + " → " + absolute + "\n" + ids.join("\n"))))
    throw new Error("Cancelled by user");
  const { document, signature, delta } = capture();
  verify(from, ticket, signature);
  pending.delete(from);
  const result = hydrateStageSubgraphFromV3(target, document, { delta, attachmentIdMap: new Map() });
  if (result.entities.length !== document.entities.length || result.edges.length !== document.edges.length)
    throw new Error("对象未完整复制。");
  const dest: OperationStep = { target: to, status: "pending" };
  log.push(dest);
  const stage = target.stageManager;
  try {
    for (const obj of result.objects) stage.add(obj, true);
    stage.updateReferences({ skipSectionAdjust: true });
    if (result.objects.some((o) => stage.get(o.uuid) !== o)) throw new Error("目标对象校验失败。");
    target.stageTable.notifyChange();
    target.historyManager.recordStep("paste");
  } catch (error) {
    for (const obj of result.objects) if (stage.get(obj.uuid) === obj) stage.delete(obj);
    stage.updateReferences();
    dest.status = "failed";
    throw error;
  }
  dest.status = "partial";
  const persistedRevision = target.stageTable.getDataRevision();
  await target.flushV3Persist();
  dest.status = "ok";
  if (mode === "move") {
    const source: OperationStep = { path: sourcePath, status: "pending" };
    log.push(source);
    try {
      const now = capture();
      if (
        JSON.stringify(now.document) !== JSON.stringify(document) ||
        result.objects.some((o) => stage.get(o.uuid) !== o) ||
        target.stageTable.getDataRevision() !== persistedRevision
      )
        throw new Error("源或目标对象变化");
      source.status = "partial";
      for (const object of now.copiedStageObjects.slice().reverse()) from.stageManager.delete(object);
      from.stageManager.updateReferences();
      from.stageTable.notifyChange();
      from.historyManager.recordStep();
      await from.flushV3Persist();
      source.status = "ok";
    } catch (error) {
      throw new Error("目标已复制，源页移除未确认，请逐页检查，勿重复复制。" + String(error), { cause: error });
    }
  }
  return {
    success: true,
    mode,
    to,
    edges: result.edges.length,
    nodes: result.entities.length,
    ids: result.entities.map((n) => n.uuid),
    steps: log,
  };
}
