---
name: flux-graph-ai-edit
description: >-
  使用 Flux Graph MCP（57 个工具）高效编辑 .prg v3.0.0 画布、手写笔迹、连线排版与多维表格的标准指南与协作规范。
  当用户要求通过 MCP 读取、总结、分类整理、排版、连线、清理或批量编辑 Flux Graph (.prg / prg://) 文件时使用。
---

# Flux Graph AI 编辑与用户协作指南

完整参考手册见源码仓库根目录 `AI-edit.md`（`D:\Program Files D\flux graph\AI-edit.md`）。

## 1. 标准 4 步执行流（尽量压缩到 1~3 轮）

1. **首轮并发只读侦察**
   - 解码用户提供的 `prg://open?path=...` 路径，并发调用：
     - `app_status`
     - `get_all_nodes({ projectPath, clusterPenStrokes: true })`（**禁止**默认拉取 `includePenStrokes: true` 再手写聚类脚本）
     - `capture_canvas_image({ projectPath, scope: "all" })`
     - `table_get_schema({ projectPath })`（需要行 UUID 时再调 `table_query_rows`）
2. **歧义前置确认（Ask Before Guessing）**
   - 若遇到“多选/单选列类型不一致”“混写手写笔迹按语义拆分还是原位套框”“‘标签为空’是否指已打标为 `无内容` 的 `...` 节点”“中心节点连线锚点左右边方向”等歧义，先向用户发简短选择题确认后再执行写入。
3. **高阶批处理修改**
   - **手写簇/子树平移**：使用 `move_entities` 的 `groupMoves: [{ refs, x, y }]` 由服务端按联合包围盒整体平移。
   - **`Section.move()` 避坑**：`Section` 移动时会自动带动所有子成员，移动已有子节点的 `Section` 时**只传 `Section` 的 `ref`**，切勿同时传入 `childRefs`，否则子节点会被双重位移。
   - **批量建框**：使用 `create_sections` 一次创建多个分组框；包裹手写笔迹的分组框建议设 `color: [0, 0, 0, 0]` 防止底色遮挡笔画。
   - **精确连线锚点**：`Edge.getExactEdgePositionByRate` 仅识别 `[0.01, 0.5]`（左）、`[0.99, 0.5]`（右）、`[0.5, 0.01]`（上）、`[0.5, 0.99]`（下）。实时 `create_edges` 默认 `[0.5, 0.5]`；需要精确指定源/目标边锚点时，先 `app_close_project(saveFirst: true)`，再调 `canvas_manage_edges(sourceRate, targetRate)`，随后 `app_open_project`。
   - **树状挂接**：对多节点子树只连接第一个父节点，保留原有下游拓扑跟随。
   - **多维表格打标**：`table_update_cells` 支持列名与选项名直写（`select` 传字符串，`multi_select` 传字符串数组，默认自动建选项）。
4. **落盘与视觉验收**
   - 实时修改后调用 `app_save_project` 保存；
   - 始终调用 `capture_canvas_image({ projectPath, scope: "all" })` 并读取图片，确认无重叠、无遮挡、锚点与笔迹位置准确后再交付。

## 2. 常见陷阱排查

- **Antigravity MCP 未加载最新工具**：在 Flux Graph 软件内打开 MCP 仅服务软件自身；需在 Antigravity 宿主刷新/重启 `flux-graph` MCP 才会更新本地 schema 缓存。
- **源码热更新后窗口桥接超时（`RUNTIME_HOST_UNAVAILABLE`）**：改动 `BuiltInToolExecutors.tsx`、`DocCommandBus.ts`、`PenStroke.tsx` 等核心文件触发 Vite HMR 后，请让用户重开测试版 `project-graph.exe` 后再继续实时桥接调用。
- **只动目标 `.prg`**：严禁擅自改动未指定的用户个人脑图文件或干扰用户日常正式版实例（`D:\Program Files D\flux graph user`）。
