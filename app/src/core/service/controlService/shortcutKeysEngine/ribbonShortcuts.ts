import { openLinkEditor, openWebLink } from "@/components/link-editor";
import { PathString } from "@/utils/pathString";
import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import type { ShapeName } from "@/core/service/controlService/controller/InkTransform";
import { DashboardNode, insertDashboardNode } from "@/core/stage/stageObject/entity/DashboardNode";
import { HeaderTableNode, insertHeaderTable } from "@/core/stage/stageObject/entity/HeaderTableNode";
import { Section } from "@/core/stage/stageObject/entity/Section";
import {
  baseStyle,
  formatText,
  selectedText,
  styledRanges,
  type TextStyle,
} from "@/core/stage/stageObject/entity/TextFormatting";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";

export const RIBBON_OPEN_MENU_EVENT = "pg-ribbon-open-menu";

export type RibbonMenuId = "importSub" | "exportSub";
export type RibbonMarkerField = "outlineMarked" | "spacedRepetitionMarked";
export type RibbonTextEmphasisKey = "bold" | "italic" | "underline" | "strikethrough";
export type RibbonNodeBorderStyle = "solid" | "dashed" | "none";
export type RibbonNodeKind = "normalNode" | "sectionNode" | "headerGrid";
export type RibbonBackgroundMode = "horizontal" | "vertical" | "dots" | "cartesian" | "none";

export function dispatchRibbonOpenMenu(menuId: RibbonMenuId) {
  window.dispatchEvent(new CustomEvent<RibbonMenuId>(RIBBON_OPEN_MENU_EVENT, { detail: menuId }));
}

export const RIBBON_SHORTCUT_SECTIONS = [
  {
    section: "file",
    keys: [
      "toggleWorkspacePanel",
      "openWorkspace",
      "clickAppMenuSettingsButton",
      "saveFile",
      "saveAs",
      "manualBackup",
      "openCustomBackupFolder",
      "openDefaultBackupFolder",
      "importSub",
      "exportSub",
    ],
  },
  {
    section: "view",
    keys: [
      "resetViewAll",
      "moveViewToOrigin",
      "CameraScaleZoomOut",
      "CameraScaleZoomIn",
      "resetCameraScale",
      "ribbonCycleBackgroundGrid",
      "switchStealthMode",
    ],
  },
  {
    section: "node",
    keys: [
      "ribbonConvertToTextNode",
      "ribbonConvertToSection",
      "ribbonConvertToHeaderTable",
      "ribbonNodeBorderSolid",
      "ribbonNodeBorderDashed",
      "ribbonNodeBorderNone",
      "toggleTextNodeSizeMode",
      "mergeTextNodes",
      "splitTextNodes",
    ],
  },
  {
    section: "text",
    keys: [
      "renameNode",
      "setFontFamily",
      "decreaseFontSize",
      "increaseFontSize",
      "ribbonToggleBold",
      "ribbonToggleItalic",
      "ribbonToggleUnderline",
      "ribbonToggleStrikethrough",
      "ribbonEditLink",
      "ribbonOpenLink",
    ],
  },
  {
    section: "insert",
    keys: ["ribbonToggleOutlineMark", "ribbonToggleRepeatMark", "ribbonInsertHeaderTable", "ribbonInsertDashboardNode"],
  },
  {
    section: "drawing",
    keys: [
      "checkoutLeftMouseToSelectAndMove",
      "ribbonDrawRectangle",
      "ribbonDrawCircle",
      "ribbonDrawTriangle",
      "ribbonDrawDiamond",
      "ribbonDrawLine",
      "ribbonDrawArrow",
    ],
  },
] as const;

export const RIBBON_BACKGROUND_MODES: readonly RibbonBackgroundMode[] = [
  "horizontal",
  "vertical",
  "dots",
  "cartesian",
  "none",
];

export function getActiveRibbonBackgroundMode(): RibbonBackgroundMode {
  if (Settings.showBackgroundCartesian) return "cartesian";
  if (Settings.showBackgroundDots) return "dots";
  if (Settings.showBackgroundHorizontalLines) return "horizontal";
  if (Settings.showBackgroundVerticalLines) return "vertical";
  return "none";
}

export function setRibbonBackgroundMode(mode: RibbonBackgroundMode) {
  Settings.showBackgroundHorizontalLines = mode === "horizontal";
  Settings.showBackgroundVerticalLines = mode === "vertical";
  Settings.showBackgroundDots = mode === "dots";
  Settings.showBackgroundCartesian = mode === "cartesian";
}

export function cycleRibbonBackgroundGrid() {
  const current = getActiveRibbonBackgroundMode();
  const nextIndex = (RIBBON_BACKGROUND_MODES.indexOf(current) + 1) % RIBBON_BACKGROUND_MODES.length;
  setRibbonBackgroundMode(RIBBON_BACKGROUND_MODES[nextIndex]);
}

export function isMarkableRibbonNode(entity: unknown): entity is TextNode | Section {
  return entity instanceof TextNode || (entity instanceof Section && !entity.gridCell);
}

export function getSelectedEditableRibbonNodes(project?: Project): (TextNode | Section | HeaderTableNode)[] {
  if (!project || Settings.viewerMode) return [];
  return project.stageManager
    .getSelectedEntities()
    .filter(
      (node): node is TextNode | Section | HeaderTableNode =>
        isMarkableRibbonNode(node) || node instanceof HeaderTableNode,
    )
    .filter((node) => !node.nearestLockedAncestorSection && !(node instanceof Section && node.locked));
}

export function getSelectedMarkableRibbonNodes(project?: Project): (TextNode | Section)[] {
  return getSelectedEditableRibbonNodes(project).filter(isMarkableRibbonNode);
}

export function getSelectedEditableTextNodes(project?: Project): TextNode[] {
  return getSelectedMarkableRibbonNodes(project).filter((node): node is TextNode => node instanceof TextNode);
}

export function canConvertRibbonNodes(project: Project | undefined, kind: RibbonNodeKind): boolean {
  if (!project || Settings.viewerMode) return false;
  const nodes = getSelectedEditableRibbonNodes(project);
  if (!nodes.length) return false;
  if (kind === "headerGrid" && nodes.some((node) => project.stageManager.tableFor(node))) return false;
  return true;
}

export function convertRibbonNodes(
  project: Project | undefined,
  kind: RibbonNodeKind,
  label: string,
  nodes = getSelectedEditableRibbonNodes(project),
) {
  if (!project || !nodes.length) return;
  if (kind === "headerGrid" && nodes.some((node) => project.stageManager.tableFor(node))) return;
  project.sectionPackManager.convertNodes(nodes, kind, label);
}

export function setRibbonNodeBorderStyle(
  project: Project | undefined,
  style: RibbonNodeBorderStyle,
  label: string,
  nodes = getSelectedEditableRibbonNodes(project),
) {
  if (!project || !nodes.length || nodes.every((node) => node.borderStyle === style)) return;
  for (const node of nodes) {
    node.borderStyle = style;
    project.docCommandBus?.markStyleDirty(node);
  }
  project.historyManager.recordStep(label);
}

export function getRibbonTextSelectionState(project?: Project, nodes = getSelectedEditableTextNodes(project)) {
  const first = nodes[0];
  const range = project && first && nodes.length === 1 ? selectedText(project, first) : undefined;
  const canFormat = !!first && (!range || range.from < range.to);
  const styles = nodes.flatMap((node) =>
    node.textRuns.length ? styledRanges(node, range).map((part) => part.style) : [baseStyle(node)],
  );
  const style = styles[0];
  return { nodes, first, range, canFormat, styles, style };
}

export function applyRibbonTextStyle(
  project: Project | undefined,
  label: string,
  patch: Partial<TextStyle> | ((node: TextNode) => Partial<TextStyle>),
  nodes = getSelectedEditableTextNodes(project),
) {
  if (!project || Settings.viewerMode) return;
  const { range, canFormat } = getRibbonTextSelectionState(project, nodes);
  if (!canFormat) return;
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
}

export function toggleRibbonTextStyle(
  project: Project | undefined,
  key: RibbonTextEmphasisKey,
  label: string,
  nodes = getSelectedEditableTextNodes(project),
) {
  if (!project || Settings.viewerMode) return;
  const { canFormat, styles } = getRibbonTextSelectionState(project, nodes);
  if (!canFormat) return;
  const active = styles.every((s) => (key === "bold" ? s.fontWeight === "bold" : s[key]));
  applyRibbonTextStyle(
    project,
    label,
    key === "bold" ? { fontWeight: active ? "" : "bold" } : { [key]: !active },
    nodes,
  );
}

export function canEditRibbonLink(project?: Project, nodes = getSelectedEditableTextNodes(project)): boolean {
  if (!project || Settings.viewerMode) return false;
  return !(project.stageManager.getSelectedEntities().length > 0 && nodes.length !== 1);
}

export function openRibbonLinkEditor(project?: Project, nodes = getSelectedEditableTextNodes(project)) {
  if (!canEditRibbonLink(project, nodes) || !project) return;
  const { first, range, styles, style } = getRibbonTextSelectionState(project, nodes);
  const selection = range && range.to > range.from ? { from: range.from, to: range.to } : undefined;
  const url = selection && styles.every((s) => s.hyperlink === style?.hyperlink) ? style?.hyperlink : undefined;
  openLinkEditor(project, { node: first, range: selection, url });
}

export function getRibbonSelectedWebLink(
  project?: Project,
  nodes = getSelectedEditableTextNodes(project),
): string | undefined {
  if (!project) return undefined;
  const { style } = getRibbonTextSelectionState(project, nodes);
  if (style?.hyperlink && PathString.isNodeLink(style.hyperlink)) {
    return style.hyperlink;
  }
  return undefined;
}

export function openRibbonSelectedWebLink(project?: Project, nodes = getSelectedEditableTextNodes(project)) {
  const url = getRibbonSelectedWebLink(project, nodes);
  if (url) openWebLink(url);
}

export function toggleRibbonMarker(
  project: Project | undefined,
  field: RibbonMarkerField,
  label: string,
  nodes = getSelectedMarkableRibbonNodes(project),
) {
  if (!project || Settings.viewerMode || !nodes.length) return;
  const enabled = nodes.some((node) => !node[field]);
  for (const node of nodes) {
    node[field] = enabled;
    if (field === "outlineMarked" && !enabled) node.outlineOrder = 0;
    project.docCommandBus?.markSemanticDirty(node);
  }
  project.historyManager.recordStep(label);
}

export function insertRibbonHeaderTable(project?: Project) {
  if (!project || Settings.viewerMode) return;
  project.controller.setHandwritingMode(false);
  insertHeaderTable(project);
}

export function insertRibbonDashboardNode(project?: Project): DashboardNode | undefined {
  if (!project || Settings.viewerMode) return undefined;
  project.controller.setHandwritingMode(false);
  return insertDashboardNode(project);
}

export function toggleRibbonInkShape(project: Project | undefined, shape: ShapeName) {
  if (!project || Settings.viewerMode) return;
  const selected = project.controller.ink.shape === shape;
  project.controller.setHandwritingMode(false);
  if (!selected) project.controller.ink.arm(shape);
}
