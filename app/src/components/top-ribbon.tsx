import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GlobalMenu } from "@/core/service/GlobalMenu";
import { PathString } from "@/utils/pathString";
import { openRibbonKeybindDialog } from "@/components/ribbon-keybind-dialog";
import { useKeyBind } from "@/core/service/controlService/shortcutKeysEngine/useKeyBind";
import {
  applyRibbonTextStyle,
  canConvertRibbonNodes,
  canEditRibbonLink,
  convertRibbonNodes,
  getActiveRibbonBackgroundMode,
  getRibbonTextSelectionState,
  getSelectedEditableRibbonNodes,
  getSelectedEditableTextNodes,
  getSelectedMarkableRibbonNodes,
  insertRibbonDashboardNode,
  insertRibbonHeaderTable,
  openRibbonLinkEditor,
  RIBBON_OPEN_MENU_EVENT,
  setRibbonBackgroundMode,
  setRibbonNodeBorderStyle,
  toggleRibbonInkShape,
  toggleRibbonMarker,
  toggleRibbonTextStyle,
  type RibbonMenuId,
  type RibbonNodeBorderStyle,
  type RibbonNodeKind,
  type RibbonTextEmphasisKey,
} from "@/core/service/controlService/shortcutKeysEngine/ribbonShortcuts";
import { chooseWorkspace, menuAction, WorkspaceToggleButton } from "./global-menu-content";
import { Project } from "@/core/Project";
import { Settings, settingsSchema } from "@/core/service/Settings";
import type { ShapeName } from "@/core/service/controlService/controller/InkTransform";
import { HeaderTableNode } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { openWebLink } from "@/components/link-editor";
import { watchSelection } from "@/core/stage/stageObject/entity/TextFormatting";
import { activeDockedTabAtom, activeResourceTabAtom } from "@/state";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { cn } from "@/utils/cn";
import { useAtomValue } from "jotai";
import {
  ArrowRight,
  Archive,
  FileInput,
  FileOutput,
  FolderOpen,
  Group,
  Merge,
  Save,
  SaveAll,
  Settings2,
  Split,
  SquareDashed,
  Ban,
  WrapText,
  Bot,
  WandSparkles,
  Network,
  ScanText,
  Bold,
  ChevronDown,
  ChevronUp,
  Circle,
  Crosshair,
  Diamond,
  ExternalLink,
  Eye,
  Italic,
  Keyboard,
  LayoutDashboard,
  Link2,
  Rows4,
  Columns4,
  Grip,
  Axis3d,
  Square,
  Check,
  ListTree,
  MapPin,
  Minus,
  MousePointer2,
  Plus,
  RectangleHorizontal,
  Repeat,
  RotateCcw,
  Strikethrough,
  Table2,
  Triangle,
  Type,
  Underline,
  View,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type MouseEventHandler, type ReactNode, type WheelEvent } from "react";
import { useTranslation } from "react-i18next";

export const RIBBON_SECTIONS = ["file", "view", "node", "text", "insert", "drawing", "ai", "legacy"] as const;
export type RibbonSectionId = (typeof RIBBON_SECTIONS)[number];

const shapeIcons = {
  rectangle: RectangleHorizontal,
  circle: Circle,
  triangle: Triangle,
  diamond: Diamond,
  line: Minus,
  arrow: ArrowRight,
};

const nodeBorderKeybindIds: Record<RibbonNodeBorderStyle, string> = {
  solid: "ribbonNodeBorderSolid",
  dashed: "ribbonNodeBorderDashed",
  none: "ribbonNodeBorderNone",
};

const nodeKindKeybindIds: Record<RibbonNodeKind, string> = {
  normalNode: "ribbonConvertToTextNode",
  sectionNode: "ribbonConvertToSection",
  headerGrid: "ribbonConvertToHeaderTable",
};

const textEmphasisKeybindIds: Record<RibbonTextEmphasisKey, string> = {
  bold: "ribbonToggleBold",
  italic: "ribbonToggleItalic",
  underline: "ribbonToggleUnderline",
  strikethrough: "ribbonToggleStrikethrough",
};

const shapeKeybindIds: Record<ShapeName, string> = {
  rectangle: "ribbonDrawRectangle",
  circle: "ribbonDrawCircle",
  triangle: "ribbonDrawTriangle",
  diamond: "ribbonDrawDiamond",
  line: "ribbonDrawLine",
  arrow: "ribbonDrawArrow",
};

function RibbonShortcutControl({
  keybindId,
  label,
  description,
  className,
  children,
}: {
  keybindId: string;
  label: string;
  description?: string;
  className?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation("ribbon");
  const { t: tKeyBinds } = useTranslation("keyBinds");
  const shortcut = useKeyBind(keybindId);
  const detail = description ?? tKeyBinds(`${keybindId}.description`, { defaultValue: "" });

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <span className={cn("inline-flex", className)} data-ribbon-keybind-id={keybindId}>
          <Tooltip>
            <TooltipTrigger asChild>
              <span className={cn("inline-flex", className)}>{children}</span>
            </TooltipTrigger>
            <TooltipContent className="max-w-72 space-y-1 text-left">
              <div className="font-medium">{label}</div>
              {detail && detail !== label && <div className="opacity-90">{detail}</div>}
              <div data-ribbon-shortcut-line className="border-primary-foreground/20 border-t pt-1 opacity-85">
                {t("shortcutPrefix")}
                {shortcut}
              </div>
            </TooltipContent>
          </Tooltip>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent data-ribbon-menu="" className="min-w-40">
        <ContextMenuItem
          onSelect={() => {
            openRibbonKeybindDialog({ keybindId, label, description: detail || label });
          }}
        >
          <Keyboard className="size-4" />
          {t("setShortcut")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function RibbonCommand({
  keybindId,
  label,
  description,
  icon: Icon,
  onClick,
  active,
  disabled,
}: {
  keybindId: string;
  label: string;
  description?: string;
  icon: LucideIcon;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <RibbonShortcutControl keybindId={keybindId} label={label} description={description}>
      <Button
        variant={active ? "secondary" : "ghost"}
        size="sm"
        className="h-13 min-w-14 flex-col gap-1"
        onClick={onClick}
        aria-pressed={active}
        disabled={disabled}
      >
        <Icon data-icon="inline-start" />
        <span className="text-xs">{label}</span>
      </Button>
    </RibbonShortcutControl>
  );
}

function RibbonDivider() {
  return <Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-9" />;
}

function FileTools({
  project,
  openMenu,
  onOpenMenuChange,
}: {
  project?: Project;
  openMenu: RibbonMenuId | null;
  onOpenMenuChange: (menu: RibbonMenuId | null) => void;
}) {
  const { t } = useTranslation("ribbon");
  const { t: tWorkspace } = useTranslation("workspace");
  const { t: command } = useTranslation("keyBinds");
  const [config] = Settings.use("globalMenuConfig");
  const [viewer] = Settings.use("viewerMode");
  const [workspaceRoot] = Settings.use("activeWorkspaceRoot");
  type Item = (typeof config)[number];
  const leaves = (items: Item[]): Item[] =>
    items.flatMap((item) =>
      item.visible === false ? [] : item.type === "item" ? [item] : leaves(item.children ?? []),
    );
  const fileMenu = (id: RibbonMenuId, Icon: LucideIcon) => {
    const group = (menus: Item[]) =>
      menus.find((item) => item.id === "file")?.children?.find((item: Item) => item.id === id);
    const items = leaves(
      (group(config) ?? group(settingsSchema.shape.globalMenuConfig.parse(undefined)))?.children ?? [],
    );
    const label = command(`${id}.title`);
    return (
      <DropdownMenu open={openMenu === id} onOpenChange={(open) => onOpenMenuChange(open ? id : null)}>
        <RibbonShortcutControl keybindId={id} label={label}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-13 min-w-14 flex-col gap-1"
              disabled={!project || (viewer && id === "importSub") || !items.length}
            >
              <Icon />
              <span className="flex items-center gap-0.5 text-xs">
                {label} <ChevronDown className="size-3" />
              </span>
            </Button>
          </DropdownMenuTrigger>
        </RibbonShortcutControl>
        <DropdownMenuContent data-ribbon-menu="" align="start">
          {items.map((item) => {
            const { disabled, onClick, shortcut } = menuAction(item.id, project);
            return (
              <DropdownMenuItem key={item.id} disabled={disabled} onSelect={onClick}>
                {command(`${item.id}.title`, item.label ?? item.id)}
                {shortcut && <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut>}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  return (
    <>
      <RibbonShortcutControl
        keybindId="toggleWorkspacePanel"
        label={tWorkspace("title")}
        description={workspaceRoot || tWorkspace("openFolder")}
      >
        <WorkspaceToggleButton ribbon />
      </RibbonShortcutControl>
      <RibbonCommand keybindId="openWorkspace" icon={FolderOpen} label={t("openSpace")} onClick={chooseWorkspace} />
      <RibbonDivider />
      <RibbonCommand
        keybindId="clickAppMenuSettingsButton"
        icon={Settings2}
        label={t("settings")}
        {...menuAction("clickAppMenuSettingsButton", project)}
      />
      <RibbonDivider />
      <RibbonCommand
        keybindId="saveFile"
        icon={Save}
        label={command("saveFile.title")}
        {...menuAction("saveFile", project)}
      />
      <RibbonCommand
        keybindId="saveAs"
        icon={SaveAll}
        label={command("saveAs.title")}
        {...menuAction("saveAs", project)}
      />
      <RibbonDivider />
      <RibbonCommand
        keybindId="manualBackup"
        icon={Archive}
        label={command("manualBackup.title")}
        {...menuAction("manualBackup", project)}
      />
      <div className="flex shrink-0 flex-col items-stretch">
        {["openCustomBackupFolder", "openDefaultBackupFolder"].map((id) => {
          const { disabled, onClick } = menuAction(id, project);
          const label = command(`${id}.title`);
          return (
            <RibbonShortcutControl key={id} keybindId={id} label={label} className="flex w-full">
              <Button
                size="sm"
                variant="ghost"
                className="h-6 w-full justify-start px-2 text-xs"
                disabled={disabled}
                onClick={onClick}
              >
                {label}
              </Button>
            </RibbonShortcutControl>
          );
        })}
      </div>
      <RibbonDivider />
      {fileMenu("importSub", FileInput)}
      {fileMenu("exportSub", FileOutput)}
    </>
  );
}

function NodeTools({ project, nodes }: { project?: Project; nodes: (TextNode | Section | HeaderTableNode)[] }) {
  const { t } = useTranslation("ribbon");
  const textCount = nodes.filter((node) => node instanceof TextNode).length;
  const disabled = !nodes.length || !project;
  const operation = (id: string) => {
    const action = menuAction(id, project);
    return {
      onClick: action.onClick,
      disabled: disabled || textCount < (id === "mergeTextNodes" ? 2 : 1) || action.disabled,
    };
  };
  return (
    <>
      {(
        [
          ["normalNode", Type, TextNode],
          ["sectionNode", Group, Section],
          ["headerGrid", Table2, HeaderTableNode],
        ] as const
      ).map(([kind, icon, ctor]) => (
        <RibbonCommand
          key={kind}
          keybindId={nodeKindKeybindIds[kind]}
          icon={icon}
          label={t(kind)}
          active={!disabled && nodes.every((node) => node instanceof ctor)}
          disabled={!canConvertRibbonNodes(project, kind)}
          onClick={() => convertRibbonNodes(project, kind, t(kind), nodes)}
        />
      ))}
      <RibbonDivider />
      {(
        [
          ["solid", Square],
          ["dashed", SquareDashed],
          ["none", Ban],
        ] as const
      ).map(([style, icon]) => (
        <RibbonCommand
          key={style}
          keybindId={nodeBorderKeybindIds[style]}
          icon={icon}
          label={t(`border.${style}`)}
          active={!disabled && nodes.every((node) => node.borderStyle === style)}
          disabled={disabled}
          onClick={() => setRibbonNodeBorderStyle(project, style, t(`border.${style}`), nodes)}
        />
      ))}
      <RibbonDivider />
      <RibbonCommand
        keybindId="toggleTextNodeSizeMode"
        icon={WrapText}
        label={t("wrap")}
        {...operation("toggleTextNodeSizeMode")}
      />
      <RibbonCommand keybindId="mergeTextNodes" icon={Merge} label={t("mergeNodes")} {...operation("mergeTextNodes")} />
      <RibbonCommand keybindId="splitTextNodes" icon={Split} label={t("splitNodes")} {...operation("splitTextNodes")} />
    </>
  );
}

function NumberField({
  label,
  value,
  suffix = "",
  onCommit,
}: {
  label: string;
  value?: number;
  suffix?: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const formatted = value === undefined ? "" : String(Number(value.toFixed(2)));
  return (
    <Input
      aria-label={label}
      title={label}
      disabled={value === undefined}
      inputMode="decimal"
      className={cn("h-8 px-1 text-center tabular-nums", suffix ? "w-20" : "w-14")}
      value={draft ?? (formatted && formatted + suffix)}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") setDraft(undefined);
      }}
      onBlur={() => {
        if (draft === undefined) return;
        setDraft(undefined);
        const next = Number(draft.trim().replace(/%$/, ""));
        if (Number.isFinite(next) && next > 0 && next !== value) onCommit(next);
      }}
    />
  );
}

const gridOptions = [
  ["horizontal", Rows4],
  ["vertical", Columns4],
  ["dots", Grip],
  ["cartesian", Axis3d],
  ["none", Square],
] as const;

function GridMenu() {
  const { t } = useTranslation("ribbon");
  Settings.use("showBackgroundDots");
  Settings.use("showBackgroundHorizontalLines");
  Settings.use("showBackgroundVerticalLines");
  Settings.use("showBackgroundCartesian");
  const active = getActiveRibbonBackgroundMode();
  const Icon = gridOptions.find(([id]) => id === active)![1];
  return (
    <DropdownMenu>
      <RibbonShortcutControl
        keybindId="ribbonCycleBackgroundGrid"
        label={t("grid")}
        description={t(`background.${active}`)}
      >
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="h-13 min-w-14 flex-col gap-1">
            <Icon />
            <span className="flex items-center gap-0.5 text-xs">
              {t("grid")}
              <ChevronDown className="size-3!" />
            </span>
          </Button>
        </DropdownMenuTrigger>
      </RibbonShortcutControl>
      <DropdownMenuContent data-ribbon-menu="" align="start" className="min-w-32">
        {gridOptions.map(([id, GridIcon]) => (
          <DropdownMenuItem key={id} onSelect={() => setRibbonBackgroundMode(id)}>
            <GridIcon />
            {t(`background.${id}`)}
            {id === active && <Check className="ml-auto" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ViewTools({ project }: { project?: Project }) {
  const { t } = useTranslation("ribbon");
  const [stealthMode] = Settings.use("isStealthModeEnabled");
  const [windowAlpha] = Settings.use("windowBackgroundAlpha");
  const camera = project?.camera;
  const [scale, setScale] = useState(camera?.targetScale);

  useEffect(() => {
    setScale(camera?.targetScale);
    if (!camera) return;
    const interval = window.setInterval(() => setScale(camera.targetScale), 200);
    return () => window.clearInterval(interval);
  }, [camera]);

  const zoom = (next: number) => {
    if (!camera) return;
    camera.addScaleFollowMouseLocationTime(2);
    camera.targetScale = Math.min(100, Math.max(0.001, next));
    setScale(camera.targetScale);
  };

  return (
    <>
      <RibbonCommand
        keybindId="resetViewAll"
        label={t("fitView")}
        icon={View}
        disabled={!camera}
        onClick={() => camera?.reset()}
      />
      <RibbonCommand
        keybindId="moveViewToOrigin"
        label={t("origin")}
        icon={MapPin}
        disabled={!camera}
        onClick={() => camera?.resetLocationToZero()}
      />
      <RibbonDivider />
      <RibbonShortcutControl keybindId="CameraScaleZoomOut" label={t("zoomOut")}>
        <Button
          size="icon"
          variant="ghost"
          disabled={!camera}
          aria-label={t("zoomOut")}
          onClick={() => camera && zoom(camera.targetScale / 1.2)}
        >
          <Minus />
        </Button>
      </RibbonShortcutControl>
      <NumberField
        label={t("zoom")}
        value={scale === undefined ? undefined : scale * 100}
        suffix="%"
        onCommit={(v) => zoom(v / 100)}
      />
      <RibbonShortcutControl keybindId="CameraScaleZoomIn" label={t("zoomIn")}>
        <Button
          size="icon"
          variant="ghost"
          disabled={!camera}
          aria-label={t("zoomIn")}
          onClick={() => camera && zoom(camera.targetScale * 1.2)}
        >
          <Plus />
        </Button>
      </RibbonShortcutControl>
      <RibbonShortcutControl keybindId="resetCameraScale" label={t("resetZoom")}>
        <Button
          size="icon"
          variant="ghost"
          disabled={!camera}
          aria-label={t("resetZoom")}
          onClick={() => {
            camera?.resetScale();
            setScale(camera?.targetScale);
          }}
        >
          <RotateCcw />
        </Button>
      </RibbonShortcutControl>
      <RibbonDivider />
      <GridMenu />
      <RibbonCommand
        keybindId="switchStealthMode"
        label={t("sniper")}
        icon={Crosshair}
        active={stealthMode}
        onClick={() => {
          Settings.isStealthModeEnabled = !stealthMode;
        }}
      />
      <RibbonDivider />
      <label className="flex min-w-36 flex-col gap-1.5 px-2 text-xs">
        <span className="flex items-center gap-2">
          <Eye className="size-3.5" />
          {t("opacity")}
          <span className="text-muted-foreground ml-auto tabular-nums">{Math.round(windowAlpha * 100)}%</span>
        </span>
        <input
          aria-label={t("opacity")}
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={windowAlpha}
          onChange={(event) => {
            Settings.windowBackgroundAlpha = Number(event.target.value);
          }}
          className="accent-primary h-3"
        />
      </label>
    </>
  );
}

const fontNames = ["Microsoft YaHei UI", "SimSun", "KaiTi", "SimHei", "Arial", "Georgia", "Consolas"];

function TextTools({ project, nodes }: { project?: Project; nodes: TextNode[] }) {
  const { t } = useTranslation("ribbon");
  const { first, range, canFormat, styles, style } = getRibbonTextSelectionState(project, nodes);

  const setFont = async (name: string) => {
    const family =
      name === "custom"
        ? await Dialog.input(t("font"), t("fontHint"), { defaultValue: style?.fontFamily })
        : name === "default"
          ? ""
          : name;
    if (family !== undefined) applyRibbonTextStyle(project, t("font"), { fontFamily: family.trim() }, nodes);
  };

  const fonts =
    style?.fontFamily && !fontNames.includes(style.fontFamily) ? [style.fontFamily, ...fontNames] : fontNames;
  const resize = (factor: number) =>
    applyRibbonTextStyle(
      project,
      t("textSize"),
      (node) => ({
        size: Math.max(1, Math.min(4096, Math.round((range ? style.size : node.getFontSize()) * factor))),
      }),
      nodes,
    );
  return (
    <>
      <RibbonCommand
        keybindId="renameNode"
        label={t("editText")}
        icon={Type}
        disabled={!first}
        onClick={() => project?.controllerUtils.editTextNode(first)}
      />
      <RibbonDivider />
      <Select value={style?.fontFamily || "default"} onValueChange={setFont} disabled={!canFormat}>
        <RibbonShortcutControl keybindId="setFontFamily" label={t("font")}>
          <SelectTrigger aria-label={t("font")} size="sm" className="w-44">
            <SelectValue />
          </SelectTrigger>
        </RibbonShortcutControl>
        <SelectContent>
          <SelectGroup>
            <SelectItem value="default">{t("defaultFont")}</SelectItem>
            {fonts.map((name) => (
              <SelectItem value={name} key={name}>
                <span style={{ fontFamily: name }}>{name}</span>
              </SelectItem>
            ))}
            <SelectItem value="custom">{t("customFont")}</SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
      <RibbonShortcutControl keybindId="decreaseFontSize" label={t("smallerText")}>
        <Button
          size="icon"
          variant="ghost"
          disabled={!canFormat}
          aria-label={t("smallerText")}
          onClick={() => resize(1 / Math.SQRT2)}
        >
          <Minus />
        </Button>
      </RibbonShortcutControl>
      <NumberField
        key={first?.uuid}
        label={t("textSize")}
        value={canFormat ? style?.size : undefined}
        onCommit={(size) =>
          applyRibbonTextStyle(project, t("textSize"), { size: Math.min(4096, Math.max(1, Math.round(size))) }, nodes)
        }
      />
      <RibbonShortcutControl keybindId="increaseFontSize" label={t("largerText")}>
        <Button
          size="icon"
          variant="ghost"
          disabled={!canFormat}
          aria-label={t("largerText")}
          onClick={() => resize(Math.SQRT2)}
        >
          <Plus />
        </Button>
      </RibbonShortcutControl>
      <RibbonDivider />
      {(
        [
          ["bold", Bold],
          ["italic", Italic],
          ["underline", Underline],
          ["strikethrough", Strikethrough],
        ] as const
      ).map(([key, Icon]) => {
        const active = canFormat && styles.every((s) => (key === "bold" ? s.fontWeight === "bold" : s[key]));
        return (
          <RibbonShortcutControl key={key} keybindId={textEmphasisKeybindIds[key]} label={t(key)}>
            <Button
              size="icon"
              variant={active ? "secondary" : "ghost"}
              aria-label={t(key)}
              aria-pressed={active}
              disabled={!canFormat}
              onClick={() => toggleRibbonTextStyle(project, key, t(key), nodes)}
            >
              <Icon />
            </Button>
          </RibbonShortcutControl>
        );
      })}
      <RibbonDivider />
      <RibbonCommand
        keybindId="ribbonEditLink"
        label={t("link")}
        icon={Link2}
        active={!!style?.hyperlink}
        disabled={!canEditRibbonLink(project, nodes)}
        onClick={() => openRibbonLinkEditor(project, nodes)}
      />
      {style?.hyperlink && PathString.isNodeLink(style.hyperlink) && (
        <RibbonCommand
          keybindId="ribbonOpenLink"
          label={t("openLink")}
          description={style.hyperlink}
          icon={ExternalLink}
          onClick={() => openWebLink(style.hyperlink)}
        />
      )}
      <span className="text-muted-foreground px-3 text-xs">{t("selectedCount", { count: nodes.length })}</span>
    </>
  );
}

function scrollRibbon(event: WheelEvent<HTMLDivElement>) {
  const strip = event.currentTarget;
  if (!event.deltaX && strip.scrollWidth > strip.clientWidth) strip.scrollLeft += event.deltaY;
}

export default function TopRibbon({
  section,
  onSectionChange,
  rightActions,
  onDragWindow,
}: {
  section: RibbonSectionId | null;
  onSectionChange: (section: RibbonSectionId | null) => void;
  rightActions?: ReactNode;
  onDragWindow?: MouseEventHandler<HTMLDivElement>;
}) {
  const { t } = useTranslation("ribbon");
  const tab = useAtomValue(activeResourceTabAtom);
  const docked = useAtomValue(activeDockedTabAtom);
  const workspaceTable = Boolean(docked && "isWorkspaceTableTab" in docked);
  const project = tab instanceof Project && !tab.closing ? tab : undefined;
  const [viewerMode] = Settings.use("viewerMode");
  const [, setSelectionRevision] = useState(0);
  const [openFileMenu, setOpenFileMenu] = useState<RibbonMenuId | null>(null);
  const lastSection = useRef<RibbonSectionId>("view");
  useEffect(() => project?.controller.ink?.subscribe(() => setSelectionRevision((v) => v + 1)), [project]);
  useEffect(() => {
    const handleOpenMenu = (event: Event) => {
      const menuId = (event as CustomEvent<RibbonMenuId>).detail;
      if (menuId !== "importSub" && menuId !== "exportSub") return;
      onSectionChange("file");
      setOpenFileMenu(menuId);
    };
    window.addEventListener(RIBBON_OPEN_MENU_EVENT, handleOpenMenu);
    return () => window.removeEventListener(RIBBON_OPEN_MENU_EVENT, handleOpenMenu);
  }, [onSectionChange]);
  useEffect(() => {
    if (section !== "file") setOpenFileMenu(null);
  }, [section]);
  const needsSelection = section === "text" || section === "insert" || section === "node" || section === "file";
  const selected = needsSelection && !viewerMode ? getSelectedEditableRibbonNodes(project) : [];
  const nodes = needsSelection && !viewerMode ? getSelectedMarkableRibbonNodes(project) : [];
  const textNodes = needsSelection && !viewerMode ? getSelectedEditableTextNodes(project) : [];

  useEffect(() => {
    if (section) lastSection.current = section;
  }, [section]);

  useEffect(() => {
    if (!project || !needsSelection) return;
    const refresh = () => setSelectionRevision((v) => v + 1);
    const unsubscribeSelection = project.stageTable.subscribeSelection(refresh);
    const unsubscribeChanges = project.stageTable.subscribe(refresh);
    const unsubscribeText = watchSelection(project, refresh);
    return () => {
      unsubscribeText();
      unsubscribeSelection();
      unsubscribeChanges();
    };
  }, [project, needsSelection]);

  const panel = () => {
    switch (section) {
      case "file":
        return <FileTools project={project} openMenu={openFileMenu} onOpenMenuChange={setOpenFileMenu} />;
      case "node":
        return <NodeTools project={viewerMode ? undefined : project} nodes={selected} />;
      case "view":
        return <ViewTools key={project?.id} project={project} />;
      case "text":
        return <TextTools project={viewerMode ? undefined : project} nodes={textNodes} />;
      case "insert":
        return (
          <>
            <RibbonCommand
              keybindId="ribbonToggleOutlineMark"
              label={t("outlineMark")}
              icon={ListTree}
              active={!!nodes.length && nodes.every((n) => n.outlineMarked)}
              disabled={!nodes.length}
              onClick={() => toggleRibbonMarker(project, "outlineMarked", t("outlineMark"), nodes)}
            />
            <RibbonCommand
              keybindId="ribbonToggleRepeatMark"
              label={t("repeatMark")}
              icon={Repeat}
              active={!!nodes.length && nodes.every((n) => n.spacedRepetitionMarked)}
              disabled={!nodes.length}
              onClick={() => toggleRibbonMarker(project, "spacedRepetitionMarked", t("repeatMark"), nodes)}
            />
            <RibbonDivider />
            <RibbonCommand
              keybindId="ribbonInsertHeaderTable"
              label={t("headerGrid")}
              description={t("gridHint")}
              icon={Table2}
              disabled={!project || viewerMode}
              onClick={() => insertRibbonHeaderTable(project)}
            />
            <RibbonCommand
              keybindId="ribbonInsertDashboardNode"
              label={t("dashboardNode")}
              description={t("dashboardNodeHint")}
              icon={LayoutDashboard}
              disabled={!project || viewerMode}
              onClick={() => insertRibbonDashboardNode(project)}
            />
            <span className="text-muted-foreground px-3 text-xs">
              {nodes.length ? t("selectedCount", { count: nodes.length }) : t("selectNode")}
            </span>
          </>
        );
      case "drawing":
        return (
          <>
            <RibbonCommand
              keybindId="checkoutLeftMouseToSelectAndMove"
              label={t("select")}
              icon={MousePointer2}
              disabled={!project}
              onClick={() => project?.controller.setHandwritingMode(false)}
            />
            <RibbonDivider />
            {(Object.keys(shapeIcons) as ShapeName[]).map((name) => (
              <RibbonCommand
                key={name}
                keybindId={shapeKeybindIds[name]}
                label={t(name)}
                icon={shapeIcons[name]}
                disabled={!project || viewerMode}
                active={project?.controller.ink?.shape === name}
                onClick={() => toggleRibbonInkShape(project, name)}
              />
            ))}
          </>
        );
      case "ai":
        return (
          <>
            {(
              [
                ["harness", Bot, false],
                ["summarize", ScanText, !project || workspaceTable],
                ["rewrite", WandSparkles, !project || workspaceTable || viewerMode],
                ["expandTree", Network, !project || workspaceTable || viewerMode],
                ["layout", Group, !project || workspaceTable || viewerMode],
                ["cells", Table2, (!project && !workspaceTable) || viewerMode],
                ["organize", FolderOpen, viewerMode],
              ] as const
            ).map(([id, Icon, disabled]) => (
              <Button
                key={id}
                variant="ghost"
                size="sm"
                className="h-13 min-w-14 flex-col gap-1"
                disabled={disabled}
                title={id === "harness" ? "DeepSeek Harness" : t(`aiTools.prompts.${id}`)}
                onClick={() =>
                  window.dispatchEvent(
                    new CustomEvent("flux-open-harness", {
                      detail: id === "harness" ? "" : t(`aiTools.prompts.${id}`),
                    }),
                  )
                }
              >
                <Icon data-icon="inline-start" />
                <span className="text-xs">{t(`aiTools.${id}`)}</span>
              </Button>
            ))}
          </>
        );
      case "legacy":
        return (
          <div data-pg-legacy-ribbon data-pg-titlebar-menu className="flex items-center gap-2">
            <GlobalMenu />
          </div>
        );
    }
  };

  return (
    <div
      data-text-ribbon
      className="pointer-events-auto min-w-0 shrink-0"
      onClickCapture={() => project?.controller.resetCountdownTimer()}
      onInputCapture={() => project?.controller.resetCountdownTimer()}
    >
      <div className="bg-background/95 border-border/70 flex h-[var(--pg-titlebar-row-h)] min-w-0 items-center gap-1 border-b px-1 sm:px-3">
        <div
          role="tablist"
          aria-label={t("title")}
          onWheel={scrollRibbon}
          className="scrollbar-hide flex h-full min-w-0 items-center gap-1 overflow-x-auto"
        >
          {RIBBON_SECTIONS.map((id, index) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`ribbon-${id}`}
              aria-selected={section === id}
              aria-controls={section === id ? "ribbon-panel" : undefined}
              tabIndex={(section ?? lastSection.current) === id ? 0 : -1}
              title={t("doubleClickToCollapse")}
              onClick={() => onSectionChange(id)}
              onDoubleClick={() => onSectionChange(null)}
              onKeyDown={(event) => {
                const count = RIBBON_SECTIONS.length;
                const target = {
                  ArrowLeft: (index + count - 1) % count,
                  ArrowRight: (index + 1) % count,
                  Home: 0,
                  End: count - 1,
                }[event.key];
                if (target === undefined) return;
                event.preventDefault();
                event.stopPropagation();
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]?.focus();
                onSectionChange(RIBBON_SECTIONS[target]);
              }}
              className={cn(
                "text-muted-foreground hover:text-foreground hover:bg-accent/60 relative h-full shrink-0 rounded-t px-3 text-sm font-medium transition-colors focus-visible:outline-offset-[-2px]",
                section === id &&
                  "text-foreground after:bg-primary bg-accent/40 after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full",
                id === "legacy" && "ml-1 border-l",
              )}
            >
              {t(`sections.${id}`)}
            </button>
          ))}
        </div>
        <div className="h-full flex-1 cursor-grab active:cursor-grabbing" onMouseDown={onDragWindow} />
        <div className="flex h-full min-w-0 shrink-0 items-center gap-1">{rightActions}</div>
        <Button
          size="icon"
          variant="ghost"
          className="size-7"
          aria-expanded={!!section}
          aria-label={t(section ? "collapse" : "expand")}
          title={t(section ? "collapse" : "expand")}
          onClick={() => onSectionChange(section ? null : lastSection.current)}
        >
          {section ? <ChevronUp /> : <ChevronDown />}
        </Button>
      </div>
      {section && (
        <div
          key={section}
          role="tabpanel"
          id="ribbon-panel"
          aria-labelledby={`ribbon-${section}`}
          onWheel={scrollRibbon}
          className="bg-background border-border/70 flex h-[var(--pg-ribbon-height)] min-w-0 items-center overflow-x-auto border-b shadow-xs"
        >
          <div className="flex min-w-max items-center gap-1 px-2 sm:px-3">{panel()}</div>
        </div>
      )}
    </div>
  );
}
