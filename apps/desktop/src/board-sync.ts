// Đồng bộ một trang bảng trắng giữa các máy. Không có phần giao diện: màn Bảng trắng (Excalidraw) gọi vào đây.
//
// Cách nối với Excalidraw:
//   const sync = new BoardSync(base, boardId, userName, {
//     onElements: (els) => api.updateScene({ elements: els }),
//     onFiles: (files) => api.addFiles(files),
//     onCollaborators: (c) => api.updateScene({ collaborators: c }),
//   });
//   const { elements } = await sync.start();           // -> initialData.elements
//   <Excalidraw isCollaborating
//     onChange={(els, _s, files) => sync.local(els, files)}
//     onPointerUpdate={(p) => sync.pointer(p.pointer.x, p.pointer.y, p.button)} />
//   khi rời trang: sync.stop()
import { BOARD_SYNC_MS, type Board, type BoardElement, type ServerEvent } from "@app/shared";
import { authHeaders, getBoard, sendEvent, subscribeEvents } from "./api";

/** Ảnh trong cảnh (đúng dạng BinaryFileData của Excalidraw). */
export interface BoardFile { id: string; mimeType: string; dataURL: string; created: number }
/** Người khác đang mở cùng trang (đúng dạng Collaborator của Excalidraw). */
export interface BoardCollaborator {
  username: string;
  pointer?: { x: number; y: number; tool: "pointer" };
  button: "up" | "down";
  color: { background: string; stroke: string };
}
export interface BoardSyncHandlers {
  /** Cảnh sau khi gộp hình từ máy khác: excalidrawAPI.updateScene({ elements }). */
  onElements(elements: BoardElement[]): void;
  /** Ảnh vừa tải về: excalidrawAPI.addFiles(files). */
  onFiles(files: BoardFile[]): void;
  /** Con trỏ người khác, khóa là tên người: excalidrawAPI.updateScene({ collaborators }). */
  onCollaborators(c: Map<string, BoardCollaborator>): void;
  /** Ai đang mở trang này (gồm cả mình). */
  onViewers?(users: string[]): void;
  /** Server từ chối hoặc trang vừa bị xóa: báo ngắn cho người dùng. */
  onRejected?(reason: string): void;
}

const SEND_BATCH = 500; // số hình mỗi gói gửi lên
const newer = (a: BoardElement, b: BoardElement | undefined) =>
  !b || a.version > b.version || (a.version === b.version && a.versionNonce < b.versionNonce);
/** Excalidraw sắp thứ tự lớp bằng chuỗi `index` (fractional index), trùng thì theo id. */
const byIndex = (a: BoardElement, b: BoardElement) => {
  const x = String(a.index ?? ""), y = String(b.index ?? "");
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};
/** Mỗi người một màu cố định theo tên. */
export function userColor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) % 360;
  return { background: `hsl(${h} 70% 55%)`, stroke: `hsl(${h} 70% 40%)` };
}
const toDataURL = (blob: Blob) => new Promise<string>((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result));
  r.onerror = () => fail(r.error);
  r.readAsDataURL(blob);
});

export class BoardSync {
  private scene = new Map<string, BoardElement>(); // cảnh hiện tại ở máy này, kể cả hình đã xóa
  private sent = new Map<string, number>(); // id -> version server đã có (mình gửi hoặc nhận về)
  private serverFiles = new Set<string>(); // ảnh server đã có
  private haveFiles = new Set<string>(); // ảnh máy này đã có (tự dán hoặc đã tải về)
  private busyFiles = new Set<string>(); // ảnh đang tải lên / tải về
  private collab = new Map<string, BoardCollaborator>();
  private timer?: number;
  private ptrTimer?: number;
  private ptr?: { x: number; y: number; button: "up" | "down" };
  private off?: () => void;
  private stopped = false;

  constructor(private base: string, readonly boardId: number, readonly me: string, private h: BoardSyncHandlers) {}

  /** Tải trang và báo server mình đang mở. Trả về cảnh ban đầu (initialData.elements của Excalidraw). */
  async start(): Promise<{ board: Board; elements: BoardElement[] }> {
    this.off = subscribeEvents((e) => this.onEvent(e));
    const board = await getBoard(this.base, this.boardId);
    this.serverFiles = new Set(board.files);
    for (const e of board.elements) { this.scene.set(e.id, e); this.sent.set(e.id, e.version); }
    sendEvent({ type: "board.view", boardId: this.boardId });
    void this.fetchFiles(board.elements);
    return { board, elements: this.ordered() };
  }

  /** Gọi từ onChange của Excalidraw. Chỉ gửi hình đã đổi version, gom lại mỗi BOARD_SYNC_MS. */
  local(elements: readonly BoardElement[], files?: Record<string, BoardFile>) {
    if (this.stopped) return;
    for (const e of elements) {
      const cur = this.scene.get(e.id);
      if (cur !== e && newer(e, cur)) this.scene.set(e.id, e);
    }
    if (files) {
      for (const f of Object.values(files)) {
        this.haveFiles.add(f.id);
        if (!this.serverFiles.has(f.id)) void this.upload(f);
      }
    }
    this.schedule();
  }

  /** Gọi từ onPointerUpdate của Excalidraw (tọa độ trên bảng). */
  pointer(x: number, y: number, button: "up" | "down") {
    if (this.stopped) return;
    this.ptr = { x, y, button };
    if (this.ptrTimer) return;
    this.ptrTimer = window.setTimeout(() => {
      this.ptrTimer = undefined;
      if (this.ptr) sendEvent({ type: "board.pointer", boardId: this.boardId, ...this.ptr });
    }, BOARD_SYNC_MS);
  }

  /** Rời trang: gửi nốt hình chưa gửi, báo server, thôi nghe. */
  stop() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    clearTimeout(this.ptrTimer);
    this.flush();
    this.stopped = true;
    sendEvent({ type: "board.view", boardId: null });
    this.off?.();
  }

  /** Còn hình chưa lên server không (VD đang mất kết nối). */
  get unsent(): number {
    let n = 0;
    for (const e of this.scene.values()) if ((this.sent.get(e.id) ?? -1) < e.version) n++;
    return n;
  }

  private ordered() { return [...this.scene.values()].sort(byIndex); }

  private schedule() {
    if (this.timer) return;
    this.timer = window.setTimeout(() => { this.timer = undefined; this.flush(); }, BOARD_SYNC_MS);
  }

  private flush() {
    const out: BoardElement[] = [];
    for (const e of this.scene.values()) {
      if ((this.sent.get(e.id) ?? -1) >= e.version) continue;
      // Ảnh: chờ tải ảnh lên xong mới gửi hình, để máy khác không nhận hình trống.
      if (e.type === "image" && e.fileId && !e.isDeleted && !this.serverFiles.has(e.fileId)) continue;
      out.push(e);
    }
    for (let i = 0; i < out.length; i += SEND_BATCH) {
      const part = out.slice(i, i + SEND_BATCH);
      if (!sendEvent({ type: "board.elements", boardId: this.boardId, elements: part })) return; // nối lại sẽ gửi bù
      for (const e of part) this.sent.set(e.id, e.version);
    }
  }

  private onEvent(e: ServerEvent) {
    if (this.stopped) return;
    switch (e.type) {
      case "hello": void this.resync(); break; // vừa nối lại: lấy bản của server rồi gửi bù phần của mình
      case "board.elements": if (e.boardId === this.boardId) this.mergeRemote(e.elements); break;
      case "board.pointer":
        if (e.boardId !== this.boardId || e.user === this.me) break;
        this.collab.set(e.user, {
          username: e.user, button: e.button, color: userColor(e.user), pointer: { x: e.x, y: e.y, tool: "pointer" },
        });
        this.h.onCollaborators(new Map(this.collab));
        break;
      case "board.viewers": {
        if (e.boardId !== this.boardId) break;
        let gone = false;
        for (const u of [...this.collab.keys()]) if (!e.users.includes(u)) { this.collab.delete(u); gone = true; }
        if (gone) this.h.onCollaborators(new Map(this.collab));
        this.h.onViewers?.(e.users);
        break;
      }
      case "board.rejected": if (e.boardId === this.boardId) this.h.onRejected?.(e.reason); break;
      case "board.deleted": if (e.id === this.boardId) this.h.onRejected?.("Trang này vừa bị xóa"); break;
    }
  }

  private mergeRemote(remote: BoardElement[]) {
    let changed = false;
    for (const r of remote) {
      this.sent.set(r.id, Math.max(this.sent.get(r.id) ?? -1, r.version));
      if (!newer(r, this.scene.get(r.id))) continue;
      this.scene.set(r.id, r);
      changed = true;
    }
    if (changed) this.h.onElements(this.ordered());
    void this.fetchFiles(remote);
  }

  private async resync() {
    sendEvent({ type: "board.view", boardId: this.boardId });
    try {
      const b = await getBoard(this.base, this.boardId);
      if (this.stopped) return;
      b.files.forEach((f) => this.serverFiles.add(f));
      this.sent = new Map(b.elements.map((e) => [e.id, e.version]));
      this.mergeRemote(b.elements);
      this.schedule(); // hình mình sửa lúc mất kết nối
    } catch { /* lần nối sau thử lại */ }
  }

  private async upload(f: BoardFile) {
    if (this.busyFiles.has(f.id)) return;
    this.busyFiles.add(f.id);
    try {
      const blob = await (await fetch(f.dataURL)).blob();
      const r = await fetch(
        `${this.base}/api/boards/${this.boardId}/files/${encodeURIComponent(f.id)}?type=${encodeURIComponent(f.mimeType)}`,
        { method: "PUT", headers: { ...authHeaders(), "content-type": "application/octet-stream" }, body: blob });
      if (r.ok) { this.serverFiles.add(f.id); this.schedule(); }
      else this.h.onRejected?.((await r.json().catch(() => null))?.error ?? `Không tải được ảnh lên (HTTP ${r.status})`);
    } catch { /* mất mạng: lần onChange sau thử lại */ }
    finally { this.busyFiles.delete(f.id); }
  }

  private async fetchFiles(elements: BoardElement[]) {
    const want = new Set<string>();
    for (const e of elements) {
      const id = e.type === "image" && !e.isDeleted ? e.fileId : null;
      if (id && !this.haveFiles.has(id) && !this.busyFiles.has(id)) want.add(id);
    }
    if (!want.size) return;
    want.forEach((id) => this.busyFiles.add(id));
    const got: BoardFile[] = [];
    await Promise.all([...want].map(async (id) => {
      try {
        const r = await fetch(`${this.base}/api/boards/${this.boardId}/files/${encodeURIComponent(id)}`, { headers: authHeaders() });
        if (!r.ok) return;
        const blob = await r.blob();
        got.push({ id, mimeType: blob.type, dataURL: await toDataURL(blob), created: Date.now() });
        this.haveFiles.add(id);
      } catch { /* thử lại khi có hình mới */ }
      finally { this.busyFiles.delete(id); }
    }));
    if (got.length && !this.stopped) this.h.onFiles(got);
  }
}
