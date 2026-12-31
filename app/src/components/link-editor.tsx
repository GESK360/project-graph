import { OverlayHost } from "@/components/overlay-host";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { Project } from "@/core/Project";
import { Settings } from "@/core/service/Settings";
import {
  applyLink,
  detectWebLink,
  normalizeLinkAddress,
  type LinkTarget,
} from "@/core/stage/stageObject/entity/TextLinks";
import { PathString } from "@/utils/pathString";
import { URI } from "vscode-uri";
import { readText } from "@tauri-apps/plugin-clipboard-manager";
import { open } from "@tauri-apps/plugin-shell";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import i18next from "i18next";

export async function openWebLink(address: string) {
  const url = normalizeLinkAddress(address);
  if (!url) {
    toast.warning(i18next.t("ribbon:invalidLink"));
    return;
  }
  try {
    if (/^(?:prg|flux):\/\//i.test(url)) {
      const { handleDeepLink } = await import("@/core/service/dataFileService/DeepLinkHandler");
      await handleDeepLink([url]);
      return;
    }
    if (PathString.isAbsolutePath(url)) {
      if (/\.prg$/i.test(url)) {
        const { onOpenFile } = await import("@/core/service/GlobalMenu");
        await onOpenFile(URI.file(url), "node-link");
        return;
      }
      if (
        /\.(exe|com|cmd|bat|ps1|vbs|vbe|js|jse|wsf|wsh|hta|msi|reg|lnk|url|scr|cpl|sh|command|app|desktop)[. ]*$/i.test(
          url,
        ) &&
        !(await Dialog.confirm(i18next.t("ribbon:confirmLocalProgram"), url))
      )
        return;
    }
    await open(url);
  } catch (error) {
    toast.error(String(error));
  }
}

export function openLinkEditor(project: Project, target: LinkTarget) {
  OverlayHost.open(<LinkEditor project={project} target={target} />);
}

export function LinkEditor({
  project,
  target,
  overlayId,
}: {
  project: Project;
  target: LinkTarget;
  overlayId?: string;
}) {
  const { t } = useTranslation("ribbon");
  const { node, range, url } = target;
  const [initial] = useState(node?.text);
  const [label, setLabel] = useState(range ? (initial?.slice(range.from, range.to) ?? "") : "");
  const [address, setAddress] = useState(url ?? "");
  const [source, setSource] = useState("");
  const [error, setError] = useState("");
  const readOnly = Settings.viewerMode || !!node?.nearestLockedAncestorSection;
  const close = () => {
    if (overlayId) OverlayHost.close(overlayId);
  };
  const detect = async () => {
    const result = detectWebLink(source.trim() || (await readText()));
    if (result.error) {
      setError(t(result.error));
      if (result.error === "multipleLinks") toast.warning(t("multipleLinks"));
      return;
    }
    if (!range || range.from === range.to) setLabel(result.label);
    setAddress(result.address);
    setError("");
  };
  const submit = () => {
    const normalized = normalizeLinkAddress(address);
    const unlink = !!url && !address.trim();
    if (!normalized && !unlink) {
      setError(t("invalidLink"));
      return;
    }
    if (node && (node.text !== initial || project.stageManager.get(node.uuid) !== node)) {
      setError(t("linkTargetChanged"));
      return;
    }
    applyLink(
      project,
      target,
      label.trim() ? label : unlink ? initial!.slice(range!.from, range!.to) : address.trim(),
      normalized ?? "",
    );
    close();
  };
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) close();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] min-w-0 grid-cols-1 gap-5 overflow-y-auto p-6 max-[420px]:p-4 sm:max-w-[420px]"
      >
        <DialogTitle className="text-sm">{url ? t("editLink") : t("newLink")}</DialogTitle>
        <form
          className="grid min-w-0 grid-cols-1 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!readOnly) submit();
          }}
        >
          {!readOnly && (
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 max-[380px]:grid-cols-1">
              <Textarea
                rows={2}
                className="field-sizing-fixed h-20 min-w-0 resize-none overflow-y-auto text-sm [overflow-wrap:anywhere]"
                placeholder={t("detectHint")}
                aria-label={t("detectHint")}
                value={source}
                onChange={(e) => setSource(e.target.value)}
              />
              <Button type="button" variant="secondary" onClick={() => void detect()}>
                {t("detectLink")}
              </Button>
            </div>
          )}
          <label className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-center gap-2 text-sm">
            {t("linkLabel")}
            <Input
              aria-label={t("linkLabel")}
              readOnly={readOnly}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          <label className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-center gap-2 text-sm">
            {t("link")}
            <Input
              aria-label={t("link")}
              readOnly={readOnly}
              value={address}
              placeholder={t("linkHint")}
              onChange={(e) => {
                setAddress(e.target.value);
                setError("");
              }}
            />
          </label>
          {error && (
            <div className="text-destructive text-sm" role="alert">
              {error}
            </div>
          )}
          <DialogFooter className="mt-3 min-w-0 flex-wrap gap-3">
            {url && (
              <Button type="button" variant="link" className="mr-auto px-0" onClick={() => openWebLink(address)}>
                {t("openLink")}
              </Button>
            )}
            <Button type="button" variant="secondary" className="min-w-20" onClick={close}>
              {t("linkCancel")}
            </Button>
            {!readOnly && (
              <Button type="submit" className="min-w-20 bg-[#1262ea] text-white hover:bg-[#0c51cd]">
                {t("linkConfirm")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
