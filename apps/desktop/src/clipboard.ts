import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, type ClipboardEvent, type KeyboardEvent } from "react";
import { inTauri } from "./api";

interface NativeClipboardImage {
  mime: string;
  name: string;
  data: number[];
}

/** Lấy danh sách tệp/ảnh từ DOM ClipboardEvent (kiểm cả items lẫn files cho tương thích WebKitGTK & Chromium). */
export function extractClipboardFiles(dt: DataTransfer | null, onlyImages = false): File[] {
  if (!dt) return [];
  const files: File[] = [];
  if (dt.items?.length) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f && (!onlyImages || f.type.startsWith("image/"))) files.push(f);
      }
    }
  }
  if (!files.length && dt.files?.length) {
    for (const f of Array.from(dt.files)) {
      if (!onlyImages || f.type.startsWith("image/")) files.push(f);
    }
  }
  return files;
}

/** Đọc ảnh trực tiếp từ clipboard hệ thống qua Rust/GTK3 (Linux Wayland & X11). */
export async function readNativeClipboardImage(): Promise<File | null> {
  if (!inTauri) return null;
  try {
    const res = await invoke<NativeClipboardImage | null>("read_clipboard_image");
    if (!res?.data?.length) return null;
    return new File([new Uint8Array(res.data)], res.name || "clipboard.png", { type: res.mime || "image/png" });
  } catch {
    return null;
  }
}

/**
 * Hook dán ảnh/tệp ổn định trên cả Windows (WebView2) lẫn Linux (WebKitGTK).
 * Trên Linux WebKitGTK, khi clipboard chỉ chứa ảnh (chụp màn hình / Copy Image), <textarea> thường
 * trả clipboardData rỗng hoặc nuốt luôn sự kiện onPaste. Hook này tự fallback sang Rust GTK clipboard
 * nếu DOM onPaste rỗng hoặc không bắn trong 70 ms sau phím Ctrl+V.
 */
export function useImagePaste(onFiles: (files: File[]) => void, onlyImages = false) {
  const cbRef = useRef(onFiles);
  cbRef.current = onFiles;
  const timerRef = useRef<number | undefined>(undefined);
  const lastAtRef = useRef(0);

  useEffect(() => () => clearTimeout(timerRef.current), []);

  const runNativeFallback = () => {
    const now = Date.now();
    if (now - lastAtRef.current < 250) return;
    lastAtRef.current = now;
    void readNativeClipboardImage().then((file) => {
      if (file) cbRef.current([file]);
    });
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    clearTimeout(timerRef.current);
    const dt = e.clipboardData;
    const files = extractClipboardFiles(dt, onlyImages);
    if (files.length) {
      lastAtRef.current = Date.now();
      e.preventDefault();
      cbRef.current(files);
      return;
    }
    const plain = dt?.getData("text/plain") ?? "";
    if (!plain && inTauri) {
      runNativeFallback();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!inTauri) return;
    const isPasteKey = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "v";
    if (!isPasteKey) return;
    clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      runNativeFallback();
    }, 70);
  };

  return { onPaste, onKeyDown };
}
