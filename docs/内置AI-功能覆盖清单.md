# Flux Graph 内置 AI 功能覆盖清单

适用于 Flux Graph 6.4.1。以下按人工入口核对第七阶段的实际能力。工具名是原生调用名，右键和快捷入口仅填入草稿，仍由用户发送。表中“单步”指一次成功的原生批量修改。整段对话、跨文档操作和组合任务不具备整体撤销。

| 人工功能与入口 | 读取能力 | 原生编辑入口 | 结果检查 | 撤销或恢复 | 回归用例 | 状态与缺口 |
|---|---|---|---|---|---|---|
| 顶部 AI 常用操作、菜单 openAIPanel | 前台与绑定标签、表格来源 | 预填六种指令、打开面板 | 查看标题与范围 | 发送前编辑或清空 | top-ribbon、docked-area | 已接入，默认未分配打开快捷键 |
| 侧栏改绑和返回 | 标签 ID、同名路径、全屏表 | 手动选择、定位、全局、单轮 @ | 切换后核对提交时快照 | 关闭后重新打开再发送 | harness-panel、FluxHarness、打包测试 | 全局不使用前台画布，切换只影响后续发送。全局可操作设置和文件树 |
| 会话框 @ 和标题栏 @ | 绑定画布、节点、分组、表、视图及工作空间相对路径 | 插入引用，不自动发送 | 对比 UUID、标签、来源及路径范围 | 失效后重新引用 | FluxHarness、harness-panel、Edge | 搜索每次最多展示 60 项。路径改名后需重新选择。同一窗口保留最近 128 个引用 |
| 画布选区右键 | 已选对象及相邻关系 | 总结、润色、扩展、布局 | 复核选区并拦截全图和通用写入 | 只读允许总结 | FluxHarness、桌面批量任务 | 统一改字改色用选中范围，扩展单个选中父节点时可排布其子节点 |
| 顶部字体、边框、文字编辑器 | 样式、文字区间 | edit_nodes | 重读字号、超链接和样式 | 文本批量单步 | 桌面富文本、FluxHarness | 区间以 UTF-16 偏移计，不能切开代理对 |
| 移动、改色、删除快捷操作 | 选区、可见区域、对象 ID | edit_nodes、move_entities、delete_nodes | 比较前后文字、位置和保护状态 | 改字改色单步 | FluxHarness、OpenProjectRuntimeHost | 本地指令仅识别明确句式，否定、问题交给模型 |
| 连线右键、清空连线 | get_children、get_parents、check_connections | create_edges、design_canvas、clear_edges | 端点、方向、锚点及数量 | 普通边清除单步 | 桌面连线、FluxHarness | 跳过受保护的边 |
| 混合画布的节点连线 | orient_edges 返回布局及只改端点的条数 | 全图、所选节点间、分支，四个方向 | 检查源端及目标端 | 单步 | 混合表格与普通节点、分支、环、回滚 | 整页支持分组整体移动，表内、跨组连线只改端点。锁定、折叠、特殊曲线、环及多父图不强行重排 |
| 文本节点排序和分组 | 实际创建时间、更新时间、文字、位置 | arrange_nodes 支持横排、纵排、网格、时间轴，可附加 groupEmpty 和 disconnect | 检查排列、分组、删除、剩余连线数 | 整批单步 | FluxHarness、桌面联调 | 排列顶层可编辑文本，保留已有分组、表格和笔迹位置。仅在明确要求时断线。全图断线涉及范围内可编辑的边 |
| 窗口透明度与手写工具 | app_settings、edit_sidebar | windowBackgroundAlpha 对应顶部滑块，brush 按编号或当前画笔调色、宽度、透明度，useEraser 切橡皮 | 重读设置与预设 | 按原值恢复 | 桌面联调 | 窗口透明度是本窗口的背景设置。画笔 opacity 范围 0 至 1 |
| 原生绘画 | design_canvas 查看对象 | draw_strokes 按图层传入折线、椭圆和三次贝塞尔曲线 | 笔迹对象数及采样点数 | 单步 | 打包 CLI | 使用现有画笔或指定颜色和粗细。单次至多 300 笔、20000 个点，复杂构图由模型设计 |
| 原生工具发现 | flux_context 的 tools 范围 | need 传 1 至 6 个短名，动态补充本轮工具 | 检查 unavailable | 只读 | FluxHarness | 只按已注册名称加载，原有绑定、选区、只读和审核规则保持生效 |
| 分组、对齐、分支布局 | design_canvas、classify_canvas | expand_branch、classify_canvas、create_sections、edit_section | 节点、边、包围盒与锁定组 | 分类排版单步 | 桌面 100 节点 5 组、99 边 | 文字观感和遮挡需额外视觉复核 |
| 对象详情、公式、媒体和仪表节点编辑器 | get_object_details、design_canvas | set_object_details、design_canvas | 重读文字、详情与对象尺寸 | 按画布历史 | 桌面详情追加、BuiltInToolRegistry | 部分支持，不覆盖全部媒体和编辑器控件 |
| 视口、截图、导入导出 | viewport、visible、screenshot | set_viewport、import_images、import_text、export_canvas | MIME、尺寸、路径、实际数量 | 导出仅新建 | FluxHarness | 支持本地图片、TXT、Markdown 及 PNG 导出，其他格式未全覆盖 |
| 表格行列、单元格和选区工具条 | table、edit_table、table_get_schema | edit_table、table_update_cells、table_create_row | 比较筛选、选区、字段与行 ID | 画布批量填值走历史，新增列另计 | StageTableService、stage-table-panel、FluxHarness | 选区引用要求 selectedOnly。仅返回命中行及选中字段值，保留行标题、来源及原页编号。保护字段和公式结果拒写 |
| 当前文件夹、工作空间及全屏表 | 来源、文档 ID、行 UUID | workspace_table、edit_table、locate_table_row | 校验原始页和筛选，行定位 | 逐项报告，跨文件无整体撤销 | WorkspaceTableSource、桌面四范围 | 同 UUID 或跨页选区需缩小范围 |
| 七种视图、公式编辑器和仪表盘 | manage_views、列与视图 ID | manage_views、table_update_column | 对比指标卡与筛选后源行 | 视图配置按原生规则处理 | dashboardEngine、formulaEngine、桌面统计 | 表格、看板、日历、甘特、画廊、间隔重复、仪表盘。高级组件选项部分支持 |
| 文件树多选、右键、排序 | tree、相对路径、文档身份 | workspace_control、organize_tree、workspace_delete、workspace_page、app_settings | 核对每步实际落盘路径 | 中断续做或移出回收站 | FluxHarness、桌面归档 | moveDirectPages 只移直属页，workspace_delete 批量移入工作空间回收站。文件树任务按提交时工作空间执行。回收站仍参与索引 |
| 快照和版本预览 | versions、preview | workspace_page | 恢复后重开核对来源 | 覆盖前备份 | 桌面版本恢复 | 目标需关闭，按路径保存的历史不随改名迁移 |
| 跨画布复制、移动 | transfer_canvas 预览 | transfer_canvas | 分组成员与内部边 | 两页分别撤销 | 桌面复制与移动 | 两个打开的 V3 页面，外部深链接可能失效 |
| 检索、反链、报告写回 | workspace_knowledge | workspace_report、workspace_locate | 校验来源凭据和链接 | 详情保留原文，跨页分别处理 | DeepLinkDocId、桌面知识地图 | 事实与推断由模型判断，索引上限和缺失项需披露 |
| 设置、完全许可、只读 | app_settings、flux_context | app_settings，兼容 edit_settings | 按真实设置 schema 校验，检查旧值与写入结果 | 根据 before 还原 | FluxHarness、打包测试 | 136 项常用偏好，不包含凭据、权限切换和扩展私有设置 |
| 设置汇总到画布 | app_settings 按 topic 读取绘图、鼠标、工作空间、自动保存、外观。绘图含实际预设和启用的快捷键 | toCanvas 一次建卡片并聚焦 | 核对卡片文本、侧栏原值和模型请求数 | 画布单步撤销 | FluxHarness、打包测试 | 明确的单一汇总指令在本地完成，使用顶部绑定目标。全局需指定画布。定制要求和复合任务交给模型 |
| 大量设置、快捷键、命令搜索 | 模型使用紧凑字段表，单次至多 40 条，按 nextOffset 翻页 | CLI 保留原始对象及分页 | 对比首尾页与字段 | 只读 | FluxHarness | 小结果保留原格式。写入回执不截断 |
| 设置页快捷键 | shortcuts 返回实际键位、默认值、分组、启用状态 | change 修改、启停、重置，toCanvas 生成速查表 | 检测冲突、重读单元格 | 速查表走画布历史，键位按原值还原 | 打包测试 | 只读内置注册项及修改其键位，不含第三方扩展的动态命令 |
| 右侧栏 | edit_sidebar 查看笔、橡皮、快捷栏顺序和可用项 | 追加、按 ID 修改、选择、删除、调整顺序 | 预览、回读、检查控件 | 按原值恢复 | QuickSettingsManager、打包测试 | 至少保留一支笔和一块橡皮，分支固定项可排序 |
| 命令面板、功能区和快捷操作 | gui_command 搜索 ID、名称、分组和可用性 | execute 调用注册处理器 | 调用前复核选区和启用状态，按需回读 | 由原生处理器决定 | 打包测试 | 223 个可调度命令，含需要选区或处于对应模式的操作。绘图模式的切换仍需后续输入 |
| 桌面 CLI | app tools、app describe | app invoke，显式 --tab 或 --project | CLI JSON 回执与 GUI 同源 | 沿用原生操作规则 | ProjectGraphHarnessDesktop | 未指定目标按全局执行。保留原有 tool list、describe、invoke 和关闭工程能力 |
| 停止、结果定位、撤销 | 进度、计数、失败步骤、recent | 停止原生操作、定位、撤销此步 | 历史游标和版本复核 | 仅已验证单步的快捷操作提供按钮 | harness-panel、桌面批量撤销 | 已完成的步骤不会随取消回滚。模型对话仍由 Harness 停止 |
| 多窗口编辑同一文档 | 文档 ID、版本号与来源窗口 | 原生文档变更广播 | 双向回写，保留选区，拒绝过期撤销 | 各窗口重新读取 | LocalDocumentSync、桌面双窗口 | 不保证两个窗口同时写同一单元格时自动合并 |

维护入口为 `BuiltInToolRegistry.ts`、`FluxHarness.ts`、`harness-quick.js` 和 `flux-native.md`。增加人工功能时一并补充读取、执行、结果检查、恢复和回归，注明工具范围与例外。
