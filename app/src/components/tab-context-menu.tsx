import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Project } from "@/core/Project";
import { onNewWindow } from "@/core/service/GlobalMenu";
import { Tab } from "@/core/Tab";
import { TabWorkspace } from "@/core/TabWorkspace";
import { isTauri } from "@tauri-apps/api/core";
import {
  AppWindow,
  AppWindowMac,
  Columns2,
  Dock,
  PanelLeftClose,
  PanelRightClose,
  Pin,
  PinOff,
  Rows2,
  X,
} from "lucide-react";
import React from "react";
import { useTranslation } from "react-i18next";

const bulkCloseActions = [
  { direction: "left", label: "closeLeft", Icon: PanelLeftClose },
  { direction: "others", label: "closeOthers", Icon: X },
  { direction: "right", label: "closeRight", Icon: PanelRightClose },
] as const;

export default function TabContextMenu({
  tab,
  children,
  onClose,
  onCloseMany,
}: {
  tab: Tab;
  children: React.ReactElement;
  onClose?: (tab: Tab) => void | boolean | Promise<void | boolean>;
  onCloseMany?: (tabs: Tab[]) => void | Promise<void>;
}) {
  const { t } = useTranslation("tabMenu");
  const close = (target: Tab) => (onClose ? onClose(target) : TabWorkspace.close(target.id));
  const closeTabs = async (direction: (typeof bulkCloseActions)[number]["direction"]) => {
    const targets = TabWorkspace.getTabsToClose(tab.id, direction).filter((target) =>
      TabWorkspace.canCloseInBulk(target),
    );
    if (targets.length === 0) return;
    if (onCloseMany) {
      await onCloseMany(targets);
      return;
    }
    if (onClose) {
      await Promise.all(targets.map((target) => onClose(target)));
      return;
    }
    await TabWorkspace.closeMany(
      targets.map((target) => target.id),
      { animate: false },
    );
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        {tab.layout === "docked" ? (
          <>
            <ContextMenuItem onSelect={() => TabWorkspace.togglePinned(tab.id)}>
              {tab.pinned ? <PinOff /> : <Pin />}
              {t(tab.pinned ? "unpin" : "pin")}
            </ContextMenuItem>
            <div className="grid grid-cols-3" role="group" aria-label={t("bulkClose")}>
              {bulkCloseActions.map(({ direction, label, Icon }) => (
                <Tooltip key={direction}>
                  <TooltipTrigger>
                    <ContextMenuItem
                      className="justify-center"
                      aria-label={t(label)}
                      onSelect={() => void closeTabs(direction)}
                    >
                      <Icon />
                    </ContextMenuItem>
                  </TooltipTrigger>
                  <TooltipContent>{t(label)}</TooltipContent>
                </Tooltip>
              ))}
            </div>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => TabWorkspace.split(tab.id, "right")}>
              <Columns2 />
              向右拆分
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => TabWorkspace.split(tab.id, "bottom")}>
              <Rows2 />
              向下拆分
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={() => TabWorkspace.float(tab.id)}>
              <AppWindowMac />
              浮动
            </ContextMenuItem>
            {isTauri() && tab instanceof Project && tab.uri.scheme === "file" && (
              <ContextMenuItem onSelect={() => void onNewWindow({ filePath: tab.uri.fsPath })}>
                <AppWindow />
                {t("openInNewWindow")}
              </ContextMenuItem>
            )}
          </>
        ) : (
          <ContextMenuItem disabled={!tab.canDock} onSelect={() => TabWorkspace.dock(tab.id)}>
            <Dock />
            停靠
          </ContextMenuItem>
        )}
        {tab.closable && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" disabled={tab.closing} onSelect={() => void close(tab)}>
              <X />
              关闭
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}
