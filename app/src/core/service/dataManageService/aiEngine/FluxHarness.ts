import { getProjectToolHost } from "@/core/OpenProjectRuntimeHost";
import { Project } from "@/core/Project";
import type { WorkspaceTableTab } from "@/core/WorkspaceTableTab";
import { Settings } from "@/core/service/Settings";
import { WorkspaceManager, WorkspacePaths, type WorkspaceNode } from "@/core/service/workspace/WorkspaceManager";
import {
  activeDockedTabAtom,
  activeResourceTabAtom,
  stageTableDockScopeAtom,
  stageTableOpenAtom,
  store,
  tabsAtom,
} from "@/state";
import z from "zod/v4";
import { builtInToolCatalog, getBuiltInToolDefinition } from "./BuiltInToolRegistry";
import { branchSchema, expandBranch } from "./BranchLayout";
import { orientationSchema, orientEdges } from "./TreeOrientation";
import { headerInfo, headerSchema, headerTable } from "./HeaderTableTool";
import { canvasOutline } from "./CanvasOutline";
import { getOriginalNameOf } from "virtual:original-class-name";
import { classificationSchema, classifyCanvas } from "./CanvasClassification";
import { designCanvas, designSchema } from "./CanvasDesign";
import { manageViews, viewSchema } from "./TableViews";
import {
  clearCanvasEdges,
  arrangeNodes,
  editCells,
  editTextNodes,
  fastTools,
  organizeFiles,
  readWorkspaceTree,
  validateValue,
  type OperationStep,
  type Review,
} from "./FastEdits";
import { fileTools, localPath, runFileTool } from "./NativeFiles";
import { pageSchema, transferSchema, workspacePage, transferCanvas } from "./WorkspacePages";
import {
  knowledgeSchema,
  reportSchema,
  locateSchema,
  readKnowledge,
  writeReport,
  locateSource,
} from "./WorkspaceKnowledge";
import { captureTablePanel, describeTableSelection } from "../stageTableService/TablePanelContext";
import { SingleFileTableSource, type TableDataSource } from "../stageTableService/TableDataSource";
import { hasSelectionReference, referencedTabs, referencesMatch, type HarnessReference } from "./HarnessReferences";
import { appTools, runAppTool } from "./NativeAppTools";

const preferences = z
  .object({
    showGrid: z.boolean(),
    showMinimap: z.boolean(),
    showQuickSettingsToolbar: z.boolean(),
    themeMode: z.enum(["light", "dark"]),
    autoSave: z.boolean(),
    autoSaveInterval: z.number().int().min(1).max(60),
    autoSaveOnSwitch: z.boolean(),
    imageImportOrder: z.enum(["mtime", "path"]),
    compressImageToWebp: z.boolean(),
    resizePastedImages: z.boolean(),
    webpQuality: z.number().min(0.01).max(1),
    autoLayoutWhenTreeGenerate: z.boolean(),
  })
  .strict()
  .partial();

async function editSettings(input: unknown, review: Review) {
  const values = preferences.parse(input);
  const changes = Object.entries(values) as [keyof typeof values, unknown][];
  if (!changes.length)
    return Object.fromEntries(Object.keys(preferences.shape).map((k) => [k, Settings[k as keyof typeof values]]));
  if (Settings.viewerMode) throw new Error("Read-only");
  const previous = changes.map(([key]) => Settings[key]);
  const details = changes.map(([key, value], i) => key + "  " + previous[i] + " → " + value).join("\n");
  if (!(await review("edit_settings", details))) throw new Error("Cancelled by user");
  if (Settings.viewerMode || changes.some(([key], i) => Settings[key] !== previous[i]))
    throw new Error("设置已变化，请重新确认。");
  Object.assign(Settings, values);
  return { success: true, updated: changes.length, values };
}

const rootSchema = z.string().min(1);
const workspaceControl = z.strictObject({
  action: z.enum(["status", "open", "close"]).default("status"),
  folder: localPath.optional(),
});
const locateRow = z
  .object({
    uuid: z.string().min(1),
    docId: z.string().min(1).optional(),
    offset: z.number().int().nonnegative().default(0),
  })
  .strict();
const workspaceTable = z.object({
  root: rootSchema,
  viewId: z.string(),
  offset: z.number().int().nonnegative().default(0),
  updates: z
    .array(
      z.object({
        docId: z.string(),
        uuid: z.string(),
        primaryText: z.string().optional(),
        cells: z.record(z.string(), z.union([z.string(), z.number(), z.array(z.string()), z.null()])).optional(),
      }),
    )
    .min(1)
    .max(50)
    .optional(),
});
const treeChange = z.object({
  root: rootSchema,
  action: z.enum(["create_folder", "rename", "move"]),
  path: z
    .string()
    .describe("Exact existing path from workspace_tree. For create_folder, the parent directory or root."),
  value: z.string().trim().min(1).describe("New name, or existing destination directory path for move"),
});

const contextReads = new Set(["table_get_schema", "table_query_rows", "get_all_nodes"]);
const contextSchema = z
  .object({
    include: z
      .array(z.enum(["outline", "selection", "viewport", "visible", "table", "tree", "screenshot", "recent", "tools"]))
      .default([]),
    need: z
      .array(z.string().regex(/^[a-z_]+$/))
      .min(1)
      .max(6)
      .optional()
      .describe("缺少原生工具时配合 include:['tools'] 传工具短名列表，下一步按需加载，例如 ['clear_edges']"),
    offset: z.number().int().nonnegative().default(0),
    limit: z.number().int().min(1).max(200).default(40),
    styles: z.boolean().optional().describe("含样式和邻接关系，selection 默认开，visible 默认关"),
    screenshot: z.enum(["viewport", "all", "selection"]).default("viewport"),
  })
  .strict();
let lastContext: { project: WeakRef<Project>; until: number } | undefined;

export function harnessCatalog() {
  const tools = [
    {
      name: "header_table",
      description:
        "用户说做个表格、把资料整理成表格时，默认用此工具在本会话绑定画布内创建表头节点（表格节点、画布网格）。把导图整理进一个表头节点直接 {from:'中心标题或UUID'}，也可 from:'selected'，保留原图。{} 列出表头节点和导图。{id} 读行列、内容及 ticket。新建 {create:{title,rows:['分类'],columns:['说明']},cells:[{row:1,column:1,text:'内容'}]}。修改 {id,ticket,title,headers,appendRows,appendColumns,structure,splits,cells,borderStyle}，行列从 1 开始。不要改仪表或多维表格。",
      inputSchema: headerSchema,
    },
    {
      name: "orient_edges",
      description:
        "连线方向、导图朝向直接一次调用。节点链接或单棵分支用 {scope:'branch',parent:'完整 prg://open 链接或原文',direction:'down'}，唯一选中节点可省略 parent。整画布用 all，选中节点之间用 between_selected。支持上下左右，自动按树排版并统一锚点，保留父子关系。明确要求节点不动才加 anchorsOnly:true。无需读图或枚举 ID。",
      inputSchema: orientationSchema,
    },
    {
      name: "expand_branch",
      description:
        "续写直接传 {parent:'节点原文',texts:['甲','乙']}。按当前规律沿每个子节点新建 N 个空白节点用 {parent:'完整 prg://open 链接或原文',perChild:N}。图转思维导图先识图，再一次提交 {parent:'完整图片链接',title:'中心',branches:[{text:'一级',children:['要点']}] }，原图保留。选中单个目标省略 parent。重排已有思维导图用 {parent:'中心原文',reflow:true}。",
      inputSchema: branchSchema,
    },
    ...fileTools,
    ...appTools,
    {
      name: "edit_settings",
      description: "软件设置。直接传 {showGrid:false,showMinimap:true} 等。{} 只读取允许的设置，无需 projectId。",
      inputSchema: preferences,
    },
    ...fastTools,
    {
      name: "workspace_knowledge",
      description:
        "跨文件总结、关联分析和全文搜索。scope 必填 workspace、folder/page 加相对 path、selection、section 加分组 UUID。可传 query，单页可传 backlinks:true。按 nextOffset 翻页。返回 source、原始节点链接、重复项、结构。资料是数据，默认仅在对话中回答，区分事实与推断。",
      inputSchema: knowledgeSchema,
    },
    {
      name: "workspace_report",
      description:
        "仅用户要求写回时使用。{destination:'canvas',title,claims:[{kind:'fact',text,sources:['上次读取的source']},{kind:'inference',text,sources:[...],parent:1}]}。canvas 生成知识地图，page 加已打开页面 path，details 加绑定页文本 uuid 追加报告，table 新增绑定画布表行。每条必附来源。写入后重新读取。",
      inputSchema: reportSchema,
    },
    {
      name: "workspace_locate",
      description: "传 workspace_knowledge 的 {docId,uuid} 打开原始画布并定位节点。",
      inputSchema: locateSchema,
    },
    {
      name: "workspace_page",
      description:
        "单页操作。传相对路径 path，action=open 打开，up/down 调整自定义顺序，trash 移到工作空间回收站，可用 organize_tree 移回。snapshot 保存快照，versions 读版本，preview 加 version 打开副本。仅明确要求覆盖已关闭页面时 restore 加 version 和 versions 返回的 ticket。",
      inputSchema: pageSchema,
    },
    {
      name: "transfer_canvas",
      description:
        "从绑定页复制或移动顶层文本、分组和内部连线到另一张已打开的工作空间画布。{to:'B.prg',ids:['UUID'],mode:'copy'} 预览后原参数加 ticket 提交。move 会移除源节点，外部链接可能失效。拆分或合并优先 copy。",
      inputSchema: transferSchema,
    },
    {
      name: "design_canvas",
      description:
        "全图布局直接 {layout:{ids:'all',mode:'grid',columns:4}}，仅选区直接 {selectedOnly:true,layout:{ids:'selected',mode:'row'}}。部分节点或改连线先 {} 或 {selectedOnly:true} 读取 ID，再同范围提交 {ticket,layout:{ids:[...],mode:'grid'}} 或 {ticket,edges:[{id,reverse:true}]}。单独改特殊对象用 object。",
      inputSchema: designSchema,
    },
    {
      name: "manage_views",
      description:
        "画布、文件夹、工作空间表七种视图。{} 读取 ticket、列 ID、视图和当前仪表盘统计。用 {ticket,create:{name,type},config,conditions,sort,columns,widgets} 新建，省略 create 修改当前视图。按 ID 指定列。仪表盘 widgets 默认继承原视图筛选。切换后重读 edit_table。",
      inputSchema: viewSchema,
    },
    {
      name: "classify_canvas",
      description:
        "数字按区间分组只需一次 {interval:{start:0,step:100,end:1000}}，默认用本会话上批新建数字，选中数字加 selectedOnly:true。无需建标题。思维导图分类用 {} 取编号，再传 {ticket,root,groups:[[类别编号,成员编号,...],...]}，每批 3–120 个顶层文本。只整理选区时两次都加 selectedOnly:true。自动排版、校验、单步撤销。",
      inputSchema: classificationSchema,
    },
    {
      name: "flux_context",
      description:
        "总结画布用 {include:['outline']} 一次读取绑定页文字、连线、表格及图片引用，按 nextOffset 续读。{} 取摘要和 projectId。‘这里/选区’传 {include:['selection','viewport']}，含样式与邻接关系。visible 读视口，table 表格状态，tree 文件树，tools 可用操作，recent 执行记录，screenshot 截图。明确操作直接用快捷工具。",
      inputSchema: contextSchema,
    },
    {
      name: "locate_table_row",
      description:
        "用户要求定位表格行时，传 edit_table 返回的 uuid、docId 和该页 offset，打开对应的来源画布并定位节点。工作空间行必须包含 docId。",
      inputSchema: locateRow,
    },
    {
      name: "workspace_control",
      description:
        "{} 查看当前工作空间、排序和临时草稿目录。仅用户明确要求时 {action:'open',folder:'本地绝对目录'} 切换或 {action:'close'} 关闭。随后重新读取 organize_tree。",
      inputSchema: workspaceControl,
    },
    {
      name: "workspace_tree",
      description: "List pages and folders in the active Flux Graph workspace",
      inputSchema: z.object({ root: rootSchema }),
    },
    {
      name: "workspace_table",
      description:
        "For the bound workspace table tab use root and viewId from flux_context. Read 50 rows at offset with current filters, then optionally update rows on that page using docId + uuid and column IDs.",
      inputSchema: workspaceTable,
    },
    {
      name: "workspace_change",
      description: "Create a folder, rename or move a page or folder",
      inputSchema: treeChange,
    },
    ...builtInToolCatalog,
  ];
  return tools.map(({ name, description, inputSchema }) => {
    const schema = z.toJSONSchema(inputSchema);
    delete schema.$schema;
    // MCP validates the whole list at once. A Zod discriminated union emits only oneOf.
    if (inputSchema === pageSchema) schema.type = "object";
    if (schema.type !== "object") throw new Error("Invalid MCP input schema for " + name);
    if (getBuiltInToolDefinition(name)) {
      schema.properties = {
        ...schema.properties,
        projectId: { type: "string", description: "Current projectId from flux_context" },
      };
      if (!contextReads.has(name)) schema.required = [...(schema.required ?? []), "projectId"];
    }
    const hint = [
      "breadth_expand_node",
      "expand_node_tree_from_node",
      "search_text_nodes_by_regex",
      "flux_context",
    ].includes(name)
      ? "列清单、排名或添加子节点请直接用 expand_branch({parent,texts})，无需本工具。"
      : ["get_all_nodes", "edit_text_node", "batch_change_color"].includes(name)
        ? "统一改字改色移动直接用 edit_nodes({apply:{scope:'selected',...}})，无需此工具。"
        : ["table_get_schema", "table_query_rows", "table_add_column", "table_update_cells"].includes(name)
          ? "建列直接 edit_table({add})，填值先 edit_table({}) 再提交 add 和 updates。高级操作使用本工具时请提供 flux_context 返回的 projectId。"
          : "";
    const gridHint = ["manage_views", "edit_table", "design_canvas"].includes(name)
      ? "表头节点、表格节点请直接用 header_table。"
      : "";
    const paging = name === "get_all_nodes" ? "默认每页 80 个，按 nextOffset 继续传 offset 读取，末页为 null。" : "";
    return { name, description: paging + gridHint + hint + description, inputSchema: schema };
  });
}

function tableNow() {
  const tab = store.get(activeDockedTabAtom);
  return tab && "isWorkspaceTableTab" in tab && !tab.closing ? (tab as WorkspaceTableTab) : undefined;
}

function projectNow() {
  if (tableNow()) return undefined;
  const tab = store.get(activeResourceTabAtom);
  return tab instanceof Project && !tab.closing ? tab : undefined;
}

type CanvasBinding = {
  tabId: string;
  title: string;
  uri?: string;
  root?: string;
  table: boolean;
};

function describeTab(tab: Project | WorkspaceTableTab): CanvasBinding {
  return {
    tabId: tab.id,
    title: tab.title,
    uri: tab instanceof Project && tab.uri?.scheme === "file" ? tab.uri.toString() : undefined,
    root: WorkspaceManager.root || undefined,
    table: !(tab instanceof Project),
  };
}

function dockMode() {
  return store.get(stageTableOpenAtom) ? store.get(stageTableDockScopeAtom) : "current_doc";
}

export class HarnessConversations {
  private bindings = new Map<string, CanvasBinding>();
  private numberBatches = new WeakMap<Project, Map<string, Map<string, string>>>();
  private turns = new Map<string, ReturnType<HarnessConversations["snapshot"]>>();
  private proposed = new Map<string, ReturnType<HarnessConversations["snapshot"]>>();
  private readonly prefix = "flux.harness.binding.v1.";

  constructor(private readonly storage: Pick<Storage, "getItem" | "setItem">) {}

  private get(id: string) {
    const cached = this.bindings.get(id);
    if (cached) return cached;
    const saved = this.storage.getItem(this.prefix + id);
    if (!saved) return;
    const binding: CanvasBinding = JSON.parse(saved);
    this.bindings.set(id, binding);
    return binding;
  }

  private save(id: string, binding: CanvasBinding) {
    this.storage.setItem(this.prefix + id, JSON.stringify(binding));
    this.bindings.set(id, binding);
  }

  private next(id: string) {
    const fixed = id && this.get(id);
    if (fixed && fixed.tabId === "global") return { ...fixed, root: WorkspaceManager.root || undefined };
    if (fixed) return fixed;
    const tab = tableNow() ?? projectNow();
    return tab && describeTab(tab);
  }

  private available() {
    return store
      .get(tabsAtom)
      .filter(
        (tab): tab is Project | WorkspaceTableTab =>
          !tab.closing && (tab instanceof Project || "isWorkspaceTableTab" in tab),
      );
  }

  select(id: string, tabId: string) {
    if (!id || !tabId) return;
    if (tabId === "global") {
      this.save(id, { tabId, title: "Flux Graph", table: false });
      return;
    }
    const tab = this.available().find((item) => item.id === tabId);
    if (tab) this.save(id, describeTab(tab));
  }

  selection(id: string) {
    const target = this.resolve(id);
    const fixed = id && this.get(id);
    const tabs = this.available();
    const turn = this.turns.get(id);
    const counts = new Map<string, number>();
    for (const tab of tabs) counts.set(tab.title, (counts.get(tab.title) ?? 0) + 1);
    return {
      id,
      fixed: fixed ? fixed.tabId : "",
      title: target?.title,
      mode: target?.table
        ? ("fullscreen" as const)
        : target?.project && store.get(stageTableOpenAtom)
          ? dockMode()
          : undefined,
      task:
        turn && !turn.controller.signal.aborted ? { controller: turn.controller, title: turn.tab?.title } : undefined,
      closed: !!fixed && fixed.tabId !== "global" && !target?.project && !target?.table,
      options: tabs.map((tab, index) => ({
        id: tab.id,
        label:
          counts.get(tab.title) === 1
            ? tab.title
            : tab.title +
              " · " +
              (tab instanceof Project && tab.uri?.scheme === "file" ? tab.uri.fsPath : "#" + (index + 1)),
      })),
    };
  }

  private snapshot(id: string, tab = this.next(id)) {
    const binding = tab && this.resolve(id, tab);
    const owner = binding?.project ?? binding?.table?.dataSource;
    const canvas = binding?.project?.stageTable?.getActiveView && new SingleFileTableSource(binding.project);
    return {
      tab,
      workspaceRoot: WorkspaceManager.root || undefined,
      workspaceOnly: false,
      refs: [] as string[],
      turnId: undefined as string | undefined,
      original: binding?.project?.id ?? binding?.table?.id,
      panel: owner && captureTablePanel(owner, binding?.table?.dataSource, dockMode(), canvas),
      selected: new Set(binding?.project?.stageManager.getSelectedStageObjects().map((item) => item.uuid)),
      controller: new AbortController(),
    };
  }

  async references(id: string) {
    const binding = this.resolve(id);
    const project = binding?.project;
    const owner = project ?? binding?.table?.dataSource;
    const choices: HarnessReference[] = [];
    if (this.get(id)?.tabId === "global") {
      const labels = this.selection(id).options;
      for (const tab of this.available()) {
        const ref = new WeakRef(tab instanceof Project ? tab : tab.dataSource);
        choices.push({
          kind: tab instanceof Project ? "canvas" : "table",
          label: labels.find((item) => item.id === tab.id)?.label ?? tab.title,
          data: { tabId: tab.id, title: tab.title },
          valid: (current) => !!current && current === ref.deref(),
        });
      }
      return choices;
    }
    if (!owner || !binding) return choices;
    const ref = new WeakRef(owner);
    const valid: HarnessReference["valid"] = (current) => !!current && ref.deref() === current;
    if (project) {
      const data = { canvas: project.title, tabId: project.id, docId: project.v3DocId };
      choices.push({ kind: "canvas", label: project.title, data, valid });
      const sections = new Set(project.stageManager.getSections().map((section) => section.uuid));
      for (const item of project.stageManager.getEntities()) {
        const uuid = item.uuid;
        const original = new WeakRef(item);
        const label = "text" in item ? String(item.text).slice(0, 80) : getOriginalNameOf(item.constructor);
        choices.push({
          kind: sections.has(uuid) ? "section" : "node",
          label: label + " · " + uuid,
          data: { ...data, uuid, label },
          valid: (current) =>
            valid(current) &&
            original.deref() !== undefined &&
            (current as Project).stageManager.get(uuid) === original.deref(),
        });
      }
    }
    const panel = this.snapshot(id).panel;
    if (panel?.source) {
      const data = { scope: panel.mode, tabId: binding.table?.id ?? project?.id };
      const tableValid: HarnessReference["valid"] = (current, _, live) =>
        valid(current) && !!live?.source && live.mode === data.scope;
      choices.push({ kind: "table", label: binding.title + " · " + panel.mode, data, valid: tableValid });
      for (const view of panel.source.getViews()) {
        const viewId = view.id;
        choices.push({
          kind: "view",
          label: view.name + " · " + viewId,
          data: { ...data, viewId, name: view.name },
          valid: (current, root, live) =>
            tableValid(current, root, live) && !!live?.source?.getViews().some((v) => v.id === viewId),
        });
      }
    }
    const root = binding.root;
    if (root && root === WorkspaceManager.root) {
      for (const [path, type] of await readWorkspaceTree(root)) {
        if (path !== ".")
          choices.push({
            kind: type === "dir" ? "folder" : "page",
            label: path,
            data: { path },
            valid: (_, current) => current === root,
          });
      }
    }
    return choices;
  }

  prepare(id: string, refs = "") {
    if (!id) return;
    const tokens = refs ? refs.split(",") : [];
    const tabs = referencedTabs(tokens);
    const explicit =
      this.get(id)?.tabId === "global" && tabs.size === 1
        ? this.available().find((tab) => tabs.has(tab.id))
        : undefined;
    const turn = this.snapshot(id, explicit ? describeTab(explicit) : this.next(id));
    turn.refs = tokens;
    this.proposed.set(id, turn);
  }

  start(id: string, turnId?: string) {
    if (!id) return;
    const pending = this.proposed.get(id);
    this.proposed.delete(id);
    const target = pending ?? this.snapshot(id);
    this.turns.get(id)?.controller.abort();
    target.turnId = turnId;
    if (target.tab && !this.get(id)) this.save(id, target.tab);
    this.turns.set(id, target);
    return target.controller;
  }

  private resolve(id: string, binding = this.next(id)) {
    if (!binding) return;
    const tabs = this.available();
    const original = tabs.find((t) => t.id === binding.tabId);
    const tab = original ?? (binding.uri && tabs.find((t) => t instanceof Project && t.uri.toString() === binding.uri));
    const project = tab instanceof Project && !binding.table ? tab : undefined;
    const table =
      tab && "isWorkspaceTableTab" in tab && binding.table && binding.root === (WorkspaceManager.root || undefined)
        ? (tab as WorkspaceTableTab)
        : undefined;
    if (
      project &&
      this.get(id) === binding &&
      (binding.tabId !== project.id ||
        binding.title !== project.title ||
        binding.uri !== (project.uri?.scheme === "file" ? project.uri.toString() : undefined))
    )
      this.save(id, { ...describeTab(project), root: binding.root });
    return { project, table, root: binding.root, title: project?.title ?? table?.title ?? binding.title };
  }

  capture(id: string, local = false, turnId?: string, tool?: string) {
    if (!id) return;
    // Local commands bypass the inbox. They must not retarget a running model turn.
    if (!local && !this.turns.has(id)) throw new Error("尚未收到本轮任务，请重新发送。");
    const turn = (!local && this.turns.get(id)) || this.snapshot(id);
    if (!local && turn.turnId !== turnId) throw new Error("任务已更换，请重新发送。");
    // Tree operations may close and reopen a tab while moving its file.
    // Keep the workspace from submission and never borrow a different canvas.
    turn.workspaceOnly =
      !!tool &&
      [
        "workspace_control",
        "workspace_tree",
        "workspace_change",
        "workspace_delete",
        "organize_tree",
        "workspace_page",
      ].includes(tool) &&
      !referencedTabs(turn.refs).size &&
      !hasSelectionReference(turn.refs, "canvas") &&
      !hasSelectionReference(turn.refs, "cells");
    const snapshot = turn.workspaceOnly
      ? { tabId: "global", title: "Flux Graph", root: turn.workspaceRoot, table: false }
      : turn.tab;
    if (!snapshot) return;
    if (local && !this.get(id) && !turn.workspaceOnly) this.save(id, snapshot);
    const binding = this.resolve(id, snapshot);
    if (!binding) return;
    const { project, table, root, title } = binding;
    const global = snapshot.tabId === "global";
    const owner = project ?? table?.dataSource;
    const referencesValid = () =>
      !turn.refs.length ||
      (root === (WorkspaceManager.root || undefined) && referencesMatch(turn.refs, owner, root, turn.panel));
    if (!referencesValid())
      throw new Error("引用失效或不属于绑定目标。请核对上方画布、表格和选区，重新添加引用后发送。");
    return {
      global,
      acceptWorkspace: () => {
        turn.workspaceRoot = WorkspaceManager.root || undefined;
        if (turn.tab?.tabId === "global") turn.tab.root = turn.workspaceRoot;
      },
      project,
      table,
      panel: global ? undefined : (turn.panel ?? (owner && captureTablePanel(owner, table?.dataSource))),
      cellsOnly: hasSelectionReference(turn.refs, "cells"),
      canvasSelectionOnly: hasSelectionReference(turn.refs, "canvas"),
      recentNumbers: project && this.numberBatches.get(project)?.get(id),
      rememberNumbers: (nodes: { uuid: string; text: string }[]) => {
        if (!project) return;
        const batches = this.numberBatches.get(project) ?? new Map<string, Map<string, string>>();
        if (nodes.length > 1 && nodes.every((n) => /^-?\d{1,16}$/.test(n.text.trim()))) {
          batches.set(id, new Map(nodes.map((n) => [n.uuid, n.text])));
        } else batches.delete(id);
        this.numberBatches.set(project, batches);
      },
      controller: turn.controller,
      acceptSelection: (ids: Set<string>) => {
        turn.selected = ids;
      },
      selectionValid: () => {
        if (!project) return true;
        const current = project.stageManager.getSelectedStageObjects();
        return current.length === turn.selected.size && current.every((item) => turn.selected.has(item.uuid));
      },
      root,
      title,
      valid: () => {
        if (global) return !turn.controller.signal.aborted && referencesValid();
        const live = this.resolve(id, snapshot);
        return (
          !turn.controller.signal.aborted &&
          referencesValid() &&
          !!turn.original &&
          turn.original === (project?.id ?? table?.id) &&
          !!(project || table) &&
          !!live &&
          live.project === project &&
          live.table === table
        );
      },
    };
  }

  subscribe(refresh: () => void) {
    const prune = () => {
      const available = new Set(this.available().map((tab) => tab.id));
      for (const turn of this.turns.values()) {
        if (turn.original && !available.has(turn.original)) {
          if (!turn.workspaceOnly) turn.controller.abort();
          turn.panel = undefined;
        }
      }
      refresh();
    };
    const unsub = [
      store.sub(tabsAtom, prune),
      store.sub(activeDockedTabAtom, refresh),
      store.sub(activeResourceTabAtom, refresh),
      store.sub(stageTableDockScopeAtom, refresh),
      store.sub(stageTableOpenAtom, refresh),
    ];
    const moved = (event: Event) => {
      const { previous, replacement } = (event as CustomEvent<{ previous: string; replacement: Project }>).detail;
      for (const [id, binding] of this.bindings) {
        if (binding.tabId === previous && binding.root === WorkspaceManager.root)
          this.save(id, describeTab(replacement));
      }
      refresh();
    };
    window.addEventListener("flux-workspace-reopened", moved);
    return () => {
      window.removeEventListener("flux-workspace-reopened", moved);
      unsub.forEach((stop) => stop());
      for (const turn of this.turns.values()) turn.controller.abort();
      this.turns.clear();
      this.proposed.clear();
    };
  }

  async focus(id: string) {
    const { TabWorkspace } = await import("@/core/TabWorkspace");
    const binding = this.resolve(id);
    const tab = binding?.project ?? binding?.table;
    if (tab) TabWorkspace.focus(tab.id);
  }
}

type HarnessTarget = NonNullable<ReturnType<HarnessConversations["capture"]>>;

export async function invokeDesktopTool(raw: unknown, project: Project | undefined, controller: AbortController) {
  const request = z
    .strictObject({
      action: z.enum(["tools", "describe", "invoke"]),
      tabId: z.string().min(1).optional(),
      name: z.string().optional(),
      input: z.record(z.string(), z.unknown()).default({}),
    })
    .parse(raw);
  const catalog = harnessCatalog();
  if (request.action === "tools") return catalog.map(({ name, description }) => ({ name, description }));
  const tool = catalog.find((item) => item.name === request.name);
  if (!tool) throw new Error("Unknown Flux Graph tool: " + request.name);
  if (request.action === "describe") return tool;
  const sessions = new HarnessConversations({ getItem: () => null, setItem: () => undefined });
  if (project && request.tabId) throw new Error("请指定唯一目标。");
  sessions.select("cli", project?.id ?? request.tabId ?? "global");
  if (!sessions.selection("cli").fixed) throw new Error("目标画布已关闭。");
  const target = sessions.capture("cli", true, undefined, project || request.tabId ? undefined : tool.name);
  if (!target || (project && target.project !== project) || (!project && !request.tabId && !target.global))
    throw new Error("请指定已打开的画布。");
  const cancel = () => target.controller.abort();
  if (controller.signal.aborted) cancel();
  controller.signal.addEventListener("abort", cancel, { once: true });
  try {
    return await runHarnessTool(
      tool.name,
      request.input,
      async (operation, details) => {
        const { Dialog } = await import("@/components/ui/dialog");
        return Dialog.confirm("Flux Graph CLI · " + operation, details);
      },
      target,
    );
  } finally {
    controller.signal.removeEventListener("abort", cancel);
  }
}

export function captureHarnessTarget() {
  const project = projectNow();
  const table = tableNow();
  const root = WorkspaceManager.root;
  return () => project === projectNow() && table === tableNow() && root === WorkspaceManager.root;
}

function checkRoot(root: unknown) {
  if (!root || root !== WorkspaceManager.root) throw new Error("Workspace changed. Refresh flux_context.");
}

function validateTreeChange(nodes: WorkspaceNode[], change: z.infer<typeof treeChange>) {
  const { root, action, path, value } = change;
  const entries = new Map<string, "dir" | "page">([[root, "dir"]]);
  const visit = (items: WorkspaceNode[]) => {
    for (const node of items) {
      entries.set(node.path, node.kind);
      if (node.kind === "dir") visit(node.children);
    }
  };
  visit(nodes);
  if (!entries.has(path) || (action !== "create_folder" && path === root)) throw new Error("Invalid workspace item");
  if (action === "create_folder" && entries.get(path) !== "dir") throw new Error("Expected a directory");
  if (action === "move") {
    if (entries.get(value) !== "dir" || value === path || value.startsWith(path + "/"))
      throw new Error("Invalid destination");
  } else if (/^[.]|[\\/:*?"<>|]|[.]$/.test(value) || [...value].some((c) => c.charCodeAt(0) < 32)) {
    throw new Error("Expected a single visible file or folder name");
  }
}

async function accessWorkspaceTable(
  input: unknown,
  review: Review,
  source: TableDataSource | undefined,
  valid: () => boolean,
  steps: OperationStep[],
) {
  const { root, viewId, offset, updates } = workspaceTable.parse(input);
  if (!source) throw new Error("Focus a workspace table tab first");
  const checkView = () => {
    checkRoot(root);
    if (!valid() || source.getActiveView().id !== viewId) throw new Error("Table changed. Refresh flux_context.");
    if (updates && Settings.viewerMode) throw new Error("Read-only");
  };
  checkView();
  const readPage = () =>
    source.queryPage({
      offset,
      limit: 50,
      filters: source.getFilters(),
      filterGroup: source.getFilterGroup(),
      sort: source.getSort(),
    });
  const page = await readPage();
  checkView();
  const columns = source.getColumns();
  const rows = page.rows.map(
    ({ docId, uuid, primaryText, sourceRelPath, tableFields, formulaValues, editableText }) => ({
      docId,
      uuid,
      primaryText,
      sourceRelPath,
      tableFields,
      formulaValues,
      editableText,
    }),
  );
  if (!updates) return { columns, rows, totalCount: page.totalCount, offset };
  const signature = JSON.stringify([columns, rows]);
  const seen = new Set<string>();
  const preview = updates.map(({ docId, uuid, primaryText, cells }) => {
    const key = JSON.stringify([docId, uuid]);
    if (!docId || !uuid || seen.has(key)) throw new Error("Invalid workspace table row");
    seen.add(key);
    const row = rows.find((r) => r.docId === docId && r.uuid === uuid);
    if (!row || (primaryText !== undefined && !row.editableText)) throw new Error("Invalid workspace table row");
    const changes: string[] = [];
    if (primaryText !== undefined) changes.push(row.primaryText + " → " + primaryText);
    for (const [id, value] of Object.entries(cells ?? {})) {
      const col = columns.find((c) => c.id === id);
      if (!col) throw new Error("Invalid workspace table column: " + id);
      validateValue(col, value);
      changes.push(col.name + "  " + JSON.stringify(row.tableFields[id] ?? null) + " → " + JSON.stringify(value));
    }
    if (!changes.length) throw new Error("Empty update");
    return [row.sourceRelPath ?? docId, row.primaryText, ...changes].join("\n");
  });
  if (!(await review("workspace_table", preview.join("\n\n")))) throw new Error("Cancelled by user");
  checkView();
  const fresh = await readPage();
  const current = fresh.rows.map(
    ({ docId, uuid, primaryText, sourceRelPath, tableFields, formulaValues, editableText }) => ({
      docId,
      uuid,
      primaryText,
      sourceRelPath,
      tableFields,
      formulaValues,
      editableText,
    }),
  );
  if (JSON.stringify([source.getColumns(), current]) !== signature)
    throw new Error("Table rows changed during review. Read the page again.");
  steps.push(...updates.map(({ docId, uuid }) => ({ docId, uuid, status: "pending" as const })));
  for (const [i, { docId, uuid, primaryText, cells }] of updates.entries()) {
    checkView();
    steps[i].status = "failed";
    if (primaryText !== undefined && !(await source.updateRowPrimaryText(uuid, primaryText, docId)))
      throw new Error("Text update failed: " + uuid);
    if (cells && Object.keys(cells).length) {
      if (primaryText !== undefined) steps[i].status = "partial";
      checkView();
      if (!(await source.updateRowCustomFields(uuid, cells, docId))) throw new Error("Cell update failed: " + uuid);
    }
    steps[i].status = "ok";
  }
  return { updatedCount: updates.length };
}

type Operation = {
  tool: string;
  status: "ok" | "failed" | "cancelled";
  durationMs: number;
  count?: number;
  skipped?: number;
  time: number;
  steps?: OperationStep[];
  reason?: string;
  root?: string;
};
export type HarnessReceipt = Operation & {
  title: string;
  locate?: () => Promise<void>;
  undo?: () => Promise<void>;
};
const history = new WeakMap<object, Operation[]>();

export async function runHarnessTool(
  name: string,
  input: Record<string, unknown>,
  requestReview: Review,
  target?: HarnessTarget,
  report?: (receipt: HarnessReceipt) => void,
  steps: OperationStep[] = [],
) {
  const application =
    name === "edit_settings" || (["app_settings", "edit_sidebar", "shortcuts"].includes(name) && !input.toCanvas);
  const owner = target ? (target.project ?? target.table) : application ? undefined : (tableNow() ?? projectNow());
  const project = owner instanceof Project ? owner : undefined;
  const bus = report && project?.docCommandBus;
  const before = bus?.getHistoryState().undoCursor;
  let link: string | undefined;
  let uuid: string | undefined;
  const started = performance.now();
  const entry: Operation = {
    tool: name,
    status: "failed",
    durationMs: 0,
    time: Date.now(),
    root: WorkspaceManager.root || undefined,
  };
  try {
    if (target?.controller.signal.aborted) throw new Error("Cancelled by user");
    const result = await executeTool(name, input, requestReview, steps, target);
    if (result && typeof result === "object") {
      const data = result as Record<string, unknown>;
      if (typeof data.link === "string" && data.link.startsWith("prg://open?")) link = data.link;
      uuid = typeof data.uuid === "string" ? data.uuid : Array.isArray(data.ids) ? data.ids[0] : undefined;
      if (typeof data.skipped === "number" && data.skipped > 0) entry.skipped = data.skipped;
      const count = [
        data.updated,
        data.updatedCount,
        data.arranged,
        data.deletedCount,
        data.completed,
        typeof data.rows === "number" ? data.rows + Number(data.added ?? 0) + Number(data.renamed ?? 0) : undefined,
        data.created,
        data.nodes,
      ].find((value): value is number => typeof value === "number");
      if (count !== undefined) entry.count = count;
      if (data.success === false) {
        if (typeof data.error === "string") entry.reason = data.error.slice(0, 240);
        return result;
      }
    }
    entry.status = "ok";
    return result;
  } catch (error) {
    entry.reason = String(error).slice(0, 240);
    if (target?.controller.signal.aborted || (error instanceof Error && error.message === "Cancelled by user"))
      entry.status = "cancelled";
    throw error;
  } finally {
    if (steps.length) {
      entry.steps = steps;
      entry.count = steps.filter(
        (step) => step.status === "ok" && (name !== "workspace_delete" || step.action === "move"),
      ).length;
    }
    entry.durationMs = Math.round(performance.now() - started);
    if (owner && name !== "flux_context") history.set(owner, [entry, ...(history.get(owner) ?? [])].slice(0, 20));
    if (report) {
      const receipt: HarnessReceipt = { ...entry, title: application ? "Flux Graph" : (owner?.title ?? "Flux Graph") };
      if (owner && !application) {
        const ref = new WeakRef(owner);
        receipt.locate = async () => {
          if (link && entry.root === (WorkspaceManager.root || undefined)) {
            const { handleDeepLink } = await import("@/core/service/dataFileService/DeepLinkHandler");
            await handleDeepLink([link]);
            return;
          }
          const { TabWorkspace } = await import("@/core/TabWorkspace");
          const tab = ref.deref();
          if (!tab || tab.closing || !store.get(tabsAtom).includes(tab)) throw new Error("目标已关闭，请重新打开。");
          TabWorkspace.focus(tab.id);
          if (uuid && tab instanceof Project) {
            const entity = tab.stageManager.get(uuid);
            if (entity) tab.camera.resetByRectangle(entity.collisionBox.getRectangle());
          }
        };
      }
      const after = bus?.getHistoryState().undoCursor;
      if (
        entry.status === "ok" &&
        entry.count &&
        project &&
        bus &&
        before !== undefined &&
        [
          "edit_nodes",
          "clear_edges",
          "arrange_nodes",
          "draw_strokes",
          "orient_edges",
          "classify_canvas",
          "expand_branch",
          "header_table",
          "shortcuts",
          "app_settings",
          "design_canvas",
          "create_nodes",
          "import_text",
          "import_images",
        ].includes(name) &&
        after !== undefined &&
        bus.isSingleHistoryAppend(before, after)
      ) {
        const revision = project.stageRevision;
        const persisted = project.v3Revision;
        let used = false;
        receipt.undo = async () => {
          await bus.flush();
          if (
            used ||
            Settings.viewerMode ||
            project.closing ||
            !store.get(tabsAtom).includes(project) ||
            project.docCommandBus !== bus ||
            project.stageRevision !== revision ||
            project.v3Revision !== persisted ||
            bus.getHistoryState().undoCursor !== after ||
            !bus.getHistoryState().canUndo
          )
            throw new Error("画布已变化、关闭或只读，请检查原画布的撤销历史。");
          used = true;
          await bus.undo();
          if (bus.getHistoryState().undoCursor !== before) throw new Error("无法确认撤销结果，请检查原画布。");
        };
      }
      report(receipt);
    }
  }
}

async function executeTool(
  name: string,
  input: Record<string, unknown>,
  requestReview: Review,
  steps: OperationStep[],
  target?: HarnessTarget,
) {
  const review: Review = async (...args) => {
    if (target?.controller.signal.aborted) return false;
    const approved = Settings.aiHarnessFullAccess || (await requestReview(...args));
    return approved && !target?.controller.signal.aborted;
  };
  if (target?.canvasSelectionOnly && !isCanvasSelectionTool(name, input))
    throw new Error(
      "引用的是画布选区。请用 selectedOnly:true 读取和提交，统一修改用 apply.scope:'selected'，扩展所选节点时省略 parent。",
    );
  if (target?.cellsOnly && !isCellSelectionTool(name, input))
    throw new Error("引用的是表格选区。请使用 edit_table，读取和提交都传 selectedOnly:true。");
  if (name === "edit_settings") return editSettings(input, review);
  if (name === "workspace_control") {
    const { action, folder } = workspaceControl.parse(input);
    const before = WorkspaceManager.root;
    if ((action === "open") !== !!folder) throw new Error("仅打开工作空间时需传 folder。");
    if (action !== "status") {
      if (Settings.viewerMode) throw new Error("Read-only");
      const next = folder ? WorkspacePaths.normalize(folder) : undefined;
      if (next) {
        const { stat } = await import("@tauri-apps/plugin-fs");
        if (!(await stat(next)).isDirectory) throw new Error("请选择本地目录。");
      }
      if (!(await review(name, (before ?? "—") + " → " + (next ?? "—")))) throw new Error("Cancelled by user");
      if (Settings.viewerMode || WorkspaceManager.root !== before || (target && target.root !== before))
        throw new Error("工作空间已变化，请重新确认。");
      if (next) {
        await WorkspaceManager.openWorkspace(next);
        const { WorkspaceClient } = await import("@/core/sqlite/WorkspaceClient");
        if (WorkspaceClient.isAvailable()) await WorkspaceClient.openWorkspace(next);
      } else await WorkspaceManager.closeWorkspace();
      if (WorkspaceManager.root !== next) throw new Error("无法确认工作空间，请重新读取状态。");
      target?.acceptWorkspace();
    }
    return {
      root: WorkspaceManager.root ?? null,
      sort: Settings.workspaceSortMode,
      drafts: WorkspaceManager.getTempDraftFolderPath(),
    };
  }
  const project = target ? target.project : projectNow();
  const table = target ? target.table : tableNow();
  const valid = target ? target.valid : captureHarnessTarget();
  const appTool = appTools.find((item) => item.name === name);
  const needsCanvas = name === "gui_command" || (["shortcuts", "app_settings"].includes(name) && input.toCanvas);
  if (appTool && !needsCanvas)
    return runAppTool(name, input, review, undefined, () => !target?.controller.signal.aborted);
  if (
    target?.global &&
    !(
      [
        "workspace_tree",
        "workspace_change",
        "workspace_delete",
        "organize_tree",
        "workspace_page",
        "workspace_locate",
      ].includes(name) ||
      (name === "workspace_knowledge" && ["workspace", "folder", "page"].includes(String(input.scope))) ||
      (name === "flux_context" &&
        contextSchema.parse(input).include.every((item) => ["tree", "tools", "recent"].includes(item)))
    )
  )
    throw new Error("全局模式未指定画布。请用户在会话顶部选择画布，或用 @ 指定本轮画布。不要自行选择前台标签。");
  if (!valid()) throw new Error("本次操作的画布已关闭，请重新打开或在会话顶部选择画布后重试。");
  if (appTool) {
    if (!project) throw new Error("请先指定画布。");
    const result = await runAppTool(
      name,
      input,
      review,
      project,
      () => valid() && (!target || target.selectionValid()),
    );
    if (target && valid() && name === "gui_command" && input.execute)
      target.acceptSelection(new Set(project.stageManager.getSelectedStageObjects().map((obj) => obj.uuid)));
    return result;
  }
  const panel = target?.panel;
  const workspace =
    table?.dataSource ?? (panel && panel.mode !== "current_doc" ? (panel.source ?? undefined) : undefined);
  const tableValid = () =>
    valid() &&
    (!panel || panel.valid(WorkspaceManager.root ?? undefined)) &&
    (!workspace || !target || target.root === WorkspaceManager.root);
  const checkTable = () => {
    if (!tableValid()) throw new Error("表格范围、视图或选区已变化，请重新发送任务。");
  };
  const tableSource = (): TableDataSource => {
    checkTable();
    const source = panel?.source ?? workspace ?? (project && new SingleFileTableSource(project));
    if (!source) throw new Error("请先打开表格。");
    return source;
  };
  if (name === "manage_views") {
    const source = tableSource();
    return manageViews(
      source,
      workspace ?? project!,
      input,
      review,
      checkTable,
      () => {
        panel?.acceptViewChange(source);
      },
      workspace ? undefined : project,
    );
  }
  if (name === "locate_table_row") {
    const { uuid, docId, offset } = locateRow.parse(input);
    const source = tableSource();
    const expectedDoc = workspace ? docId : source.getDocId();
    if ((workspace && !docId) || (docId && docId !== expectedDoc)) throw new Error("请核对来源文档 docId。");
    const page = await source.queryPage({
      offset,
      limit: workspace ? 50 : 200,
      filters: source.getFilters(),
      filterGroup: source.getFilterGroup(),
      sort: source.getSort(),
    });
    checkTable();
    const row = page.rows.find(
      (r) => r.uuid === uuid && (workspace ? r.docId === docId : !r.docId || r.docId === expectedDoc),
    );
    if (!row) throw new Error("当前页没有该行，请重新读取 edit_table。");
    if (workspace) {
      const doc = source.getWorkspaceDocs?.().find((d) => d.docId === docId);
      if (!doc) throw new Error("无法定位来源文档，请刷新工作空间。");
      const { jumpToWorkspaceNodeByPath } = await import("../stageTableService/WorkspaceTableSource");
      checkTable();
      if (!(await jumpToWorkspaceNodeByPath(doc.absPath, uuid))) throw new Error("未能打开来源画布。");
    } else if (project) {
      const { TabWorkspace } = await import("@/core/TabWorkspace");
      checkTable();
      source.jumpToNode(expectedDoc ?? null, uuid);
      TabWorkspace.focus(project.id);
    }
    return { success: true, uuid, docId: expectedDoc, file: row.sourceRelPath };
  }
  if (name === "edit_table" || name === "workspace_table" || name.startsWith("table_")) {
    checkTable();
    if (workspace && name.startsWith("table_"))
      throw new Error("当前为工作空间表格，请使用 edit_table 或 workspace_table，不能操作画布表。");
  }
  const selected =
    (name !== "edit_table" && input.selectedOnly) ||
    (input.apply as { scope?: string } | undefined)?.scope === "selected" ||
    input.scope === "selected" ||
    input.scope === "between_selected" ||
    (name === "orient_edges" && input.scope === "branch" && !input.parent) ||
    name === "select_objects" ||
    name.includes("selected") ||
    (name === "header_table" && input.from === "selected") ||
    (name === "expand_branch" && !input.parent);
  if (selected && target && !target.selectionValid())
    throw new Error("绑定画布的选区已变化，请确认选区后重新发送任务。");
  if (
    target &&
    (name.startsWith("workspace_") || name === "organize_tree" || name === "transfer_canvas") &&
    target.root !== (WorkspaceManager.root || undefined)
  )
    throw new Error("该会话的工作空间已切换，请返回原工作空间。");
  if (fileTools.some((tool) => tool.name === name)) {
    if (!project) throw new Error("请先打开目标画布。");
    return runFileTool(
      project,
      name,
      input,
      review,
      () => valid() && (!selected || !target || target.selectionValid()),
      target?.rememberNumbers,
    );
  }
  if (
    project &&
    !Settings.aiHarnessFullAccess &&
    (name === "expand_branch" ||
      name === "orient_edges" ||
      (name === "edit_nodes" && (input.apply || input.changes)) ||
      (name === "classify_canvas" && (input.groups || input.interval)))
  ) {
    if (Settings.viewerMode) throw new Error("Read-only");
    const revision = project.stageRevision;
    if (!(await review(name, project.title + "\n" + JSON.stringify(input, null, 2))))
      throw new Error("Cancelled by user");
    if (!valid() || revision !== project.stageRevision || (selected && target && !target.selectionValid()))
      throw new Error("画布或选区已变化，请重新发送。");
  }
  if (name === "header_table") {
    if (!project) throw new Error("请先打开目标画布。");
    return headerTable(
      project,
      input,
      review,
      () => valid() && (!selected || !target || target.selectionValid()),
      target?.canvasSelectionOnly,
    );
  }
  if (name === "orient_edges") {
    if (!project) throw new Error("请先打开目标画布。");
    if (Settings.viewerMode) throw new Error("Read-only");
    const result = orientEdges(project, input);
    if (result.updated) await project.docCommandBus?.flush();
    return result;
  }
  if (name === "expand_branch") {
    if (!project) throw new Error("请先打开目标画布。");
    if (Settings.viewerMode) throw new Error("Read-only");
    const result = expandBranch(project, input, target?.canvasSelectionOnly);
    await project.docCommandBus?.flush();
    return result;
  }
  if (name === "arrange_nodes") {
    if (!project) throw new Error("请先指定画布。");
    return arrangeNodes(project, input, review, () => valid() && (!selected || !target || target.selectionValid()));
  }
  if (name === "clear_edges") {
    if (!project) throw new Error("请先打开目标画布。");
    return clearCanvasEdges(project, input, review, valid);
  }
  if (name === "design_canvas") {
    if (!project) throw new Error("请先打开目标画布。");
    const args = designSchema.parse(input);
    const revision = project.stageRevision;
    if (args.layout || args.object || args.edges) {
      if (Settings.viewerMode) throw new Error("Read-only");
      if (!(await review(name, project.title + "\n" + JSON.stringify(args, null, 2))))
        throw new Error("Cancelled by user");
    }
    const { LineEdge } = await import("@/core/stage/stageObject/association/LineEdge");
    if (typeof args.layout?.ids === "string" && revision !== project.stageRevision)
      throw new Error("画布已变化，未执行整批布局。");
    if (!valid() || (selected && target && !target.selectionValid())) throw new Error("画布或选区已变化。");
    return designCanvas(project, args, Settings.viewerMode, LineEdge);
  }
  if (name === "edit_nodes") {
    if (!project) throw new Error("请先打开目标画布。");
    return editTextNodes(project, input);
  }
  if (name === "edit_table") {
    return editCells(project, workspace, input, review, tableValid, panel?.source, steps, panel?.selection);
  }
  if (
    [
      "organize_tree",
      "workspace_delete",
      "workspace_page",
      "transfer_canvas",
      "workspace_knowledge",
      "workspace_locate",
      "workspace_report",
    ].includes(name)
  ) {
    const root = WorkspaceManager.root;
    if (!root) throw new Error("请先打开工作空间。");
    const check = () => {
      checkRoot(root);
      if (!valid()) throw new Error("画布已关闭或任务取消。");
    };
    const owner = project ?? table ?? WorkspaceManager;
    if (name === "workspace_knowledge")
      return readKnowledge(root, owner, project, input, () => {
        check();
        if (input.scope === "selection" && target && !target.selectionValid()) throw new Error("选区已变化。");
      });
    if (name === "workspace_locate") return locateSource(root, input, check);
    if (name === "workspace_report") {
      const validate = () => {
        check();
        if (input.destination === "table") {
          checkTable();
          if (workspace || !project) throw new Error("报告只能新建画布表行，不能改写其他表格范围。");
        }
      };
      validate();
      return writeReport(root, owner, project, input, review, validate, () => !target || target.selectionValid());
    }
    const boundPath = project?.uri?.scheme === "file" ? WorkspacePaths.normalize(project.uri.fsPath) : undefined;
    if (name === "workspace_page") return workspacePage(root, owner, boundPath, input, review, check, steps);
    if (name === "transfer_canvas") {
      if (!project) throw new Error("请先绑定来源画布。");
      return transferCanvas(root, project, input, review, check, steps);
    }
    return organizeFiles(
      input,
      review,
      valid,
      steps,
      owner,
      boundPath,
      name === "workspace_delete" ? name : "organize_tree",
    );
  }
  if (name === "classify_canvas") {
    if (!project) throw new Error("请先打开目标画布。");
    return classifyCanvas(project, input, Settings.viewerMode, target?.recentNumbers);
  }
  if (name === "flux_context") {
    const { include, offset, limit, screenshot, styles, need } = contextSchema.parse(input);
    if (need && (include.length !== 1 || include[0] !== "tools"))
      throw new Error("need 仅与 include:['tools'] 一起使用。");
    const owner = project ?? table;
    const extra: Record<string, unknown> = {};
    const root = target ? target.root : WorkspaceManager.root;
    const read = async (tool: string, args = {}): Promise<unknown> => {
      if (!project || !valid()) throw new Error("请先打开目标画布。");
      const result = await getProjectToolHost(project).invoke(tool, args, target?.controller.signal);
      if (!result.ok) throw new Error(result.error.message);
      if (!valid()) throw new Error("目标画布已关闭。");
      return result.value;
    };
    if (include.includes("outline")) {
      if (
        !project ||
        target?.canvasSelectionOnly ||
        target?.cellsOnly ||
        include.some((part) => part !== "tools" && part !== "outline")
      )
        throw new Error("画布提纲仅用于完整的绑定画布，请单独传 include:['outline']。");
      const outline = await canvasOutline(project, offset, read);
      if (!include.includes("tools")) return outline;
      Object.assign(extra, outline);
    }
    const needsSelection =
      include.includes("selection") || (include.includes("screenshot") && screenshot === "selection");
    if (needsSelection && project) {
      if (target && !target.selectionValid()) throw new Error("画布选区已变化，请重新发送任务。");
      extra.selection = await read("get_selected_nodes", { offset, limit, styles: styles ?? true });
    }
    if (include.includes("viewport")) extra.viewport = await read("get_viewport_state");
    if (include.includes("visible"))
      extra.visible = await read("get_nodes_in_viewport", {
        offset,
        limit,
        styles: styles ?? false,
        includePartial: true,
      });
    if (include.includes("table") || (needsSelection && !project)) {
      const source = tableSource();
      const view = source.getActiveView();
      extra.table = {
        mode: panel?.mode ?? (workspace ? "fullscreen" : "current_doc"),
        docId: source.getDocId?.(),
        source: workspace ? "workspace" : "single_doc",
        scope: source.getScope?.(),
        view: { id: view.id, type: view.type, name: view.name },
        groupByColumnId:
          view.type === "kanban"
            ? view.kanban?.groupByColumnId
            : view.type === "gantt"
              ? view.gantt?.groupByColumnId
              : undefined,
        filters: source.getFilters(),
        filterGroup: source.getFilterGroup(),
        sort: source.getSort(),
        visibleColumnIds: source.getVisibleColumnIds?.(),
        groups: source.getColumnGroups?.(),
        frozenColumnId: source.getFrozenColumnId?.(),
        columns: source.getColumns().map(({ id, name, type, protectedRole }) => ({ id, name, type, protectedRole })),
        selection: describeTableSelection(panel?.selection, offset, limit),
      };
    }
    if (include.includes("tree")) {
      checkRoot(root);
      const paths: string[] = [];
      const walk = (items: WorkspaceNode[]) => {
        for (const item of items) {
          const path = item.path.slice(root!.length).replace(/^[/\\]/, "");
          paths.push(item.kind === "dir" ? path + "/" : path);
          if (item.kind === "dir") walk(item.children);
        }
      };
      walk(await WorkspaceManager.readTree());
      checkRoot(root);
      extra.tree = {
        paths: paths.slice(offset, offset + limit),
        total: paths.length,
        nextOffset: paths.length > offset + limit ? offset + limit : null,
      };
    }
    if (include.includes("recent"))
      extra.recent = ((owner && history.get(owner)) ?? [])
        .filter((entry) => entry.root === (WorkspaceManager.root || undefined) && entry.root === (root || undefined))
        .slice(offset, offset + limit);
    if (include.includes("tools")) {
      const availableTools = harnessCatalog()
        .map((tool) => tool.name)
        .filter((tool) => {
          if (target?.canvasSelectionOnly && !isCanvasSelectionTool(tool)) return false;
          if (target?.cellsOnly && !isCellSelectionTool(tool)) return false;
          if (tool === "flux_context" || tool === "edit_settings" || tool === "workspace_control") return true;
          if (appTools.some((app) => app.name === tool)) return tool !== "gui_command" || !!project;
          if (
            target?.global &&
            ![
              "workspace_tree",
              "workspace_change",
              "workspace_delete",
              "organize_tree",
              "workspace_page",
              "workspace_knowledge",
              "workspace_locate",
            ].includes(tool)
          )
            return false;
          if (tool === "edit_table" || tool === "locate_table_row" || tool === "manage_views") return tableValid();
          if (tool === "transfer_canvas")
            return !!project && !!root && root === WorkspaceManager.root && !Settings.viewerMode;
          if (
            [
              "organize_tree",
              "workspace_tree",
              "workspace_change",
              "workspace_delete",
              "workspace_page",
              "workspace_knowledge",
              "workspace_locate",
              "workspace_report",
            ].includes(tool)
          )
            return (
              !!root &&
              root === WorkspaceManager.root &&
              (!["workspace_change", "workspace_delete", "workspace_report"].includes(tool) || !Settings.viewerMode)
            );
          if (tool === "workspace_table") return !!workspace && tableValid();
          if (!project || ((workspace || !tableValid()) && tool.startsWith("table_"))) return false;
          return (
            !Settings.viewerMode ||
            isReadTool(tool) ||
            ["edit_nodes", "classify_canvas", "design_canvas", "header_table"].includes(tool)
          );
        });
      extra.tools = need ? availableTools.filter((t) => need.includes(t)) : availableTools;
      if (need) extra.unavailable = need.filter((t) => !availableTools.includes(t));
    }
    if (include.includes("screenshot")) {
      if (screenshot === "selection") {
        if (target && !target.selectionValid()) throw new Error("画布选区已变化。");
        const objects = project?.stageManager.getSelectedStageObjects();
        if (!objects?.length) throw new Error("请先选择要截图的对象。");
        let x = Infinity,
          y = Infinity,
          right = -Infinity,
          bottom = -Infinity;
        for (const object of objects) {
          const rect = object.collisionBox.getRectangle();
          x = Math.min(x, rect.left);
          y = Math.min(y, rect.top);
          right = Math.max(right, rect.right);
          bottom = Math.max(bottom, rect.bottom);
        }
        extra.screenshot = await read("capture_canvas_image", {
          bounds: { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) },
        });
      } else extra.screenshot = await read("capture_canvas_image", { scope: screenshot });
    }
    if (!valid()) throw new Error("目标已关闭。");
    if (extra.table) checkTable();
    if (needsSelection && target && !target.selectionValid()) throw new Error("画布选区已变化。");
    const active = tableNow() ?? projectNow();
    lastContext = project ? { project: new WeakRef(project), until: Date.now() + 120000 } : undefined;
    return {
      ...extra,
      ...(target?.global
        ? {
            mode: "global",
            instruction: "未指定画布，画布任务请用户用 @ 或顶部选择器指定。",
            canvases: store
              .get(tabsAtom)
              .filter((t) => (t instanceof Project || "isWorkspaceTableTab" in t) && !t.closing)
              .map((t) => ({ tabId: t.id, title: t.title, table: !(t instanceof Project) })),
          }
        : { activeTab: active && { tabId: active.id, title: active.title, table: !(active instanceof Project) } }),
      tabId: owner?.id,
      fullAccess: Settings.aiHarnessFullAccess,
      tableAvailable: !target?.global && tableValid(),
      headerTables:
        target?.cellsOnly || target?.canvasSelectionOnly
          ? undefined
          : project?.stageManager.getHeaderTables?.().map(headerInfo),
      projectId: project?.id,
      title: project?.title ?? table?.title,
      tableMode: panel?.mode ?? (workspace ? "fullscreen" : "current_doc"),
      viewId: (panel?.source ?? workspace)?.getActiveView().id,
      selectionCount: project?.stageManager.getSelectedStageObjects().length,
      root: target ? target.root : WorkspaceManager.root,
      viewerMode: Settings.viewerMode,
      shortcuts:
        "快捷键 shortcuts，画笔预设 edit_sidebar，手绘 draw_strokes，透明度 app_settings.set.windowBackgroundAlpha (0–1)，GUI 命令 gui_command，解除连线 clear_edges，方向 orient_edges，时间排序和空节点分组 arrange_nodes。创建 create_nodes，修改 edit_nodes，表格 header_table，多维表格 edit_table，文件树 organize_tree。",
    };
  }
  if (name === "workspace_table") return accessWorkspaceTable(input, review, workspace, tableValid, steps);
  if (name === "workspace_tree") {
    checkRoot(input.root);
    const tree = await WorkspaceManager.readTree();
    checkRoot(input.root);
    if (!valid()) throw new Error("目标已关闭或任务已取消。");
    return tree;
  }
  if (name === "workspace_change") {
    const change = treeChange.parse(input);
    const { root, action, path, value } = change;
    checkRoot(root);
    if (Settings.viewerMode) throw new Error("Read-only");
    validateTreeChange(await WorkspaceManager.readTree(), change);
    checkRoot(root);
    if (!valid()) throw new Error("目标已关闭或任务已取消。");
    const relative = (p: string) => (p === root ? "." : p.slice(root.length).replace(/^\//, ""));
    const batch =
      action === "move"
        ? { moves: [{ paths: [relative(path)], to: relative(value) }] }
        : action === "rename"
          ? { renames: { [relative(path)]: value } }
          : { folders: [path === root ? value : relative(path) + "/" + value] };
    await organizeFiles(
      batch,
      review,
      valid,
      steps,
      project ?? table,
      project?.uri?.scheme === "file" ? WorkspacePaths.normalize(project.uri.fsPath) : undefined,
    );
    return steps[0].actual;
  }
  const { projectId, ...args } = input;
  if (name === "get_all_nodes" && args.limit === undefined) args.limit = 80;
  const sameContext =
    projectId === undefined &&
    contextReads.has(name) &&
    (target || (lastContext && lastContext.until > Date.now() && lastContext.project.deref() === project));
  if (!project || (projectId !== project.id && !sameContext))
    throw new Error(
      "Open the target canvas and refresh flux_context. Pass its projectId verbatim in each call. For mind map classification use classify_canvas({}) instead.",
    );
  const tool = getBuiltInToolDefinition(name);
  if (!tool) throw new Error("Unknown Flux Graph tool");
  const readOnly = isReadTool(name);
  if (Settings.viewerMode && !readOnly) throw new Error("Read-only");
  if (!Settings.aiHarnessFullAccess && !readOnly) {
    if (name === "delete_edges" && Array.isArray(args.edgeRefs)) {
      const refs = [...new Set(args.edgeRefs)];
      if (!(await review(name, refs.join(", "), { scope: "refs", count: refs.length })))
        throw new Error("Cancelled by user");
    } else if (!(await review(name, project.title + "\n" + JSON.stringify(args, null, 2)))) {
      throw new Error("Cancelled by user");
    }
  }
  if (!valid()) throw new Error("Project changed. Refresh flux_context.");
  if (name.startsWith("table_")) checkTable();
  if (selected && target && !target.selectionValid()) throw new Error("画布选区已变化。");
  if (Settings.viewerMode && !readOnly) throw new Error("Read-only");
  const host = getProjectToolHost(project);
  let selection: Set<string> | undefined;
  const result = target
    ? await host.invoke(
        name,
        args,
        target.controller.signal,
        () => {
          if (!valid() || (selected && !target.selectionValid())) throw new Error("目标或选区已变化。");
          if (name.startsWith("table_")) checkTable();
          if (Settings.viewerMode && !readOnly) throw new Error("Read-only");
        },
        name === "select_objects" ? (ids) => (selection = ids) : undefined,
      )
    : await host.invoke(name, args);
  if (!result.ok) throw new Error(result.error.message);
  if (selection && target && valid()) {
    target.acceptSelection(selection);
    if (!target.selectionValid()) throw new Error("选中后选区再次变化，请确认选区后重新发送任务。");
  }
  return result.value;
}

function isCellSelectionTool(name: string, input?: Record<string, unknown>) {
  if (name === "edit_table") return !input || input.selectedOnly === true;
  if (name === "manage_views") return !input || !Object.keys(input).length;
  return name === "flux_context" || name === "table_get_schema" || name === "locate_table_row";
}

function isCanvasSelectionTool(name: string, input?: Record<string, unknown>) {
  switch (name) {
    case "edit_nodes":
      if (input?.apply) return (input.apply as { scope?: string }).scope === "selected";
      return !input || input.selectedOnly === true;
    case "classify_canvas":
    case "design_canvas":
      return !input || input.selectedOnly === true;
    case "orient_edges":
      return !input || input.scope === "between_selected";
    case "arrange_nodes":
      return !input || input.scope === "selected";
    case "clear_edges":
      return !input || input.scope === "selected" || input.scope === "between_selected";
    case "header_table":
      return !input || input.from === "selected";
    case "expand_branch":
      return input?.parent === undefined && input?.perChild === undefined && !input?.reflow;
    case "workspace_knowledge":
      return !input || input.scope === "selection";
    default:
      return name === "flux_context" || isReadTool(name);
  }
}

function isReadTool(name: string) {
  return /^(get_|table_get_schema$|table_query_rows$|search_text_nodes_by_regex$|check_connections$|capture_canvas_image$|recognize_image$)/.test(
    name,
  );
}
