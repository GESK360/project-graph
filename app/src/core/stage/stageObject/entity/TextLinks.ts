import type { Project } from "@/core/Project";
import { PathString } from "@/utils/pathString";
import { Settings } from "@/core/service/Settings";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import i18next from "i18next";
import { clearTextSelection, formatText, layoutText, styledRanges, type TextRange } from "./TextFormatting";
import { TextNode } from "./TextNode";

export function normalizeWebLink(input: string) {
  const raw = input.trim();
  if (!raw || /[\s\\]/u.test(raw)) return;
  const explicit = /^https?:\/\//i.test(raw);
  const value = explicit ? raw : "https://" + raw.replace(/^\/\//, "");
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  if (url.username || url.password || !url.hostname || !/^https?:$/.test(url.protocol)) return;
  if (!explicit && url.hostname !== "localhost" && !url.hostname.includes(".") && !url.hostname.startsWith("[")) return;
  if (!explicit && /^[a-z][\w+.-]*:/i.test(raw) && !/^[\w.-]+:\d+(?:[/?#]|$)/.test(raw)) return;
  return url.href;
}

export function normalizeLinkAddress(input: string) {
  return PathString.localLinkPath(input) ?? PathString.appDeepLink(input) ?? normalizeWebLink(input);
}

export function detectWebLink(input: string) {
  const address = PathString.localLinkPath(input) ?? PathString.appDeepLink(input);
  if (address) return { label: address, address };
  const link = PathString.isMarkdownUrl(input);
  if (link.valid && (PathString.localLinkPath(link.url) || PathString.appDeepLink(link.url)))
    return { label: link.text || link.url, address: link.url };
  const pattern =
    /[a-z][a-z\d+.-]+:\/\/[^\s<>"'，。；！？、【】（）]+|(?<![\w@/.:-])(?:(?:[a-z\d-]+\.)+(?:[a-z]{2,}|[0-9]{1,3})|localhost)(?::\d+)?(?:[/?#][^\s<>"'，。；！？、【】（）]*)?/gi;
  const matches = Array.from(input.matchAll(pattern), (m) => ({
    raw: PathString.appDeepLink(m[0]) ?? m[0].replace(/[.,;:!?\])}]+$/g, ""),
    index: m.index,
  })).filter((m) => normalizeLinkAddress(m.raw));
  if (matches.length !== 1) return { error: matches.length ? "multipleLinks" : "invalidLink" } as const;
  const { raw, index } = matches[0];
  const markdown = input.match(/^\s*\[([^\]]+)\]\([^)]+\)\s*$/);
  const rest = (input.slice(0, index) + " " + input.slice(index + raw.length))
    .replace(/^[\s:：，,。;；|()（）<>-]+|[\s:：，,。;；|()（）<>-]+$/gu, "")
    .trim();
  return { label: markdown?.[1] || rest || raw, address: raw };
}

export type LinkTarget = { node?: TextNode; range?: TextRange; url?: string };
export function linkAt(project: Project, view: Vector) {
  const point = project.renderer.transformView2World(view);
  const node = project.stageManager.findEntityByLocation(point);
  if (
    !(node instanceof TextNode) ||
    node.isEditing ||
    (!node.hyperlink && !node.textRuns.some((r) => r.style.hyperlink))
  )
    return;
  const local = point.subtract(node.rectangle.location).subtract(Vector.same(node.getPadding()));
  const limit = node.sizeAdjust === "manual" ? node.rectangle.width - 2 * node.getPadding() : Infinity;
  for (const f of layoutText(node, limit).fragments) {
    const url = f.style.hyperlink;
    if (
      !url ||
      local.x < f.x ||
      local.x > f.x + f.width ||
      local.y < f.y - f.style.size * 0.12 ||
      local.y > f.y + f.style.size * 1.12
    )
      continue;
    const parts = styledRanges(node);
    const i = parts.findIndex((p) => p.from <= f.from && p.to > f.from);
    if (i < 0) return;
    let a = i,
      b = i;
    while (a > 0 && parts[a - 1].style.hyperlink === url) a--;
    while (b + 1 < parts.length && parts[b + 1].style.hyperlink === url) b++;
    return { node, range: { from: parts[a].from, to: parts[b].to }, url };
  }
}

function placeInFreeSpace(project: Project, node: TextNode) {
  const size = node.rectangle.size;
  const origin = project.camera.location.subtract(size.divide(2));
  const entities = project.stageManager
    .getEntities()
    .filter((e) => !e.isHiddenBySectionCollapse && !project.stageManager.isHiddenByBranchCollapse(e));
  const occupied = entities.map((e) => e.collisionBox.getRectangle().expandFromCenter(12));
  const offsets = [Vector.getZero()];
  for (let step = 1; step <= 6; step++) {
    for (let i = -step; i <= step; i++) {
      for (const side of [-step, step]) {
        offsets.push(new Vector(i, side), new Vector(side, i));
      }
    }
  }
  for (const offset of offsets) {
    const position = origin.add(new Vector(offset.x * (size.x + 30), offset.y * (size.y + 30)));
    if (occupied.every((rect) => !rect.isCollideWith(new Rectangle(position, size)))) {
      node.moveTo(position);
      return;
    }
  }
  node.moveTo(
    new Vector(
      origin.x,
      occupied.reduce((y, rect) => Math.max(y, rect.bottom + 24), origin.y),
    ),
  );
}

export function applyLink(project: Project, target: LinkTarget, label: string, url: string) {
  if (Settings.viewerMode || project.closing) return;
  const { node, range } = target;
  if (node?.nearestLockedAncestorSection) return;
  if (!node) {
    const created = new TextNode(project, {
      text: label,
      hyperlink: url,
      borderStyle: Settings.textNodeInitBorderStyle,
    });
    placeInFreeSpace(project, created);
    project.stageManager.clearSelectAll();
    project.stageManager.add(created);
    created.isSelected = true;
  } else {
    const from = range?.from ?? node.text.length;
    const to = range?.to ?? node.text.length;
    if (from > to || to > node.text.length || from < 0) return;
    node.rename(node.text.slice(0, from) + label + node.text.slice(to));
    formatText(node, { hyperlink: url }, { from, to: from + label.length });
    project.docCommandBus?.markSemanticDirty(node);
    project.stageManager.tableFor?.(node)?.settle(node, "edit");
    node.parentSection?.adjustLocationAndSize();
  }
  clearTextSelection(project);
  project.historyManager.recordStep(i18next.t("ribbon:link"));
  project.controller.resetCountdownTimer();
}
