import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatEmacsKey, getChordKey } from "@/utils/emacs";
import { formatKeyBindSequence, formatSigalKeyForDisplay, getModifierDisplayTexts } from "@/utils/keyDisplay";
import { Check, Delete, Info } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * 绑定快捷键的组件
 * 非受控！！
 */
export default function KeyBind({
  defaultValue = "",
  onChange = () => {},
  isContinuous = false,
  onDraftChange,
  onChoosingChange,
}: {
  defaultValue?: string;
  onChange?: (value: string) => void;
  isContinuous?: boolean;
  onDraftChange?: (value: string) => void;
  onChoosingChange?: (choosing: boolean) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [value, setValue] = useState(defaultValue);
  const { t } = useTranslation("keyBinds");

  const endInputRef = useRef<() => void>(() => {});
  const pendingChordKey = useRef<KeyboardEvent | null>(null);
  const onChangeRef = useRef(onChange);
  const onDraftChangeRef = useRef(onDraftChange);
  const onChoosingChangeRef = useRef(onChoosingChange);
  onChangeRef.current = onChange;
  onDraftChangeRef.current = onDraftChange;
  onChoosingChangeRef.current = onChoosingChange;

  const handleKeyUp = useCallback((event: KeyboardEvent) => {
    if (event.code === pendingChordKey.current?.code) pendingChordKey.current = null;
  }, []);

  const clearPendingChordKey = useCallback(() => {
    pendingChordKey.current = null;
  }, []);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
      if (event.repeat || event.isComposing) return;
      if (isContinuous) {
        // 持续型：只允许单键，录入第一个键后立即完成
        const singleKey = formatEmacsKey(event);
        setValue(singleKey);
        // 延迟调用 endInput 确保 value 已更新
        setTimeout(() => {
          document.removeEventListener("keydown", handleKeyDown);
          document.removeEventListener("mousedown", handleMouseDown);
          document.removeEventListener("mouseup", handleMouseUp);
          document.removeEventListener("wheel", handleWheel);
          setChoosing(false);
          onChangeRef.current(singleKey);
        }, 0);
      } else {
        const previous = pendingChordKey.current;
        const key = getChordKey(event);
        const prefix =
          previous &&
          previous.ctrlKey === event.ctrlKey &&
          previous.altKey === event.altKey &&
          previous.shiftKey === event.shiftKey &&
          previous.metaKey === event.metaKey
            ? getChordKey(previous)
            : undefined;
        if (prefix && key && prefix !== key) {
          const chord = formatEmacsKey(event, prefix);
          setValue((prev) => [...prev.trim().split(/\s+/).slice(0, -1), chord].join(" "));
          pendingChordKey.current = null;
        } else {
          setValue((prev) => `${prev} ${formatEmacsKey(event)}`);
          pendingChordKey.current =
            key && (event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) ? event : null;
        }
      }
    },
    [isContinuous], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const handleMouseDown = useCallback((event: MouseEvent) => {
    pendingChordKey.current = null;
    event.preventDefault();
    event.stopPropagation();
    if (event.button !== 0) {
      setValue((prev) => `${prev} ${formatEmacsKey(event)}`);
    }
  }, []);

  const handleMouseUp = useCallback((event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleWheel = useCallback((event: WheelEvent) => {
    pendingChordKey.current = null;
    event.preventDefault();
    event.stopPropagation();
    setValue((prev) => `${prev} ${formatEmacsKey(event)}`);
  }, []);

  const startInput = useCallback(() => {
    clearPendingChordKey();
    document.addEventListener("keydown", handleKeyDown);
    if (!isContinuous) {
      document.addEventListener("keyup", handleKeyUp);
      window.addEventListener("blur", clearPendingChordKey);
    }
    document.addEventListener("mousedown", handleMouseDown);
    document.addEventListener("mouseup", handleMouseUp);
    document.addEventListener("wheel", handleWheel);
    setChoosing(true);
    setValue("");
  }, [clearPendingChordKey, handleKeyDown, handleKeyUp, handleMouseDown, handleMouseUp, handleWheel, isContinuous]);

  const endInputCallback = useCallback(() => {
    document.removeEventListener("keydown", handleKeyDown);
    document.removeEventListener("keyup", handleKeyUp);
    window.removeEventListener("blur", clearPendingChordKey);
    document.removeEventListener("mousedown", handleMouseDown);
    document.removeEventListener("mouseup", handleMouseUp);
    document.removeEventListener("wheel", handleWheel);
    setChoosing(false);
    onChangeRef.current(value.trim());
  }, [clearPendingChordKey, handleKeyDown, handleKeyUp, handleMouseDown, handleMouseUp, handleWheel, value]);

  useEffect(() => {
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", clearPendingChordKey);
      document.removeEventListener("mousedown", handleMouseDown);
      document.removeEventListener("mouseup", handleMouseUp);
      document.removeEventListener("wheel", handleWheel);
    };
  }, [clearPendingChordKey, handleKeyDown, handleKeyUp, handleMouseDown, handleMouseUp, handleWheel]);

  // 保持 ref 最新
  endInputRef.current = endInputCallback;

  useEffect(() => {
    onChoosingChangeRef.current?.(choosing);
  }, [choosing]);

  useEffect(() => {
    if (choosing) {
      onDraftChangeRef.current?.(value.trim());
    }
  }, [choosing, value]);

  return (
    <>
      {isContinuous && (
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="bg-accent text-accent-foreground flex cursor-help items-center gap-1 rounded px-1.5 py-0.5 text-xs">
              <Info size={12} />
              {t("continuousShortcut.title")}
            </span>
          </TooltipTrigger>
          <TooltipContent>
            <p>{t("continuousShortcutTooltip.description")}</p>
          </TooltipContent>
        </Tooltip>
      )}
      <Button onClick={startInput} variant={choosing ? "outline" : "default"} className="gap-0">
        {value
          ? formatKeyBindSequence(value.trim()).map((item, index) => (
              <span key={index} className="flex gap-1 font-bold not-first:before:content-[',_']">
                {item.modifiers.map((modifier, modIndex) => (
                  <span className="bg-card text-foreground rounded-sm px-1 font-semibold" key={modIndex}>
                    {modifier}
                  </span>
                ))}
                {item.key}
              </span>
            ))
          : t("none")}
      </Button>
      {choosing && !isContinuous && (
        <>
          <Button
            onClick={() => {
              setValue((v) => v.trim().split(" ").slice(0, -1).join(" "));
            }}
            size="icon"
          >
            <Delete />
          </Button>
          <Button onClick={endInputCallback} size="icon">
            <Check />
          </Button>
        </>
      )}
    </>
  );
}

/**
 * @deprecated 使用 @/utils/keyDisplay 中的函数替代
 */
export function RenderKey({ data }: { data: ReturnType<typeof import("@/utils/emacs").parseEmacsKey>[number] }) {
  const modifiers = getModifierDisplayTexts(data);
  const keyShow = formatSigalKeyForDisplay(data.key);
  return (
    <span className="flex gap-1 font-bold not-first:before:content-[',_']">
      {modifiers.map((modifier, index) => (
        <span className="bg-card text-foreground rounded-sm px-1 font-semibold" key={index}>
          {modifier}
        </span>
      ))}
      {data.key.startsWith("<") ? <MouseButton key_={data.key} /> : keyShow}
    </span>
  );
}

/**
 * @deprecated 使用 @/utils/keyDisplay 中的 getModifierDisplayTexts 替代
 */
export function Modifiers({
  modifiers,
}: {
  modifiers: {
    control: boolean;
    alt: boolean;
    shift: boolean;
    meta: boolean;
  };
}) {
  const mods = getModifierDisplayTexts(modifiers);
  return mods.map((modifier, index) => (
    <span className="bg-card text-foreground rounded-sm px-1 font-semibold" key={index}>
      {modifier}
    </span>
  ));
}

export function MouseButton({ key_ }: { key_: string }) {
  const button = key_.slice(1, -1);

  return <span>{button === "MWU" ? "鼠标滚轮向上" : button === "MWD" ? "鼠标滚轮向下" : `鼠标按键${button}`}</span>;
}
