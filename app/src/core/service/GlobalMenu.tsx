import { Dialog } from "@/components/ui/dialog";

import { Extension } from "@/core/extension/Extension";
import { loadAllServicesAfterInit, loadAllServicesBeforeInit } from "@/core/loadAllServices";
import { ensureOpenProjectRuntimeBridgeListener } from "@/core/OpenProjectRuntimeHost";
import { Project, ProjectState } from "@/core/Project";
import {
  loadWithProjectOwnership,
  ProjectOwnershipError,
  ProjectOwnershipLease,
  toProjectOwnershipError,
} from "@/core/ProjectOwnership";
import { DocClient, type DocOpenWithOwnershipResponse } from "@/core/sqlite/DocClient";
import { isResourceTab } from "@/core/Tab";
import { TabFactory } from "@/core/TabFactory";
import { TabWorkspace } from "@/core/TabWorkspace";
import { activeResourceTabAtom, activeTabAtom, store, tabsAtom } from "@/state";
import { PathString } from "@/utils/pathString";
import { isMac } from "@/utils/platform";
import { ensurePrgThumbnailCached } from "@/utils/readPrgThumbnail";
import { Vector } from "@graphif/data-structures";
import { deserialize } from "@graphif/serializer";
import { Rectangle } from "@graphif/shapes";
import { Decoder } from "@msgpack/msgpack";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { exists, readFile, writeFile } from "@tauri-apps/plugin-fs";
import { open as shellOpen } from "@tauri-apps/plugin-shell";
import i18next from "i18next";
import { toast } from "sonner";
import { URI } from "vscode-uri";
import { FileSystemProviderDraft } from "../fileSystemProvider/FileSystemProviderDraft";
import { FileSystemProviderFile } from "../fileSystemProvider/FileSystemProviderFile";
import { ProjectUpgrader } from "../stage/ProjectUpgrader";
import { CollisionBox } from "../stage/stageObject/collisionBox/collisionBox";
import { TextNode } from "../stage/stageObject/entity/TextNode";
import { RecentFileManager } from "./dataFileService/RecentFileManager";
import { LocalDocumentSync } from "./dataFileService/LocalDocumentSync";
import { FeatureFlags } from "./FeatureFlags";
import { Settings } from "./Settings";
import { Telemetry } from "./Telemetry";
import { WorkspaceManager } from "./workspace/WorkspaceManager";

import GlobalMenuContent from "@/components/global-menu-content";
import CollaborationWindow from "@/sub/CollaborationWindow";

export function GlobalMenu() {
  return <GlobalMenuContent />;
}

type OpeningProject = {
  promise: Promise<Project | undefined>;
  resolve: (project: Project | undefined) => void;
};

const openingProjects = new Map<string, OpeningProject>();
const openingFiles = new Map<string, { uri: URI; task: Promise<Project | undefined> }>();

function getOpeningProject(ownershipId: string) {
  const existing = openingProjects.get(ownershipId);
  if (existing) return existing;
  let resolve!: (project: Project | undefined) => void;
  const opening = {
    promise: new Promise<Project | undefined>((complete) => {
      resolve = complete;
    }),
    resolve: (project: Project | undefined) => resolve(project),
  };
  openingProjects.set(ownershipId, opening);
  return opening;
}

export function openCurrentProjectFolder(project: Project) {
  shellOpen(PathString.dirPath(project.uri.fsPath));
}

export async function onNewWindow(options?: {
  filePath?: string;
  deepLinkUrl?: string;
  workspaceRoot?: string;
}): Promise<string | undefined> {
  if (!isTauri()) {
    toast.error("多窗口功能仅支持桌面端");
    return undefined;
  }
  let targetFilePath = options?.filePath ?? null;
  if (!targetFilePath && !options?.deepLinkUrl) {
    const active = store.get(activeTabAtom);
    const resource = store.get(activeResourceTabAtom);
    const currentProject =
      active instanceof Project && !active.closing
        ? active
        : resource instanceof Project && !resource.closing
          ? resource
          : undefined;
    if (currentProject && currentProject.uri.scheme === "file") {
      if (currentProject.isSqliteV3) {
        await currentProject.flushV3Persist();
      }
      targetFilePath = currentProject.uri.fsPath;
    }
  }
  return await invoke<string>("create_new_window", {
    filePath: targetFilePath,
    deepLinkUrl: options?.deepLinkUrl ?? null,
    workspaceRoot: options?.workspaceRoot ?? null,
  });
}

export async function onNewDraft(options?: {
  pinFirst?: boolean;
  inMemoryOnly?: boolean;
  silent?: boolean;
  respectSchedule?: boolean;
}): Promise<Project> {
  if (!options?.inMemoryOnly && isTauri() && WorkspaceManager.root && (await exists(WorkspaceManager.root))) {
    const path = options?.respectSchedule
      ? (await WorkspaceManager.resolveOrCreateStartupTempDraftPage()).path
      : await WorkspaceManager.createTempDraftPage();
    const opened = await onOpenFile(URI.file(path), "新建临时草稿", { silent: options?.silent });
    if (opened) {
      if (options?.pinFirst) {
        TabWorkspace.pinFirst(opened.id);
      }
      return opened;
    }
  }
  const project = Project.newDraft();
  loadAllServicesBeforeInit(project);
  await project.init();
  loadAllServicesAfterInit(project);
  store.set(tabsAtom, [...store.get(tabsAtom), project]);
  TabWorkspace.synchronizeGroups();
  store.set(activeTabAtom, project);
  store.set(activeResourceTabAtom, project);
  if (options?.pinFirst) {
    TabWorkspace.pinFirst(project.id);
  }
  return project;
}

export async function onStartCollaboration() {
  const resource = store.get(activeResourceTabAtom);
  const active = store.get(activeTabAtom);
  const project = resource instanceof Project ? resource : active instanceof Project ? active : undefined;
  if (!project) {
    toast.error("请先打开一个工程");
    return;
  }
  if (!FeatureFlags.USER) {
    toast.error("云服务未启用（缺少 LR_API_BASE_URL）");
    return;
  }
  try {
    if (project.collaboration.isActive) {
      toast.message(`已在协作中，邀请码：${project.collaboration.currentInviteCode}`);
      return;
    }
    const { inviteCode } = await project.collaboration.createRoom();
    CollaborationWindow.open();
    await Dialog.buttons("协作房间已创建", `邀请码：${inviteCode}\n把邀请码发给同伴即可加入。`, [
      { id: "ok", label: "确定" },
    ]);
  } catch (e) {
    if (e instanceof Error && e.message === "forbidden") {
      toast.error("多人协作目前处于早期阶段，为防止滥用，请先在群内联系开发者获取邀请码");
    } else {
      console.error(e);
      toast.error(e instanceof Error ? e.message : "创建协作房间失败");
    }
  }
}

export async function onJoinCollaboration() {
  if (!FeatureFlags.USER) {
    toast.error("云服务未启用（缺少 LR_API_BASE_URL）");
    return;
  }
  const inviteCode = await Dialog.input("加入协作", "请输入房间邀请码", {
    placeholder: "例如 ABCD1234",
  });
  if (!inviteCode?.trim()) return;

  const project = new Project(URI.parse(`collab:${inviteCode.trim().toUpperCase()}`));
  loadAllServicesBeforeInit(project);
  await project.init();
  loadAllServicesAfterInit(project);

  try {
    await project.collaboration.joinRoom(inviteCode.trim());
    if (project.collaboration.currentRoomId) {
      project.uri = URI.parse(`collab:${project.collaboration.currentRoomId}`);
    }
    store.set(tabsAtom, [...store.get(tabsAtom), project]);
    store.set(activeTabAtom, project);
    store.set(activeResourceTabAtom, project);
    const { default: CollaborationWindow } = await import("@/sub/CollaborationWindow");
    CollaborationWindow.open();
  } catch (e) {
    project.collaboration.dispose();
    toast.error(e instanceof Error ? e.message : "加入协作失败");
  }
}

function resolveCollaborationProject(): Project | undefined {
  // 协作面板停靠时 activeTab 是面板本身，需用 activeResourceTab / 扫描 tabs
  const candidates = [store.get(activeResourceTabAtom), store.get(activeTabAtom), ...store.get(tabsAtom)];
  for (const tab of candidates) {
    if (tab instanceof Project && tab.collaboration?.isActive) {
      return tab;
    }
  }
  return undefined;
}

export async function onLeaveCollaboration() {
  const project = resolveCollaborationProject();
  if (!project) {
    toast.message("当前不在协作会话中");
    return;
  }
  project.collaboration.leave();
  const { default: CollaborationWindow } = await import("@/sub/CollaborationWindow");
  CollaborationWindow.closeAll();
  toast.success("已离开协作房间");
}

/** 关闭未编辑的空草稿（打开真实文件后清理启动草稿） */
export async function closeEmptyDrafts(except?: Project) {
  const { TabWorkspace } = await import("@/core/TabWorkspace");
  const empties = store
    .get(tabsAtom)
    .filter(
      (tab): tab is Project =>
        tab instanceof Project &&
        tab !== except &&
        !tab.closing &&
        !tab.pinned &&
        tab.isDraft &&
        tab.stage.length === 0,
    );
  await Promise.all(empties.map((tab) => TabWorkspace.close(tab.id)));
}

function focusExistingTab(tab: Project | Extension) {
  store.set(activeTabAtom, tab);
  if (isResourceTab(tab)) store.set(activeResourceTabAtom, tab);
  if (tab instanceof Project) tab.loop();
  if (Settings.pauseRenderWhenTabUnfocused) {
    store
      .get(tabsAtom)
      .filter((candidate) => candidate instanceof Project && candidate !== tab)
      .forEach((candidate) => candidate.pause());
  }
  toast.success(i18next.t("projectOwnership.alreadyOpen"));
}

export async function onOpenFile(
  uri?: URI,
  source: string = "unknown",
  options?: { silent?: boolean },
): Promise<Project | undefined> {
  if (!uri) {
    const path = await open({
      directory: false,
      multiple: false,
      filters: [{ name: "工程文件", extensions: ["prg"] }],
    });
    if (!path) return;
    uri = URI.file(path);
  }

  const key = uri.toString();
  const pending = openingFiles.get(key);
  if (pending) return pending.task;

  const task = openFile(uri, source, options);
  openingFiles.set(key, { uri, task });
  try {
    return await task;
  } finally {
    openingFiles.delete(key);
  }
}

export async function waitForOpeningFiles(matches: (uri: URI) => boolean): Promise<void> {
  const pending = [...openingFiles.values()].filter(({ uri }) => matches(uri));
  // 即使打开失败，也要等打开流程完成清理后，才能删除原路径。
  await Promise.allSettled(pending.map(({ task }) => task));
}

async function openFile(uri: URI, source: string, options?: { silent?: boolean }): Promise<Project | undefined> {
  const matchesUri = (tab: unknown): tab is Project | Extension =>
    (tab instanceof Project || tab instanceof Extension) && tab.uri.toString() === uri.toString();
  const closingTab = store.get(tabsAtom).find((tab) => tab.closing && matchesUri(tab));
  if (closingTab) {
    const { TabWorkspace } = await import("@/core/TabWorkspace");
    await TabWorkspace.close(closingTab.id);
  }
  const textuallyMatchingTab = store
    .get(tabsAtom)
    .find((tab): tab is Project | Extension => !tab.closing && matchesUri(tab));
  if (textuallyMatchingTab) {
    focusExistingTab(textuallyMatchingTab);
    return textuallyMatchingTab as any;
  }

  const initializationStartedAt = performance.now();
  let loadServiceTime = 0;
  let openingOwnershipId: string | undefined;
  let openingProject: OpeningProject | undefined;
  const finishOpeningProject = (project: Project | undefined) => {
    openingProject?.resolve(project);
    if (openingOwnershipId && openingProjects.get(openingOwnershipId) === openingProject) {
      openingProjects.delete(openingOwnershipId);
    }
    openingProject = undefined;
  };
  const findOwnedProject = (ownershipId: string, canonicalPath: string) =>
    store
      .get(tabsAtom)
      .find(
        (candidate): candidate is Project =>
          candidate instanceof Project &&
          candidate.projectOwnerIdentity === ownershipId &&
          candidate.canonicalProjectPath === canonicalPath,
      );

  const createLightweightFs = () =>
    uri.scheme === "draft" ? new FileSystemProviderDraft() : new FileSystemProviderFile();

  const createTab = async (ownership?: ProjectOwnershipLease) => {
    if (ownership) {
      openingOwnershipId = ownership.ownershipId;
      openingProject = getOpeningProject(ownership.ownershipId);
    }
    try {
      const createdTab = await TabFactory.create(uri, createLightweightFs());
      const serviceStart = performance.now();
      if (createdTab instanceof Project) {
        if (ownership) createdTab.attachProjectOwnership(ownership);
        loadAllServicesBeforeInit(createdTab);
      } else {
        await ownership?.dispose();
        finishOpeningProject(undefined);
        createdTab.registerFileSystemProvider("file", FileSystemProviderFile);
        createdTab.registerFileSystemProvider("draft", FileSystemProviderDraft);
      }
      loadServiceTime = performance.now() - serviceStart;
      return createdTab;
    } catch (error) {
      finishOpeningProject(undefined);
      throw error;
    }
  };

  // 延迟 120ms 才展示“正在打开文件...”加载提示，避免 <20ms 秒开文件时多触发一次 Toast DOM 重排
  let openToast: string | number | undefined;
  let loadingToastTimer: ReturnType<typeof setTimeout> | undefined;
  if (Settings.showFileOpenSuccessToast && !options?.silent) {
    loadingToastTimer = setTimeout(() => {
      openToast = toast.loading("正在打开文件...");
    }, 120);
  }
  const clearLoadingToastTimer = () => {
    if (loadingToastTimer !== undefined) {
      clearTimeout(loadingToastTimer);
      loadingToastTimer = undefined;
    }
  };

  let tab: Project | Extension;
  let preloadedV3Doc: import("@/core/sqlite/DocClient").V3AnyDocumentOpenResult | undefined;
  const isDesktopLocalPrg =
    uri.scheme === "file" && uri.fsPath.toLowerCase().endsWith(".prg") && DocClient.isAvailable();

  try {
    if (isDesktopLocalPrg) {
      // 融合 1-IPC 快路径：在 Rust 单次调用内完成 ownership 获取 + 魔数探测 + SQLite 读取
      await ensureOpenProjectRuntimeBridgeListener();
      let fused: DocOpenWithOwnershipResponse;
      try {
        fused = await DocClient.openDocumentWithOwnership(uri.fsPath);
      } catch (error) {
        clearLoadingToastTimer();
        if (openToast !== undefined) toast.dismiss(openToast);
        if (typeof error === "object" && error !== null && "code" in error) {
          const ownershipErr = toProjectOwnershipError(error);
          await Dialog.buttons(i18next.t("projectOwnership.openFailedTitle"), ownershipErr.message, [
            { id: "ok", label: i18next.t("projectOwnership.ok") },
          ]);
          return undefined;
        }
        throw error;
      }

      if (
        fused.status === "already_owned" ||
        openingProjects.has(fused.ownershipId) ||
        findOwnedProject(fused.ownershipId, fused.canonicalPath) !== undefined
      ) {
        clearLoadingToastTimer();
        if (openToast !== undefined) toast.dismiss(openToast);
        if (fused.status === "opened_v3") {
          void DocClient.closeDocument(fused.doc.docId).catch(() => {});
        }
        const registered = findOwnedProject(fused.ownershipId, fused.canonicalPath);
        const existing = registered ?? (await openingProjects.get(fused.ownershipId)?.promise);
        if (!existing) throw new ProjectOwnershipError("PROJECT_BUSY");
        if (existing.closing) {
          await TabWorkspace.close(existing.id);
          return await openFile(uri, source, options);
        }
        focusExistingTab(existing);
        return existing;
      }

      const ownership = new ProjectOwnershipLease(fused.ownershipId, fused.canonicalPath, fused.peerWindowLabel);
      openingOwnershipId = ownership.ownershipId;
      openingProject = getOpeningProject(ownership.ownershipId);

      if (fused.status === "opened_v3") {
        const serviceStart = performance.now();
        const projectTab = new Project(uri);
        projectTab.attachProjectOwnership(ownership);
        loadAllServicesBeforeInit(projectTab);
        loadServiceTime = performance.now() - serviceStart;
        tab = projectTab;
        preloadedV3Doc = fused.doc;
      } else {
        try {
          tab = await createTab(ownership);
        } catch (error) {
          await ownership.dispose().catch(() => {});
          throw error;
        }
      }
    } else {
      const result =
        uri.scheme === "file" && uri.fsPath.toLowerCase().endsWith(".prg")
          ? await loadWithProjectOwnership(
              uri.fsPath,
              createTab,
              (ownershipId, canonicalPath) =>
                openingProjects.has(ownershipId) || findOwnedProject(ownershipId, canonicalPath) !== undefined,
            )
          : { status: "opened" as const, value: await createTab() };
      if (result.status === "already_open") {
        clearLoadingToastTimer();
        if (openToast !== undefined) toast.dismiss(openToast);
        const registered = findOwnedProject(result.ownershipId, result.canonicalPath);
        const existing = registered ?? (await openingProjects.get(result.ownershipId)?.promise);
        if (!existing) throw new ProjectOwnershipError("PROJECT_BUSY");
        if (existing.closing) {
          await TabWorkspace.close(existing.id);
          return await openFile(uri, source, options);
        }
        focusExistingTab(existing);
        return existing;
      }
      tab = result.value;
    }
  } catch (e) {
    clearLoadingToastTimer();
    if (openToast !== undefined) toast.dismiss(openToast);
    if (e instanceof ProjectOwnershipError) {
      await Dialog.buttons(i18next.t("projectOwnership.openFailedTitle"), e.message, [
        { id: "ok", label: i18next.t("projectOwnership.ok") },
      ]);
      return undefined;
    }
    throw e;
  }

  try {
    if (preloadedV3Doc && tab instanceof Project) {
      const openedOk = await tab.initWithPreloadedV3(preloadedV3Doc, { attachAutoPersist: true });
      if (!openedOk) {
        throw new Error("USER_CANCELLED");
      }
    } else {
      await tab.init();
    }
    if (tab instanceof Project && tab.projectState !== ProjectState.Saved) {
      throw new Error("USER_CANCELLED");
    }

    if (tab instanceof Project) {
      loadAllServicesAfterInit(tab);
      tab.activateOpenRuntimeHost();
      if (tab.canonicalProjectPath) {
        LocalDocumentSync.attach(tab, tab.canonicalProjectPath);
      }
      if (tab.wasUpgraded && !tab.isSqliteV3) {
        tab.projectState = ProjectState.Unsaved;
      }
    }
  } catch (e) {
    clearLoadingToastTimer();
    finishOpeningProject(undefined);
    await tab.dispose();
    if (e instanceof Error && e.message === "USER_CANCELLED") {
      if (openToast !== undefined) toast.dismiss(openToast);
      return undefined;
    }
    Telemetry.event("打开文件失败", { error: String(e) });
    toast.error(`读取时发生错误，已发送错误报告，可在群内联系开发者\n${String(e)}`, { id: openToast });
    throw e;
  }

  clearLoadingToastTimer();
  const readFileTime = performance.now() - initializationStartedAt;
  store.set(tabsAtom, [...store.get(tabsAtom), tab]);
  if (typeof TabWorkspace.synchronizeGroups === "function") {
    TabWorkspace.synchronizeGroups();
  }
  finishOpeningProject(tab instanceof Project ? tab : undefined);
  store.set(activeTabAtom, tab);
  if (isResourceTab(tab)) {
    store.set(activeResourceTabAtom, tab);
  }
  const project = tab instanceof Project ? tab : undefined;
  if (Settings.showFileOpenSuccessToast && !options?.silent) {
    toast.success(
      `耗时 ${readFileTime.toFixed(1)}ms${project ? `，共 ${project.stage.length} 个舞台对象，${project.totalAttachmentCount} 个附件` : ""}`,
      { id: openToast },
    );
  } else if (openToast !== undefined) {
    toast.dismiss(openToast);
  }
  void Promise.resolve(RecentFileManager.addRecentFileByUri(uri)).catch(() => {});
  if (
    isMac &&
    Settings.showRecentFilesThumbnails &&
    uri.scheme === "file" &&
    uri.fsPath.toLowerCase().endsWith(".prg")
  ) {
    void ensurePrgThumbnailCached(uri.fsPath);
  }
  Telemetry.event("打开文件", {
    loadServiceTime,
    readFileTime,
    source,
  });

  // 处理同名TXT文件内容（仅在用户直接打开文件且设置项开启时执行，生成双链时跳过）
  if (
    project &&
    Settings.autoImportTxtFileWhenOpenPrg &&
    source !== "ReferenceBlockNode跳转打开-prg文件" &&
    source !== "ReferencesWindow跳转打开-prg文件"
  ) {
    setTimeout(async () => {
      if (tab.closing) return;
      try {
        // 构建TXT文件路径
        const prgPath = uri.fsPath;
        const txtPath = prgPath.replace(/\.prg$/, ".txt");

        // 检查TXT文件是否存在
        if (await exists(txtPath)) {
          // 读取TXT文件内容
          const txtContent = await readFile(txtPath);
          const lines = new TextDecoder()
            .decode(txtContent)
            .split("\n")
            .filter((line) => line.trim() !== "");

          if (lines.length > 0 && tab instanceof Project) {
            // 获取舞台上所有实体
            const entities = tab.stageManager.getEntities();

            // 计算外接矩形
            let startY = 0;
            if (entities.length > 0) {
              const boundingRect = Rectangle.getBoundingRectangle(
                entities.map((entity: any) => entity.collisionBox.getRectangle()),
              );
              startY = boundingRect.bottom;
            }

            // 创建并添加文本节点
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              const textNode = new TextNode(tab, {
                text: line,
                collisionBox: new CollisionBox([new Rectangle(new Vector(0, startY + i * 100), new Vector(300, 100))]),
                sizeAdjust: "auto",
              });
              tab.stageManager.add(textNode);
            }

            // 清空TXT文件内容，避免下次打开时重复吸入
            await writeFile(txtPath, new TextEncoder().encode(""));

            // 显示Toast提示
            toast.success(`已从同名TXT文件导入 ${lines.length} 条内容到舞台左下角`);

            // 发送遥测
            Telemetry.event("txt_content_imported", {
              line_count: lines.length,
            });

            // 设置项目状态为未保存
            tab.projectState = ProjectState.Unsaved;
          }
        }
      } catch (e) {
        console.warn("处理TXT文件时发生错误:", e);
      }
    }, 200);
  }

  return tab as any;
}

/**
 * 将旧版 JSON（1.x 系列）或旧版 msgpack 格式文件升级为新版 .prg 文件，
 * 生成在同一目录下，完成后弹窗提示并询问是否立即打开。
 */
export async function onUpgradeOldJson() {
  const path = await open({
    directory: false,
    multiple: false,
    filters: [{ name: "旧版工程文件", extensions: ["json"] }],
  });
  if (!path) return;

  const sourceUri = URI.file(path);
  const fileData = await readFile(sourceUri.fsPath);

  let rawData: Record<string, any>;
  if (fileData[0] === 0x7b) {
    try {
      rawData = JSON.parse(new TextDecoder().decode(fileData));
    } catch (e) {
      const errorMessage = e instanceof Error ? e.message : String(e);
      await Dialog.confirm("JSON解析出错", `错误信息：\n${errorMessage}`);
      return;
    }
  } else if (fileData.length >= 2 && fileData[0] === 0x84 && fileData[1] === 0xa7) {
    // 旧版 msgpack（魔数 0x84 0xa7 对应 4-element fixmap）
    const decoded = new Decoder().decode(fileData);
    if (typeof decoded !== "object" || decoded === null) {
      toast.error("文件格式无效，无法解析");
      return;
    }
    rawData = decoded as Record<string, any>;
  } else {
    toast.error("所选文件不是可识别的旧版工程文件（需要 JSON 格式）");
    return;
  }

  const t = performance.now();
  const upgraded = await toast
    .promise(ProjectUpgrader.convertVAnyToN1(rawData, sourceUri), {
      loading: "正在升级旧版工程文件...",
      success: () => {
        const time = performance.now() - t;
        Telemetry.event("升级json->prg", { time, length: fileData.length });
        return `转换成功，耗时 ${time}ms`;
      },
      error: (e) => {
        Telemetry.event("升级json->prg报错", { error: String(e) });
        return `转换失败，已发送错误报告，可在群内联系开发者\n${String(e)}`;
      },
    })
    .unwrap()
    .catch(() => null);
  if (!upgraded) return;

  const prgUri = sourceUri.with({ path: sourceUri.path.replace(/\.json$/, ".prg") });
  const prgPath = prgUri.fsPath;

  if (await exists(prgPath)) {
    const overwrite = await Dialog.confirm(
      "目标文件已存在",
      `文件 "${prgPath.split(/[\\/]/).pop()}" 已存在，是否覆盖？`,
      { destructive: true },
    );
    if (!overwrite) return;
  }

  // loadAllServices + stageManager.updateReferences() 是写入前必须的初始化步骤
  const tempProject = new Project(prgUri);
  loadAllServicesBeforeInit(tempProject);
  await tempProject.init();
  loadAllServicesAfterInit(tempProject);
  tempProject.stage = deserialize(upgraded.data, tempProject);
  tempProject.attachments = upgraded.attachments;
  tempProject.stageManager.updateReferences();
  await tempProject.save();
  await tempProject.dispose();

  const shouldOpen = await Dialog.confirm(
    "升级成功！",
    `已在原文件旁边生成了新文件：\n${prgPath}\n\n是否立即打开该文件？`,
  );
  if (shouldOpen) {
    await onOpenFile(prgUri, "upgradeFromJson");
  }
}

/**
 * 在当前激活的工程文件的同一目录下创建prg文件
 */
export async function createFileAtCurrentProjectDir(activeProject: Project | undefined, refresh: () => Promise<void>) {
  if (!activeProject || activeProject.isDraft) return;

  setTimeout(() => {
    Dialog.input("请输入文件名（不需要输入后缀名）").then(async (userInput) => {
      if (userInput === undefined || userInput.trim() === "") return;

      // 检查文件名是否合法
      const invalidChars = /[\\/:*?"<>|]/;
      if (invalidChars.test(userInput)) {
        toast.error('文件名不能包含以下字符：\\ / : * ? " < > |');
        return;
      }

      // 移除可能存在的.prg后缀
      let fileName = userInput.trim();
      if (fileName.endsWith(".prg")) {
        fileName = fileName.slice(0, -4);
      }

      // 创建新文件路径
      const currentDir = PathString.dirPath(activeProject.uri.fsPath);
      const newFilePath = currentDir + "/" + fileName + ".prg";

      // 检查文件是否已存在
      const fileExists = await exists(newFilePath);
      if (fileExists) {
        toast.error(`文件 "${fileName}.prg" 已存在，请使用其他文件名`);
        return;
      }

      const newUri = URI.file(newFilePath);

      // 创建新项目
      const newProject = Project.newDraft();
      newProject.uri = newUri;

      // 初始化项目
      loadAllServicesBeforeInit(newProject);
      newProject
        .init()
        .then(() => {
          loadAllServicesAfterInit(newProject);
          // 在舞台上创建文本节点
          const newTextNode = new TextNode(newProject, {
            text: fileName,
          });
          newProject.stageManager.add(newTextNode);
          newTextNode.isSelected = true;

          // 保存文件
          newProject
            .save()
            .then(async () => {
              // 更新项目列表和活动项目
              store.set(tabsAtom, [...store.get(tabsAtom), newProject]);
              store.set(activeTabAtom, newProject);
              await RecentFileManager.addRecentFileByUri(newUri);
              await refresh();
              toast.success(`成功创建新文件：${fileName}.prg`);
            })
            .catch((error) => {
              toast.error(`保存文件失败：${String(error)}`);
            });
        })
        .catch((error) => {
          toast.error(`初始化项目失败：${String(error)}`);
        });
    });
  }, 50); // 轻微延迟
}
