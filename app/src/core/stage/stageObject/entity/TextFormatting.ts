import type { Project } from "@/core/Project";
import type { TextNode } from "./TextNode";
import { getTextSize } from "@/utils/font";
import { PathString } from "@/utils/pathString";
import { Vector } from "@graphif/data-structures";

export type TextStyle = Pick<
  TextNode,
  "fontFamily" | "fontWeight" | "italic" | "underline" | "strikethrough" | "hyperlink"
> & { size: number };
export type TextRange = { from: number; to: number };
export type TextRun = TextRange & { style: Partial<TextStyle> };
const keys = ["fontFamily", "fontWeight", "italic", "underline", "strikethrough", "hyperlink", "size"] as const;

export function baseStyle(node: TextNode): TextStyle {
  const { fontFamily, fontWeight, italic, underline, strikethrough, hyperlink } = node;
  return { fontFamily, fontWeight, italic, underline, strikethrough, hyperlink, size: node.getFontSize() };
}

export function readRuns(raw: unknown, length: number): TextRun[] {
  if (!Array.isArray(raw)) return [];
  const runs: TextRun[] = [];
  for (const item of raw) {
    if (
      !item ||
      !Number.isInteger(item.from) ||
      !Number.isInteger(item.to) ||
      item.from < (runs.at(-1)?.to ?? 0) ||
      item.from >= item.to ||
      item.to > length ||
      !item.style
    )
      continue;
    const style: Partial<TextStyle> = {};
    for (const key of keys) {
      const v = item.style[key];
      if (key === "size") {
        if (Number.isFinite(v) && v >= 1 && v <= 4096) style.size = v;
      } else if (key === "hyperlink") {
        if (typeof v === "string" && (!v || PathString.isNodeLink(v))) style.hyperlink = v;
      } else if (key === "fontFamily" || key === "fontWeight") {
        if (typeof v === "string") style[key] = v;
      } else if (typeof v === "boolean") style[key] = v;
    }
    if (Object.keys(style).length) runs.push({ from: item.from, to: item.to, style });
  }
  return runs;
}

function addRun(result: TextRun[], from: number, to: number, style: Partial<TextStyle>) {
  if (from >= to || !Object.keys(style).length) return;
  const previous = result.at(-1);
  if (previous && previous.to === from && keys.every((k) => previous.style[k] === style[k])) previous.to = to;
  else result.push({ from, to, style });
}

export function styledRanges(node: TextNode, range: TextRange = { from: 0, to: node.text.length }) {
  const base = baseStyle(node);
  const parts: (TextRange & { style: TextStyle })[] = [];
  let cursor = range.from;
  for (const run of node.textRuns) {
    if (run.to <= cursor) continue;
    if (run.from >= range.to) break;
    if (cursor < run.from) parts.push({ from: cursor, to: run.from, style: base });
    const to = Math.min(run.to, range.to);
    parts.push({ from: Math.max(cursor, run.from), to, style: { ...base, ...run.style } });
    cursor = to;
  }
  if (cursor < range.to) parts.push({ from: cursor, to: range.to, style: base });
  return parts;
}

export function formatText(node: TextNode, patch: Partial<TextStyle>, range?: TextRange) {
  if (range && (range.from < 0 || range.from >= range.to || range.to > node.text.length)) return;
  const next: TextRun[] = [];
  if (!range || (range.from === 0 && range.to === node.text.length)) {
    for (const run of node.textRuns) {
      const style = { ...run.style };
      for (const key of keys) if (patch[key] !== undefined) delete style[key];
      addRun(next, run.from, run.to, style);
    }
    const { size, ...style } = patch;
    Object.assign(node, style);
    node.textRuns = next;
    if (size !== undefined) node.setFontSize(size);
  } else {
    const base = baseStyle(node);
    for (const part of styledRanges(node)) {
      const points = [part.from, range.from, range.to, part.to]
        .filter((v) => v >= part.from && v <= part.to)
        .sort((a, b) => a - b);
      for (let i = 1; i < points.length; i++) {
        const from = points[i - 1],
          to = points[i];
        const style: Partial<TextStyle> = { ...part.style, ...(from >= range.from && to <= range.to ? patch : {}) };
        for (const key of keys) if (style[key] === base[key]) delete style[key];
        addRun(next, from, to, style);
      }
    }
    node.textRuns = next;
  }
  if (node.sizeAdjust === "manual") node.forceAdjustHeightByText();
  else node.forceAdjustSizeByText();
}

// 使用与原生 textarea 相同的 UTF-16 偏移，保留改动区间两侧的格式。
export function rebaseRuns(before: string, after: string, runs: TextRun[]) {
  if (!runs.length || before === after) return runs;
  let from = 0,
    oldEnd = before.length,
    newEnd = after.length;
  while (from < oldEnd && from < newEnd && before[from] === after[from]) from++;
  while (oldEnd > from && newEnd > from && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const result: TextRun[] = [];
  for (const run of runs) {
    addRun(result, run.from, Math.min(run.to, from), run.style);
    if (run.from <= from && run.to >= oldEnd && (oldEnd > from || from > run.from))
      addRun(result, from, newEnd, run.style);
    addRun(result, Math.max(run.from, oldEnd) + newEnd - oldEnd, run.to + newEnd - oldEnd, run.style);
  }
  return result;
}

type Fragment = { from: number; text: string; x: number; y: number; width: number; style: TextStyle };

export function highlightedSpan(fragment: Fragment, range: TextRange) {
  const { from, text, style, width } = fragment;
  const start = Math.max(range.from - from, 0);
  const end = Math.min(range.to - from, text.length);
  if (start >= end) return;
  const prefix = (length: number) =>
    length === 0
      ? 0
      : length === text.length
        ? width
        : getTextSize(text.slice(0, length), style.size, style.fontFamily, style.fontWeight).x;
  const left = prefix(start);
  return { left, width: prefix(end) - left };
}

const cache = new WeakMap<TextNode, { key: string; runs: TextRun[]; size: Vector; fragments: Fragment[] }>();
export function layoutText(node: TextNode, limit = Infinity) {
  const key = JSON.stringify([node.text, baseStyle(node), limit]);
  const saved = cache.get(node);
  if (saved?.key === key && saved.runs === node.textRuns) return saved;
  const fragments: Fragment[] = [];
  let x = 0,
    y = 0,
    width = 0,
    height = 0,
    lineStart = 0;
  const newline = () => {
    const lineHeight = (height || node.getFontSize()) * 1.5;
    for (let i = lineStart; i < fragments.length; i++) fragments[i].y = y + (lineHeight - fragments[i].style.size) / 2;
    width = Math.max(width, x);
    y += lineHeight;
    x = height = 0;
    lineStart = fragments.length;
  };
  for (const { from, to, style } of styledRanges(node)) {
    const measure = (s: string) => getTextSize(s, style.size, style.fontFamily, style.fontWeight).x;
    const lines = node.text.slice(from, to).split("\n");
    let offset = from;
    for (let i = 0; i < lines.length; i++) {
      if (i) {
        newline();
        offset++;
      }
      const line = lines[i];
      const chars = Number.isFinite(limit) ? Array.from(line) : undefined;
      let start = 0;
      while (start < (chars?.length ?? line.length)) {
        let part = line;
        if (chars) {
          const fits = (end: number) => x + measure(chars.slice(start, end).join("")) <= limit;
          let lo = start,
            hi = Math.min(start + 16, chars.length);
          while (hi < chars.length && fits(hi)) {
            lo = hi;
            hi = Math.min(chars.length, hi + (hi - start));
          }
          while (lo < hi) {
            const mid = Math.ceil((hi + lo) / 2);
            if (fits(mid)) lo = mid;
            else hi = mid - 1;
          }
          if (lo === start && x > 0) {
            newline();
            continue;
          }
          const end = Math.max(start + 1, lo);
          part = chars.slice(start, end).join("");
          start = end;
        } else start = line.length;
        const w = measure(part);
        fragments.push({ from: offset, text: part, x, y, width: w, style });
        offset += part.length;
        x += w;
        height = Math.max(height, style.size);
        if (chars && start < chars.length) newline();
      }
    }
  }
  newline();
  const result = { key, runs: node.textRuns, size: new Vector(width, y), fragments };
  cache.set(node, result);
  return result;
}

type Selection = TextRange & { node: TextNode; text: string };
const selections = new WeakMap<Project, Selection>();
const sessions = new WeakMap<Project, AbortController>();
const listeners = new WeakMap<Project, Set<() => void>>();
export function watchSelection(project: Project, refresh: () => void) {
  const set = listeners.get(project) ?? new Set();
  listeners.set(project, set);
  set.add(refresh);
  return () => {
    set.delete(refresh);
  };
}
export function clearTextSelection(project: Project) {
  sessions.get(project)?.abort();
  sessions.delete(project);
  if (selections.delete(project)) listeners.get(project)?.forEach((fn) => fn());
}
export function selectedText(project: Project, node: TextNode) {
  const range = selections.get(project);
  return range?.node === node && node.text === range.text ? range : undefined;
}
export function bindTextSelection(project: Project, node: TextNode, editor: HTMLTextAreaElement) {
  sessions.get(project)?.abort();
  const session = new AbortController();
  sessions.set(project, session);
  const { signal } = session;
  const update = () => {
    if (!editor.isConnected) return;
    selections.set(project, { node, text: editor.value, from: editor.selectionStart, to: editor.selectionEnd });
    listeners.get(project)?.forEach((fn) => fn());
  };
  editor.addEventListener("select", update, { signal });
  editor.addEventListener("selectionchange", update, { signal });
  editor.addEventListener("input", update, { signal });
  editor.addEventListener("blur", update, { capture: true, signal });
  editor.addEventListener(
    "keydown",
    (event) => {
      if (!event.isComposing && (event.key === "Escape" || event.key === "Enter" || event.key === "Tab")) {
        queueMicrotask(() => {
          if (!signal.aborted && !editor.isConnected) clearTextSelection(project);
        });
      }
    },
    { capture: true, signal },
  );
  const onPress = (event: PointerEvent) => {
    if (
      event.target instanceof Element &&
      (event.target === editor ||
        event.target.closest("[data-text-ribbon], [role=dialog], [role=listbox], [data-radix-popper-content-wrapper]"))
    )
      return;
    clearTextSelection(project);
  };
  document.addEventListener("pointerdown", onPress, { capture: true, signal });
  update();
}
