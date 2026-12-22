import { useEffect, useState } from "react";
import { formatKeyBindSequenceToString } from "@/utils/keyDisplay";
import { KeyBindsUI, type UIKeyBind } from "./KeyBindsUI";

function formatActiveKeyBind(uiKeyBind?: UIKeyBind): string {
  if (!uiKeyBind || !uiKeyBind.isEnabled || !uiKeyBind.key.trim()) {
    return "";
  }
  return formatKeyBindSequenceToString(uiKeyBind.key, "+", ",");
}

export function useKeyBind(id: string): string {
  const [keyBind, setKeyBind] = useState<string>(() => formatActiveKeyBind(KeyBindsUI.getUIKeyBind(id)));

  useEffect(() => {
    setKeyBind(formatActiveKeyBind(KeyBindsUI.getUIKeyBind(id)));

    const unsubscribe = KeyBindsUI.onKeyBindChange(id, (uiKeyBind) => {
      setKeyBind(formatActiveKeyBind(uiKeyBind));
    });

    return () => {
      unsubscribe();
    };
  }, [id]);

  return keyBind;
}
