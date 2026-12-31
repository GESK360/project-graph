import type { Project } from "@/core/Project";
import { Settings, type HandwritingPen, type HandwritingEraser } from "@/core/service/Settings";
import type { Review } from "./FastEdits";
import { headerTable } from "./HeaderTableTool";
import i18next from "i18next";
import z from "zod/v4";

const id = z.string().trim().min(1).max(160);
const search = {
  query: z.string().max(100).optional(),
  offset: z.int().min(0).default(0),
  limit: z.int().min(1).max(500).default(80),
};
const shortcuts = z.strictObject({
  ...search,
  filter: z.enum(["all", "active", "disabled", "unbound", "custom"]).optional(),
  toCanvas: z.boolean().optional(),
  change: z
    .strictObject({
      id,
      key: z.string().trim().max(100).optional(),
      enabled: z.boolean().optional(),
      reset: z.boolean().optional(),
    })
    .optional(),
});
const commands = z.strictObject({ ...search, execute: id.optional() });
const settings = z.strictObject({
  ...search,
  topic: z.enum(["drawing", "mouse", "workspace", "saving", "appearance"]).optional(),
  toCanvas: z.boolean().optional(),
  set: z.record(id, z.union([z.boolean(), z.number(), z.string().max(200)])).optional(),
});
const pen = z.strictObject({
  id: id.optional(),
  color: z
    .string()
    .regex(/^#[\da-f]{6}([\da-f]{2})?$/i)
    .optional(),
  width: z.number().min(1).max(50).optional(),
});
const eraser = z.strictObject({
  id: id.optional(),
  size: z.int().min(4).max(80).optional(),
  shape: z.enum(["circle", "square"]).optional(),
  type: z.enum(["stroke", "point"]).optional(),
});
const sidebar = z.strictObject({
  brush: z
    .strictObject({
      index: z.int().min(1).optional(),
      color: pen.shape.color,
      width: pen.shape.width,
      opacity: z.number().min(0).max(1).optional(),
      activate: z.boolean().optional(),
    })
    .optional(),
  useEraser: z.int().min(1).optional(),
  pens: z.array(pen).min(1).max(60).optional(),
  erasers: z.array(eraser).min(1).max(60).optional(),
  remove: z.array(id).min(1).max(60).optional(),
  select: id.optional(),
  open: z.boolean().optional(),
  visible: z.boolean().optional(),
  order: z.array(id).max(200).optional(),
  available: z.boolean().optional(),
});
export const appTools = [
  {
    name: "shortcuts",
    inputSchema: shortcuts,
    description:
      "设置页实时快捷键。{} 分页查看，query 搜索功能、分类或键位。用户要在画布总结快捷键时一次传 {toCanvas:true}，自动按分类排版全部启用且有键位的快捷键，无需抄写。change:{id,key:'C-S-a',enabled} 改单项，reset:true 恢复默认。",
  },
  {
    name: "edit_sidebar",
    inputSchema: sidebar,
    description:
      "右侧栏。{} 读取预设及快捷栏。brush:{index:2,color:'#FF0000',width:5,opacity:0.5,activate:true} 修改或启用第2支笔，省略 index 改当前笔，useEraser:1 启用橡皮。pens:[{color:'#FF0000'},...] 批量追加，带 id 修改，erasers 同理。remove 传 id 列表，select 传预设 id，open 展开，visible 显示快捷栏。available:true 列可用项，order 传完整顺序。绘制用 draw_strokes。",
  },
  {
    name: "app_settings",
    inputSchema: settings,
    description:
      "查改软件设置。画布或窗口透明度直接传 {set:{windowBackgroundAlpha:0.5}}，与顶部滑块一致，0透明、1不透明。文件树用 workspaceTreeOpacity。绘图设置汇总到画布直接传 {topic:'drawing',toCanvas:true}，已含画笔、橡皮、压感和快捷键。其他主题 mouse/workspace/saving/appearance 或 query 搜索，只读省略 toCanvas。",
  },
  {
    name: "gui_command",
    inputSchema: commands,
    description:
      "搜索软件命令面板，返回可原生执行的命令 id 和当前是否可用。{query:'对齐'}，再 {execute:'alignLeft'}。作用于目标画布当前选区。只报告命令调度，需按结果核实。",
  },
];

function matches(query: string | undefined, ...fields: string[]) {
  return !query || fields.join(" ").toLowerCase().includes(query.toLowerCase().trim());
}

function page<T>(items: T[], { offset, limit }: { offset: number; limit: number }) {
  return {
    total: items.length,
    items: items.slice(offset, offset + limit),
    nextOffset: offset + limit < items.length ? offset + limit : null,
  };
}

async function confirm(name: string, review: Review, details: unknown, unchanged: () => boolean) {
  if (Settings.viewerMode) throw new Error("Read-only");
  if (!(await review(name, JSON.stringify(details, null, 2)))) throw new Error("Cancelled by user");
  if (Settings.viewerMode || !unchanged()) throw new Error("设置、画布或选区已变化，请重新读取。");
}

const safeKeys = new Set<keyof Settings>([
  "windowBackgroundAlpha",
  "language",
  "showGrid",
  "showMinimap",
  "showQuickSettingsToolbar",
  "themeMode",
  "autoSave",
  "autoSaveInterval",
  "autoSaveOnSwitch",
  "imageImportOrder",
  "compressImageToWebp",
  "resizePastedImages",
  "webpQuality",
  "autoLayoutWhenTreeGenerate",
  "showBackgroundHorizontalLines",
  "showBackgroundVerticalLines",
  "showBackgroundDots",
  "showBackgroundCartesian",
  "showRecentFilesThumbnails",
  "showWelcomeOnStartup",
  "showFileOpenSuccessToast",
  "tabLimitEnabled",
  "tabLimit",
  "tabLimitIncludesPinned",
  "tabWidthMode",
  "tabMaxWidth",
  "tabFixedWidth",
  "tabMinWidth",
  "isRenderCenterPointer",
  "centerCrosshairShape",
  "centerCrosshairAlpha",
  "forceHideTextNodeBorder",
  "textNodeInitBorderStyle",
  "showTreeDirectionHint",
  "lineStyle",
  "hideArrowWhenPointingToConnectPoint",
  "sectionBitTitleRenderType",
  "nodeDetailsPanel",
  "alwaysShowDetails",
  "exportMermaidIncludeNodeDetails",
  "entityDetailsFontSize",
  "entityDetailsLinesLimit",
  "entityDetailsWidthLimit",
  "showDebug",
  "autoRefreshStageByMouseAction",
  "pauseRenderWhenTabUnfocused",
  "sectionTitleOpacity",
  "sectionTitleOpacityMode",
  "sectionBackgroundFillMode",
  "sectionInitBorderStyle",
  "autoEnterSectionEditMode",
  "antialiasing",
  "textIntegerLocationAndSizeRender",
  "isEnableEntityCollision",
  "isEnableSectionCollision",
  "autoSaveWhenClose",
  "workspaceTreeOpacity",
  "workspaceRenameOnDoubleClick",
  "workspaceShowCreatePageToast",
  "workspaceSortMode",
  "enableDragEdgeRotateStructure",
  "persistentDragToConnectMindMap",
  "persistentDragToConnectMindMapAligned",
  "enableTextSelectionContextMenu",
  "enableCtrlWheelRotateStructure",
  "mouseRightDragBackground",
  "enableSpaceKeyMouseLeftDrag",
  "enableDragAutoAlign",
  "reverseTreeMoveMode",
  "mouseWheelMode",
  "mouseWheelModeReverse",
  "mouseWheelWithShiftMode",
  "mouseWheelWithShiftModeReverse",
  "mouseWheelWithCtrlMode",
  "mouseWheelWithCtrlModeReverse",
  "mouseWheelWithAltMode",
  "mouseWheelWithAltModeReverse",
  "doubleClickMiddleMouseButton",
  "doubleClickMiddleMouseButtonOnEntity",
  "mouseSideWheelMode",
  "enableWindowsTouchPad",
  "autoAdjustLineEndpointsByMouseTrack",
  "autoAdjustLineEndpointsWhenRightDragToBlank",
  "cameraFollowsSelectedNodeOnArrowKeys",
  "arrowKeySelectOnlyInViewport",
  "scaleCameraByMouseLocation",
  "rectangleSelectWhenRight",
  "rectangleSelectWhenLeft",
  "enableRightClickConnect",
  "rightClickConnectEdgeType",
  "defaultEdgeLineType",
  "defaultEdgeArrowType",
  "textNodeStartEditMode",
  "textNodeContentLineBreak",
  "textNodeExitEditMode",
  "textNodeExitEditModeOnWheel",
  "textNodeSelectAllWhenStartEditByMouseClick",
  "textNodeSelectAllWhenStartEditByKeyboard",
  "textNodeBackspaceDeleteWhenEmpty",
  "textNodePasteSizeAdjustMode",
  "clipboardPasteMode",
  "compressImageToBlackAndWhite",
  "blackAndWhiteThreshold",
  "wrapImageInGroup",
  "allowAddCycleEdge",
  "enableDragNodeShakeDetachFromEdge",
  "autoLayoutWhenSectionCollapseToggle",
  "enableTreeGenerateConnectByProbe",
  "treeGenerateInheritParentColor",
  "textNodeAutoFormatTreeWhenInput",
  "treeGenerateCameraBehavior",
  "enableTabGenerateNodeInInput",
  "enableBackslashGenerateNodeInInput",
  "autoFillNodeColorEnable",
  "autoFillPenStrokeColorEnable",
  "drawingPaletteOpen",
  "stageTableAutoFocusCanvasOnSelect",
  "colorPanelMouseEnterPreview",
  "enableCollision",
  "enableDragAlignToGrid",
  "mouseLeftMode",
  "doubleClickEmptySpaceAction",
  "soundEnabled",
  "isStealthModeEnabled",
  "stealthModeReverseMask",
  "stealthModeMaskShape",
  "enableAutoEdgeWidth",
  "enableCollisionBoxAutoWidth",
  "newNodeScaleByCamera",
  "showKeyBindHint",
  "showEditModeHint",
  "hideCursorInPenMode",
  "enablePenPressure",
  "penPressureSensitivity",
  "penVelocitySensitivity",
  "penPressureCurve",
]);

const topics = {
  drawing: [
    "绘图",
    /^(?:hideCursorInPenMode|enablePenPressure|penPressureSensitivity|penVelocitySensitivity|penPressureCurve|autoFillPenStrokeColorEnable|drawingPaletteOpen|showQuickSettingsToolbar|mouseLeftMode|mouseRightDragBackground|mouseSideWheelMode|colorPanelMouseEnterPreview)$/,
  ],
  mouse: ["鼠标", /mouse|wheel|click|rightdrag|dragautoalign/i],
  workspace: ["工作空间", /^workspace/],
  saving: ["自动保存", /^autoSave/],
  appearance: ["外观", /theme|background|showGrid|showMinimap|border|opacity|antialiasing|crosshair|centerpointer/i],
} as const;
type Preferences = z.infer<typeof settings>;
type Binding = { id: string; enabled: boolean; display: string; title: string };
type Card = { title: string; lines: string[] };

function preferenceTitle(key: keyof Settings) {
  const fallback =
    key === "drawingPaletteOpen" ? "绘图面板" : key === "autoFillPenStrokeColorEnable" ? "自动填充笔迹颜色" : key;
  return i18next.t("settings:" + key + ".title", { defaultValue: fallback });
}

function reportCards(args: Preferences, keys: (keyof Settings)[], bindings: Binding[]) {
  const cards: Card[] = [];
  function group(title: string, lines: string[]) {
    for (let i = 0; i < lines.length; i += 8)
      cards.push({ title: title + (i ? " · 续 " + (1 + i / 8) : ""), lines: lines.slice(i, i + 8) });
  }
  const line = (key: keyof Settings) => {
    const value = Settings[key];
    const display =
      typeof value === "boolean"
        ? value
          ? "开启"
          : "关闭"
        : i18next.t("settings:" + key + ".options." + value, { defaultValue: String(value) });
    return preferenceTitle(key) + "  ·  " + display + (key === "autoSaveInterval" ? " 秒" : "");
  };
  if (args.topic === "drawing") {
    const { handwritingPens: pens, handwritingErasers: erasers } = Settings;
    const active = Settings.handwritingActiveTool === "eraser" ? "橡皮" : "画笔";
    const shortcut = (id: string) => {
      const item = bindings.find((b) => b.id === id);
      return item?.enabled && item.display ? "  ·  " + item.display : "";
    };
    group(
      "画笔 · " + pens.length + " 支",
      pens.map(
        (p, i) =>
          (p.id === Settings.handwritingPenId ? "● " : "○ ") +
          (i + 1) +
          "  " +
          p.color +
          "  " +
          p.width +
          " px" +
          shortcut("selectHandwritingPen" + (i + 1)),
      ),
    );
    group(
      "橡皮 · " + erasers.length + " 块",
      erasers.map(
        (e, i) =>
          (e.id === Settings.handwritingEraserId ? "● " : "○ ") +
          (i + 1) +
          "  " +
          (e.shape === "circle" ? "圆形" : "方形") +
          "  " +
          e.size +
          " px  " +
          (e.type === "stroke" ? "整笔" : "局部") +
          shortcut("selectHandwritingEraser" + (i + 1)),
      ),
    );
    const pressure = (key: string) => /Pen|^pen/.test(key);
    group("压感与笔迹", keys.filter(pressure).map(line));
    group("输入与侧栏", keys.filter((k) => !pressure(k)).map(line));
    const controls = bindings.filter(
      (b) =>
        b.enabled &&
        b.display &&
        /^(?:toggleHandwritingPenEraser|toggleLeftMouseDrawingMode|checkoutLeftMouseToDrawing|toggleRightMouseDragMode|selectEntityByPenStroke|penStrokeWidthIncrease|penStrokeWidthDecrease|increasePenAlpha|decreasePenAlpha|resetPenStrokeColor)$/.test(
          b.id,
        ),
    );
    const style = (b: Binding) => /Width|Alpha|Color/.test(b.id);
    const describe = (b: Binding) => b.title + "  ·  " + b.display;
    group("绘图快捷键", controls.filter((b) => !style(b)).map(describe));
    group("笔迹快捷键", controls.filter(style).map(describe));
    return { title: "绘图设置总览", subtitle: "当前工具 · " + active + "    ● 各组已选预设", cards };
  }
  const title = (args.topic ? topics[args.topic][0] : args.query?.trim() || "应用") + "设置";
  group(title, keys.map(line));
  return { title, subtitle: "当前配置 · " + keys.length + " 项", cards };
}

async function preferences(
  args: Preferences,
  review: Review,
  valid: () => boolean,
  project?: Project,
  bindings: Binding[] = [],
) {
  const { settingsSchema } = await import("@/core/service/Settings");
  if (args.set) {
    if (args.toCanvas || args.topic || args.query) throw new Error("修改设置与检索、汇总请分开提交。");
    if (args.set.persistentDragToConnectMindMap && args.set.persistentDragToConnectMindMapAligned)
      throw new Error("两种分支拖动模式不能同时开启。");
    const patch = Object.entries(args.set).map(([name, value]) => {
      const key = name as keyof Settings;
      if (!safeKeys.has(key)) throw new Error("不支持该设置：" + key);
      return { key, before: Settings[key], value: settingsSchema.shape[key].parse(value) };
    });
    if (!patch.length) throw new Error("设置不能为空。");
    await confirm(
      "app_settings",
      review,
      patch,
      () => valid() && patch.every(({ key, before }) => Settings[key] === before),
    );
    Object.assign(Settings, Object.fromEntries(patch.map(({ key, value }) => [key, value])));
    return { updated: patch.length, changes: patch.map(({ key, before }) => ({ key, before, value: Settings[key] })) };
  }
  if (args.topic === "drawing" && args.query?.trim()) throw new Error("绘图概览只传 topic，查单项只传 query。");
  const keys = [...safeKeys].filter((key) => {
    const title = preferenceTitle(key);
    const aliases =
      key === "windowBackgroundAlpha"
        ? "画布透明度 窗口透明度 背景透明度 画布不透明度 透明度 opacity canvas opacity window opacity"
        : key === "workspaceTreeOpacity"
          ? "侧栏透明度 文件树透明度"
          : "";
    return (!args.topic || topics[args.topic][1].test(key)) && matches(args.query, key, title, aliases);
  });
  if (args.toCanvas || args.topic === "drawing") {
    const snapshot = () => reportCards(args, keys, bindings);
    const report = snapshot();
    if (!args.toCanvas) return report;
    if (!project || !report.cards.length) throw new Error("请指定画布并检查设置范围。");
    const [{ insert }, { TextNode }, { Color }] = await Promise.all([
      import("./NativeFiles"),
      import("@/core/stage/stageObject/entity/TextNode"),
      import("@graphif/data-structures"),
    ]);
    const colors = ["#1E4DB6", "#AD4116", "#6842AB", "#106B63", "#A1265D", "#406427"];
    const { title, subtitle, cards } = report;
    const text = cards.map((c) => c.title + "\n\n" + c.lines.join("\n"));
    await confirm(
      "app_settings",
      review,
      { canvas: project.title, title, subtitle, cards },
      () => valid() && JSON.stringify(snapshot()) === JSON.stringify(report),
    );
    if (!valid() || Settings.viewerMode) throw new Error("画布状态已变化。");
    const nodes = [
      new TextNode(project, { text: title + "\n" + subtitle, fontWeight: "bold", color: Color.fromHex("#17253D") }),
      ...text.map((text, i) => new TextNode(project, { text, color: Color.fromHex(colors[i % colors.length]) })),
    ];
    const result = await insert(
      project,
      nodes,
      Math.min(cards.length, Math.ceil(Math.sqrt(cards.length))),
      undefined,
      true,
    );
    return { ...result, title, cards: cards.map((c) => c.title), settingsChanged: false, focused: true };
  }
  const items = keys.map((key) => {
    const schema = z.toJSONSchema(settingsSchema.shape[key], { unrepresentable: "any" });
    return {
      key,
      title: preferenceTitle(key),
      value: Settings[key],
      options: schema.anyOf?.map((s) => s.const),
      min: schema.minimum,
      max: schema.maximum,
    };
  });
  return page(items, args);
}

function presets<T extends { id: string }>(
  existing: T[],
  changes: Partial<T>[] | undefined,
  removed: Set<string>,
  defaults: T,
) {
  const next = existing.filter((item) => !removed.has(item.id));
  const seen = new Set<string>();
  for (const patch of changes ?? []) {
    if (patch.id) {
      const i = next.findIndex((item) => item.id === patch.id);
      if (i < 0 || seen.has(patch.id)) throw new Error("预设已移除、重复或不存在：" + patch.id);
      seen.add(patch.id);
      next[i] = { ...next[i], ...patch };
    } else next.push({ ...defaults, ...patch, id: crypto.randomUUID() });
  }
  if (!next.length) throw new Error("请至少保留一支笔和一块橡皮。");
  return next;
}

async function editSidebar(input: unknown, review: Review, valid: () => boolean) {
  const args = sidebar.parse(input);
  const { QuickSettingsManager: quick } = await import("@/core/service/QuickSettingsManager");
  const order = (await quick.getSidebarItems()).map((item) => item.settingKey);
  const state = () => ({
    pens: Settings.handwritingPens,
    erasers: Settings.handwritingErasers,
    active: Settings.handwritingActiveTool,
    pen: Settings.handwritingPenId,
    eraser: Settings.handwritingEraserId,
    open: Settings.drawingPaletteOpen,
    visible: Settings.showQuickSettingsToolbar,
    left: Settings.mouseLeftMode,
    right: Settings.mouseRightDragBackground,
  });
  const before = state();
  if (args.brush || args.useEraser) {
    if (args.pens || args.erasers || args.remove || args.select || (args.brush && args.useEraser))
      throw new Error("按序号操作与增删预设请分开提交。");
    if (args.brush) {
      const { index, width, opacity, activate } = args.brush;
      const selected = index ? before.pens[index - 1] : before.pens.find((p) => p.id === before.pen);
      if (!selected) throw new Error("画笔序号不存在。");
      let color = args.brush.color ?? selected.color;
      if (opacity !== undefined)
        color =
          color.slice(0, 7) +
          Math.round(opacity * 255)
            .toString(16)
            .padStart(2, "0");
      args.pens = [{ id: selected.id, width: width ?? selected.width, color }];
      if (activate) args.select = selected.id;
    } else if (args.useEraser) {
      const selected = before.erasers[args.useEraser - 1];
      if (!selected) throw new Error("橡皮序号不存在。");
      args.select = selected.id;
    }
  }
  const available =
    args.available || args.order ? quick.getAllAvailableSettings().filter((key) => safeKeys.has(key)) : undefined;
  if (!Object.keys(args).some((key) => key !== "available")) return { ...before, order, available };
  const removed = new Set(args.remove);
  for (const key of removed)
    if (![...before.pens, ...before.erasers].some((item) => item.id === key)) throw new Error("未知预设：" + key);
  const pens = presets<HandwritingPen>(
    before.pens,
    args.pens,
    removed,
    before.pens.find((p) => p.id === before.pen) ?? before.pens[0],
  );
  const erasers = presets<HandwritingEraser>(
    before.erasers,
    args.erasers,
    removed,
    before.erasers.find((e) => e.id === before.eraser) ?? before.erasers[0],
  );
  const pen = pens.find((p) => p.id === args.select);
  const eraser = erasers.find((e) => e.id === args.select);
  if (args.select && !pen && !eraser) throw new Error("未找到要选择的预设。");
  const nextOrder = args.order?.map((name) => {
    const key = name as keyof Settings;
    if (!available?.includes(key) && !quick.isBranchControl(key) && !order.includes(key))
      throw new Error("不可加入侧栏：" + name);
    return key;
  });
  const unchanged = () => valid() && JSON.stringify(state()) === JSON.stringify(before);
  await confirm("edit_sidebar", review, args, unchanged);
  if (nextOrder) await quick.replaceSidebar(order, nextOrder, () => unchanged() && !Settings.viewerMode);
  if (!unchanged() || Settings.viewerMode) throw new Error("配置已变化，请重读侧栏顺序及预设。");
  if (args.pens || args.erasers || args.remove || args.select) {
    Settings.handwritingPens = pens;
    Settings.handwritingErasers = erasers;
    Settings.handwritingPenId = pen?.id ?? pens.find((p) => p.id === before.pen)?.id ?? pens[0].id;
    Settings.handwritingEraserId = eraser?.id ?? erasers.find((e) => e.id === before.eraser)?.id ?? erasers[0].id;
    Settings.handwritingActiveTool =
      pen?.id ?? (eraser || before.active === "eraser" ? "eraser" : Settings.handwritingPenId);
  }
  if (args.open !== undefined || args.pens || args.erasers) Settings.drawingPaletteOpen = args.open ?? true;
  if (args.brush?.activate || args.useEraser) {
    Settings.mouseLeftMode = "draw";
    Settings.drawingPaletteOpen = args.open ?? true;
  }
  if (args.visible !== undefined) Settings.showQuickSettingsToolbar = args.visible;
  return {
    ...state(),
    order: nextOrder ?? order,
    updated: (args.pens?.length ?? 0) + (args.erasers?.length ?? 0) + removed.size || 1,
  };
}

const nativeCommands = new Set(
  (
    "undo redo resetView resetViewAll moveViewToOrigin stopDrifting restoreCameraState resetCameraScale cameraCenterOnSelection checkoutWindowOpacityMode windowOpacityAlphaIncrease windowOpacityAlphaDecrease " +
    "CameraScaleZoomIn CameraScaleZoomOut CameraMoveUp CameraMoveDown CameraMoveLeft CameraMoveRight CameraPageMoveUp CameraPageMoveDown CameraPageMoveLeft CameraPageMoveRight " +
    "folderSection packEntityToSection toggleSectionLock setSectionBorderSolid setSectionBorderDashed setSectionBorderNone " +
    "setTextNodeBorderSolid setTextNodeBorderDashed setTextNodeBorderNone reverseEdges createUndirectedEdgeFromEntities createMTUEdgeConvex " +
    "createTextNodeFromCameraLocation createTextNodeFromSelectedTop createTextNodeFromSelectedRight createTextNodeFromSelectedLeft createTextNodeFromSelectedDown " +
    "selectUp selectDown selectLeft selectRight selectAdditionalUp selectAdditionalDown selectAdditionalLeft selectAdditionalRight " +
    "moveMindMapSiblingUp moveMindMapSiblingDown moveUpSelectedEntities moveDownSelectedEntities moveLeftSelectedEntities moveRightSelectedEntities " +
    "jumpMoveUpSelectedEntities jumpMoveDownSelectedEntities jumpMoveLeftSelectedEntities jumpMoveRightSelectedEntities selectAll selectAllEdges " +
    "textNodeToSection unpackEntityFromSection toggleLeftMouseDrawingMode toggleRightMouseDragMode toggleHandwritingPenEraser " +
    "checkoutLeftMouseToSelectAndMove checkoutLeftMouseToDrawing checkoutLeftMouseToConnectAndCutting selectEntityByPenStroke " +
    "expandSelectEntity expandSelectEntityReversed expandSelectEntityKeepLastSelected expandSelectEntityReversedKeepLastSelected " +
    "expandSelectEntityWithEdge expandSelectEntityReversedWithEdge expandSelectEntityKeepLastSelectedWithEdge expandSelectEntityReversedKeepLastSelectedWithEdge " +
    "treeGraphAdjust treeGraphAdjustSelectedAsRoot treeReverseX treeReverseY textNodeTreeToSection textNodeTreeToSectionNoDeep dagGraphAdjust " +
    "alignNodesToInteger toggleCheckmarkOnTextNodes toggleCheckErrorOnTextNodes reverseImageColors swapSelectedImageRedBlueChannels setSelectedImageAsBackground unsetSelectedImageAsBackground " +
    "switchToDarkTheme switchToLightTheme switchToParkTheme switchToMacaronTheme switchToMorandiTheme increasePenAlpha decreasePenAlpha resetPenStrokeColor " +
    "alignTop alignBottom alignLeft alignRight alignHorizontalSpaceBetween alignVerticalSpaceBetween alignCenterHorizontal alignCenterVertical alignLeftToRightNoSpace alignTopToBottomNoSpace " +
    "adjustSelectedTextNodeWidthMin adjustSelectedTextNodeWidthAverage adjustSelectedTextNodeWidthMax layoutToSquare layoutToTightSquare layoutToTightSquareDeep " +
    "connectAllSelectedEntities connectLeftToRight connectTopToBottom setSelectedEdgesToDashed setSelectedEdgesToSolid setSelectedEdgesToDouble " +
    "setSelectedEdgesArrowDefault setSelectedEdgesArrowHollowTriangle setSelectedEdgesArrowFilledTriangle setSelectedEdgesArrowHollowDiamond setSelectedEdgesArrowFilledDiamond " +
    "switchEdgeToUndirectedEdge switchEdgeToArcEdge switchUndirectedEdgeToEdge setMTUEdgeArrowOuter setMTUEdgeArrowInner setMTUEdgeArrowNone switchMTUEdgeRenderType resetMTUEdgeEndpointLocations " +
    "colorSelectedRed resetSelectedStageObjectColor setSelectedStageObjectSpecialTransparentColor increaseBrightness decreaseBrightness gradientColor " +
    "changeColorHueUp changeColorHueDown changeColorHueMajorUp changeColorHueMajorDown toggleTextNodeSizeMode splitTextNodes mergeTextNodes swapTextAndDetails createTwinTextNode " +
    "removeFirstCharFromSelectedTextNodes removeLastCharFromSelectedTextNodes swapTwoSelectedEntitiesPositions decreaseFontSize increaseFontSize graftNodeToTree removeNodeFromTree " +
    "selectAtCrosshair addSelectAtCrosshair toggleBackgroundHorizontalLines toggleBackgroundVerticalLines toggleBackgroundDots toggleBackgroundCartesian " +
    "ribbonCycleBackgroundGrid ribbonConvertToTextNode ribbonConvertToSection ribbonConvertToHeaderTable ribbonNodeBorderSolid ribbonNodeBorderDashed ribbonNodeBorderNone " +
    "ribbonToggleBold ribbonToggleItalic ribbonToggleUnderline ribbonToggleStrikethrough ribbonToggleOutlineMark ribbonToggleRepeatMark ribbonInsertHeaderTable ribbonInsertDashboardNode " +
    "ribbonDrawRectangle ribbonDrawCircle ribbonDrawTriangle ribbonDrawDiamond ribbonDrawLine ribbonDrawArrow"
  ).split(" "),
);
function supported(id: string) {
  return (
    nativeCommands.has(id) ||
    /^(?:(?:treeGraphAdjustSelectedAsRootTo|setNodeTreeDirection)(?:Up|Down|Left|Right)|setSelectedEdge(?:SourceConnectLocation|TargetConnectLocation|To)(?:Up|Down|Left|Right|Center)|selectHandwriting(?:Pen|Eraser)[1-9])$/.test(
      id,
    )
  );
}

export async function runAppTool(
  name: string,
  input: unknown,
  review: Review,
  project?: Project,
  valid: () => boolean = () => true,
) {
  const prefs = name === "app_settings" ? settings.parse(input) : undefined;
  if (prefs && prefs.topic !== "drawing") return preferences(prefs, review, valid, project);
  if (name === "edit_sidebar") return editSidebar(input, review, valid);
  const { KeyBindsUI: ui, findKeyBindConflicts } = await import("../../controlService/shortcutKeysEngine/KeyBindsUI");
  const { allKeyBinds } = await import("../../controlService/shortcutKeysEngine/shortcutKeysRegister");
  const { shortcutKeysGroups } = await import("@/sub/SettingsWindow/keybinds");
  const { formatKeyBindSequenceToString: format } = await import("@/utils/keyDisplay");
  const { isMac } = await import("@/utils/platform");
  const { transEmacsKeyWinToMac } = await import("@/utils/emacs");
  const registry = new Map(allKeyBinds.filter((item) => !item.isGlobal).map((item) => [item.id, item]));
  const bindings = ui.getAllUIKeyBinds().filter((item) => registry.has(item.id));
  if (!bindings.length) throw new Error("快捷键尚未初始化。");
  const rows = bindings.map((binding) => {
    const { id, key, isEnabled: enabled } = binding;
    const defaults = registry.get(id)!;
    const defaultKey = isMac ? transEmacsKeyWinToMac(defaults.defaultKey) : defaults.defaultKey;
    const group = shortcutKeysGroups.find((g) => g.keys.includes(id))?.title ?? "otherKeys";
    return {
      id,
      title: i18next.t("keyBinds:" + id + ".title", { defaultValue: id }),
      group: i18next.t("keyBindsGroup:" + group + ".title", { defaultValue: group }),
      key,
      display: key ? format(key, "+", " → ") : "",
      enabled,
      defaultKey,
      custom: key !== defaultKey || enabled !== (defaults.defaultEnabled !== false),
      executable: supported(id),
    };
  });
  if (prefs)
    return preferences(
      prefs,
      review,
      () => valid() && bindings.every((item) => ui.getUIKeyBind(item.id) === item),
      project,
      rows,
    );
  if (name === "gui_command") {
    if (!project || !valid()) throw new Error("画布或选区已变化。");
    const args = commands.parse(input);
    if (!args.execute) {
      const result = page(
        rows.filter((r) => r.executable && matches(args.query, r.title, r.id, r.group)),
        args,
      );
      return {
        ...result,
        items: await Promise.all(
          result.items.map(async ({ id, title, group }) => ({
            id,
            title,
            group,
            available: !Settings.viewerMode && (await ui.canExecute(id, project)),
          })),
        ),
      };
    }
    const cmd = rows.find((r) => r.id === args.execute && r.executable);
    if (!cmd || !(await ui.canExecute(cmd.id, project)))
      throw new Error("命令不可用，请检查选区、启用状态及操作条件。");
    const revision = project.stageRevision;
    await confirm(
      name,
      review,
      { canvas: project.title, command: cmd.title, id: cmd.id },
      () => valid() && project.stageRevision === revision,
    );
    if (
      !(await ui.execute(cmd.id, project, () => valid() && !Settings.viewerMode && project.stageRevision === revision))
    )
      throw new Error("命令状态或目标已变化。");
    await project.docCommandBus?.flush();
    return {
      dispatched: cmd.id,
      canvas: project.title,
      selectionCount: project.stageManager.getSelectedStageObjects().length,
      revision: project.stageRevision,
    };
  }
  const args = shortcuts.parse(input);
  if (args.change) {
    if (args.toCanvas) throw new Error("修改快捷键与生成速查表请分开提交。");
    const { id, reset, key, enabled } = args.change;
    const old = rows.find((r) => r.id === id);
    if (!old || (reset ? enabled !== undefined || key !== undefined : key === undefined && enabled === undefined))
      throw new Error("请指定有效的快捷键 id 和修改内容。");
    const next = {
      key: reset ? old.defaultKey : (key ?? old.key),
      enabled: reset ? registry.get(id)!.defaultEnabled !== false : (enabled ?? old.enabled),
    };
    if (
      key &&
      key.split(" ").some((step) => !/^([CSAM]-)*(?:[^\s-]+|-)$/.test(step) || /^(?:ctrl|shift|alt|cmd)\+/i.test(step))
    )
      throw new Error("请用设置页键位格式，例如 C-S-a。多个步骤之间用空格。");
    const conflicts =
      next.enabled && (old.key !== next.key || !old.enabled)
        ? findKeyBindConflicts(ui.getAllUIKeyBinds(), next.key, id)
        : [];
    if (conflicts.length) throw new Error("快捷键冲突：" + conflicts.map((r) => r.id).join(", "));
    await confirm(
      name,
      review,
      { before: old, after: next },
      () => valid() && bindings.every((item) => ui.getUIKeyBind(item.id) === item),
    );
    await ui.updateOneUIKeyBind(id, next.key, next.enabled);
    return { updated: 1, id, ...next };
  }
  const filter = args.filter ?? (args.toCanvas ? "active" : "all");
  const filtered = rows.filter(
    (r) =>
      matches(args.query, r.id, r.key, r.display, r.title, r.group) &&
      (filter === "all" ||
        (filter === "active"
          ? r.enabled && r.key
          : filter === "disabled"
            ? !r.enabled
            : filter === "custom"
              ? r.custom
              : !r.key)),
  );
  const counts = {
    registered: rows.length,
    active: rows.filter((r) => r.key && r.enabled).length,
    disabled: rows.filter((r) => !r.enabled).length,
    unbound: rows.filter((r) => !r.key).length,
  };
  if (!args.toCanvas) return { counts, ...page(filtered, args) };
  if (!project || !filtered.length || filtered.length > 1000) throw new Error("请指定画布并检查快捷键范围。");
  filtered.sort((a, b) => a.group.localeCompare(b.group));
  const columns = Math.ceil(Math.sqrt(filtered.length / 6));
  const height = Math.ceil(filtered.length / columns);
  const labels = Array.from(
    { length: columns },
    (_, i) => i * height + 1 + " – " + Math.min(filtered.length, (i + 1) * height),
  );
  const cells = filtered.map((r, i) => ({
    row: (i % height) + 1,
    column: Math.floor(i / height) + 1,
    text: r.group + " · " + r.title + "\n" + (r.display || "未绑定") + (r.enabled ? "" : "（已禁用）"),
  }));
  const result = await headerTable(
    project,
    {
      create: {
        title: "Flux Graph · 快捷键速查 (" + filtered.length + ")",
        rows: Array.from({ length: height }, (_, i) => String(i + 1)),
        columns: labels,
      },
      cells,
    },
    () => review(name, project.title + "\n快捷键速查 · " + filtered.length + " 项"),
    () => valid() && bindings.every((item) => ui.getUIKeyBind(item.id) === item),
  );
  return { ...result, counts, filter };
}
