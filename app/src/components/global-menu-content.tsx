import {
  Menubar,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from "@/components/ui/menubar";
import { Button } from "@/components/ui/button";
import { Project } from "@/core/Project";
import { KeyBindsUI } from "@/core/service/controlService/shortcutKeysEngine/KeyBindsUI";
import { allKeyBinds } from "@/core/service/controlService/shortcutKeysEngine/shortcutKeysRegister";
import { RecentFileManager } from "@/core/service/dataFileService/RecentFileManager";
import { onOpenFile } from "@/core/service/GlobalMenu";
import { Settings } from "@/core/service/Settings";
import { activeResourceTabAtom, store, tabsAtom } from "@/state";
import { formatKeyBindSequenceToString } from "@/utils/keyDisplay";
import { PathString } from "@/utils/pathString";
import { isMac } from "@/utils/platform";
import NativeMacosMenu, { nativeMacosMenuIds } from "./native-macos-menu";
import { useAtom } from "jotai";
import type { LucideProps } from "lucide-react";
import * as LucideIcons from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { FolderTree } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

type GlobalMenuConfigItem = (typeof Settings)["globalMenuConfig"][number];

const Content = MenubarContent;
const Item = MenubarItem;
const Menu = MenubarMenu;
const Separator = MenubarSeparator;
const Sub = MenubarSub;
const SubContent = MenubarSubContent;
const SubTrigger = MenubarSubTrigger;
const Trigger = MenubarTrigger;

function resolveIcon(itemId: string, iconName?: string): ReactNode {
  if (iconName) {
    const Comp = (LucideIcons as unknown as Record<string, ComponentType<LucideProps>>)[iconName];
    if (Comp) return <Comp />;
  }
  const kb = allKeyBinds.find((k) => k.id === itemId);
  if (kb?.icon) {
    const Comp = kb.icon;
    return <Comp />;
  }
  return null;
}

// ----------------- 特殊节点 -----------------

function RecentFilesSection() {
  const [recentFiles, setRecentFiles] = useState<RecentFileManager.RecentFile[]>([]);
  const refresh = async () => {
    await RecentFileManager.sortTimeRecentFiles();
    setRecentFiles(await RecentFileManager.getRecentFiles());
  };
  useEffect(() => {
    refresh();
  }, []);
  return (
    <>
      {recentFiles.slice(0, 12).map((file) => (
        <Item
          key={file.uri.toString()}
          onClick={async () => {
            await onOpenFile(file.uri, "GlobalMenu最近打开的文件");
            await refresh();
          }}
        >
          <LucideIcons.File />
          {PathString.absolute2file(decodeURI(file.uri.toString()))}
        </Item>
      ))}
      {recentFiles.length > 12 && (
        <>
          <Separator />
          <span className="p-2 text-sm opacity-50">注：此处仅显示12个</span>
        </>
      )}
    </>
  );
}

// ----------------- 主组件 -----------------

export function menuAction(id: string, project?: Project) {
  const ui = KeyBindsUI.getUIKeyBind(id);
  const command = allKeyBinds.find((k) => k.id === id);
  const run = ui?.onPress ?? command?.onPress;
  const when = ui?.when ?? command?.when;
  return {
    disabled: !run || when?.(project) === false,
    onClick: () => run?.(project),
    shortcut: ui?.key ? formatKeyBindSequenceToString(ui.key, "+", ",") : undefined,
  };
}

export default function GlobalMenuContent() {
  const [nativeMenuReady, setNativeMenuReady] = useState(false);
  const [tab] = useAtom(activeResourceTabAtom);
  const activeProject = tab instanceof Project ? tab : undefined;
  const [config] = Settings.use("globalMenuConfig");
  const { t } = useTranslation("keyBinds");

  const isVisible = (item: GlobalMenuConfigItem): boolean => {
    if (item.visible === false) return false;
    return true;
  };

  const renderItem = (item: GlobalMenuConfigItem): ReactNode => {
    if (!isVisible(item)) return null;

    if (item.type === "separator") {
      return <Separator key={item.id} />;
    }

    if (item.type === "recentFiles") {
      return <RecentFilesSection key={item.id} />;
    }

    if (item.type === "sub") {
      const uiKb = KeyBindsUI.getUIKeyBind(item.id);
      const staticKb = allKeyBinds.find((k) => k.id === item.id);
      const whenFn = uiKb?.when ?? staticKb?.when;
      const whenOk = whenFn ? whenFn(activeProject) : true;
      const enabled = whenOk !== false;
      return (
        <Sub key={item.id}>
          <SubTrigger disabled={!enabled}>
            {resolveIcon(item.id, item.icon)}
            {t(`${item.id}.title`, item.label ?? item.id)}
          </SubTrigger>
          <SubContent>{(item.children || []).map(renderItem)}</SubContent>
        </Sub>
      );
    }

    if (item.type === "item") {
      const { disabled, onClick, shortcut } = menuAction(item.id, activeProject);
      return (
        <Item key={item.id} disabled={disabled} onClick={onClick}>
          {resolveIcon(item.id, item.icon)}
          {t(`${item.id}.title`, item.label ?? item.id)}
          {shortcut && <MenubarShortcut>{shortcut}</MenubarShortcut>}
        </Item>
      );
    }

    return null;
  };

  const renderTopMenu = (top: GlobalMenuConfigItem): ReactNode => {
    if (top.type !== "topMenu") return null;
    if (isMac && nativeMenuReady && nativeMacosMenuIds.has(top.id)) return null;
    if (!isVisible(top)) return null;
    const uiKb = KeyBindsUI.getUIKeyBind(top.id);
    const staticKb = allKeyBinds.find((k) => k.id === top.id);
    const whenFn = uiKb?.when ?? staticKb?.when;
    const whenOk = whenFn ? whenFn(activeProject) : true;
    const enabled = whenOk !== false;
    return (
      <Menu key={top.id}>
        <Trigger disabled={!enabled}>
          {resolveIcon(top.id, top.icon)}
          <span className="hidden sm:inline">{t(`${top.id}.title`, top.label ?? top.id)}</span>
        </Trigger>
        <Content>{(top.children || []).map(renderItem)}</Content>
      </Menu>
    );
  };

  const topMenus = config.map(renderTopMenu).filter(Boolean);
  return (
    <>
      {isMac && <NativeMacosMenu onReady={setNativeMenuReady} />}
      <WorkspaceToggleButton />
      {topMenus.length > 0 && (
        <Menubar className="bg-background shrink-0 rounded-full px-2 sm:rounded-full sm:px-2 [&_[data-slot=menubar-trigger]]:rounded-full">
          {topMenus}
        </Menubar>
      )}
    </>
  );
}

/**
 * 标题栏最左侧的「空间」按钮：一眼能找到工作空间文件树，不用翻文件菜单。
 * 没打开工作空间时点了直接选目录，打开中就只切换面板显示。
 */
export async function chooseWorkspace() {
  const { WorkspaceManager, openWorkspaceFolderByDialog } = await import("@/core/service/workspace/WorkspaceManager");
  const path = await openWorkspaceFolderByDialog();
  if (!path) return;
  await WorkspaceManager.openWorkspace(path);
  const { default: WorkspaceWindow, findWorkspaceTab } = await import("@/sub/WorkspaceWindow");
  if (!findWorkspaceTab()) WorkspaceWindow.open();
}

export function WorkspaceToggleButton({ ribbon = false }: { ribbon?: boolean }) {
  const { t } = useTranslation("workspace");
  const [root] = Settings.use("activeWorkspaceRoot");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    void import("@/sub/WorkspaceWindow").then(({ findWorkspaceTab }) => setOpen(!!findWorkspaceTab()));
    return store.sub(tabsAtom, () => {
      void import("@/sub/WorkspaceWindow").then(({ findWorkspaceTab }) => setOpen(!!findWorkspaceTab()));
    });
  }, []);

  return (
    <Button
      variant={open ? "secondary" : "ghost"}
      size="sm"
      className={ribbon ? "h-13 min-w-14 flex-col gap-1" : "h-7 shrink-0 gap-1.5 rounded-full px-2.5 text-xs"}
      aria-pressed={open}
      title={ribbon ? undefined : root || t("openFolder")}
      onClick={async () => {
        if (!Settings.activeWorkspaceRoot && !open) return chooseWorkspace();
        const { default: WorkspaceWindow } = await import("@/sub/WorkspaceWindow");
        WorkspaceWindow.toggle();
      }}
    >
      <FolderTree />
      <span className={ribbon ? "text-xs" : "hidden sm:inline"}>{t("title")}</span>
    </Button>
  );
}
