# Flux Graph AI 协作与编辑指南（v6.4.1）

侧栏的“表头节点 / 表格节点”使用 `header_table`。用 `{from:"中心原文或 UUID"}` 将导图复制成独立网格，或用 `{create:{title:"阅读",rows:["第一章"],columns:["摘要"]},cells:[{row:1,column:1,text:"要点"}]}` 新建。用 `{}` 列出网格和导图，用 `{id}` 读取网格，再用 `{id,ticket,appendRows:["第二章"],headers:[{axis:"column",index:1,title:"内容"}],cells:[{row:2,column:1,text:"示例"}]}` 更新，行列从 1 开始。多维表格和仪表盘分别使用 `edit_table` 和 `manage_views`，不可代替表头节点。

> 本文档面向外部 AI Agent（如 Antigravity、Codex、Claude Code 等 MCP 客户端）与协作者，说明如何高效、安全、低延迟地通过 MCP 使用 **Flux Graph** 编辑 `.prg` 画布与多维表格，并高质量地与用户配合。

用 `structure:[{op:"insert",axis:"column",index:2,title:"说明"},{op:"move",axis:"row",index:2,to:1}]` 插入或移动，`removeEmpty` 仅删除无成员且未拆分的空行列。先追加，再执行结构调整，最后按新编号写入。用 `splits:[{row:1,column:2,rows:2,columns:2}]` 拆分空格，子格按行编号 0 到 3，写入时传 `part`。设成 1×1 可合并空格。

---

## 桌面内嵌 DeepSeek Harness（Flux Graph 6.4.1）

点击右侧表格开关下方的机器人图标，或在顶部「AI」选项卡选择常用操作。快捷操作会把指令填入输入框，可修改后发送。拖动 AI 面板左边缘时，对话区会跟随鼠标实时调整宽度。松开后会保存宽度，切换到多维表格时沿用相同宽度。切换标签、切回表格或收起侧栏后，已发送的原生操作可以继续。后台有确认请求时可从通知返回。点击「停止本轮原生操作」会取消等待中的确认并阻止后续原生步骤。已写入的修改保留，模型对话通过 Harness 的停止按钮控制。

### 会话绑定

新会话在首次发送前跟随当前画布或全屏工作空间表格。首次发送消息或本地指令时，会话记住当时的目标。之后切换标签不会改变该会话的画布。可通过侧栏顶部下拉框手动改绑，定位按钮可返回绑定的画布。已发送的任务仍使用发送时的目标。

每个会话单独记住固定选择。升级前已绑定的会话保留原目标，缺少绑定记录的会话在下次发送时确定目标。关闭固定画布会暂停该会话的画布操作。已保存画布可按完整文件地址重新识别，临时草稿和工作空间表格仅跟随原标签。设置操作仍然作用于整个软件。

### 读取当前任务和定位结果

右键发送的画布选区带有 `selectedOnly:true`。读写 `edit_nodes`、`design_canvas`、`classify_canvas` 时都保留这个参数。统一改色等直接用 `edit_nodes({apply:{scope:"selected",color:"#1256cd"}})`。扩展单个选中节点时省略 parent。表格选区用 `edit_table({selectedOnly:true})`，按返回的行 id 和 selectedColumnIds 提交。未选中的行会跳过，编号可能不连续。每次按 nextOffset 翻页。引用选区时不能用其他工具绕过写入范围，需要扩大范围时请重新选取后发送。

- 「整理这里」先用 `flux_context({include:["selection","viewport"]})` 判断选区。返回的 `tabId` 是发送时绑定的目标，`activeTab` 是当前前台标签。选区含对象引用、几何、文字样式、舞台顺序和相邻关系。需要部分可见的节点时加 `visible`。分页使用 `offset` 和 `limit`。
- `flux_context({include:["screenshot"],screenshot:"selection"})` 在第一段返回 JSON，第二段返回 MCP 图片。也可选 `viewport` 或 `all`。截图不可用时依据几何数据检查并说明视觉限制。
- 表格用 `flux_context({include:["table"]})` 核对数据源、范围、视图、筛选、排序、分组、隐藏和冻结列、行列或单元格选区。右侧文件夹、整个工作空间和全屏表均走工作空间数据源。范围、筛选或选区变化后应重新发送请求。按 `edit_table` 返回的 `uuid`、`docId` 和页偏移 `offset` 调用 `locate_table_row` 跳转来源。工作空间行必须带文档 ID。
- `flux_context({include:["tree","tools","recent"]})` 查询相对路径、可用工具与当前目标最近 20 次执行结果。文件树和工作空间表的逐项状态包括 ok、pending、failed 和 partial。记录保存在窗口内存中。中断后先重新读取实际数据，再决定剩余操作。

### 画布设计与表格分析

分类排版用 `classify_canvas`。它保留分组、锁定和隐藏对象，为右侧两列避开固定对象，检查文字、连线和包围盒，一次撤销整批。提交时加 `frames:true` 可同时为每一类创建分组框。选中部分节点时两次调用都传 `selectedOnly:true`。文字样式可直接用 `edit_nodes({apply:{scope:"selected",style:{size:36},ranges:[{from:0,to:2,style:{fontWeight:"bold"}}]}})`，局部范围按修改后文字的 UTF-16 偏移计算。

用 `design_canvas({})` 读取对象与普通连线 UUID。将返回的凭据用于 `{ticket,layout:{mode:"tree",ids},edges:[{id,reverse:true,sourceRate:[0.99,0.5],targetRate:[0.01,0.5]}]}`。先反向再设置锚点，一次提交布局和连线。树有环或多个父节点时改用流程或环形布局。特殊对象可单独提交 `{ticket,object:{id,scale:1.5}}`。缩放适用于已加载的顶层图片、SVG 和引用块。用 `primaryText` 修改公式、媒体标题、分组名或仪表标题，或用 `widgetId` 把画布表图表配置应用到已有仪表节点。几何检查无法确认文字观感和连线遮挡。

1. `manage_views({})` 返回当前视图、列、系统列、视图目录和两分钟凭据。每次写入前重读。创建视图用 `{ticket,create:{name:"高分",type:"table"},conditions:[{columnId,operator:"gte",value:"80"}]}`。条件替换当前视图的原筛选。看板、甘特、日历、画廊、间隔重复分别用 `kanban`、`gantt`、`calendar`、`gallery`、`spaced_repetition`。按列 ID 配置排序、分组、显示、冻结及列宽。
2. 筛选后重新读 `edit_table({})`，按本页行号批量填值。只改选区时读写均传 `selectedOnly:true`，校对 `selectedColumnIds`。跨页或重复 UUID 造成工作空间行选区不明确时先缩小筛选范围。整个工作空间可用 `manage_views({ticket,addSharedColumn:{name:"得分",type:"number"}})` 单独创建共享字段，拿到正式 ID 后按需显示。文件夹视图的创建不会改变全屏表的活动视图。
3. `manage_views({ticket,create:{type:"dashboard",name:"汇总"},widgets:[{type:"metric",title:"总分",sourceViewId,columnId,aggregation:"sum"}]})` 创建仪表盘。来源视图提供筛选条件，统计范围始终限定在本表内。用 `stats.sourceRows`、`matched`、`metric`、`categories` 核对总量和分组。工作空间按 500 行分页取数，缺失或重复来源时拒绝报告结果。跨文件更新和多次结构操作没有整体撤销，失败先重读。

### 文件树、跨画布操作与知识来源

用户明确要求删除文件树条目时，先读 `organize_tree({})` 核对相对路径，再提交 `workspace_delete({ticket,paths:["随笔/01","随笔/02"]})`。每批最多 50 项。目录连同内容一起移到工作空间的「回收站」，重名项分批存放。恢复时按回执中的实际路径移回原目录。

1. 在同一绑定目标上调用 `organize_tree({})`，以相对路径提交 `{ticket,folders:["归档","归档/旧"],pages:["归档/地图.prg"],moves:[{paths:["复习.prg"],to:"归档/旧"}]}`。复制改用 `copies`。按目录、页面、复制、移动、改名的顺序执行，单批最多 60 步。移动与改名保持文档身份，副本需要新身份。绑定画布和它的上级目录不可直接移动。
2. 中断后重读 `organize_tree({})` 的 `interrupted`。核对 `steps` 和 `completed`，确认要继续且 `canResume` 为真时只提交 `{resume:interrupted.resume}`。记录保存在原标签内存中，仅保留最近一个未完成批次。发现名称冲突、身份变化或部分落盘时检查实际结果，再规划剩余项。没有跨文件整体撤销。
3. `workspace_page({action:"open",path:"归档/地图.prg"})` 打开指定页，原会话保持绑定。自定义顺序用 up/down，trash 将页面或目录移入工作空间内的「回收站」，用移动操作恢复。snapshot 保存快照，versions 列出历史，preview 加 version 打开草稿副本。仅明确覆盖时关闭目标页面，重新取 versions 的 ticket，提交 `{action:"restore",path,version,ticket}`。覆盖前保留备份。
4. 拆分和合并使用 `transfer_canvas({to:"归档/地图.prg",ids:["实际 UUID"],mode:"copy"})`，核实数量后加 ticket 再提交。支持绑定画布中的顶层文本或分组、后代和内部连线，不改剪贴板。目标页须已打开。move 在目标保存并复核后移除源对象，旧节点的外部链接可能失效。两页分别撤销。
5. 按需使用 `workspace_knowledge({scope:"workspace",query:"学习",limit:40})`。folder、page 传相对 path，selection 读取绑定页选区，section 加分组 UUID。页面可加 backlinks。省略 query 按表行读取，未打开的画布使用索引，已打开画布优先读取实时数据。按 nextOffset 翻页，检查 missing、capped 和 truncated。重复候选仅比较本页规范化标题。结论可附 link，`workspace_locate({docId,uuid})` 按身份定位原节点。
6. 总结默认在聊天中回答。用户要求生成新地图时先建页、打开，再读来源。以实际返回的节点 a、b 调用 `workspace_report({destination:"page",path:"归档/地图.prg",title:"学习地图",claims:[{kind:"fact",text:"原文结论",sources:[a.source]},{kind:"inference",text:"关联推断",sources:[a.source,b.source],parent:1}]})`。每条结论都要附 source，支持 fact、inference、conflict、gap、todo。parent 只能指向前面的结论。canvas 写入绑定画布，details 加 uuid 追加到文本详情，table 写入绑定画布表新行。凭据保留最近 32 页，有效期 10 分钟，写入后重新读取。

### 本地执行

内嵌聊天框就绪后，在输入框按 Enter 发送下表中的单条指令。匹配成功时，应用会直接执行并在顶部显示结果和用时。该指令不会发送给模型或进入模型对话历史。需要模型理解的其他说法仍走正常对话。

| 示例 | 执行方式 |
| --- | --- |
| `D:\Pictures\Samples 帮我把这的三张图放进来` | `import_images` 只取目录本层，张数不一致就停止。最多 50 张、共 128 MB，支持 PNG/JPG/JPEG/WebP。批量等比排版、聚焦、一次撤销 |
| `导入文本 D:\Notes\清单.md` | `import_text` 把 UTF-8 TXT/MD 原文放入一个节点。工具另支持 `splitLines:true`，最多 200 个节点，每个最多 1 万字符 |
| `导出画布到 D:\Notes\结果.png` | `export_canvas` 仅新建文件。PNG 导出画布或视口，TXT/MD 导出全部或选中文本节点的列表 |
| `新建节点：项目计划`、`把选中节点改成红色`、`把选中节点中的“草稿”替换为“定稿”` | `create_nodes` 或 `edit_nodes({apply: ...})` 直接执行，替换按字面匹配 |
| `新建文件夹：归档` | `organize_tree` 在工作空间根目录创建。指定相对路径时也能一次提交移动、改名 |
| `删除所有连线`、`删除选中的连线`、`删除选中节点之间的连线` | `clear_edges` 按范围直接定位普通连线。保留节点和受保护连线，整批可一次撤销 |
| `把选中节点向左移动40像素`、`把所有节点改成蓝色` | `edit_nodes` 只操作文本节点 |
| `整理「狗的智商排名」的子节点`、`整理选中节点的子节点` | `expand_branch` 在父节点右侧居中排列已有的独立文本叶节点，保留父节点位置 |
| `在选中节点下添加子节点：甲、乙、丙` | `expand_branch` 按输入顺序创建并连接子节点，整批一次撤销 |
| `多维表格新增单选列：进度` | `edit_table` 为当前画布表建列，跳过读取表格行 |
| `关闭网格`、`打开小地图` | `edit_settings` 仅允许指定的界面、自动保存、图片和布局设置。空参数列出允许的键 |

需要模型生成清单或排名时，直接调用 `expand_branch({parent:"父节点原文",texts:["1. 甲","2. 乙"]})`，无需先读画布或另行排版。标题重复时只选中一个目标节点。

「设置 → AI → DeepSeek Harness → AI 原生操作完全许可」默认开启，原生操作直接执行。关闭后，批量改字改色、分支与分类布局、画布表写入、通用工具写入、视图、删除、导入导出、文件树、工作空间表格和设置写入等操作会请求确认。选择会自动保存。只读模式和目标校验始终生效。

在普通画布选区右键选择 AI 操作，或点击表格选区摘要的机器人图标、文件树右键的「发给 AI」。这些操作只预填草稿。输入框开头或末尾空白后按 @，也可用侧栏标题的 @。搜索路径、节点文字、UUID 或视图名，点击插入。核对绑定画布与范围后再发送。引用依赖原窗口内存，重启后请重新选择。带选区的表格引用读写均使用 `edit_table({selectedOnly:true})`，保留 offset 和 ticket。

侧栏中的最近一步展示结果和目标。定位优先使用结果链接或节点 UUID。批量文本修改、分支、分类和清空连线只在原画布恰好新增一个历史步骤时提供撤销。后续修改、只读、关闭或其他窗口的新版本会阻止撤销。文件树中断请重读 `organize_tree({})` 后根据实际进度继续。工具时长含确认等待。只有捕获到同一轮回复从停止按钮恢复为发送按钮时，才显示本轮耗时。首次变更按首个有变更计数的成功步骤后两次动画帧估计。无可用样本显示横线。

第七阶段的人工入口、回归和已知限制见 [功能覆盖清单](docs/内置AI-功能覆盖清单.md) 与 [验收记录](docs/内置AI-阶段7验收.md)。

`recognize_image` 将 PNG 和提示词交给当前客户端。识图需要当前模型支持图片输入。图片预处理沿用缩放、压缩和黑白设置，批量导入按独立节点排版。图片目录按设置中的文件顺序处理，指定 `paths` 时保留输入顺序。

新建会话时可以选择 Harness 自带的预设。日常使用「标准模式」，保留官方文件、终端、插件、任务、联网等工具，另接入 Flux Graph 画布。「聊天模式」的模型工具由官方限制为网页搜索和读取。只需要画布和联网时可选择「Flux Graph 快速模式」，它加载[原生工具说明](app/src-tauri/src/cmd/flux-native.md)，模型工具仅包括画布原生工具、`web_search` 和 `web_fetch`。已有会话沿用原预设，换模式请新建会话。启动时检查原生工具是否已注册。

可试「联网查阅 DeepSeek Harness 的官方文档，附来源链接，再在当前画布画出主要功能」。点击外部网页来源会打开系统浏览器。搜索和读取依赖 Harness 的服务商、网络和凭据，可能产生费用。检查内嵌 Harness 的「插件 → 内置插件配置 → 网页搜索与获取」，可分别选择搜索与获取服务商。请勿将私密画布内容作为搜索词。

明确的画布短指令仍在侧栏本地执行，不等待模型或网页。Flux Graph 的「AI 原生操作完全许可」只影响画布原生工具。标准模式的终端、文件和其它官方工具使用 Harness 自身的权限。

输入「把这个画布的连线方向全部改成向下」可直接调用 `orient_edges({scope:"all",direction:"down"})`。支持 up、down、left、right 和最多 500 条普通连线。每棵文本树按节点尺寸分层并同步设置锚点，保留父子关系和样式。需要避开其它对象时会平移整棵树。输入「把选中节点之间的连线改成向左」仅调整完整选中的树，对应 between_selected。仅在明确要求节点不动时加 `anchorsOnly:true`，例如「全部连线改为向上，不要移动节点」。只改锚点可能留下回绕。

「批量新建文本节点：狗、猫、鱼」直接创建三个独立节点。「给选中节点的每个子节点各添加三个空白子节点」调用 `expand_branch({perChild:3})`。也可传 parent 指定绑定画布的完整节点链接或节点原文。同向文本树沿原方向重新分配子树空间，放射分支保留原节点位置。最多新增 100 个节点，整批可一次撤销。

已有同向思维导图的连线交叉时，选中中心文本节点，在侧栏输入「整理选中节点的思维导图」。也可以输入`重排「中心标题」的思维导图`。命令在本机执行，保留中心位置和全部连线，按整棵子树的尺寸重新分配空间。包含共享节点、循环、跨组、隐藏、锁定或非标准方向连线的图不会强制重排。

从图片创建独立导图时，先用 `recognize_image` 读取当前工程中的原图，再调用 `expand_branch({parent:"图片节点链接",title:"中心",branches:[{text:"一级",children:["二级甲","二级乙"]}]})`。原图保留，新增节点总数含中心最多 100 个。已选中唯一图片时可以省略 parent。

在侧栏粘贴完整节点链接，空一格或换行后输入「把这个节点的连线改成向下」，直接执行 `orient_edges({scope:"branch",parent:"完整链接",direction:"down"})`。也可以选中一个文本节点后直接输入同样的指令。只沿出边重排下游，保留父级连入的端口。链接与绑定画布不符、没有下游、出现环或多个父节点等情况会停止，不扩大为整图操作。需要模型理解的复杂请求仍由 Harness 处理。

### 运行环境

桌面端通过原生子 WebView 嵌入 [DeepSeek Harness Web](https://github.com/deepseek-ai/deepseek-harness)。首次打开需要联网。Flux Graph 在应用本地数据目录 `harness/runtime` 内安装专用 Node.js 和官方 `@deepseek-ai/dsh`，使用独立的 npm 缓存。Node 压缩包经 SHA-256 校验后解压。启动时只使用该目录的程序，本机独立客户端的安装、升级、卸载都不影响这里的版本。

首次使用成功后，Flux Graph 启动时会在后台启动主窗口的内置 Harness，并预加载隐藏的聊天界面。收起侧栏会保留进程和会话，关闭窗口会释放进程。预热期间不会自动下载新版本、发送画布内容或执行画布操作。

初次安装跟随官方 npm 的 `latest` 标签。展开 AI 面板后会自动检查更新，持续展开时每 6 小时检查一次。有新版本时，Harness 的侧栏会显示蓝色更新提示，收起时显示提示点。点击提示可查看和安装新版本。也可随时点击「DeepSeek Harness」标题左侧的机器人图标，手动检查更新或选择可用的 `next` 预览版。安装完成后先保存未发送的内容，再点「重启 AI 并切换」。更新只重启当前窗口的 AI，其他窗口下次启动 AI 时跟随已切换的版本。预览版可能存在兼容性变化，可从版本管理切回默认版。

各版本存放在 `runtime/releases/<版本号>`。新版本只有在 Web 界面就绪并发现 Flux Graph 工具后才会写入 `runtime/active`。检查更新失败不会影响已安装版本的启动。切换失败可点击「重新连接」启动上次可用的版本。切回旧程序不会复原第三方插件或数据库的格式变更。

每个窗口使用应用本地数据目录下独立的 `harness/<窗口标识>`，首次使用可在内嵌 Harness 设置里配置模型。Flux Graph 不复制独立客户端的凭据、插件和对话。模型读取的画布、表格和文件名等数据可能发给所选服务商。Harness 自带终端、文件和联网工具沿用其自身权限设置。

- 在内置 Harness 的 `run_code` 中，工具返回的文本为 JSON。先用 `const data = JSON.parse((await tools.mcp__flux_graph__edit_table({})).content[0].text)` 解包，再读取 `data.rows` 和 `data.ticket`。同一批操作复用读取结果。有效期内重复读取内容未变化的同一页时，返回同一张凭据。提交后必须重新读取。
- 对已有中心和分类标题的简单思维导图（3–120 个顶层文本节点），先调用 `classify_canvas({})`。它会单列中心，优先采用连线中唯一的根，否则默认采用创建的第一个节点。按用户要求核对中心后，直接提交 `classify_canvas({ticket, root: 1, groups: [[2,4,5],[3,6]]})`。每组首项为类别，其余为成员，每个编号只用一次。工具会保留兼容的连线，统一排版、配色和校验，可一次撤销。连线冲突时保留原图，等待用户确认。
- 批量修改文本节点时，调用 `edit_nodes({})` 读取编号，再一次提交 `{ticket, changes: [{ids: [1,2], color: "#BFDBFE"}, {ids: [3], text: "新标题"}]}`。只处理选中节点时，两次都传 `selectedOnly: true`。同一节点的文字、颜色和位移写在一起，整批可一次撤销。每次最多 200 个文本节点。
- 调整多维表格时，调用 `edit_table({})` 获取当前筛选和排序下的行号。画布表每页最多 200 行，工作空间表每页最多 50 行。用 `{ticket, add: [{name: "进度", type: "select"}], updates: [{rows: [1,2], cells: {"进度": "完成"}}]}` 同时建列和填值。一次提交本页所有修改，使用本页返回的 `offset` 和 `ticket`。若 `nextOffset` 非空，可用 `{offset: nextOffset}` 读取下一页，不传旧的 `ticket`。工作空间表只支持填写已有列，按行执行。画布表的批量填值共用一条历史记录，列和选项另记。
- 文件树中断后先检查 `organize_tree({})` 的 `interrupted`，按上文核对并续跑。
- 上述工具均不需要 `projectId`。编号与当前数据绑定，两分钟内有效，仅供本次提交。其他操作先调用 `flux_context` 获取会话绑定的目标，用返回的 `projectId` 调用实时工具。原文件重新打开后再读取一次。
- 全屏工作空间表格激活时，用 `workspace_table` 按当前视图的筛选和排序分页读取。每页最多 50 行。更新时按 `docId` 和 `uuid` 匹配，使用列 ID。批量写入逐行执行，出错后先重新读取再重试。
- 用 `workspace_tree` 获取目录里的实际路径，再用 `workspace_change` 创建文件夹、移动或重命名。请直接使用这些工具，避免从终端改动工程文件。

维护时设置 `FLUX_HARNESS_SMOKE=1`、`FLUX_HARNESS_TEST_VERSION=0.4.0-rc.1`，并执行 `pnpm exec vitest run app/src/core/service/dataManageService/aiEngine/FluxHarness.test.ts`。可设置 `FLUX_HARNESS_BROWSER` 为 Edge 可执行文件路径。测试使用临时目录检查真实 Harness 的工具发现及界面认证，无需调用模型。

开发版桌面验收沿用 `?cli-desktop-acceptance=1` 启动入口和 `PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_MANIFEST_PATH`、`PROJECT_GRAPH_CLI_DESKTOP_ACCEPTANCE_STATE_PATH` 两个路径。独立测试标识下，清单 `{"harnessDrafts":true}` 检查两张内存草稿之间的目标、选区和关闭拦截。增加 `testRoot` 为含空子目录 `notes` 的临时目录后，再保存两张测试画布，通过真实索引检查四种表格范围和来源定位。使用独立的测试配置和临时目录，切勿指定个人工作空间。

## 1. 核心架构与数据模型

Flux Graph（`v6.0.2`）基于 `.prg` **v3.0.0 原生单文件 SQLite** 格式，将**无限画布**、**多维表格**与**工作空间索引**（`.flux-graph/index.sqlite`）统一在同一份数据模型中：

1. **表格行模型（Table Row）**：
   - 计入多维表格行的实体：`TextNode`、`Section`、`UrlNode`、`LatexNode`、`MediaNode`、`SvgNode`、`ReferenceBlockNode`、`ExtensionEntity`。
   - **不单独计入表格行的对象**：`PenStroke`（手写笔迹）、`ImageNode`（放入分组框内会自动进入对应行的 `images` 列）、`ConnectPoint`、`LineEdge` / `Association`。
   - **手写笔迹入表技巧**：将散落的手写 `PenStroke` 分类并放入 `Section` 分组框后，该 `Section` 本身会作为一行出现在多维表格中，支持打标签、筛选、看板/日历展示与跨文档检索。

2. **双通道 MCP 执行机制（`packages/project-graph-mcp/src/mcp.mjs`，57 个工具）**：
   - **实时桌面桥接**：目标 `.prg` 已在 Flux Graph 桌面窗口打开时，MCP 通过 `project-ownership` 发现 `connectable` 端口，直连窗口内存 `StageManager`（支持所见即所得、视口/选中状态、实时截图、`app_save_project` 与 `Ctrl+Z` 撤销栈）。
   - **闭库毫秒快路径**：目标 `.prg` 未打开时，只读画布查询（`get_all_nodes`、`get_object_details`、`search_text_nodes_by_regex`、`get_children`、`get_parents`）、无头整图渲染（`capture_canvas_image`）、图编辑（`canvas_*`）与全套多维表格操作（`table_*`）均持有文件锁后直连 SQLite 执行，避免冷启动 Node CLI 带来的数秒延迟。
   - **位置区分**：内置 AI 使用 DeepSeek Harness 管理外部工具。外部 Agent 要加载最新工具列表，需在宿主侧（如 Antigravity）刷新或重启 `flux-graph` MCP 服务。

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
