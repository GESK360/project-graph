import { invoke, isTauri } from "@tauri-apps/api/core";
import type { StageClipboardDocument } from "@/core/sqlite/V3Serializer";

export interface StageClipboardAttachmentBlob {
  data: ArrayBuffer;
  type: string;
}

export interface StageClipboardState {
  document: StageClipboardDocument;
  attachments: Record<string, StageClipboardAttachmentBlob>;
  expectedSystemText: string | null;
  expectedSystemKind: "text" | "image" | "none";
}

interface RustStageClipboardAttachment {
  id: string;
  mimeType: string;
  base64Data: string;
}

interface RustStageClipboardPayload {
  version: number;
  payloadJson: string;
  attachments: RustStageClipboardAttachment[];
  expectedSystemText: string | null;
  expectedSystemKind: "text" | "image" | "none";
}

const BASE64_CHUNK_SIZE = 0x8000;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(i, i + BASE64_CHUNK_SIZE);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function cloneClipboardState(state: StageClipboardState): StageClipboardState {
  const clonedAttachments: Record<string, StageClipboardAttachmentBlob> = {};
  for (const [id, info] of Object.entries(state.attachments)) {
    clonedAttachments[id] = {
      data: info.data.slice(0),
      type: info.type,
    };
  }
  return {
    document: structuredClone(state.document),
    attachments: clonedAttachments,
    expectedSystemText: state.expectedSystemText,
    expectedSystemKind: state.expectedSystemKind,
  };
}

/**
 * 独立于系统剪贴板之外的舞台剪贴板：
 * - 在 Tauri 桌面环境下通过 Rust `SharedStageClipboard` 实现跨标签页与跨窗口共享；
 * - 在非 Tauri / 单测环境下自动退化为内存剪贴板。
 */
export namespace VirtualClipboard {
  let memoryState: StageClipboardState | null = null;
  let pendingCopyPromise: Promise<void> | null = null;

  export function trackPendingCopy(promise: Promise<void>): void {
    const tracked = promise.finally(() => {
      if (pendingCopyPromise === tracked) {
        pendingCopyPromise = null;
      }
    });
    pendingCopyPromise = tracked;
  }

  export async function waitPendingCopy(): Promise<void> {
    if (pendingCopyPromise) {
      await pendingCopyPromise;
    }
  }

  export async function setStageClipboard(state: StageClipboardState): Promise<void> {
    if (!isTauri()) {
      memoryState = cloneClipboardState(state);
      return;
    }
    const attachments: RustStageClipboardAttachment[] = Object.entries(state.attachments).map(([id, info]) => ({
      id,
      mimeType: info.type,
      base64Data: arrayBufferToBase64(info.data),
    }));
    const payload: RustStageClipboardPayload = {
      version: state.document.version,
      payloadJson: JSON.stringify(state.document),
      attachments,
      expectedSystemText: state.expectedSystemText,
      expectedSystemKind: state.expectedSystemKind,
    };
    await invoke("clipboard_set_stage", { payload });
  }

  export async function getStageClipboard(): Promise<StageClipboardState | null> {
    if (!isTauri()) {
      return memoryState ? cloneClipboardState(memoryState) : null;
    }
    const res = await invoke<RustStageClipboardPayload | null>("clipboard_get_stage");
    if (!res) {
      return null;
    }
    const document = JSON.parse(res.payloadJson) as StageClipboardDocument;
    const attachments: Record<string, StageClipboardAttachmentBlob> = {};
    for (const item of res.attachments) {
      attachments[item.id] = {
        data: base64ToArrayBuffer(item.base64Data),
        type: item.mimeType,
      };
    }
    return {
      document,
      attachments,
      expectedSystemText: res.expectedSystemText ?? null,
      expectedSystemKind: res.expectedSystemKind ?? "none",
    };
  }

  export async function clearStageClipboard(): Promise<void> {
    memoryState = null;
    if (isTauri()) {
      await invoke("clipboard_clear_stage");
    }
  }

  export function clear(): void {
    memoryState = null;
    if (isTauri()) {
      void invoke("clipboard_clear_stage");
    }
  }

  export function hasData(): boolean {
    return memoryState !== null;
  }
}
