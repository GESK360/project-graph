import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import KeyBind from "@/components/ui/key-bind";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { findKeyBindConflicts, KeyBindsUI } from "@/core/service/controlService/shortcutKeysEngine/KeyBindsUI";
import { RIBBON_SHORTCUT_SECTIONS } from "@/core/service/controlService/shortcutKeysEngine/ribbonShortcuts";
import { allKeyBinds, getKeyBindTypeById } from "@/core/service/controlService/shortcutKeysEngine/shortcutKeysRegister";
import { handwritingPresetShortcuts } from "@/core/service/controlService/shortcutKeysEngine/handwritingPresetShortcuts";
import Fuse from "fuse.js";
import { AlertCircle, AlignStartVertical, Focus, LineSquiggle, TextCursorInput } from "lucide-react";

import { transEmacsKeyWinToMac } from "@/utils/emacs";
import { formatKeyBindSequenceToString } from "@/utils/keyDisplay";
import { isMac } from "@/utils/platform";
import { createStore } from "@/utils/store";
import {
  AppWindow,
  Brush,
  Dot,
  FileOutput,
  FileQuestion,
  Image,
  Keyboard,
  KeyboardOff,
  MousePointer,
  Move,
  Network,
  PanelsTopLeft,
  PanelTop,
  RotateCw,
  Scan,
  Search as SearchIcon,
  SendToBack,
  Spline,
  Split,
  SquareAsterisk,
  SquareDashed,
  SquareRoundCorner,
  SquareStack,
  SunMoon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

interface KeyBindData {
  id: string;
  key: string;
  isEnabled: boolean;
}

export default function KeyBindsPage() {
  const [data, setData] = useState<KeyBindData[]>([]);
  const [currentGroup, setCurrentGroup] = useState<string>("search");
  const [searchKeyword, setSearchKeyword] = useState("");
  const [searchResult, setSearchResult] = useState<string[]>([]);
  const [conflictDialogOpen, setConflictDialogOpen] = useState(false);
  const [currentConflicts, setCurrentConflicts] = useState<KeyBindData[]>([]);
  const [currentConflictKey, setCurrentConflictKey] = useState("");
  const fuse = useRef<
    Fuse<{
      key: string;
      value: string;
      isEnabled: boolean;
      i18n: { title: string; description: string };
    }>
  >(null);

  const { t } = useTranslation("keyBinds");
  const { t: t2 } = useTranslation("keyBindsGroup");
  const { t: tRibbon } = useTranslation("ribbon");

  // 加载所有快捷键设置
  useEffect(() => {
    const loadKeyBinds = async () => {
      const store = await createStore("keybinds2.json");
      const keyBinds: KeyBindData[] = [];
      for (const keyBind of allKeyBinds.filter((keybindItem) => !keybindItem.isGlobal)) {
        const savedData = await store.get<any>(keyBind.id);
        let key: string;
        let isEnabled: boolean;

        if (!savedData) {
          // 没有保存过，走默认设置
          key = keyBind.defaultKey;
          isEnabled = keyBind.defaultEnabled !== false;
        } else if (typeof savedData === "string") {
          // 兼容旧数据结构
          key = savedData;
          isEnabled = keyBind.defaultEnabled !== false;
        } else {
          // 已经保存过完整配置
          key = savedData.key;
          isEnabled = savedData.isEnabled !== false;
        }

        keyBinds.push({ id: keyBind.id, key, isEnabled });
      }
      setData(keyBinds);
    };
    void loadKeyBinds();

    let first = true;
    return KeyBindsUI.onKeyBindListChange((updatedList) => {
      if (first) {
        first = false;
        return;
      }
      setData((prev) => {
        if (!prev.length) return prev;
        const map = new Map(updatedList.map((item) => [item.id, item]));
        return prev.map((item) => {
          const next = map.get(item.id);
          return next ? { id: item.id, key: next.key, isEnabled: next.isEnabled } : item;
        });
      });
    });
  }, []);

  useEffect(() => {
    (async () => {
      fuse.current = new Fuse(
        data.map(
          (item) =>
            ({
              key: item.id,
              value: item.key,
              isEnabled: item.isEnabled,
              i18n: t(item.id, { returnObjects: true }),
            }) as any,
        ),
        {
          keys: ["key", "value", "isEnabled", "i18n.title", "i18n.description"],
          useExtendedSearch: true,
        },
      );
    })();
  }, [data, t]);

  // 搜索逻辑
  useEffect(() => {
    if (!fuse.current || !searchKeyword) {
      setSearchResult([]);
      return;
    }
    const result = fuse.current.search(searchKeyword).map((it) => it.item.key);
    setSearchResult(result);
  }, [searchKeyword]);

  const getUnGroupedKeys = () => {
    return data
      .filter((item) => {
        return !shortcutKeysGroups.some((group) => group.keys.includes(item.id));
      })
      .map((item) => item.id);
  };

  // 检测快捷键冲突（空快捷键不冲突；持续型与序列型互不冲突）
  const detectKeyConflicts = (targetKey: string, targetId: string) => {
    return findKeyBindConflicts(data, targetKey, targetId);
  };

  // 处理冲突提示点击
  const handleConflictClick = (conflicts: KeyBindData[], key: string) => {
    setCurrentConflicts(conflicts);
    setCurrentConflictKey(key);
    setConflictDialogOpen(true);
  };

  const allGroups = [
    ...shortcutKeysGroups.map((group) => ({
      title: group.title,
      icon: group.icon,
      keys: group.keys,
      sections: group.sections,
      isOther: false,
    })),
    {
      title: "otherKeys",
      icon: <FileQuestion />,
      keys: getUnGroupedKeys(),
      sections: undefined,
      isOther: true,
    },
  ];

  // 渲染快捷键项
  const renderKeyFields = (keys: string[]) =>
    keys.map((id) => {
      const keyBindData = data.find((item) => item.id === id);
      const keyBind = allKeyBinds.find((kb) => kb.id === id);
      const conflicts = keyBindData ? detectKeyConflicts(keyBindData.key, id) : [];

      // 确定显示的图标
      const getKeyBindIcon = () => {
        // 如果 shortcutKeysRegister 里的 allKeyBinds 有定义图标，优先使用
        if (keyBind?.icon) {
          const IconComponent = keyBind.icon;
          return <IconComponent />;
        }
        // 未绑定快捷键
        if (!keyBindData?.key || keyBindData.key.trim() === "") {
          return <Dot />;
        }
        if (!keyBindData?.isEnabled) {
          return <KeyboardOff />;
        }
        if (keyBind?.isContinuous) {
          return <SquareAsterisk />;
        }
        const keyParts = keyBindData.key.trim().split(" ");
        if (keyParts.length > 1) {
          return <SquareStack />;
        } else {
          const hasModifiers = keyParts[0].includes("-");
          return hasModifiers ? <Keyboard /> : <SquareRoundCorner />;
        }
      };

      return (
        <Field
          key={id}
          icon={getKeyBindIcon()}
          title={t(`${id}.title`, { defaultValue: id })}
          description={t(`${id}.description`, { defaultValue: "" })}
          className="border-accent rounded-none border-b"
          extra={
            conflicts.length > 0 ? (
              <div className="w-full">
                <div
                  className="bg-primary/10 text-primary hover:bg-primary/20 flex cursor-pointer items-center rounded px-3 py-1.5 text-xs"
                  onClick={() => handleConflictClick(conflicts, keyBindData?.key || "")}
                >
                  <AlertCircle className="mr-1 h-3 w-3" />与 {conflicts.length} 个快捷键重叠
                </div>
              </div>
            ) : (
              <></>
            )
          }
        >
          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <RotateCw
                  className="text-panel-details-text h-4 w-4 cursor-pointer opacity-0 transition-all group-hover/field:opacity-100 hover:rotate-180"
                  onClick={() => {
                    if (keyBind) {
                      let defaultValue = keyBind.defaultKey;
                      // 应用Mac键位转换
                      if (isMac) {
                        defaultValue = transEmacsKeyWinToMac(defaultValue);
                      }
                      setData((data) => data.map((item) => (item.id === id ? { ...item, key: defaultValue } : item)));
                      KeyBindsUI.changeOneUIKeyBind(id, defaultValue);
                      Dialog.confirm(
                        defaultValue.trim()
                          ? `已重置为 '${formatKeyBindSequenceToString(defaultValue)}'`
                          : "已重置为空（未绑定）",
                        "",
                      );
                    }
                  }}
                />
              </TooltipTrigger>
              <TooltipContent>
                <p>{t("resetToDefault.title")}</p>
              </TooltipContent>
            </Tooltip>
            <KeyBind
              key={keyBindData?.key}
              defaultValue={keyBindData?.key}
              isContinuous={keyBind?.isContinuous}
              onChange={(value) => {
                setData((data) =>
                  data.map((item) => {
                    if (item.id === id) {
                      return { ...item, key: value };
                    }
                    return item;
                  }),
                );
                const keyBindType = getKeyBindTypeById(id);
                if (keyBindType === "global") {
                  Dialog.confirm(`已重置为 '${value}'，但需要重启软件才能生效`, "");
                } else {
                  KeyBindsUI.changeOneUIKeyBind(id, value);
                }
              }}
            />
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground text-sm">启用</span>
              <Switch
                checked={keyBindData?.isEnabled || false}
                onCheckedChange={async (checked) => {
                  setData((data) =>
                    data.map((item) => {
                      if (item.id === id) {
                        return { ...item, isEnabled: checked };
                      }
                      return item;
                    }),
                  );
                  await KeyBindsUI.toggleEnabled(id);
                }}
              />
            </div>
          </div>
        </Field>
      );
    });

  return (
    <div className="flex h-full min-h-0">
      <Sidebar className="h-full overflow-hidden">
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    isActive={currentGroup === "search"}
                    onClick={() => setCurrentGroup("search")}
                  >
                    <div>
                      <SearchIcon />
                      <span>搜索</span>
                    </div>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                {allGroups.map((group) => (
                  <SidebarMenuItem key={group.title}>
                    <SidebarMenuButton
                      asChild
                      isActive={currentGroup === group.title}
                      onClick={() => setCurrentGroup(group.title)}
                    >
                      <div>
                        {group.icon}
                        <span>{t2(`${group.title}.title`)}</span>
                      </div>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
                <div className="bg-border my-2 h-px w-full"></div>
                <div className="text-muted-foreground p-2 text-sm">重置选项：</div>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    onClick={async () => {
                      const confirmed = await Dialog.confirm(
                        "确认重置所有快捷键？",
                        "此操作将重置所有快捷键的值和启用状态为默认值，是否继续？",
                      );
                      if (confirmed) {
                        await KeyBindsUI.resetAllKeyBinds();
                        // 重新加载数据
                        const store = await createStore("keybinds2.json");
                        const keyBinds: KeyBindData[] = [];
                        for (const keyBind of allKeyBinds.filter((keybindItem) => !keybindItem.isGlobal)) {
                          const savedData = await store.get<any>(keyBind.id);
                          let key: string;
                          let isEnabled: boolean;

                          if (!savedData) {
                            // 没有保存过，走默认设置
                            key = keyBind.defaultKey;
                            isEnabled = keyBind.defaultEnabled !== false;
                          } else if (typeof savedData === "string") {
                            // 兼容旧数据结构
                            key = savedData;
                            isEnabled = keyBind.defaultEnabled !== false;
                          } else {
                            // 已经保存过完整配置
                            key = savedData.key;
                            isEnabled = savedData.isEnabled !== false;
                          }

                          keyBinds.push({ id: keyBind.id, key, isEnabled });
                        }
                        setData(keyBinds);
                        Dialog.confirm("已重置所有快捷键", "所有快捷键的值和启用状态已恢复为默认值。");
                      }
                    }}
                  >
                    <div>
                      <RotateCw className="h-4 w-4" />
                      <span>重置所有（值+状态）</span>
                    </div>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    onClick={async () => {
                      const confirmed = await Dialog.confirm(
                        "确认仅重置快捷键值？",
                        "此操作将仅重置所有快捷键的值为默认值，保留当前启用状态，是否继续？",
                      );
                      if (confirmed) {
                        await KeyBindsUI.resetAllKeyBindsValues();
                        // 重新加载数据
                        const store = await createStore("keybinds2.json");
                        const keyBinds: KeyBindData[] = [];
                        for (const keyBind of allKeyBinds.filter((keybindItem) => !keybindItem.isGlobal)) {
                          const savedData = await store.get<any>(keyBind.id);
                          let key: string;
                          let isEnabled: boolean;

                          if (!savedData) {
                            // 没有保存过，走默认设置
                            key = keyBind.defaultKey;
                            isEnabled = keyBind.defaultEnabled !== false;
                          } else if (typeof savedData === "string") {
                            // 兼容旧数据结构
                            key = savedData;
                            isEnabled = keyBind.defaultEnabled !== false;
                          } else {
                            // 已经保存过完整配置
                            key = savedData.key;
                            isEnabled = savedData.isEnabled !== false;
                          }

                          keyBinds.push({ id: keyBind.id, key, isEnabled });
                        }
                        setData(keyBinds);
                        Dialog.confirm("已重置快捷键值", "所有快捷键的值已恢复为默认值，启用状态保持不变。");
                      }
                    }}
                  >
                    <div>
                      <Keyboard className="h-4 w-4" />
                      <span>仅重置快捷键值</span>
                    </div>
                  </SidebarMenuButton>
                </SidebarMenuItem>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    asChild
                    onClick={async () => {
                      const confirmed = await Dialog.confirm(
                        "确认仅重置启用状态？",
                        "此操作将仅重置所有快捷键的启用状态为默认值，保留当前快捷键值，是否继续？",
                      );
                      if (confirmed) {
                        await KeyBindsUI.resetAllKeyBindsEnabledState();
                        // 重新加载数据
                        const store = await createStore("keybinds2.json");
                        const keyBinds: KeyBindData[] = [];
                        for (const keyBind of allKeyBinds.filter((keybindItem) => !keybindItem.isGlobal)) {
                          const savedData = await store.get<any>(keyBind.id);
                          let key: string;
                          let isEnabled: boolean;

                          if (!savedData) {
                            // 没有保存过，走默认设置
                            key = keyBind.defaultKey;
                            isEnabled = keyBind.defaultEnabled !== false;
                          } else if (typeof savedData === "string") {
                            // 兼容旧数据结构
                            key = savedData;
                            isEnabled = keyBind.defaultEnabled !== false;
                          } else {
                            // 已经保存过完整配置
                            key = savedData.key;
                            isEnabled = savedData.isEnabled !== false;
                          }

                          keyBinds.push({ id: keyBind.id, key, isEnabled });
                        }
                        setData(keyBinds);
                        Dialog.confirm("已重置启用状态", "所有快捷键的启用状态已恢复为默认值，快捷键值保持不变。");
                      }
                    }}
                  >
                    <div>
                      <Switch className="h-4 w-4" />
                      <span>仅重置启用状态</span>
                    </div>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
      </Sidebar>
      <div className="mx-auto flex min-h-0 w-2/3 min-w-0 flex-col overflow-auto py-2">
        {currentGroup === "search" ? (
          <>
            <Input
              value={searchKeyword}
              onChange={(e) => setSearchKeyword(e.target.value)}
              placeholder="搜索..."
              autoFocus
              className="shrink-0"
            />
            {searchKeyword === "" && (
              <>
                <span className="h-4"></span>
                <span>直接输入: 模糊匹配</span>
                <span>空格分割: “与”</span>
                <span>竖线分割: “或”</span>
                <span>=: 精确匹配</span>
                <span>&apos;: 包含</span>
                <span>!: 反向匹配</span>
                <span>^: 匹配开头</span>
                <span>!^: 反向匹配开头</span>
                <span>$: 匹配结尾</span>
                <span>!$: 反向匹配结尾</span>
              </>
            )}
            {searchResult.length > 0
              ? renderKeyFields(searchResult)
              : searchKeyword !== "" && <span>没有匹配的快捷键</span>}
          </>
        ) : currentGroup ? (
          <>
            {t2(`${currentGroup}.description`, { defaultValue: "" })}
            {(() => {
              const group = allGroups.find((g) => g.title === currentGroup);
              if (group?.sections?.length) {
                return group.sections.map((sub) => (
                  <div key={sub.titleKey} className="mt-4 first:mt-2">
                    <h3 className="bg-muted/50 text-foreground border-border sticky top-0 z-10 border-b px-3 py-1.5 text-sm font-semibold backdrop-blur-sm">
                      {tRibbon(`sections.${sub.titleKey}`)}
                    </h3>
                    {renderKeyFields(sub.keys)}
                  </div>
                ));
              }
              return renderKeyFields(group?.keys ?? []);
            })()}
          </>
        ) : (
          <div className="text-muted-foreground flex h-full items-center justify-center">
            <span>请选择左侧分组</span>
          </div>
        )}
      </div>
      {/* 重叠详情对话框 */}
      <Dialog open={conflictDialogOpen} onOpenChange={setConflictDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>快捷键重叠详情</DialogTitle>
            <DialogDescription>
              以下快捷键与 {currentConflictKey} 重叠：
              <div className="mt-2 text-sm">
                注意：完全相等的快捷键会一起执行所有相关功能、前缀重叠的快捷键会执行较短的那个快捷键
              </div>
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-96 overflow-y-auto">
            {currentConflicts.map((conflict) => {
              const conflictGroup = shortcutKeysGroups.find((group) => group.keys.includes(conflict.id));
              return (
                <div key={conflict.id} className="border-border border-b p-2 last:border-0">
                  <div className="font-medium">{t(`${conflict.id}.title`, { defaultValue: conflict.id })}</div>
                  <div className="text-muted-foreground text-sm">
                    键位: {conflict.key}
                    {conflictGroup && ` | 分组: ${t2(`${conflictGroup.title}.title`)}`}
                  </div>
                </div>
              );
            })}
          </div>
          <DialogClose asChild>
            <button className="bg-primary text-primary-foreground hover:bg-primary/90 mt-4 rounded px-4 py-2">
              关闭
            </button>
          </DialogClose>
        </DialogContent>
      </Dialog>
    </div>
  );
}
type ShortcutKeysGroup = {
  title: string;
  icon: React.ReactNode;
  keys: string[];
  sections?: { titleKey: string; keys: string[] }[];
};

export const shortcutKeysGroups: ShortcutKeysGroup[] = [
  {
    title: "topRibbon",
    icon: <PanelTop />,
    keys: RIBBON_SHORTCUT_SECTIONS.flatMap((item) => [...item.keys]),
    sections: RIBBON_SHORTCUT_SECTIONS.map((item) => ({
      titleKey: item.section,
      keys: [...item.keys],
    })),
  },
  {
    title: "basic",
    icon: <Keyboard />,
    keys: [
      "saveFile",
      "openFile",
      "openCurrentProjectFileFolder",
      "renameWorkspaceEntry",
      "newDraft",
      "newWindow",
      "newFileAtCurrentProjectDir",
      "undo",
      "redo",
      "selectAll",
      "searchText",
      "copy",
      "paste",
      "pasteImageIntoNode",
      "pasteWithOriginLocation",
      "deleteSelectedStageObjects",
      "openCursorChat",
    ],
  },
  {
    title: "camera",
    icon: <Scan />,
    keys: [
      "resetView",
      "restoreCameraState",
      "resetCameraScale",
      "cameraCenterOnSelection",
      "masterBrakeCheckout",
      "masterBrakeControl",
      "CameraScaleZoomIn",
      "CameraScaleZoomOut",
      "CameraMoveUp",
      "CameraMoveDown",
      "CameraMoveLeft",
      "CameraMoveRight",
      "CameraPageMoveUp",
      "CameraPageMoveDown",
      "CameraPageMoveLeft",
      "CameraPageMoveRight",
    ],
  },
  {
    title: "app",
    icon: <AppWindow />,
    keys: ["switchDebugShow", "exitSoftware", "checkoutProtectPrivacy", "reload"],
  },
  {
    title: "ui",
    icon: <PanelsTopLeft />,
    keys: [
      "checkoutClassroomMode",
      "checkoutWindowOpacityMode",
      "windowOpacityAlphaIncrease",
      "windowOpacityAlphaDecrease",
      "openColorPanel",
      "clickAppMenuSettingsButton",
      "openOutlineWindow",
      "clickAppMenuRecentFileButton",
      "clickStartFilePanelButton",
      "switchActiveProject",
      "switchActiveProjectReversed",
      "closeCurrentProjectTab",
      "switchStealthMode",
      "closeAllSubWindows",
      "toggleFullscreen",
      "toggleWindowMaximize",
      "setWindowToMiniSize",
    ],
  },
  {
    title: "pen",
    icon: <Brush />,
    keys: ["toggleHandwritingPenEraser", ...handwritingPresetShortcuts.map(({ id }) => id)],
  },
  {
    title: "draw",
    icon: <LineSquiggle />,
    keys: ["selectEntityByPenStroke", "penStrokeWidthIncrease", "penStrokeWidthDecrease"],
  },
  {
    title: "select",
    icon: <Focus />,
    keys: [
      "selectUp",
      "selectDown",
      "selectLeft",
      "selectRight",
      "selectAdditionalUp",
      "selectAdditionalDown",
      "selectAdditionalLeft",
      "selectAdditionalRight",
      "selectAtCrosshair",
      "addSelectAtCrosshair",
    ],
  },
  {
    title: "expandSelect",
    icon: <Split className="rotate-90" />,
    keys: [
      "expandSelectEntity",
      "expandSelectEntityReversed",
      "expandSelectEntityKeepLastSelected",
      "expandSelectEntityReversedKeepLastSelected",
      "expandSelectEntityWithEdge",
      "expandSelectEntityReversedWithEdge",
      "expandSelectEntityKeepLastSelectedWithEdge",
      "expandSelectEntityReversedKeepLastSelectedWithEdge",
    ],
  },
  {
    title: "moveEntity",
    icon: <Move />,
    keys: [
      "dragToConnectMindMap",
      "dragToConnectMindMapAligned",
      "moveMindMapSiblingUp",
      "moveMindMapSiblingDown",
      "moveUpSelectedEntities",
      "moveDownSelectedEntities",
      "moveLeftSelectedEntities",
      "moveRightSelectedEntities",
      "jumpMoveUpSelectedEntities",
      "jumpMoveDownSelectedEntities",
      "jumpMoveLeftSelectedEntities",
      "jumpMoveRightSelectedEntities",
    ],
  },
  {
    title: "generateTextNodeInTree",
    icon: <Network className="-rotate-90" />,
    keys: [
      "generateNodeTreeWithDeepMode",
      "generateNodeTreeWithDeepModeEditEdge",
      "generateNodeTreeWithBroadMode",
      "generateNodeGraph",
      "generateNodeGraphMoveUp",
      "generateNodeGraphMoveDown",
      "generateNodeGraphMoveLeft",
      "generateNodeGraphMoveRight",
      "treeGraphAdjust",
      "treeGraphAdjustSelectedAsRoot",
      "treeGraphAdjustSelectedAsRootToLeft",
      "treeGraphAdjustSelectedAsRootToRight",
      "treeGraphAdjustSelectedAsRootToUp",
      "treeGraphAdjustSelectedAsRootToDown",
      "setNodeTreeDirectionUp",
      "setNodeTreeDirectionDown",
      "setNodeTreeDirectionLeft",
      "setNodeTreeDirectionRight",
      "textNodeTreeToSection",
      "textNodeTreeToSectionNoDeep",
    ],
  },
  {
    title: "generateTextNodeRoundedSelectedNode",
    icon: <SendToBack />,
    keys: [
      "createTextNodeFromSelectedTop",
      "createTextNodeFromSelectedDown",
      "createTextNodeFromSelectedLeft",
      "createTextNodeFromSelectedRight",
    ],
  },
  {
    title: "aboutTextNode",
    icon: <TextCursorInput />,
    keys: [
      "createTextNodeFromCameraLocation",
      "createTextNodeFromMouseLocation",
      "toggleTextNodeSizeMode",
      "splitTextNodes",
      "mergeTextNodes",
      "swapTextAndDetails",
      "createTwinTextNode",
      "decreaseFontSize",
      "increaseFontSize",
      "adjustSelectedTextNodeWidthMin",
      "adjustSelectedTextNodeWidthAverage",
      "adjustSelectedTextNodeWidthMax",
      "generateTreeBySelectedTextNodeTextWithAI",
      "generateNetBySelectedTextNodeTextWithAI",
      "generateSummaryBySelectedTextNodeTextWithAI",
      "setFontFamily",
      "setFontWeight",
    ],
  },
  {
    title: "section",
    icon: <SquareDashed />,
    keys: ["folderSection", "packEntityToSection", "unpackEntityFromSection", "textNodeToSection", "toggleSectionLock"],
  },
  {
    title: "leftMouseModeCheckout",
    icon: <MousePointer />,
    keys: [
      "checkoutLeftMouseToSelectAndMove",
      "toggleLeftMouseDrawingMode",
      "toggleRightMouseDragMode",
      "checkoutLeftMouseToDrawing",
      "checkoutLeftMouseToConnectAndCutting",
      "checkoutLeftMouseToConnectAndCuttingOnlyPressed",
    ],
  },
  {
    title: "edge",
    icon: <Spline />,
    keys: [
      "reverseEdges",
      "createUndirectedEdgeFromEntities",
      "createMTUEdgeConvex",
      "selectAllEdges",
      "createConnectPointWhenDragConnecting",
      "createConnectPointFromMouseLocation",
      "setSelectedEdgesToDashed",
      "setSelectedEdgesToSolid",
      "setSelectedEdgesToDouble",
      "setSelectedEdgesArrowDefault",
      "setSelectedEdgesArrowHollowTriangle",
      "setSelectedEdgesArrowFilledTriangle",
      "setSelectedEdgesArrowHollowDiamond",
      "setSelectedEdgesArrowFilledDiamond",
      "switchEdgeToUndirectedEdge",
      "switchEdgeToArcEdge",
      "switchUndirectedEdgeToEdge",
      "setMTUEdgeArrowOuter",
      "setMTUEdgeArrowInner",
      "setMTUEdgeArrowNone",
      "switchMTUEdgeRenderType",
      "resetMTUEdgeEndpointLocations",
      "setSelectedEdgeToRight",
      "setSelectedEdgeToLeft",
      "setSelectedEdgeToUp",
      "setSelectedEdgeToDown",
      "setSelectedEdgeToCenter",
      "setSelectedEdgeSourceConnectLocationUp",
      "setSelectedEdgeSourceConnectLocationDown",
      "setSelectedEdgeSourceConnectLocationLeft",
      "setSelectedEdgeSourceConnectLocationRight",
      "setSelectedEdgeSourceConnectLocationCenter",
      "setSelectedEdgeTargetConnectLocationRight",
      "setSelectedEdgeTargetConnectLocationLeft",
      "setSelectedEdgeTargetConnectLocationUp",
      "setSelectedEdgeTargetConnectLocationDown",
      "setSelectedEdgeTargetConnectLocationCenter",
    ],
  },
  {
    title: "node",
    icon: <Network />,
    keys: [
      "renameNode",
      "graftNodeToTree",
      "removeNodeFromTree",
      "connectTopToBottom",
      "connectLeftToRight",
      "connectAllSelectedEntities",
    ],
  },
  {
    title: "themes",
    icon: <SunMoon />,
    keys: [
      "switchToDarkTheme",
      "switchToLightTheme",
      "switchToParkTheme",
      "switchToMacaronTheme",
      "switchToMorandiTheme",
    ],
  },
  {
    title: "align",
    icon: <AlignStartVertical />,
    keys: [
      "alignTop",
      "alignBottom",
      "alignLeft",
      "alignRight",
      "alignHorizontalSpaceBetween",
      "alignVerticalSpaceBetween",
      "alignCenterHorizontal",
      "alignCenterVertical",
      "alignLeftToRightNoSpace",
      "alignTopToBottomNoSpace",
    ],
  },
  { title: "image", icon: <Image />, keys: ["reverseImageColors", "compressImage"] },
  {
    title: "export",
    icon: <FileOutput />,
    keys: [
      "exportSelectedTreeStructureToPlainText",
      "exportSelectedTreeStructureToMarkdown",
      "exportSelectedNetStructureToPlainText",
      "exportSelectedNetStructureToMermaid",
    ],
  },
];
