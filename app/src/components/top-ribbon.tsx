import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { GlobalMenu } from "@/core/service/GlobalMenu";
import { chooseWorkspace, menuAction, WorkspaceToggleButton } from "./global-menu-content";
import { Project } from "@/core/Project";
import { Settings, settingsSchema } from "@/core/service/Settings";
import type { ShapeName } from "@/core/service/controlService/controller/InkTransform";
import { HeaderTableNode, insertHeaderTable } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { openLinkEditor, openWebLink } from "@/components/link-editor";
import {
  baseStyle,
  formatText,
  selectedText,
  styledRanges,
  watchSelection,
  type TextStyle,
} from "@/core/stage/stageObject/entity/TextFormatting";
import { activeResourceTabAtom } from "@/state";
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
  Bold,
  ChevronDown,
  ChevronUp,
  Circle,
  Crosshair,
  Diamond,
  ExternalLink,
  Eye,
  Italic,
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

type RibbonMarker = "outlineMarked" | "spacedRepetitionMarked";

const shapeIcons = {
  rectangle: RectangleHorizontal,
  circle: Circle,
  triangle: Triangle,
  diamond: Diamond,
  line: Minus,
  arrow: ArrowRight,
};
function isMarkableNode(entity: unknown): entity is TextNode | Section {
  return entity instanceof TextNode || (entity instanceof Section && !entity.gridCell);
}

function RibbonCommand({
  label,
  icon: Icon,
  onClick,
  active,
  disabled,
  title,
}: {
  label: string;
  icon: LucideIcon;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <Button
      variant={active ? "secondary" : "ghost"}
      size="sm"
      className="h-13 min-w-14 flex-col gap-1"
      onClick={onClick}
      aria-pressed={active}
      disabled={disabled}
      title={title}
    >
      <Icon data-icon="inline-start" />
      <span className="text-xs">{label}</span>
    </Button>
  );
}

function RibbonDivider() {
  return <Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-9" />;
}

function FileTools({ project }: { project?: Project }) {
  const { t } = useTranslation("ribbon");
  const { t: command } = useTranslation("keyBinds");
  const [config] = Settings.use("globalMenuConfig");
  const [viewer] = Settings.use("viewerMode");
  type Item = (typeof config)[number];
  const leaves = (items: Item[]): Item[] =>
    items.flatMap((item) =>
      item.visible === false ? [] : item.type === "item" ? [item] : leaves(item.children ?? []),
    );
  const fileMenu = (id: string, Icon: LucideIcon) => {
    const group = (menus: Item[]) =>
      menus.find((item) => item.id === "file")?.children?.find((item: Item) => item.id === id);
    const items = leaves(
      (group(config) ?? group(settingsSchema.shape.globalMenuConfig.parse(undefined)))?.children ?? [],
    );
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-13 min-w-14 flex-col gap-1"
            disabled={!project || (viewer && id === "importSub") || !items.length}
          >
            <Icon />
            <span className="flex items-center gap-0.5 text-xs">
              {command(`${id}.title`)} <ChevronDown className="size-3" />
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {items.map((item) => {
            const { disabled, onClick } = menuAction(item.id, project);
            return (
              <DropdownMenuItem key={item.id} disabled={disabled} onSelect={onClick}>
                {command(`${item.id}.title`, item.label ?? item.id)}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  return (
    <>
      <WorkspaceToggleButton ribbon />
      <RibbonCommand icon={FolderOpen} label={t("openSpace")} onClick={chooseWorkspace} />
      <RibbonDivider />
      <RibbonCommand icon={Settings2} label={t("settings")} {...menuAction("clickAppMenuSettingsButton", project)} />
      <RibbonDivider />
      <RibbonCommand icon={Save} label={command("saveFile.title")} {...menuAction("saveFile", project)} />
      <RibbonCommand icon={SaveAll} label={command("saveAs.title")} {...menuAction("saveAs", project)} />
      <RibbonDivider />
      <RibbonCommand icon={Archive} label={command("manualBackup.title")} {...menuAction("manualBackup", project)} />
      <div className="flex shrink-0 flex-col items-stretch">
        {["openCustomBackupFolder", "openDefaultBackupFolder"].map((id) => {
          const { disabled, onClick } = menuAction(id, project);
          return (
            <Button
              key={id}
              size="sm"
              variant="ghost"
              className="h-6 justify-start px-2 text-xs"
              disabled={disabled}
              onClick={onClick}
            >
              {command(`${id}.title`)}
            </Button>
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
          icon={icon}
          label={t(kind)}
          active={!disabled && nodes.every((node) => node instanceof ctor)}
          disabled={disabled || (kind === "headerGrid" && nodes.some((n) => project?.stageManager.tableFor(n)))}
          onClick={() => project?.sectionPackManager.convertNodes(nodes, kind, t(kind))}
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
          icon={icon}
          label={t(`border.${style}`)}
          active={!disabled && nodes.every((node) => node.borderStyle === style)}
          disabled={disabled}
          onClick={() => {
            if (!project || nodes.every((node) => node.borderStyle === style)) return;
            for (const node of nodes) {
              node.borderStyle = style;
              project.docCommandBus?.markStyleDirty(node);
            }
            project.historyManager.recordStep(t(`border.${style}`));
          }}
        />
      ))}
      <RibbonDivider />
      <RibbonCommand icon={WrapText} label={t("wrap")} {...operation("toggleTextNodeSizeMode")} />
      <RibbonCommand icon={Merge} label={t("mergeNodes")} {...operation("mergeTextNodes")} />
      <RibbonCommand icon={Split} label={t("splitNodes")} {...operation("splitTextNodes")} />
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
  const [dots] = Settings.use("showBackgroundDots");
  const [horizontal] = Settings.use("showBackgroundHorizontalLines");
  const [vertical] = Settings.use("showBackgroundVerticalLines");
  const [cartesian] = Settings.use("showBackgroundCartesian");
  const active = cartesian ? "cartesian" : dots ? "dots" : horizontal ? "horizontal" : vertical ? "vertical" : "none";
  const Icon = gridOptions.find(([id]) => id === active)![1];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-13 min-w-14 flex-col gap-1" title={t(`background.${active}`)}>
          <Icon />
          <span className="flex items-center gap-0.5 text-xs">
            {t("grid")}
            <ChevronDown className="size-3!" />
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-32">
        {gridOptions.map(([id, GridIcon]) => (
          <DropdownMenuItem
            key={id}
            onSelect={() => {
              Settings.showBackgroundHorizontalLines = id === "horizontal";
              Settings.showBackgroundVerticalLines = id === "vertical";
              Settings.showBackgroundDots = id === "dots";
              Settings.showBackgroundCartesian = id === "cartesian";
            }}
          >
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
      <RibbonCommand label={t("fitView")} icon={View} disabled={!camera} onClick={() => camera?.reset()} />
      <RibbonCommand
        label={t("origin")}
        icon={MapPin}
        disabled={!camera}
        onClick={() => camera?.resetLocationToZero()}
      />
      <RibbonDivider />
      <Button
        size="icon"
        variant="ghost"
        disabled={!camera}
        title={t("zoomOut")}
        aria-label={t("zoomOut")}
        onClick={() => camera && zoom(camera.targetScale / 1.2)}
      >
        <Minus />
      </Button>
      <NumberField
        label={t("zoom")}
        value={scale === undefined ? undefined : scale * 100}
        suffix="%"
        onCommit={(v) => zoom(v / 100)}
      />
      <Button
        size="icon"
        variant="ghost"
        disabled={!camera}
        title={t("zoomIn")}
        aria-label={t("zoomIn")}
        onClick={() => camera && zoom(camera.targetScale * 1.2)}
      >
        <Plus />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        disabled={!camera}
        title={t("resetZoom")}
        aria-label={t("resetZoom")}
        onClick={() => {
          camera?.resetScale();
          setScale(camera?.targetScale);
        }}
      >
        <RotateCcw />
      </Button>
      <RibbonDivider />
      <GridMenu />
      <RibbonCommand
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
  const first = nodes[0];
  const range = project && first && nodes.length === 1 ? selectedText(project, first) : undefined;
  const canFormat = !!first && (!range || range.from < range.to);
  const styles = nodes.flatMap((node) =>
    node.textRuns.length ? styledRanges(node, range).map((p) => p.style) : [baseStyle(node)],
  );
  const style = styles[0];
  const apply = (label: string, patch: Partial<TextStyle> | ((node: TextNode) => Partial<TextStyle>)) => {
    if (!project || !canFormat) return;
    const parents = new Set<Section>();
    for (const node of nodes) {
      const changes = typeof patch === "function" ? patch(node) : patch;
      formatText(node, changes, range);
      project.stageManager.tableFor?.(node)?.settle(node, "edit");
      if (changes.hyperlink !== undefined) project.docCommandBus?.markSemanticDirty(node);
      else project.docCommandBus?.markStyleDirty(node);
      if (node.parentSection) parents.add(node.parentSection);
    }
    for (const parent of parents) parent.adjustLocationAndSize();
    project.historyManager.recordStep(label);
  };

  const setFont = async (name: string) => {
    const family =
      name === "custom"
        ? await Dialog.input(t("font"), t("fontHint"), { defaultValue: style?.fontFamily })
        : name === "default"
          ? ""
          : name;
    if (family !== undefined) apply(t("font"), { fontFamily: family.trim() });
  };

  const editLink = () => {
    if (!project || Settings.viewerMode) return;
    const selection = range && range.to > range.from ? { from: range.from, to: range.to } : undefined;
    const url = selection && styles.every((s) => s.hyperlink === style?.hyperlink) ? style?.hyperlink : undefined;
    openLinkEditor(project, { node: first, range: selection, url });
  };

  const fonts =
    style?.fontFamily && !fontNames.includes(style.fontFamily) ? [style.fontFamily, ...fontNames] : fontNames;
  const resize = (factor: number) =>
    apply(t("textSize"), (node) => ({
      size: Math.max(1, Math.min(4096, Math.round((range ? style.size : node.getFontSize()) * factor))),
    }));
  return (
    <>
      <RibbonCommand
        label={t("editText")}
        icon={Type}
        disabled={!first}
        onClick={() => project?.controllerUtils.editTextNode(first)}
      />
      <RibbonDivider />
      <Select value={style?.fontFamily || "default"} onValueChange={setFont} disabled={!canFormat}>
        <SelectTrigger aria-label={t("font")} size="sm" className="w-44">
          <SelectValue />
        </SelectTrigger>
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
      <Button
        size="icon"
        variant="ghost"
        disabled={!canFormat}
        aria-label={t("smallerText")}
        title={t("smallerText")}
        onClick={() => resize(1 / Math.SQRT2)}
      >
        <Minus />
      </Button>
      <NumberField
        key={first?.uuid}
        label={t("textSize")}
        value={canFormat ? style?.size : undefined}
        onCommit={(size) => apply(t("textSize"), { size: Math.min(4096, Math.max(1, Math.round(size))) })}
      />
      <Button
        size="icon"
        variant="ghost"
        disabled={!canFormat}
        aria-label={t("largerText")}
        title={t("largerText")}
        onClick={() => resize(Math.SQRT2)}
      >
        <Plus />
      </Button>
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
          <Button
            key={key}
            size="icon"
            variant={active ? "secondary" : "ghost"}
            aria-label={t(key)}
            title={t(key)}
            aria-pressed={active}
            disabled={!canFormat}
            onClick={() => apply(t(key), key === "bold" ? { fontWeight: active ? "" : "bold" } : { [key]: !active })}
          >
            <Icon />
          </Button>
        );
      })}
      <RibbonDivider />
      <RibbonCommand
        label={t("link")}
        icon={Link2}
        active={!!style?.hyperlink}
        disabled={
          !project ||
          Settings.viewerMode ||
          (project.stageManager.getSelectedEntities().length > 0 && nodes.length !== 1)
        }
        onClick={editLink}
      />
      {style?.hyperlink && TextNode.isWebLink(style.hyperlink) && (
        <RibbonCommand
          label={t("openLink")}
          title={style.hyperlink}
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
  const project = tab instanceof Project && !tab.closing ? tab : undefined;
  const [viewerMode] = Settings.use("viewerMode");
  const [, setSelectionRevision] = useState(0);
  const lastSection = useRef<RibbonSectionId>("view");
  useEffect(() => project?.controller.ink?.subscribe(() => setSelectionRevision((v) => v + 1)), [project]);
  const needsSelection = section === "text" || section === "insert" || section === "node" || section === "file";
  const selected = (needsSelection && project && !viewerMode ? project.stageManager.getSelectedEntities() : [])
    .filter(
      (node): node is TextNode | Section | HeaderTableNode => isMarkableNode(node) || node instanceof HeaderTableNode,
    )
    .filter((node) => !node.nearestLockedAncestorSection && !(node instanceof Section && node.locked));
  const nodes = selected.filter(isMarkableNode);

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

  const mark = (field: RibbonMarker, label: string) => {
    if (!project || !nodes.length) return;
    const enabled = nodes.some((node) => !node[field]);
    for (const node of nodes) {
      node[field] = enabled;
      if (field === "outlineMarked" && !enabled) node.outlineOrder = 0;
      project.docCommandBus?.markSemanticDirty(node);
    }
    project.historyManager.recordStep(label);
  };

  const panel = () => {
    switch (section) {
      case "file":
        return <FileTools project={project} />;
      case "node":
        return <NodeTools project={viewerMode ? undefined : project} nodes={selected} />;
      case "view":
        return <ViewTools key={project?.id} project={project} />;
      case "text":
        return (
          <TextTools
            project={viewerMode ? undefined : project}
            nodes={nodes.filter((node): node is TextNode => node instanceof TextNode)}
          />
        );
      case "insert":
        return (
          <>
            <RibbonCommand
              label={t("outlineMark")}
              icon={ListTree}
              active={!!nodes.length && nodes.every((n) => n.outlineMarked)}
              disabled={!nodes.length}
              onClick={() => mark("outlineMarked", t("outlineMark"))}
            />
            <RibbonCommand
              label={t("repeatMark")}
              icon={Repeat}
              active={!!nodes.length && nodes.every((n) => n.spacedRepetitionMarked)}
              disabled={!nodes.length}
              onClick={() => mark("spacedRepetitionMarked", t("repeatMark"))}
            />
            <RibbonDivider />
            <RibbonCommand
              label={t("headerGrid")}
              title={t("gridHint")}
              icon={Table2}
              disabled={!project || viewerMode}
              onClick={() => {
                if (!project) return;
                project.controller.setHandwritingMode(false);
                insertHeaderTable(project);
              }}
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
              label={t("select")}
              icon={MousePointer2}
              disabled={!project}
              onClick={() => project?.controller.setHandwritingMode(false)}
            />
            <RibbonDivider />
            {(Object.keys(shapeIcons) as ShapeName[]).map((name) => (
              <RibbonCommand
                key={name}
                label={t(name)}
                icon={shapeIcons[name]}
                disabled={!project || viewerMode}
                active={project?.controller.ink?.shape === name}
                onClick={() => {
                  if (!project) return;
                  const selected = project.controller.ink.shape === name;
                  project.controller.setHandwritingMode(false);
                  if (!selected) project.controller.ink.arm(name);
                }}
              />
            ))}
          </>
        );
      case "ai":
        return (
          <div className="text-muted-foreground flex items-center gap-2 px-3 text-sm">
            <Bot className="size-4" />
            {t("aiPlaceholder")}
          </div>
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
