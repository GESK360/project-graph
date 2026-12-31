import type { captureTablePanel } from "../stageTableService/TablePanelContext";

type Panel = ReturnType<typeof captureTablePanel>;

export type HarnessReference = {
  kind: "canvas" | "node" | "section" | "table" | "view" | "folder" | "page" | "selection";
  label: string;
  data: Record<string, unknown>;
  valid: (owner: object | undefined, root?: string, panel?: Panel) => boolean;
};

type SelectionScope = "cells" | "canvas";
const references = new Map<string, Pick<HarnessReference, "valid"> & { scope?: SelectionScope; tabId?: string }>();

export function referencedTabs(tokens: string[]) {
  return new Set(tokens.map((token) => references.get(token)?.tabId).filter((id): id is string => !!id));
}

export function insertReference(reference: HarnessReference, prompt = "") {
  const token = crypto.randomUUID();
  references.set(token, {
    valid: reference.valid,
    tabId: typeof reference.data.tabId === "string" ? reference.data.tabId : undefined,
    scope:
      reference.data.selectedOnly === true
        ? reference.kind === "table"
          ? "cells"
          : reference.kind === "selection"
            ? "canvas"
            : undefined
        : undefined,
  });
  if (references.size > 128) references.delete(references.keys().next().value!);
  const data = { kind: reference.kind, ...reference.data };
  const detail = [prompt, `@Flux[${token}] ${JSON.stringify(data)}`].filter(Boolean).join("\n");
  window.dispatchEvent(new CustomEvent("flux-open-harness", { detail }));
}

export function referencesMatch(tokens: string[], owner: object | undefined, root?: string, panel?: Panel) {
  return tokens.every((token) => references.get(token)?.valid(owner, root, panel));
}

export function hasSelectionReference(tokens: string[], scope: SelectionScope) {
  return tokens.some((token) => references.get(token)?.scope === scope);
}

export function sendPaths(root: string, paths: string[], prompt: string) {
  const base = root.endsWith("/") ? root : root + "/";
  const relative = paths.map((path) => {
    if (!path.startsWith(base)) throw new Error("Workspace changed");
    return path.slice(base.length);
  });
  insertReference(
    {
      kind: "selection",
      label: relative.join(", "),
      data: { paths: relative },
      valid: (_, current) => root === current,
    },
    prompt,
  );
}
