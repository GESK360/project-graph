# Flux Graph AI 协作与编辑指南（v6.0.2）

> 本文档面向外部 AI Agent（如 Antigravity、Codex、Claude Code 等 MCP 客户端）与协作者，说明如何高效、安全、低延迟地通过 MCP 使用 **Flux Graph** 编辑 `.prg` 画布与多维表格，并高质量地与用户配合。

---

## 1. 核心架构与数据模型

Flux Graph（`v6.0.2`）基于 `.prg` **v3.0.0 原生单文件 SQLite** 格式，将**无限画布**、**多维表格**与**工作空间索引**（`.flux-graph/index.sqlite`）统一在同一份数据模型中：

1. **表格行模型（Table Row）**：
   - 计入多维表格行的实体：`TextNode`、`Section`、`UrlNode`、`LatexNode`、`MediaNode`、`SvgNode`、`ReferenceBlockNode`、`ExtensionEntity`。
   - **不单独计入表格行的对象**：`PenStroke`（手写笔迹）、`ImageNode`（放入分组框内会自动进入对应行的 `images` 列）、`ConnectPoint`、`LineEdge` / `Association`。
   - **手写笔迹入表技巧**：将散落的手写 `PenStroke` 分类并放入 `Section` 分组框后，该 `Section` 本身会作为一行出现在多维表格中，支持打标签、筛选、看板/日历展示与跨文档检索。

2. **双通道 MCP 执行机制（`packages/project-graph-mcp/src/mcp.mjs`，57 个工具）**：
   - **实时桌面桥接**：目标 `.prg` 已在 Flux Graph 桌面窗口打开时，MCP 通过 `project-ownership` 发现 `connectable` 端口，直连窗口内存 `StageManager`（支持所见即所得、视口/选中状态、实时截图、`app_save_project` 与 `Ctrl+Z` 撤销栈）。
   - **闭库毫秒快路径**：目标 `.prg` 未打开时，只读画布查询（`get_all_nodes`、`get_object_details`、`search_text_nodes_by_regex`、`get_children`、`get_parents`）、无头整图渲染（`capture_canvas_image`）、图编辑（`canvas_*`）与全套多维表格操作（`table_*`）均持有文件锁后直连 SQLite 执行，避免冷启动 Node CLI 带来的数秒延迟。
   - **位置区分**：Flux Graph 软件设置内的 MCP 开关用于软件自带 AI 面板连接外部工具；外部 Agent 要加载最新工具列表，需在宿主侧（如 Antigravity）刷新或重启 `flux-graph` MCP 服务。

---

## 2. 57 个 MCP 工具能力分层速查

| 类别               | 代表工具                                                                                                                                                | 适用场景                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **应用与窗口控制** | `app_status`、`app_open_project`、`app_focus_project`、`app_save_project`、`app_close_project`                                                          | 检查已打开的 `.prg`、打开/切换/保存/关闭文档          |
| **工作空间索引**   | `workspace_list_projects`、`workspace_search_fts`、`workspace_table_overview`                                                                           | 枚举工作区 `.prg`、跨文档全文检索、查看工作区共享字段 |
| **画布读取与视觉** | `get_all_nodes`、`get_object_details`、`capture_canvas_image`、`get_viewport_state`                                                                     | 读取结构与引用（`n1`/`e1`）、按簇聚手写、整图视觉看图 |
| **画布批量编辑**   | `move_entities`（含 `groupMoves`）、`create_sections`、`edit_section`、`create_text_node`、`edit_text_node`、`set_object_details`、`batch_change_color` | 整组平移笔迹/子树、批量建分组框、改文案/详情/配色     |
| **拓扑连线与删改** | `create_edges`、`delete_edges`、`change_edge_text`、`delete_node`、`delete_nodes`、`canvas_manage_edges`                                                | 建立/清理连线、批量删空节点、精确控制连线起止锚点     |
| **多维表格**       | `table_get_schema`、`table_query_rows`、`table_add_column`、`table_update_column`、`table_update_cells`、`table_create_row`、`table_manage_view`        | 查表结构与行 UUID、建单选/多选/公式等列、批量打标     |

---

## 3. 标准协作工作流（建议压在 1~3 轮完成）

### 第一步：并发只读侦察（1 轮拿全信息）

对目标 `.prg`（如 `prg://open?path=...` 解码后的绝对路径）并行调用：

- `app_status`（确认是否已在桌面端打开）
- `get_all_nodes({ projectPath, clusterPenStrokes: true })`
- `capture_canvas_image({ projectPath, scope: "all" })`
- `table_get_schema({ projectPath })`（如需行 UUID 或单元格详情，同时调 `table_query_rows`）

> **铁律**：不要无脑传 `includePenStrokes: true` 拉取几百条原始笔迹再去自己写脚本算坐标聚类；直接传 `clusterPenStrokes: true`（可配 `penStrokeClusterPadding`，默认 `30` px，以及 `splitPenStrokesByColor`，默认 `true`），一次返回全部笔迹簇的 `bounds` 和 `refs`，再对照 `capture_canvas_image` 截图识别手写内容。

### 第二步：遇到歧义先简短确认，不盲猜

当用户指令与画布/表格现状存在关键分歧时，先用简洁选项向用户确认再动手：

- **列类型冲突**：用户说“新建的多选列”，但 `table_get_schema` 显示为 `select`（单选）时，先确认是复用现有单选列还是新建 `multi_select` 列。
- **手写拆分粒度**：同一区域混写中文、数字、英文时，确认是按语义拆成多个分组框重排，还是按原位就近套框。
- **删除语义边界**：用户说“删除标签为空的节点”，而占位节点已被打标为 `无内容` 且无完全空标签行时，先确认是否要删除 `无内容`（`...`）占位节点。
- **连线方向**：中心节点在左/右且出线位置有多种理解时，先确认出线边缘。

### 第三步：高阶批处理修改（少轮次、防坑）

1. **手写簇与子树整体平移：`move_entities({ groupMoves })`**
   - 直接传 `{ refs: cluster.refs, x: targetX, y: targetY }`（或子树全部节点 `refs`），服务端会计算整组联合包围盒左上角并整体平移，保持内部相对排版，**不要手算并展开数百条 `dx/dy`**。
   - **重要避坑（`Section.move` 级联）**：移动已包含子节点的 `Section` 时，`Section.move()` 会自动带动所有子成员一起移动。因此在 `moves` / `groupMoves` 中**只传 `Section` 自身的 `ref`**，**绝不能把 `Section` 和它的 `childRefs` 同时放进同一组移动**，否则子节点会被移动两次。

2. **批量建分组框：`create_sections`**
   - 一次传入全部要创建的分组框数组 `sections: [{ title, childRefs, color }]`。
   - 包裹手写笔迹时优先使用透明边框色 `color: [0, 0, 0, 0]`，避免实心填充色遮挡蓝/红/绿等彩色手写笔迹。

3. **精确控制连线锚点：`[0.01, 0.5]` / `[0.99, 0.5]`**
   - Flux Graph `Edge.getExactEdgePositionByRate` 约定的精确边中点坐标为：
     - 左侧中点：`[0.01, 0.5]`
     - 右侧中点：`[0.99, 0.5]`
     - 上侧中点：`[0.5, 0.01]`
     - 下侧中点：`[0.5, 0.99]`
     - 注意是 `0.01` / `0.99`，**不是 `0` / `1`**。
   - 实时窗口 `create_edges` 默认 `[0.5, 0.5]`（按节点相对方位自动选边）；若需强制所有连线都从某一固定边（例如全部从中心节点右侧 `[0.99, 0.5]` 连出到分支左侧 `[0.01, 0.5]`），可执行：
     `app_close_project(saveFirst: true)` → `canvas_manage_edges(deleteEdgeUuids, createEdges with sourceRate/targetRate)` → `app_open_project`。
   - 将原有树状结构挂到中心节点时，**只连接每棵子树的首个父节点**，保持原下游树结构跟随移动。

4. **多维表格批量打标：`table_update_cells`**
   - 支持直接传列 ID（或唯一列名）与选项名称（`createMissingOptions: true` 时自动创建缺失选项）。
   - `select` 列传单字符串（如 `"手写"`），`multi_select` 列传字符串数组（如 `["手写", "中文", "分组"]`）。

### 第四步：保存与视觉验收

1. 若目标文件在桌面端打开，修改完成后调用 `app_save_project({ projectPath })` 触发快照与 WAL落盘。
2. 调用 `capture_canvas_image({ projectPath, scope: "all" })` 并读取图片，检查：
   - 节点/分组框之间是否重叠；
   - 分组框内手写笔迹是否居中可读、未被标题或底色遮挡；
   - 连线锚点与箭头方向是否符合预期。

---

## 4. 配合用户的核心原则与安全红线

- **先看后改、一次说清**：在修改前通过截图与结构化数据理解完整上下文，修改后附带最新截图与关键改动摘要。
- **不误碰正式版与用户个人库**：日常正式版目录与用户 `.prg` 文件（未明确要求编辑的文件）严禁擅自改动；本地调试使用独立 `dev-test` 进程。
- **注意 Vite HMR 对实时桥接的影响**：若你在开发源码并触发了 `1420` 端口 Vite 热更新（尤其是改动 `BuiltInToolExecutors.tsx`、`DocCommandBus.ts`、`PenStroke.tsx` 等核心模块），正在运行的调试窗口可能会出现每项目 TCP 桥接超时（`RUNTIME_HOST_UNAVAILABLE`），此时先提醒用户重启调试软件再继续实时操作。
- **测试工具链同步**：若增改了 `BuiltInToolRegistry.ts` / `BuiltInToolExecutors.tsx` 中的工具定义，记得同步重建 `packages/project-graph-mcp/cli-runtime` 并刷新 `packages/project-graph-mcp/src/builtin-tools-cache.json`，确保闭库 CLI 与 MCP 工具数量一致。
