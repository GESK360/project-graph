import { Channel, invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { Bot, Copy, Download, LocateFixed, LoaderCircle, RefreshCw, RotateCw, Square, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import type { HarnessConversations, HarnessReceipt } from "@/core/service/dataManageService/aiEngine/FluxHarness";
import { insertReference, type HarnessReference } from "@/core/service/dataManageService/aiEngine/HarnessReferences";
import { toolResult } from "@/core/service/dataManageService/aiEngine/HarnessToolResult";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Textarea } from "./ui/textarea";

type HarnessEvent =
  | { type: "external"; url: string }
  | { type: "updates" }
  | { type: "starting" | "ready"; version: string }
  | { type: "error"; code: string }
  | {
      type: "conversation" | "prepare" | "session" | "mention" | "settled";
      sessionId: string;
      turnId?: string;
      refs?: string;
      sample?: string;
      elapsed?: string;
    }
  | { type: "tool"; id: string; sessionId: string; turnId?: string; name: string; input: Record<string, unknown> };

type Review = { operation: string; details: string; finish: (accept: boolean) => void };
type ViewBounds = { x: number; y: number; width: number; height: number; dragging?: true };
type ViewUpdate = { bounds: ViewBounds | null; request: { draft?: string } };
type Releases = { latest: string; next?: string; update?: string };
type Measurement = {
  controller?: AbortController;
  token: string;
  start: number;
  calls: number;
  failures: { step: number; tool: string; reason?: string }[];
  retries: number;
  failedTools: Set<string>;
  firstFrame?: number;
  elapsed?: number;
};

function HarnessUpdates({
  version,
  visible,
  restart,
  open,
  setOpen,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  version: string;
  visible: boolean;
  restart: (release: string) => void;
}) {
  const { t } = useTranslation("ribbon");
  const [tags, setTags] = useState<Releases>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const [installing, setInstalling] = useState<string>();
  const [staged, setStaged] = useState<string>();
  const inFlight = useRef(false);

  async function check() {
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    try {
      setTags(await invoke<Releases>("harness_check", { current: version }));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
      inFlight.current = false;
    }
  }

  useEffect(() => {
    if (!visible || staged || installing) return;
    void check();
    const timer = window.setInterval(check, 6 * 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [visible, staged, installing]);

  async function install(release: string) {
    setInstalling(release);
    try {
      await invoke("harness_install", { release });
      setStaged(release);
    } catch {
      toast.error(t("aiTools.installFailed"));
    } finally {
      setInstalling(undefined);
    }
  }

  return (
    <Dialog open={open && visible} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>DeepSeek Harness · {t("aiTools.versions")}</DialogTitle>
          <DialogDescription>
            v{version} · {t("aiTools.current")}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          {!staged && (
            <Button
              className="self-start"
              variant="outline"
              size="sm"
              disabled={checking || !!installing}
              onClick={check}
            >
              <RefreshCw className={checking ? "size-3 animate-spin" : "size-3"} />
              {t("aiTools.check")}
            </Button>
          )}
          {failed && (
            <span role="status" className="text-destructive">
              {t("aiTools.checkFailed")}
            </span>
          )}
          {staged ? (
            <>
              <span>{t("aiTools.restartHint", { version: staged })}</span>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" onClick={() => setOpen(false)}>
                  {t("aiTools.cancel")}
                </Button>
                <Button size="sm" onClick={() => restart(staged)}>
                  {t("aiTools.restartAI")}
                </Button>
              </div>
            </>
          ) : (
            tags &&
            (["latest", "next"] as const).map((channel) => {
              const release = tags[channel];
              if (!release) return null;
              return (
                <div key={channel} className="flex items-center justify-between gap-2">
                  <span>
                    {t(`aiTools.${channel}`)} · v{release}
                  </span>
                  {version === release ? (
                    <span className="text-muted-foreground">{t("aiTools.current")}</span>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={!!installing || checking || failed}
                      onClick={() => install(release)}
                    >
                      {installing === release ? (
                        <LoaderCircle className="size-3 animate-spin" />
                      ) : (
                        <Download className="size-3" />
                      )}
                      {installing === release ? t("aiTools.installing") : t("aiTools.install")}
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ReferencePicker({ items, close }: { items: HarnessReference[]; close: () => void }) {
  const { t } = useTranslation("ribbon");
  const [query, setQuery] = useState("");
  const shown = items
    .filter((item) =>
      (t(`aiTools.kinds.${item.kind}`) + " " + item.label).toLowerCase().includes(query.toLowerCase().trim()),
    )
    .slice(0, 60);
  const choose = (item: HarnessReference) => {
    close();
    insertReference(item);
  };
  return (
    <div
      className="flex h-full flex-col gap-2 p-2 text-xs"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") close();
      }}
    >
      <div className="flex gap-1">
        <input
          autoFocus
          aria-label={t("aiTools.mention")}
          placeholder={t("aiTools.mention")}
          className="border-input min-w-0 flex-1 rounded border px-2"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && e.key === "Enter" && shown.length === 1) choose(shown[0]);
          }}
        />
        <Button size="icon" variant="ghost" aria-label={t("aiTools.close")} onClick={close}>
          <X />
        </Button>
      </div>
      <div className="overflow-auto">
        {!shown.length && <p className="text-muted-foreground p-2">{t("aiTools.noMatch")}</p>}
        {shown.map((item, i) => (
          <button
            type="button"
            key={i}
            title={item.label}
            className="hover:bg-accent flex w-full items-baseline gap-2 rounded px-2 py-1.5 text-left"
            onClick={() => choose(item)}
          >
            <span className="text-muted-foreground shrink-0">{t(`aiTools.kinds.${item.kind}`)}</span>
            <span className="break-all">{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export default function HarnessPanel({
  visible,
  request,
  close,
}: {
  visible: boolean;
  request: { draft?: string };
  close: () => void;
}) {
  const { t } = useTranslation("ribbon");
  const [status, setStatus] = useState<"preparing" | "starting" | "ready" | "error">("preparing");
  const [version, setVersion] = useState<string>();
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const release = useRef<string | undefined>(undefined);
  const [retry, setRetry] = useState(0);
  const [review, setReview] = useState<Review>();
  const [running, setRunning] = useState<{ title: string; tool: string; controller: AbortController }>();
  const [picker, setPicker] = useState<{ id: string; items: HarnessReference[] }>();
  const [receipts, setReceipts] = useState<
    {
      session: string;
      step: number;
      result: HarnessReceipt;
      sample?: string;
      metrics?: Measurement & { elapsed: number };
    }[]
  >([]);
  const [progress, setProgress] = useState("");
  const [step, setStep] = useState(0);
  const openReferences = async (id: string) => {
    const sessions = conversations.current;
    if (!sessions || !id) return;
    try {
      const items = await sessions.references(id);
      if (sessions === conversations.current) setPicker({ id, items });
    } catch (error) {
      toast.error(String(error));
    }
  };
  const conversations = useRef<HarnessConversations | undefined>(undefined);
  const [binding, setBinding] = useState<ReturnType<HarnessConversations["selection"]>>();
  const { t: tTable } = useTranslation("stageTable");
  const scopeLabel =
    binding?.mode &&
    tTable(
      (
        {
          current_doc: "scope.currentDoc",
          current_folder: "scope.currentFolder",
          workspace: "scope.allWorkspace",
          fullscreen: "workspaceTab.title",
        } as const
      )[binding.mode],
    );
  const finished = useRef(new WeakSet<AbortController>());
  const task = running ?? (binding?.task && !finished.current.has(binding.task.controller) ? binding.task : undefined);
  const last = receipts.find((item) => item.session === binding?.id);
  const result = last?.result;
  const metrics = last?.metrics;
  const summary =
    metrics &&
    t("aiTools.metrics", {
      calls: metrics.calls,
      failures: metrics.failures.length,
      retries: metrics.retries,
      elapsed: metrics.elapsed,
      frame: metrics.firstFrame ?? "—",
      tail:
        metrics.firstFrame !== undefined && metrics.elapsed >= metrics.firstFrame
          ? metrics.elapsed - metrics.firstFrame
          : "—",
    });
  const choosing = picker && picker.id === binding?.id && !review && visible;
  useEffect(() => setPicker(undefined), [binding?.id, binding?.fixed, visible, retry]);
  const [copiable, setCopiable] = useState(request.draft);
  const [startupDraft, setStartupDraft] = useState("");
  const [writing, setWriting] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const lastRequest = useRef<typeof request | undefined>(undefined);
  const view = useRef<{
    pending?: ViewUpdate;
    resizing: Set<Promise<void>>;
    sequence: number;
    busy: boolean;
    shown: boolean;
    created: boolean;
  }>({
    resizing: new Set(),
    sequence: 0,
    busy: false,
    shown: false,
    created: false,
  });
  const isVisible = useRef(visible);
  isVisible.current = visible;
  useEffect(() => setCopiable(request.draft), [request]);

  const restart = (target?: string) => {
    setUpdatesOpen(false);
    release.current = target;
    setVersion(undefined);
    setStatus("preparing");
    setRetry((v) => v + 1);
  };

  useEffect(() => {
    let disposed = false;
    let queue = Promise.resolve();
    let executing: AbortController | undefined;
    let unsubscribe: (() => void) | undefined;
    setBinding(undefined);
    setRunning(undefined);
    setReceipts([]);
    const samples = new Map<string, Measurement>();
    const measure = (id: string, token = "") => {
      const value: Measurement = {
        token,
        start: performance.now(),
        calls: 0,
        failures: [],
        failedTools: new Set(),
        retries: 0,
      };
      samples.set(id, value);
      if (samples.size > 64) samples.delete(samples.keys().next().value!);
      return value;
    };
    const start = async () => {
      const { harnessCatalog, runHarnessTool, HarnessConversations } =
        await import("@/core/service/dataManageService/aiEngine/FluxHarness");
      if (disposed) return;
      const sessions = new HarnessConversations(window.localStorage);
      conversations.current = sessions;
      let selected = "";
      const refresh = () => setBinding(sessions.selection(selected));
      refresh();
      unsubscribe = sessions.subscribe(refresh);
      const events = new Channel<HarnessEvent>();
      events.onmessage = (event) => {
        if (disposed) return;
        if (event.type === "external") {
          if (isVisible.current && /^https?:\/\//i.test(event.url))
            void openExternal(event.url).catch((error) => toast.error(String(error)));
          return;
        }
        if (event.type === "updates") {
          if (isVisible.current) setUpdatesOpen(true);
          return;
        }
        if (event.type === "mention") {
          if (event.sessionId === selected) void openReferences(selected);
          return;
        }
        if (event.type === "settled") {
          const sample = samples.get(event.sessionId);
          const elapsed = Number(event.elapsed);
          if (sample && sample.token === event.sample && elapsed > 0 && Number.isFinite(elapsed)) {
            if (sample.controller) finished.current.add(sample.controller);
            sample.elapsed = elapsed;
            const metrics = { ...sample, failures: [...sample.failures], elapsed };
            setReceipts((previous) =>
              previous.map((item) =>
                item.session === event.sessionId && item.sample === sample.token ? { ...item, metrics } : item,
              ),
            );
          }
          return;
        }
        if (event.type === "conversation" || event.type === "prepare" || event.type === "session") {
          if (event.type === "conversation") selected = event.sessionId;
          else if (event.type === "prepare") {
            measure(event.sessionId, event.sample);
            sessions.prepare(event.sessionId, event.refs ?? "");
          } else {
            const pending = samples.get(event.sessionId);
            const sample = !pending || pending.controller || pending.elapsed ? measure(event.sessionId) : pending;
            sample.controller = sessions.start(event.sessionId, event.turnId);
          }
          refresh();
          return;
        }
        if (event.type !== "tool") {
          if (event.type === "ready") {
            view.current.created = false;
            setVersion(event.version);
          }
          setStatus(event.type);
          return;
        }
        const local = event.id.startsWith("local:");
        const sample = local ? undefined : samples.get(event.sessionId);
        const index = sample ? ++sample.calls : 1;
        const record = (result: HarnessReceipt) => {
          if (disposed) return;
          if (sample) {
            if (sample.failedTools.delete(event.name)) sample.retries++;
            if (result.status === "failed") {
              sample.failures.push({ step: index, tool: event.name, reason: result.reason });
              sample.failedTools.add(event.name);
            }
            if (
              result.status === "ok" &&
              result.count &&
              sample.firstFrame === undefined &&
              document.visibilityState === "visible"
            ) {
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  sample.firstFrame ??= Math.round(performance.now() - sample.start);
                }),
              );
            }
          }
          setReceipts((previous) => {
            const prior = previous.find((item) => item.session === event.sessionId);
            if (
              index > 1 &&
              prior?.sample === sample?.token &&
              prior?.result.undo &&
              result.status === "ok" &&
              result.count === undefined &&
              /^(flux_context|get_|table_query_rows|capture_canvas_image)/.test(event.name)
            )
              return previous;
            return [
              { session: event.sessionId, step: index, result, sample: sample?.token },
              ...previous.filter((item) => item.session !== event.sessionId),
            ].slice(0, 8);
          });
        };
        let target: ReturnType<HarnessConversations["capture"]>;
        try {
          target = sessions.capture(event.sessionId, local, event.turnId, event.name);
        } catch (error) {
          record({
            tool: event.name,
            title: sessions.selection(event.sessionId).title ?? "Flux Graph",
            durationMs: 0,
            time: Date.now(),
            status: "failed",
            reason: String(error),
          });
          void invoke("harness_reply", {
            id: event.id,
            result: {
              isError: true,
              content: [{ type: "text", text: String(error) }],
            },
          }).catch(() => setStatus("error"));
          return;
        }
        if (local) refresh();
        const deadline = Date.now() + 100000;
        queue = queue
          .then(async () => {
            if (disposed) return;
            let result;
            const controller = target?.controller ?? new AbortController();
            executing = controller;
            const live: NonNullable<HarnessReceipt["steps"]> = [];
            const progressTimer = window.setInterval(() => {
              if (live.length) setProgress(live.filter((s) => s.status === "ok").length + " / " + live.length);
            }, 200);
            const timeout = window.setTimeout(() => controller.abort(), Math.max(0, deadline - Date.now()));
            try {
              if (Date.now() >= deadline) throw new Error("Flux Graph request timed out");
              if (!target && !["edit_settings", "app_settings", "edit_sidebar", "shortcuts"].includes(event.name))
                throw new Error("会话未绑定画布。请打开画布后在会话中发消息。");
              if (!target && event.input.toCanvas) throw new Error("请先指定画布。");
              setRunning({ controller, title: target?.title ?? "Flux Graph", tool: event.name });
              setStep(index);
              result = toolResult(
                await runHarnessTool(
                  event.name,
                  event.input,
                  (operation, details, edges) =>
                    new Promise<boolean>((resolve) => {
                      if (disposed || controller.signal.aborted) return resolve(false);
                      const cancel = () => finish(false);
                      const finish = (approved: boolean) => {
                        controller.signal.removeEventListener("abort", cancel);
                        setReview(undefined);
                        resolve(
                          approved &&
                            !disposed &&
                            !controller.signal.aborted &&
                            isVisible.current &&
                            Date.now() < deadline,
                        );
                      };
                      controller.signal.addEventListener("abort", cancel, { once: true });
                      if (edges) {
                        const summary = t(`aiTools.edgeReview.${edges.scope}`, { amount: edges.count });
                        details = [summary, details, t("aiTools.edgeReview.undo")].filter(Boolean).join("\n\n");
                      }
                      const showTitle =
                        target && event.name !== "edit_settings" && !details.startsWith(target.title + "\n");
                      setReview({
                        operation,
                        details: showTitle && target ? target.title + "\n" + details : details,
                        finish,
                      });
                    }),
                  target || undefined,
                  record,
                  live,
                ),
                event.name,
              );
            } catch (error) {
              result = {
                isError: true,
                content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
              };
            } finally {
              window.clearTimeout(timeout);
              window.clearInterval(progressTimer);
              if (!disposed) setProgress("");
              executing = undefined;
              if (!disposed) {
                setRunning(undefined);
                refresh();
              }
            }
            if (!disposed) await invoke("harness_reply", { id: event.id, result });
          })
          .catch(() => setStatus("error"));
      };
      await invoke("harness_start", { tools: harnessCatalog(), events, release: release.current });
    };
    void start().catch(() => {
      if (!disposed) setStatus("error");
    });
    return () => {
      disposed = true;
      executing?.abort();
      unsubscribe?.();
      conversations.current = undefined;
    };
  }, [retry]);

  useEffect(() => {
    if (status !== "starting" && status !== "preparing") return;
    const timeout = window.setTimeout(() => setStatus("error"), status === "preparing" ? 24 * 60 * 1000 : 120000);
    return () => window.clearTimeout(timeout);
  }, [status]);

  useEffect(() => {
    if (!task || visible || status !== "ready" || review || task.controller.signal.aborted) return;
    const notice = toast(task.title ?? "Flux Graph", {
      description: running?.tool,
      action: { label: t("aiTools.stopNative"), onClick: () => task.controller.abort() },
      duration: running ? Infinity : 12000,
    });
    return () => {
      toast.dismiss(notice);
    };
  }, [task, running, visible, status, review, t]);

  useEffect(() => {
    if (status !== "ready") review?.finish(false);
    else if (review && !visible) {
      const notice = toast(t("aiTools.review"), {
        description: review.details.split("\n")[0],
        action: {
          label: t("aiTools.harness"),
          onClick: () => window.dispatchEvent(new CustomEvent("flux-open-harness")),
        },
        cancel: { label: t("aiTools.stopNative"), onClick: () => running?.controller.abort() },
        duration: Infinity,
      });
      return () => {
        toast.dismiss(notice);
      };
    }
  }, [review, status, visible, running, t]);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element || status !== "ready") return;
    let previous = "";
    const detail = "[data-image-lightbox], [data-dashboard-chart-dialog]";
    const blocking = detail + ', [role="dialog"], [role="alertdialog"]';
    const menus = '[role="menu"][data-state="open"]:not([data-canvas-menu])';
    async function flush() {
      const state = view.current;
      if (state.busy) return;
      state.busy = true;
      try {
        if (state.resizing.size) await Promise.all(state.resizing);
        // ResizeObserver can outpace native IPC. Only the most recent rectangle is useful.
        while (state.pending) {
          const { bounds, request: next } = state.pending;
          state.pending = undefined;
          const preload = !bounds && !state.created && !isVisible.current;
          if (!bounds && !state.shown && !preload) continue;
          const draft = bounds && lastRequest.current !== next ? next.draft : undefined;
          await invoke<void>("harness_view", {
            bounds,
            draft,
            resizeOnly: Boolean(bounds && state.shown),
            ...(preload ? { preload: true } : {}),
            ...(!bounds && state.shown && document.querySelector(detail) ? { focusParent: true } : {}),
          });
          state.created = true;
          state.shown = Boolean(bounds);
          element?.toggleAttribute("data-harness-shown", state.shown);
          if (bounds) lastRequest.current = next;
        }
      } catch {
        state.pending = undefined;
        setStatus("error");
      } finally {
        state.busy = false;
      }
    }
    function updateView(bounds: ViewBounds | null) {
      const key = JSON.stringify(bounds);
      if (previous === key) return;
      previous = key;
      const state = view.current;
      // Send the release immediately as well. Older frames cannot override its sequence.
      const live = bounds?.dragging || state.resizing.size > 0;
      if (bounds && live && state.shown && !state.busy && lastRequest.current === request && state.resizing.size < 12) {
        const move = invoke<void>("harness_resize", { bounds, sequence: ++state.sequence })
          .catch(() => setStatus("error"))
          .finally(() => state.resizing.delete(move));
        state.resizing.add(move);
        return;
      }
      state.pending = { bounds, request };
      void flush();
    }
    if (!visible || review || choosing) {
      updateView(null);
      return;
    }
    const pane = element.closest("[data-harness-pane]");
    const sync = () => {
      const { x, y, width, height } = element.getBoundingClientRect();
      // The native child view sits above DOM portals. On narrow windows, leave room
      // below the overlapping part of a ribbon menu without hiding the whole chat.
      let top = y;
      for (const menu of document.querySelectorAll(menus)) {
        const rect = (menu.closest("[data-radix-popper-content-wrapper]") ?? menu).getBoundingClientRect();
        if (rect.right <= x || rect.left >= x + width || rect.bottom <= y || rect.top >= y + height) continue;
        if (!menu.hasAttribute("data-ribbon-menu")) return updateView(null);
        top = Math.max(top, Math.ceil(rect.bottom));
      }
      updateView(
        document.querySelector(blocking) || width < 1 || y + height - top < 1
          ? null
          : {
              x: Math.round(x),
              y: Math.round(top),
              width: Math.round(x + width) - Math.round(x),
              height: Math.round(y + height - top),
              ...(pane?.hasAttribute("data-live-resize") ? { dragging: true as const } : {}),
            },
      );
    };
    const resize = new ResizeObserver(sync);
    resize.observe(element);
    const menuPosition = new MutationObserver(sync);
    const trackMenus = () => {
      menuPosition.disconnect();
      for (const menu of document.querySelectorAll(menus)) {
        const wrapper = menu.closest("[data-radix-popper-content-wrapper]");
        if (wrapper) menuPosition.observe(wrapper, { attributes: true, attributeFilter: ["style"] });
      }
      sync();
    };
    // Release may keep the last width, so ResizeObserver alone cannot end the drag.
    const drag = new MutationObserver(sync);
    if (pane) drag.observe(pane, { attributes: true, attributeFilter: ["data-live-resize"] });
    const overlays = new MutationObserver((records) => {
      const selector = detail + ',[role="dialog"],[role="alertdialog"],[role="menu"]';
      if (
        records.some((record) =>
          record.type === "attributes"
            ? record.attributeName !== "data-state" ||
              (record.target instanceof Element && record.target.matches(selector))
            : [...record.addedNodes, ...record.removedNodes].some(
                (node) => node instanceof Element && (node.matches(selector) || node.querySelector(selector)),
              ),
        )
      )
        trackMenus();
    });
    overlays.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "data-state", "data-image-lightbox", "data-dashboard-chart-dialog", "data-canvas-menu"],
    });
    window.addEventListener("resize", sync);
    trackMenus();
    return () => {
      window.removeEventListener("resize", sync);
      overlays.disconnect();
      menuPosition.disconnect();
      drag.disconnect();
      resize.disconnect();
      updateView(null);
    };
  }, [status, visible, request, review, choosing]);

  return (
    <div className="flex size-full min-h-0 flex-col">
      <header className="border-border flex h-10 shrink-0 items-center gap-2 border-b px-2">
        <button
          type="button"
          aria-label={t("aiTools.versions")}
          title={t("aiTools.versions")}
          disabled={!version}
          onClick={() => setUpdatesOpen(true)}
        >
          <Bot className="text-primary size-4 shrink-0" />
        </button>
        <strong className="max-w-[38%] truncate text-sm">DeepSeek Harness</strong>
        <select
          aria-label={t("aiTools.chooseCanvas")}
          title={t("aiTools.chooseCanvas")}
          className="bg-background text-primary border-border h-7 min-w-0 flex-1 truncate rounded border px-1 text-xs"
          value={binding?.closed ? "closed" : (binding?.fixed ?? "")}
          disabled={!binding?.id || !!review}
          onChange={(event) => {
            const sessions = conversations.current;
            if (!binding?.id || !sessions) return;
            sessions.select(binding.id, event.currentTarget.value);
            setBinding(sessions.selection(binding.id));
          }}
        >
          {!binding?.fixed && (
            <option value="">
              {t("aiTools.followCanvas")} · {binding?.title ?? t("aiTools.unbound")}
            </option>
          )}
          <option value="global">{t("aiTools.globalScope")}</option>
          {binding?.closed && (
            <option value="closed" disabled>
              {t("aiTools.canvasClosed")} · {binding.title}
            </option>
          )}
          {binding?.options.map((tab) => (
            <option key={tab.id} value={tab.id}>
              {t("aiTools.boundCanvas")} · {tab.label}
            </option>
          ))}
        </select>
        {binding?.fixed && binding.fixed !== "global" && !binding.closed && (
          <Button
            size="icon"
            className="size-7"
            variant="ghost"
            aria-label={t("aiTools.focusCanvas")}
            title={t("aiTools.focusCanvas")}
            onClick={() => void conversations.current?.focus(binding.id)}
          >
            <LocateFixed />
          </Button>
        )}
        <Button
          size="icon"
          className="size-7"
          variant="ghost"
          aria-label={t("aiTools.mention")}
          title={t("aiTools.mention")}
          disabled={!binding?.id || !!review || binding.closed}
          onClick={() => binding && void openReferences(binding.id)}
        >
          @
        </Button>
        {task && !task.controller.signal.aborted && (
          <Button
            size="icon"
            className="size-7"
            variant="ghost"
            aria-label={t("aiTools.stopNative")}
            title={[t("aiTools.stopNative"), task.title, running?.tool].filter(Boolean).join(" · ")}
            onClick={() => {
              task.controller.abort();
              if (binding && conversations.current) setBinding(conversations.current.selection(binding.id));
            }}
          >
            <Square />
          </Button>
        )}
        <Button size="icon" className="size-7" variant="ghost" aria-label={t("aiTools.close")} onClick={close}>
          <X />
        </Button>
      </header>
      {running ? (
        <div className="flex items-center gap-2 px-2 py-1 text-xs" role="status">
          <LoaderCircle className="size-3 shrink-0 animate-spin" />
          <span className="truncate">
            {running.title} · {t("aiTools.step", { step })} ·{" "}
            {t(`aiTools.operations.${running.tool}`, { defaultValue: running.tool })}
          </span>
          {progress && <span className="ml-auto shrink-0 tabular-nums">{progress}</span>}
        </div>
      ) : (
        result &&
        !review &&
        !choosing && (
          <div role="status" className="bg-muted/50 max-h-32 shrink-0 overflow-auto px-2 py-1 text-xs">
            <div className="flex items-center gap-1">
              <span className="min-w-0 flex-1 truncate" title={result.title}>
                {result.title} · {t("aiTools.step", { step: last.step })} ·{" "}
                {t(`aiTools.operations.${result.tool}`, { defaultValue: result.tool })}
              </span>
              {result.locate && (
                <Button
                  size="icon"
                  className="size-6"
                  variant="ghost"
                  title={t("aiTools.locate")}
                  aria-label={t("aiTools.locate")}
                  onClick={() => void result.locate?.().catch((e) => toast.error(String(e)))}
                >
                  <LocateFixed />
                </Button>
              )}
              {result.undo && (
                <Button
                  size="sm"
                  className="h-6 px-1 text-xs"
                  variant="ghost"
                  onClick={async () => {
                    try {
                      await result.undo?.();
                      toast.success(t("aiTools.undone"));
                      setReceipts((items) => items.filter((item) => item !== last));
                    } catch (error) {
                      toast.error(String(error));
                    }
                  }}
                >
                  {t("aiTools.undo")}
                </Button>
              )}
              <Button
                size="icon"
                className="size-6"
                variant="ghost"
                aria-label={t("aiTools.close")}
                onClick={() => setReceipts((items) => items.filter((item) => item !== last))}
              >
                <X />
              </Button>
            </div>
            <div
              className={result.status === "failed" ? "text-destructive break-all" : "text-muted-foreground break-all"}
            >
              {t(`aiTools.result.${result.status}`)} · {result.durationMs} ms
              {result.count !== undefined && " · " + t("aiTools.amount", { count: result.count })}
              {result.skipped &&
                " · " +
                  t(result.tool === "edit_nodes" ? "aiTools.protected" : "aiTools.skipped", { count: result.skipped })}
              {result.reason && " · " + result.reason}
              {metrics &&
                (metrics.failures.length ? (
                  <details key={metrics.token}>
                    <summary className="cursor-pointer hover:underline">{summary}</summary>
                    {metrics.failures.map(({ step, tool, reason }) => (
                      <div className="pl-3" key={step}>
                        {t("aiTools.step", { step })} · {t(`aiTools.operations.${tool}`, { defaultValue: tool })} ·{" "}
                        {reason || t("aiTools.result.failed")}
                      </div>
                    ))}
                  </details>
                ) : (
                  <div>{summary}</div>
                ))}
              {result.steps
                ?.filter((s) => s.status !== "ok")
                .map((s, i) => (
                  <div key={i}>
                    {s.status} · {s.path || s.target || s.uuid}
                  </div>
                ))}
            </div>
          </div>
        )
      )}
      {scopeLabel && (
        <div className="text-muted-foreground truncate px-2 py-1 text-xs" data-harness-table-scope={binding?.mode}>
          {scopeLabel}
        </div>
      )}
      {version && (
        <HarnessUpdates
          version={version}
          visible={visible}
          restart={restart}
          open={updatesOpen}
          setOpen={setUpdatesOpen}
        />
      )}
      {copiable && (
        <div className="bg-muted/50 flex items-center gap-1 px-2 py-1">
          <span className="min-w-0 flex-1 truncate text-xs" title={copiable}>
            {copiable}
          </span>
          <Button
            size="icon"
            className="size-7"
            variant="ghost"
            aria-label={t("aiTools.copy")}
            onClick={async () => {
              await writeText(copiable);
              toast.success(t("aiTools.copied"));
            }}
          >
            <Copy />
          </Button>
          <Button
            size="icon"
            className="size-7"
            variant="ghost"
            aria-label={t("aiTools.close")}
            onClick={() => setCopiable(undefined)}
          >
            <X />
          </Button>
        </div>
      )}
      <div className="relative min-h-0 flex-1" ref={host}>
        {choosing ? (
          <ReferencePicker items={picker.items} close={() => setPicker(undefined)} />
        ) : review ? (
          <div className="flex h-full flex-col gap-4 p-4">
            <strong>{t("aiTools.review")}</strong>
            <span>{t(`aiTools.operations.${review.operation}`, { defaultValue: review.operation })}</span>
            <pre className="bg-muted overflow-auto rounded p-3 text-xs break-all whitespace-pre-wrap">
              {review.details}
            </pre>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => review.finish(false)}>
                {t("aiTools.cancel")}
              </Button>
              <Button onClick={() => review.finish(true)}>{t("aiTools.approve")}</Button>
            </div>
          </div>
        ) : (
          status !== "ready" && (
            <div
              role="status"
              className="text-muted-foreground flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm"
            >
              {status === "starting" || status === "preparing" ? (
                <>
                  <LoaderCircle className="size-5 animate-spin" />
                  {status === "preparing" ? t("aiTools.preparing") : t("aiTools.starting")}
                </>
              ) : (
                <>
                  {t("aiTools.failed")}
                  <Button variant="outline" size="sm" onClick={() => restart()}>
                    <RotateCw />
                    {t("aiTools.retry")}
                  </Button>
                </>
              )}
            </div>
          )
        )}
      </div>
      {!review && (status === "preparing" || status === "starting" || startupDraft || writing) && (
        <div className="shrink-0 space-y-2 p-3">
          <Textarea
            aria-label={t("aiTools.draftHint")}
            placeholder={t("aiTools.draftHint")}
            className="max-h-40 min-h-20 resize-none"
            value={startupDraft}
            onFocus={() => setWriting(true)}
            onBlur={() => setWriting(false)}
            onChange={(event) => setStartupDraft(event.target.value)}
            onKeyDown={(event) => event.stopPropagation()}
          />
          {startupDraft && (
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={status !== "ready" || !startupDraft.trim()}
                onClick={() => {
                  window.dispatchEvent(new CustomEvent("flux-open-harness", { detail: startupDraft }));
                  setStartupDraft("");
                }}
              >
                {t("aiTools.transferDraft")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
