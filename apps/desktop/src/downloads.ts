import { invoke } from "@tauri-apps/api/core";
import { inTauri, openExternal, withToken } from "./api";

export type DownloadStatus = "downloading" | "done" | "error";

export interface DownloadItem {
  id: string;
  fileName: string;
  loaded: number;
  total: number;
  pct: number; // 0..100
  status: DownloadStatus;
  savedPath: string | null;
  error: string | null;
  startedAt: number;
}

type Listener = (items: DownloadItem[]) => void;

let items: DownloadItem[] = [];
const listeners = new Set<Listener>();
let seq = 0;
let progressBound = false;

const emit = () => {
  const snap = items.slice();
  listeners.forEach((fn) => fn(snap));
};

const upsertItem = (next: DownloadItem) => {
  const idx = items.findIndex((x) => x.id === next.id);
  items = idx >= 0
    ? items.map((x) => (x.id === next.id ? next : x))
    : [next, ...items].slice(0, 5);
  emit();
};

const patchItem = (id: string, patch: Partial<DownloadItem>) => {
  let touched = false;
  items = items.map((x) => {
    if (x.id !== id) return x;
    touched = true;
    return { ...x, ...patch };
  });
  if (touched) emit();
};

export function subscribeDownloads(fn: Listener): () => void {
  listeners.add(fn);
  fn(items.slice());
  return () => { listeners.delete(fn); };
}

export function dismissDownload(id: string) {
  items = items.filter((x) => x.id !== id);
  emit();
}

export function clearFinishedDownloads() {
  items = items.filter((x) => x.status === "downloading");
  emit();
}

async function ensureProgressListener() {
  if (!inTauri || progressBound) return;
  progressBound = true;
  try {
    const { listen } = await import("@tauri-apps/api/event");
    await listen<{ id: string; loaded: number; total: number }>("download-progress", (ev) => {
      const { id, loaded, total } = ev.payload;
      const cur = items.find((x) => x.id === id);
      if (!cur || cur.status !== "downloading") return;
      const effTotal = total > 0 ? total : cur.total;
      const pct = effTotal > 0 ? Math.min(99, Math.round((loaded / effTotal) * 100)) : 50;
      patchItem(id, { loaded, total: effTotal, pct });
    });
  } catch {
    progressBound = false;
  }
}

function triggerBrowserBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Tải file từ URL về thư mục Downloads và hiển thị thanh tiến trình ở góc dưới phải. */
export async function downloadFromUrl(url: string, fileName: string, totalHint = 0): Promise<string | null> {
  const authedUrl = url.includes("/api/") && !/[?&]token=/.test(url) ? withToken(url) : url;
  const id = `dl-${Date.now()}-${++seq}`;
  upsertItem({
    id,
    fileName,
    loaded: 0,
    total: totalHint,
    pct: 0,
    status: "downloading",
    savedPath: null,
    error: null,
    startedAt: Date.now(),
  });

  if (inTauri) {
    await ensureProgressListener();
    try {
      const savedPath = await invoke<string>("download_url_to_downloads", { id, url: authedUrl, fileName });
      const cur = items.find((x) => x.id === id);
      const finalSize = cur?.loaded || cur?.total || totalHint;
      patchItem(id, { status: "done", pct: 100, loaded: finalSize, total: finalSize, savedPath });
      return savedPath;
    } catch (e) {
      patchItem(id, { status: "error", error: String((e as Error)?.message ?? e) });
      return null;
    }
  }

  // Chế độ trình duyệt (dev / test): đọc luồng thực để vẽ tiến trình % rồi tải xuống.
  try {
    const res = await fetch(authedUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const hdrTotal = Number(res.headers.get("content-length") ?? 0) || totalHint;
    let blob: Blob;
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: BlobPart[] = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loaded += value.byteLength;
          const pct = hdrTotal > 0 ? Math.min(99, Math.round((loaded / hdrTotal) * 100)) : 50;
          patchItem(id, { loaded, total: hdrTotal, pct });
        }
      }
      blob = new Blob(chunks, { type: res.headers.get("content-type") || "application/octet-stream" });
    } else {
      blob = await res.blob();
    }
    triggerBrowserBlob(blob, fileName);
    const savedPath = `Downloads\\${fileName}`;
    patchItem(id, { status: "done", pct: 100, loaded: blob.size, total: blob.size, savedPath });
    return savedPath;
  } catch (e) {
    patchItem(id, { status: "error", error: String((e as Error)?.message ?? e) });
    return null;
  }
}

/** Lưu file tạo trên máy (Xuất .md, mẫu Excel/CSV, PNG/SVG) vào thư mục Downloads kèm thanh tiến trình. */
export async function saveBlobDownload(blob: Blob, fileName: string): Promise<string | null> {
  const id = `dl-${Date.now()}-${++seq}`;
  upsertItem({
    id,
    fileName,
    loaded: 0,
    total: blob.size,
    pct: 25,
    status: "downloading",
    savedPath: null,
    error: null,
    startedAt: Date.now(),
  });

  if (inTauri) {
    try {
      const buf = new Uint8Array(await blob.arrayBuffer());
      patchItem(id, { loaded: Math.round(buf.byteLength * 0.6), pct: 60 });
      const savedPath = await invoke<string>("save_bytes_to_downloads", {
        fileName,
        bytes: Array.from(buf),
      });
      patchItem(id, { status: "done", pct: 100, loaded: buf.byteLength, total: buf.byteLength, savedPath });
      return savedPath;
    } catch (e) {
      patchItem(id, { status: "error", error: String((e as Error)?.message ?? e) });
      return null;
    }
  }

  try {
    triggerBrowserBlob(blob, fileName);
    const savedPath = `Downloads\\${fileName}`;
    patchItem(id, { status: "done", pct: 100, loaded: blob.size, total: blob.size, savedPath });
    return savedPath;
  } catch (e) {
    patchItem(id, { status: "error", error: String((e as Error)?.message ?? e) });
    return null;
  }
}

export async function revealDownloadedFile(path: string): Promise<void> {
  if (!inTauri) return;
  await invoke<void>("reveal_in_folder", { path });
}

export async function openDownloadedFile(path: string): Promise<void> {
  if (!inTauri) return;
  await openExternal(path);
}

export function fmtDownloadBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  if (b < 1048576) return `${Math.max(1, Math.round(b / 1024))} KB`;
  if (b < 1073741824) return `${(b / 1048576).toFixed(1).replace(".", ",")} MB`;
  return `${(b / 1073741824).toFixed(2).replace(".", ",")} GB`;
}
