// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import HarnessPanel from "./harness-panel";

const bridge = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, options: Record<string, unknown>) => Promise<unknown>>().mockResolvedValue(undefined),
  run: vi.fn(),
  open: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {}, invoke: bridge.invoke }));
vi.mock("@/components/overlay-host", () => ({ OverlayHost: {} }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({ writeText: vi.fn() }));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: bridge.open }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/core/service/dataManageService/aiEngine/FluxHarness", () => ({
  harnessCatalog: () => [],
  HarnessConversations: class {
    fixed = new Map<string, string>();
    select(id: string, tab: string) {
      this.fixed.set(id, tab);
    }
    selection(id: string) {
      const options = [
        { id: "other", label: "Other.prg" },
        { id: "current", label: "Current.prg" },
      ];
      const controller = this.ids.get(id);
      return { id, title: "Current.prg", fixed: this.fixed.get(id) ?? "", options, task: controller && { controller } };
    }
    ids = new Map<string, AbortController>();
    subscribe() {
      return vi.fn();
    }
    prepare = vi.fn();
    async references() {
      return [{ kind: "node", label: "chosen · uuid", data: { uuid: "uuid" }, valid: () => true }];
    }
    start(id: string) {
      if (!this.fixed.has(id)) this.select(id, "current");
      this.ids.set(id, new AbortController());
      return this.ids.get(id);
    }
    resolve(id: string) {
      return this.ids.has(id) ? { project: {}, title: id + ".prg", controller: this.ids.get(id) } : undefined;
    }
    capture(id: string) {
      return this.resolve(id);
    }
  },
  runHarnessTool: bridge.run,
}));

it("delivers one draft, hides the native view during review and returns the decision to Harness", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let sync!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        sync = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(800, 140, 400, 500));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const request = { draft: "Expand my selection" };
    await act(async () => root.render(<HarnessPanel visible request={request} close={vi.fn()} />));
    const events = bridge.invoke.mock.calls[0][1].events as { onmessage: (value: unknown) => void };
    await act(async () => events.onmessage({ type: "ready", version: "0.3.0-rc.5" }));
    events.onmessage({ type: "external", url: "file:///secret" });
    events.onmessage({ type: "external", url: "https://example.org/source" });
    expect(bridge.open).toHaveBeenCalledExactlyOnceWith("https://example.org/source");
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    menu.dataset.state = "open";
    menu.dataset.canvasMenu = "";
    const beforeMenu = bridge.invoke.mock.calls.length;
    await act(async () => {
      document.body.append(menu);
    });
    await act(async () => {
      menu.remove();
    });
    expect(bridge.invoke.mock.calls.slice(beforeMenu).filter(([name]) => name === "harness_view")).toEqual([]);
    delete menu.dataset.canvasMenu;
    menu.dataset.ribbonMenu = "";
    menu.getBoundingClientRect = () => new DOMRect(24, 74, 310, 430);
    await act(async () => {
      document.body.append(menu);
    });
    expect(bridge.invoke.mock.calls.slice(beforeMenu).filter(([name]) => name === "harness_view")).toEqual([]);
    menu.getBoundingClientRect = () => new DOMRect(710, 74, 310, 430);
    await act(async () => sync());
    expect(bridge.invoke).toHaveBeenLastCalledWith(
      "harness_view",
      expect.objectContaining({
        bounds: { x: 800, y: 504, width: 400, height: 136 },
        resizeOnly: true,
      }),
    );
    delete menu.dataset.ribbonMenu;
    await act(async () => sync());
    expect(bridge.invoke).toHaveBeenLastCalledWith("harness_view", expect.objectContaining({ bounds: null }));
    await act(async () => {
      menu.remove();
    });
    expect(bridge.invoke).toHaveBeenLastCalledWith("harness_view", expect.objectContaining({ resizeOnly: false }));
    await act(async () => events.onmessage({ type: "conversation", sessionId: "A" }));
    await act(async () => events.onmessage({ type: "prepare", sessionId: "A" }));
    const picker = container.querySelector("select")!;
    expect(picker.selectedOptions[0].textContent).toContain("Current.prg");
    await act(async () => {
      picker.value = "other";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(picker.selectedOptions[0].textContent).toContain("Other.prg");
    expect(picker.querySelector('option[value=""]')).toBeNull();
    await act(async () => events.onmessage({ type: "session", sessionId: "A" }));
    expect(picker.value).toBe("other");
    await act(async () => events.onmessage({ type: "conversation", sessionId: "B" }));
    expect(picker.value).toBe("");
    expect(picker.selectedOptions[0].textContent).toContain("Current.prg");
    await act(async () => events.onmessage({ type: "session", sessionId: "B" }));
    expect(picker.value).toBe("current");
    expect(picker.disabled).toBe(false);
    expect(bridge.invoke).toHaveBeenCalledWith("harness_view", {
      bounds: { x: 800, y: 140, width: 400, height: 500 },
      draft: request.draft,
      resizeOnly: false,
    });
    const beforeResize = bridge.invoke.mock.calls.length;
    let complete!: () => void;
    bridge.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    for (let i = 1; i <= 30; i++) {
      rect.mockReturnValue(new DOMRect(800 - i, 140, 400 + i, 500));
      sync();
    }
    expect(bridge.invoke.mock.calls.slice(beforeResize).filter(([cmd]) => cmd === "harness_view")).toHaveLength(1);
    await act(async () => complete());
    expect(bridge.invoke).toHaveBeenLastCalledWith("harness_view", {
      bounds: { x: 770, y: 140, width: 430, height: 500 },
      resizeOnly: true,
      draft: undefined,
    });
    expect(bridge.invoke.mock.calls.slice(beforeResize).filter(([cmd]) => cmd === "harness_view")).toHaveLength(2);
    const photo = document.createElement("div");
    const chart = document.createElement("div");
    const start = bridge.invoke.mock.calls.length;
    await act(async () => {
      document.body.append(photo, chart);
      photo.dataset.imageLightbox = "";
    });
    expect(bridge.invoke).toHaveBeenLastCalledWith(
      "harness_view",
      expect.objectContaining({ bounds: null, focusParent: true }),
    );
    await act(async () => {
      chart.dataset.dashboardChartDialog = "";
      photo.remove();
    });
    await act(async () => {
      chart.remove();
    });
    const calls = bridge.invoke.mock.calls.slice(start).filter(([cmd]) => cmd === "harness_view");
    expect(calls.map(([, args]) => !!args.bounds)).toEqual([false, true]);
    bridge.run.mockImplementationOnce((_name, _input, review) => review("move", "Map → Notes"));
    await act(async () =>
      events.onmessage({ type: "tool", sessionId: "A", id: "id", name: "workspace_change", input: {} }),
    );
    expect(bridge.run.mock.calls.at(-1)?.[3].title).toBe("A.prg");
    expect(container.querySelector("header")?.textContent).toContain("Current.prg");
    expect(container.textContent).toContain("Map → Notes");
    expect(bridge.invoke).toHaveBeenLastCalledWith("harness_view", {
      bounds: null,
      draft: undefined,
      resizeOnly: false,
    });
    const approve = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent === "aiTools.approve",
    );
    await act(async () => approve!.click());
    expect(bridge.invoke).toHaveBeenCalledWith("harness_reply", {
      id: "id",
      result: { content: [{ type: "text", text: "true" }] },
    });
    expect(bridge.invoke.mock.calls.filter(([cmd, args]) => cmd === "harness_view" && args.draft)).toHaveLength(1);
    expect(bridge.invoke.mock.calls.filter(([cmd]) => cmd === "harness_start")).toHaveLength(1);
    bridge.run.mockImplementationOnce((_name, _input, review) => review("move", "wait for approval"));
    await act(async () =>
      events.onmessage({ type: "tool", sessionId: "A", id: "cancel", name: "workspace_change", input: {} }),
    );
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="aiTools.stopNative"]')!.click());
    expect(bridge.run.mock.calls.at(-1)?.[3].controller.signal.aborted).toBe(true);
    expect(container.textContent).not.toContain("wait for approval");
    expect(bridge.invoke).toHaveBeenCalledWith("harness_reply", {
      id: "cancel",
      result: { content: [{ type: "text", text: "false" }] },
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it("inserts references without sending and keeps the receipt scoped to the original conversation", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  bridge.invoke.mockClear();
  const element = document.createElement("div");
  const root = createRoot(element);
  const open = vi.fn();
  window.addEventListener("flux-open-harness", open);
  try {
    await act(async () => root.render(<HarnessPanel visible request={{}} close={vi.fn()} />));
    const events = bridge.invoke.mock.calls[0][1].events as { onmessage: (e: unknown) => void };
    await act(async () => events.onmessage({ type: "ready", version: "test" }));
    await act(async () => events.onmessage({ type: "conversation", sessionId: "A" }));
    await act(async () => events.onmessage({ type: "mention", sessionId: "A" }));
    await act(async () =>
      Array.from(element.querySelectorAll("button"))
        .find((b) => b.textContent.includes("chosen"))!
        .click(),
    );
    expect(open.mock.calls[0][0].detail).toContain('"uuid":"uuid"');
    expect(element.querySelector("input")).toBeNull();
    await act(async () => events.onmessage({ type: "prepare", sessionId: "A", sample: "timed" }));
    await act(async () => events.onmessage({ type: "session", sessionId: "A" }));
    bridge.run.mockImplementationOnce(async (_name, _input, _review, _target, report) => {
      report({ title: "First", status: "failed", tool: "classify_canvas", reason: "Invalid range", durationMs: 2 });
      throw new Error("Invalid range");
    });
    await act(async () =>
      events.onmessage({ type: "tool", id: "classify", sessionId: "A", name: "classify_canvas", input: {} }),
    );
    const locate = vi.fn(async () => undefined);
    const undo = vi.fn(async () => undefined);
    bridge.run.mockImplementationOnce(async (_name, _input, _review, _target, report) => {
      report({ title: "First", status: "ok", tool: "edit_nodes", count: 3, durationMs: 19, locate, undo });
      return { updated: 3 };
    });
    await act(async () =>
      events.onmessage({ type: "tool", id: "receipt", sessionId: "A", name: "edit_nodes", input: {} }),
    );
    expect(element.textContent).toContain("19 ms");
    await act(async () => events.onmessage({ type: "settled", sessionId: "A", sample: "stale", elapsed: "42" }));
    expect(element.textContent).not.toContain("aiTools.metrics");
    const stop = () => element.querySelector('[aria-label="aiTools.stopNative"]');
    expect(stop()).not.toBeNull();
    await act(async () => events.onmessage({ type: "settled", sessionId: "A", sample: "timed", elapsed: "142" }));
    expect(element.textContent).toContain("aiTools.metrics");
    expect(element.querySelector("details")?.textContent).toContain("Invalid range");
    expect(element.querySelector("details")?.open).toBe(false);
    expect(stop()).toBeNull();
    await act(async () => events.onmessage({ type: "conversation", sessionId: "B" }));
    expect(element.textContent).not.toContain("19 ms");
    expect(element.textContent).not.toContain("Invalid range");
    await act(async () => events.onmessage({ type: "conversation", sessionId: "A" }));
    expect(stop()).toBeNull();
    await act(async () => events.onmessage({ type: "prepare", sessionId: "A", sample: "next" }));
    await act(async () => events.onmessage({ type: "session", sessionId: "A" }));
    await act(async () => events.onmessage({ type: "settled", sessionId: "A", sample: "timed", elapsed: "221" }));
    expect(stop()).not.toBeNull();
    await act(async () => element.querySelector<HTMLButtonElement>('[aria-label="aiTools.locate"]')!.click());
    expect(locate).toHaveBeenCalledOnce();
    await act(async () =>
      Array.from(element.querySelectorAll("button"))
        .find((b) => b.textContent === "aiTools.undo")!
        .click(),
    );
    expect(undo).toHaveBeenCalledOnce();
    expect(element.textContent).not.toContain("19 ms");
  } finally {
    window.removeEventListener("flux-open-harness", open);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("sends live widths and a newer release even if older replies are still pending", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let sync!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        sync = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(800, 140, 400, 500));
  const container = document.createElement("div");
  container.dataset.harnessPane = "";
  const root = createRoot(container);
  bridge.invoke.mockClear();
  try {
    await act(async () => root.render(<HarnessPanel visible request={{}} close={vi.fn()} />));
    const events = bridge.invoke.mock.calls[0][1].events as { onmessage: (event: unknown) => void };
    await act(async () => events.onmessage({ type: "ready", version: "0.3.0-rc.5" }));
    bridge.invoke.mockClear();
    let complete!: () => void;
    bridge.invoke.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        }),
    );
    await act(async () => {
      container.dataset.liveResize = "";
    });
    rect.mockReturnValue(new DOMRect(745.6, 140, 454.4, 500));
    sync();
    sync();
    expect(bridge.invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["harness_resize", "harness_resize"]);
    const bounds = { x: 746, y: 140, width: 454, height: 500 };
    expect(bridge.invoke).toHaveBeenLastCalledWith("harness_resize", {
      bounds: { ...bounds, dragging: true },
      sequence: 2,
    });
    await act(async () => {
      delete container.dataset.liveResize;
    });
    expect(bridge.invoke).toHaveBeenLastCalledWith("harness_resize", { bounds, sequence: 3 });
    await act(async () => complete());
    expect(bridge.invoke).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it("preloads a hidden view without checking for updates and reuses it on first open", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(800, 140, 400, 500));
  bridge.invoke.mockClear();
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<HarnessPanel visible={false} request={{}} close={vi.fn()} />));
    const events = bridge.invoke.mock.calls[0][1].events as { onmessage: (event: unknown) => void };
    await act(async () => events.onmessage({ type: "ready", version: "0.3.0-rc.5" }));
    expect(bridge.invoke).toHaveBeenCalledWith(
      "harness_view",
      expect.objectContaining({ bounds: null, preload: true }),
    );
    expect(bridge.invoke.mock.calls.some(([cmd]) => cmd === "harness_check")).toBe(false);
    await act(async () => root.render(<HarnessPanel visible request={{}} close={vi.fn()} />));
    expect(bridge.invoke.mock.calls.filter(([cmd]) => cmd === "harness_start")).toHaveLength(1);
    expect(bridge.invoke).toHaveBeenCalledWith(
      "harness_view",
      expect.objectContaining({ bounds: { x: 800, y: 140, width: 400, height: 500 }, resizeOnly: false }),
    );
    await act(async () => events.onmessage({ type: "session", sessionId: "background" }));
    await act(async () => root.render(<HarnessPanel visible={false} request={{}} close={vi.fn()} />));
    bridge.run.mockResolvedValueOnce({ updated: 2 });
    await act(async () =>
      events.onmessage({
        type: "tool",
        id: "bg",
        sessionId: "background",
        name: "edit_table",
        input: {},
      }),
    );
    expect(bridge.invoke).toHaveBeenCalledWith("harness_reply", {
      id: "bg",
      result: { content: [{ type: "text", text: '{"updated":2}' }] },
    });
    bridge.run.mockResolvedValueOnce({
      projectId: "A",
      screenshot: { base64: "image", mimeType: "image/png", width: 10 },
    });
    await act(async () =>
      events.onmessage({
        type: "tool",
        id: "shot",
        sessionId: "background",
        name: "flux_context",
        input: { include: ["screenshot"] },
      }),
    );
    expect(bridge.invoke).toHaveBeenCalledWith("harness_reply", {
      id: "shot",
      result: {
        content: [
          { type: "text", text: '{"projectId":"A","screenshot":{"width":10}}' },
          { type: "image", data: "image", mimeType: "image/png" },
        ],
      },
    });
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("keeps a cold-start draft editable and transfers it only on request", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  bridge.invoke.mockClear();
  const container = document.createElement("div");
  const root = createRoot(container);
  const transfer = vi.fn();
  window.addEventListener("flux-open-harness", transfer);
  try {
    await act(async () => root.render(<HarnessPanel visible request={{}} close={vi.fn()} />));
    const draft = container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft, "test prompt");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const events = bridge.invoke.mock.calls[0][1].events as { onmessage: (event: unknown) => void };
    await act(async () => events.onmessage({ type: "ready", version: "0.3.0-rc.5" }));
    expect(container.querySelector("textarea")!.value).toBe("test prompt");
    expect(transfer).not.toHaveBeenCalled();
    await act(async () =>
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "aiTools.transferDraft")!
        .click(),
    );
    expect(transfer.mock.calls[0][0].detail).toBe("test prompt");
  } finally {
    window.removeEventListener("flux-open-harness", transfer);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the current session running until the downloaded release is explicitly selected", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  bridge.invoke.mockClear().mockImplementation(async (command) => {
    if (command === "harness_check") return { latest: "0.3.0-rc.5", next: "0.4.0-rc.1" };
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const starts = () => bridge.invoke.mock.calls.filter(([command]) => command === "harness_start");
  const click = async (key: string) =>
    act(async () => {
      Array.from(document.querySelectorAll("button"))
        .find((button) => button.textContent === "aiTools." + key)!
        .click();
    });
  try {
    await act(async () => root.render(<HarnessPanel visible request={{}} close={vi.fn()} />));
    const events = starts()[0][1].events as { onmessage: (event: unknown) => void };
    await act(async () => events.onmessage({ type: "ready", version: "0.3.0-rc.5" }));
    expect(bridge.invoke).toHaveBeenCalledWith("harness_check", { current: "0.3.0-rc.5" });
    expect(container.textContent).not.toContain("aiTools.check");
    expect(container.textContent).not.toContain("0.3.0-rc.5");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => events.onmessage({ type: "updates" }));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("0.3.0-rc.5");
    await click("check");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("0.4.0-rc.1");
    await click("install");
    expect(bridge.invoke).toHaveBeenCalledWith("harness_install", { release: "0.4.0-rc.1" });
    expect(starts()).toHaveLength(1);
    await click("restartAI");
    expect(starts()[1][1].release).toBe("0.4.0-rc.1");
    const candidate = starts()[1][1].events as typeof events;
    await act(async () => candidate.onmessage({ type: "error", code: "exit" }));
    await click("retry");
    expect(starts()[2][1].release).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    bridge.invoke.mockReset().mockResolvedValue(undefined);
  }
});
