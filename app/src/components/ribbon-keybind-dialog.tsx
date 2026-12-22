import { OverlayHost } from "@/components/overlay-host";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import KeyBind from "@/components/ui/key-bind";
import { Switch } from "@/components/ui/switch";
import { findKeyBindConflicts, KeyBindsUI } from "@/core/service/controlService/shortcutKeysEngine/KeyBindsUI";
import { allKeyBinds } from "@/core/service/controlService/shortcutKeysEngine/shortcutKeysRegister";
import { transEmacsKeyWinToMac } from "@/utils/emacs";
import { formatKeyBindSequenceToString } from "@/utils/keyDisplay";
import { isMac } from "@/utils/platform";
import { AlertCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

export interface RibbonKeybindDialogOptions {
  keybindId: string;
  label: string;
  description?: string;
}

export function openRibbonKeybindDialog(options: RibbonKeybindDialogOptions) {
  OverlayHost.open(<RibbonKeybindDialog {...options} />);
}

export function RibbonKeybindDialog({
  keybindId,
  label,
  description,
  overlayId,
}: RibbonKeybindDialogOptions & { overlayId?: string }) {
  const { t } = useTranslation("ribbon");
  const { t: tKeyBinds } = useTranslation("keyBinds");
  const current = KeyBindsUI.getUIKeyBind(keybindId);
  const meta = allKeyBinds.find((kb) => kb.id === keybindId);
  const [draftKey, setDraftKey] = useState(current?.key ?? "");
  const [isEnabled, setIsEnabled] = useState(current?.isEnabled ?? meta?.defaultEnabled !== false);
  const [isRecording, setIsRecording] = useState(false);
  const [resetCounter, setResetCounter] = useState(0);

  const conflicts = useMemo(() => {
    if (!isEnabled || !draftKey.trim()) return [];
    return findKeyBindConflicts(KeyBindsUI.getAllUIKeyBinds(), draftKey, keybindId, meta?.isContinuous);
  }, [draftKey, isEnabled, keybindId, meta?.isContinuous]);

  const close = () => {
    if (overlayId) OverlayHost.close(overlayId);
  };

  const handleResetDefault = () => {
    let defaultKey = meta?.defaultKey ?? "";
    if (isMac && defaultKey) {
      defaultKey = transEmacsKeyWinToMac(defaultKey);
    }
    setDraftKey(defaultKey);
    setIsRecording(false);
    setResetCounter((c) => c + 1);
  };

  const handleClear = () => {
    setDraftKey("");
    setIsRecording(false);
    setResetCounter((c) => c + 1);
  };

  const handleSave = async () => {
    await KeyBindsUI.updateOneUIKeyBind(keybindId, draftKey.trim(), isEnabled);
    close();
  };

  const resolvedDescription = description || tKeyBinds(`${keybindId}.description`, { defaultValue: "" });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="sm:max-w-[440px]"
        onEscapeKeyDown={(event) => {
          if (isRecording) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("shortcutDialogTitle", { label })}</DialogTitle>
          <DialogDescription>{resolvedDescription || label}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm font-medium">{t("shortcutKeyLabel")}</span>
            <div className="flex items-center gap-2">
              <KeyBind
                key={`${keybindId}-${resetCounter}`}
                defaultValue={draftKey}
                isContinuous={meta?.isContinuous}
                onChange={(value) => setDraftKey(value)}
                onDraftChange={(value) => setDraftKey(value)}
                onChoosingChange={setIsRecording}
              />
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">{t("shortcutEnabled")}</span>
            <Switch checked={isEnabled} onCheckedChange={setIsEnabled} />
          </div>

          {conflicts.length > 0 && (
            <div className="bg-primary/10 text-primary space-y-1 rounded-md px-3 py-2 text-xs" role="alert">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertCircle className="size-3.5 shrink-0" />
                {t("shortcutConflictHint", {
                  count: conflicts.length,
                  key: formatKeyBindSequenceToString(draftKey.trim(), "+", ","),
                })}
              </div>
              <ul className="list-disc space-y-0.5 pl-5 opacity-90">
                {conflicts.map((conflict) => (
                  <li key={conflict.id}>{tKeyBinds(`${conflict.id}.title`, { defaultValue: conflict.id })}</li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={handleResetDefault}>
              {t("shortcutResetDefault")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={handleClear}>
              {t("shortcutClear")}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={close}>
              {t("shortcutCancel")}
            </Button>
            <Button type="button" size="sm" onClick={() => void handleSave()}>
              {t("shortcutSave")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
