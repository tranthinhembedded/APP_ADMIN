import {
  DEFAULT_PORT, FILE_NAME_HEADER, NOTIFICATION_PAGE, UPDATE_NOTES_HEADER, UPDATE_VERSION_HEADER, USER_HEADER, TOKEN_HEADER, TOKEN_QUERY,
  type AuthError, type AuthFailReason, type AuthLogin, type AuthMe, type AuthSession, type Member, type PinChange, type PinReset,
  ALL_PERMS, type Permission,
  type AppUpdateInfo, type DailyTask, type DailyTaskList, type DailyTaskPatch, type NewDailyTask, type NotificationList, type ServerEvent, type UpdatePackageFile, type UpdatePlatform, type UpdateStatus,
  type Board, type BoardInfo, type BoardPatch, type ClientEvent,
  type AccountCheck, type GmailAccount, type GmailAuthStart, type GoogleStatus, type Mail, type MailPatch, type MailSummary, type ProjectReport,
  type CommitDetail, type CommitSummary, type GitRef, type IssueCode, type IssueComment, type NewIssueComment, type NewRepo, type Repo, type RepoBlob, type RepoPatch, type RepoTree,
  type ChatMessage, type ChatMessageEdit, type ChatMessagePin, type ConversationMessage, type Doc, type DocImage, type DocVersion, type FileInfo, type GlobalSearchResult, type Issue, type MyIssue, type TrashItem,
} from "@app/shared";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";

export const inTauri = "__TAURI_INTERNALS__" in window;

// ---- cấu hình máy: trạm chủ hay thành viên ----
export interface MachineConfig {
  role: "host" | "member";
  hostAddress: string; // IP trạm chủ, chỉ dùng khi là thành viên
  dataDir: string; // thư mục DB, chỉ dùng khi là trạm chủ; trống = mặc định của app trên ổ C
  backupDir: string; // thư mục sao lưu (VD: Google Drive); trống = tắt sao lưu
  userName: string;
}

export const DEFAULT_BACKUP_DIR = "G:\\My Drive\\APP_ADMIN_BACKUP";

const CFG_KEY = "app-admin.machine";
export const loadConfig = (): MachineConfig | null => {
  try { return JSON.parse(localStorage.getItem(CFG_KEY) ?? "null"); } catch { return null; }
};
export const saveConfig = (c: MachineConfig | null) =>
  c ? localStorage.setItem(CFG_KEY, JSON.stringify(c)) : localStorage.removeItem(CFG_KEY);

export const baseUrl = (c: MachineConfig) =>
  `http://${c.role === "host" ? "127.0.0.1" : c.hostAddress.trim()}:${DEFAULT_PORT}`;

// ---- hai server: server chính báo địa chỉ máy dự phòng qua /api/health (peer) ----
// Thành viên dùng server chính; server chính mất hoặc đang chờ thì chuyển sang máy dự phòng, có lại thì quay về.
const PEER_KEY = "app-admin.peer";
const SERVER_CHECK_MS = 5000;
const probe = async (base: string): Promise<{ standby?: boolean; peer?: string | null } | null> => {
  try {
    const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
};
let currentBase = "";
let watching = "";
const baseSubs = new Set<() => void>();
const setCurrentBase = (b: string) => { if (b !== currentBase) { currentBase = b; baseSubs.forEach((f) => f()); } };
function watchServers(primary: string) {
  if (watching === primary) return;
  watching = primary;
  setCurrentBase(primary);
  const tick = async () => {
    const h = await probe(primary);
    if (h && !h.standby) {
      if (h.peer) localStorage.setItem(PEER_KEY, h.peer); else localStorage.removeItem(PEER_KEY);
      setCurrentBase(primary);
    } else {
      const peer = localStorage.getItem(PEER_KEY);
      const peerBase = peer ? `http://${peer}:${DEFAULT_PORT}` : "";
      const p = peerBase ? await probe(peerBase) : null;
      if (p && !p.standby) setCurrentBase(peerBase);
    }
    if (watching === primary) window.setTimeout(tick, SERVER_CHECK_MS);
  };
  void tick();
}
/** Địa chỉ server đang dùng. Trạm chủ luôn là 127.0.0.1. */
export function useServerBase(c: MachineConfig): string {
  const primary = baseUrl(c);
  const member = c.role === "member";
  useEffect(() => { if (member) watchServers(primary); }, [member, primary]);
  return useSyncExternalStore(
    (f) => { baseSubs.add(f); return () => { baseSubs.delete(f); }; },
    () => (member && watching === primary ? currentBase : primary),
  );
}

// ---- gọi Rust ----
export interface HostInfo { port: number; data_dir: string; log_file: string }
export const startHostServer = (dataDir: string, backupDir: string) =>
  invoke<HostInfo>("start_host_server", { dataDir: dataDir || null, backupDir: backupDir || null });
export const hostServerExitCode = () => invoke<number | null>("host_server_exit_code");
export const lanIp = () => (inTauri ? invoke<string | null>("lan_ip") : Promise.resolve(null));
export const openExternal = (target: string) =>
  inTauri ? invoke<void>("open_external", { target }) : Promise.resolve(void window.open(target, "_blank"));
export const tailscaleIp = () => (inTauri ? invoke<string | null>("tailscale_ip") : Promise.resolve(null));

// ---- phiên đăng nhập PIN ----
// Token phiên lưu trên máy để mở lại app không phải nhập PIN. Server lấy người thao tác từ token,
// không tin tên gửi kèm (USER_HEADER chỉ còn để tương thích).
const TOKEN_KEY = "app-admin.token";
let apiUser = "";
let apiToken = localStorage.getItem(TOKEN_KEY) ?? "";
export const setApiUser = (name: string) => { apiUser = name; };
export const getApiToken = () => apiToken;
/** Lưu token sau khi đăng nhập; "" = đăng xuất (xóa khỏi máy). */
export const setApiToken = (token: string) => {
  apiToken = token;
  if (token) localStorage.setItem(TOKEN_KEY, token); else localStorage.removeItem(TOKEN_KEY);
};
/** Header cho fetch/XHR tự viết ở nơi khác (tải file lên, bảng trắng…). */
export const authHeaders = (): Record<string, string> => ({
  [TOKEN_HEADER]: apiToken,
  ...(apiUser ? { [USER_HEADER]: encodeURIComponent(apiUser) } : {}),
});
/** Gắn ?token= vào URL cho chỗ không gắn được header: <img src>, tải file bằng Rust, mở link. */
export const withToken = (url: string) => (apiToken ? `${url}${url.includes("?") ? "&" : "?"}${TOKEN_QUERY}=${encodeURIComponent(apiToken)}` : url);

// Phiên hết hạn hoặc bị thu hồi (401 no_token, WebSocket đóng mã 4401): app đưa về màn đăng nhập.
const authLostHandlers = new Set<(reason: string) => void>();
/** Nghe sự kiện mất phiên; trả về hàm hủy. */
export function onAuthLost(fn: (reason: string) => void): () => void {
  authLostHandlers.add(fn);
  return () => { authLostHandlers.delete(fn); };
}
const authLost = (reason: string) => authLostHandlers.forEach((fn) => { try { fn(reason); } catch (err) { console.error(err); } });

/** Lỗi API: status + reason (khi bị chặn vì đăng nhập/quyền). reconnect = true: token Gmail trên máy hỏng, cần Kết nối Gmail lại. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reconnect = false,
    readonly reason?: AuthFailReason,
    readonly detail?: AuthError,
    readonly raw?: Record<string, unknown> | null,
  ) { super(message); }
}
const toApiError = (status: number, j: (Partial<AuthError> & { reconnect?: boolean } & Record<string, unknown>) | null) => {
  if (status === 401 && j?.reason === "no_token") authLost(j.error ?? "Cần đăng nhập lại");
  return new ApiError(j?.error ?? `HTTP ${status}`, status, !!j?.reconnect, j?.reason, j?.reason ? (j as AuthError) : undefined, j);
};

// ---- REST ----
export async function api<T>(base: string, path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const headers = authHeaders();
  if (init?.body) headers["content-type"] = "application/json";
  const r = await fetch(base + path, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  if (!r.ok) throw toApiError(r.status, await r.json().catch(() => null));
  return r.json();
}

// ---- đăng nhập PIN và quản lý thành viên ----
export const auth = {
  /** Lỗi ném ra là ApiError: xem reason (need_pin, need_setup, wrong_pin + detail.triesLeft, locked + detail.retryAfterSec…). */
  login: async (base: string, body: AuthLogin): Promise<AuthSession> => {
    const s = await api<AuthSession>(base, "/api/auth/login", { method: "POST", body });
    setApiToken(s.token);
    setApiUser(s.name);
    return s;
  },
  me: (base: string) => api<AuthMe>(base, "/api/auth/me"),
  /** Đăng xuất trên server rồi xóa token khỏi máy (server lỗi vẫn xóa). */
  logout: async (base: string) => {
    try { await api<{ ok: true }>(base, "/api/auth/logout", { method: "POST" }); } finally { setApiToken(""); }
  },
  changePin: (base: string, body: PinChange) => api<{ ok: true }>(base, "/api/auth/pin", { method: "POST", body }),
};
export const members = {
  list: (base: string) => api<Member[]>(base, "/api/members"),
  /** Chỉ trạm chủ. pin bỏ trống = người đó tự đặt ở lần đăng nhập đầu. perms bỏ trống = quyền mặc định (Kỹ sư). */
  add: (base: string, name: string, pin?: string, perms?: Permission[]) => api<Member>(base, "/api/members", { method: "POST", body: { name, pin, perms } }),
  /** Chỉ trạm chủ: tích quyền cho một người. */
  setPerms: (base: string, name: string, perms: Permission[]) =>
    api<Member>(base, `/api/members/${encodeURIComponent(name)}/perms`, { method: "PUT", body: { perms } }),
  /** Chỉ trạm chủ. pin bỏ trống = xóa PIN để người đó tự đặt lại. */
  setPin: (base: string, name: string, body: PinReset) =>
    api<Member>(base, `/api/members/${encodeURIComponent(name)}/pin`, { method: "POST", body }),
  /** Chỉ trạm chủ. */
  remove: (base: string, name: string) => api<{ ok: true; name: string }>(base, `/api/members/${encodeURIComponent(name)}`, { method: "DELETE" }),
};

// ---- WebSocket tự nối lại ----
export type LinkState = "connecting" | "online" | "offline";

// Kết nối đang mở (để gửi lên) và các nơi khác cần nghe sự kiện ngoài App (VD bảng trắng).
let liveWs: WebSocket | null = null;
const listeners = new Set<(e: ServerEvent) => void>();
/** Nghe mọi sự kiện server đẩy về; trả về hàm hủy. Sự kiện "hello" nghĩa là vừa nối (lại). */
export function subscribeEvents(fn: (e: ServerEvent) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
/** Gửi lên server qua WebSocket. Đang mất kết nối thì trả false (không xếp hàng). */
export function sendEvent(ev: ClientEvent): boolean {
  if (liveWs?.readyState !== WebSocket.OPEN) return false;
  liveWs.send(JSON.stringify(ev));
  return true;
}

const WS_UNAUTHORIZED = 4401; // server đóng kết nối với mã này khi token sai hoặc bị thu hồi

export function connectEvents(base: string, onEvent: (e: ServerEvent) => void, onState: (s: LinkState) => void) {
  let ws: WebSocket | null = null;
  let timer: number | undefined;
  let stopped = false;
  const open = () => {
    onState("connecting");
    // Gửi kèm token phiên: server biết ai đang online, chỉ đẩy sự kiện của dự án mình được vào.
    ws = new WebSocket(withToken(base.replace(/^http/, "ws") + "/ws"));
    const me = ws;
    let revokedReason = "";
    ws.onopen = () => { liveWs = me; onState("online"); };
    ws.onmessage = (m) => {
      const e = JSON.parse(m.data) as ServerEvent;
      if (e.type === "auth.revoked") revokedReason = e.reason;
      onEvent(e);
      listeners.forEach((fn) => { try { fn(e); } catch (err) { console.error(err); } });
    };
    ws.onclose = (ev) => {
      if (liveWs === me) liveWs = null;
      if (stopped) return;
      onState("offline");
      // Phiên hết hiệu lực: không nối lại, báo app về màn đăng nhập.
      if (ev.code === WS_UNAUTHORIZED) { authLost(revokedReason || "Cần đăng nhập lại"); return; }
      timer = window.setTimeout(open, 2000);
    };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); ws?.close(); };
}

// ---- bảng trắng (đồng bộ hình: xem board-sync.ts) ----
export const listBoards = (base: string, key: string) => api<BoardInfo[]>(base, `/api/projects/${key}/boards`);
export const getBoard = (base: string, id: number) => api<Board>(base, `/api/boards/${id}`);
export const createBoard = (base: string, key: string, title: string) =>
  api<BoardInfo>(base, `/api/projects/${key}/boards`, { method: "POST", body: { title } });
export const patchBoard = (base: string, id: number, p: BoardPatch) =>
  api<BoardInfo>(base, `/api/boards/${id}`, { method: "PATCH", body: p });
export const deleteBoard = (base: string, id: number) => api<BoardInfo>(base, `/api/boards/${id}`, { method: "DELETE" });

// ---- báo cáo dự án và thư (xem thêm gmail.ts) ----
export const getReport = (base: string, key: string, from: string, to: string) =>
  api<ProjectReport>(base, `/api/projects/${key}/report?from=${from}&to=${to}`);
export const listMails = (base: string, key: string) => api<MailSummary[]>(base, `/api/projects/${key}/mails`);
export const getMail = (base: string, id: number) => api<Mail>(base, `/api/mails/${id}`);
export const createMail = (base: string, key: string, p: MailPatch = {}) =>
  api<Mail>(base, `/api/projects/${key}/mails`, { method: "POST", body: p });
export const saveMail = (base: string, id: number, p: MailPatch) => api<Mail>(base, `/api/mails/${id}`, { method: "PATCH", body: p });
export const deleteMail = (base: string, id: number) => api<Mail>(base, `/api/mails/${id}`, { method: "DELETE" });
export async function apiPost<T>(base: string, path: string, body: unknown): Promise<T> {
  const r = await fetch(base + path, {
    method: "POST", headers: { ...authHeaders(), "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw toApiError(r.status, j);
  return j as T;
}
export const gmailAuth = (base: string, redirect: string, loginHint?: string) =>
  apiPost<GmailAuthStart>(base, "/api/gmail/auth", { redirect, loginHint });
export const gmailToken = (base: string, code: string, state: string) => apiPost<GmailAccount>(base, "/api/gmail/token", { code, state });
export const gmailRevoke = (base: string, refreshToken: string) => apiPost<{ ok: true }>(base, "/api/gmail/revoke", { refreshToken });
export const sendMail = (base: string, id: number, refreshToken: string) => apiPost<Mail>(base, `/api/mails/${id}/send`, { refreshToken });
/** Thử token Gmail của máy này với Google (không gửi thư). */
export const gmailCheck = (base: string, refreshToken: string) => apiPost<AccountCheck>(base, "/api/gmail/check", { refreshToken });
/** Trạng thái Google của trạm chủ (Meet); check = thử làm mới token thật. */
export const googleStatus = (base: string) => api<GoogleStatus>(base, "/api/google/status");
export const googleCheck = (base: string) => apiPost<GoogleStatus>(base, "/api/google/check", {});

// ---- thông báo ----
export const listNotifications = (base: string, limit = NOTIFICATION_PAGE) =>
  api<NotificationList>(base, `/api/notifications?limit=${limit}`);
/** Đánh dấu đã đọc; bỏ ids = đọc hết. */
export const readNotifications = (base: string, ids?: number[]) =>
  api<{ ids: number[]; unread: number }>(base, "/api/notifications/read", { method: "POST", body: ids ? { ids } : {} });

/** Khởi động cùng hệ thống: đang bật chưa. Ngoài Tauri (trình duyệt) luôn false. */
export async function getAutostart(): Promise<boolean> {
  if (!inTauri) return false;
  try { return await (await import("@tauri-apps/plugin-autostart")).isEnabled(); } catch { return false; }
}
/** Bật/tắt khởi động cùng hệ thống; trả về trạng thái sau khi đổi (lỗi thì ném ra để app báo). */
export async function setAutostart(on: boolean): Promise<boolean> {
  if (!inTauri) throw new Error("Chỉ dùng được trong app desktop");
  const a = await import("@tauri-apps/plugin-autostart");
  if (on) await a.enable(); else await a.disable();
  return a.isEnabled();
}

/**
 * Hiện thông báo của hệ điều hành (Windows: góc dưới phải) khi app đang thu nhỏ hoặc không được chọn.
 * Chạy ngoài Tauri (trình duyệt) thì bỏ qua. Lần đầu hỏi quyền.
 */
export async function osNotify(title: string, body: string): Promise<void> {
  if (!inTauri) return;
  try {
    const n = await import("@tauri-apps/plugin-notification");
    let granted = await n.isPermissionGranted();
    if (!granted) granted = (await n.requestPermission()) === "granted";
    if (granted) n.sendNotification({ title, body });
  } catch { /* không có quyền hoặc hệ điều hành không hỗ trợ: bỏ qua */ }
}

// ---- Mã nguồn (repo git trên trạm chủ) ----
const qs = (o: Record<string, string | number | boolean | undefined | null>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== false)
    .map(([k, v]) => `${k}=${encodeURIComponent(v === true ? "1" : String(v))}`);
  return p.length ? `?${p.join("&")}` : "";
};
export const code = {
  listRepos: (base: string, projectKey: string) => api<Repo[]>(base, `/api/projects/${projectKey}/repos`),
  createRepo: (base: string, projectKey: string, body: NewRepo) => api<Repo>(base, `/api/projects/${projectKey}/repos`, { method: "POST", body }),
  getRepo: (base: string, id: number) => api<Repo>(base, `/api/repos/${id}`),
  patchRepo: (base: string, id: number, body: RepoPatch) => api<Repo>(base, `/api/repos/${id}`, { method: "PATCH", body }),
  /** Nhánh và tag, mới cập nhật nhất trước. */
  refs: (base: string, id: number) => api<GitRef[]>(base, `/api/repos/${id}/refs`),
  /** Một cấp thư mục; path rỗng = gốc. ref rỗng = nhánh mặc định. */
  tree: (base: string, id: number, ref = "", path = "") => api<RepoTree>(base, `/api/repos/${id}/tree${qs({ ref, path })}`),
  /** Mọi đường dẫn file (để tìm nhanh), tối đa 20 000. */
  files: (base: string, id: number, ref = "") => api<{ paths: string[]; truncated: boolean }>(base, `/api/repos/${id}/files${qs({ ref })}`),
  blob: (base: string, id: number, ref: string, path: string) => api<RepoBlob>(base, `/api/repos/${id}/blob${qs({ ref, path })}`),
  /** URL file thô: ảnh/PDF mở thẳng (<img src>), còn lại tải về. */
  rawUrl: (base: string, id: number, ref: string, path: string) => withToken(`${base}/api/repos/${id}/raw${qs({ ref, path })}`),
  /** Lịch sử commit: theo nhánh (ref), theo file/thư mục (path), hoặc mọi nhánh (all) để vẽ đồ thị. Mới nhất trước. */
  commits: (base: string, id: number, o: { ref?: string; path?: string; all?: boolean; skip?: number; limit?: number } = {}) =>
    api<CommitSummary[]>(base, `/api/repos/${id}/commits${qs({ ref: o.ref, path: o.path, all: o.all, skip: o.skip, limit: o.limit })}`),
  commit: (base: string, id: number, sha: string) => api<CommitDetail>(base, `/api/repos/${id}/commits/${sha}`),
  /** Commit và nhánh nhắc tới một việc (theo id việc). */
  issueCode: (base: string, issueId: number) => api<IssueCode>(base, `/api/issues/${issueId}/code`),
  /** URL clone cho git: http://<trạm chủ>:47800/git/DSP/firmware.git */
  cloneUrl: (base: string, repo: Repo) => `${base}${repo.clonePath}`,
};

// ---- Cập nhật ứng dụng từ xa qua trạm chủ ----
export const getLatestUpdate = (base: string) => api<UpdateStatus>(base, "/api/update/latest");

export const broadcastUpdateNotice = (base: string) =>
  api<{ ok: true; update: AppUpdateInfo; online: number }>(base, "/api/update/notify", { method: "POST" });

/** Đẩy file bộ cài (.exe) lên trạm chủ (chỉ máy trạm chủ gọi được) kèm báo tiến độ 0..100%. */
export function uploadUpdatePackage(
  base: string,
  file: File,
  version: string,
  notes: string,
  onProgress?: (pct: number) => void,
): Promise<AppUpdateInfo> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${base}/api/update/upload`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.setRequestHeader(FILE_NAME_HEADER, encodeURIComponent(file.name));
    xhr.setRequestHeader(UPDATE_VERSION_HEADER, version.trim());
    if (notes.trim()) xhr.setRequestHeader(UPDATE_NOTES_HEADER, encodeURIComponent(notes.trim()));
    Object.entries(authHeaders()).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onerror = () => reject(new Error("Không kết nối được tới máy trạm chủ"));
    xhr.onload = () => {
      let data: unknown = null;
      try { data = JSON.parse(xhr.responseText || "null"); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data && typeof data === "object") {
        onProgress?.(100);
        resolve(data as AppUpdateInfo);
      } else {
        const msg = (data as { error?: string } | null)?.error ?? `HTTP ${xhr.status}`;
        reject(new Error(msg));
      }
    };
    xhr.send(file);
  });
}

export type RuntimePlatform = UpdatePlatform | "mac";
export async function runtimePlatform(): Promise<RuntimePlatform> {
  if (inTauri) {
    try { return await invoke<RuntimePlatform>("runtime_platform"); } catch {}
  }
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("win")) return "win";
  if (ua.includes("mac")) return "mac";
  return "deb";
}

/** Chọn đúng gói bộ cài cho hệ điều hành hiện tại (Win -> .exe, Linux -> .AppImage hoặc .deb). */
export function pickUpdatePackage(
  update: AppUpdateInfo | null,
  platform: RuntimePlatform,
): (UpdatePackageFile & { platform: UpdatePlatform }) | null {
  if (!update) return null;
  const pkgs = update.packages;
  if (pkgs) {
    if (platform === "win" && pkgs.win) return { ...pkgs.win, platform: "win" };
    if (platform === "appimage") {
      if (pkgs.appimage) return { ...pkgs.appimage, platform: "appimage" };
      if (pkgs.deb) return { ...pkgs.deb, platform: "deb" };
    }
    if (platform === "deb") {
      if (pkgs.deb) return { ...pkgs.deb, platform: "deb" };
      if (pkgs.appimage) return { ...pkgs.appimage, platform: "appimage" };
    }
  }
  if (!update.fileName || !update.sha256) return null;
  const low = update.fileName.toLowerCase();
  if (platform === "win" && low.endsWith(".exe")) {
    return { fileName: update.fileName, size: update.size, sha256: update.sha256, platform: "win" };
  }
  if ((platform === "deb" || platform === "appimage") && (low.endsWith(".deb") || low.endsWith(".appimage"))) {
    return {
      fileName: update.fileName,
      size: update.size,
      sha256: update.sha256,
      platform: low.endsWith(".deb") ? "deb" : "appimage",
    };
  }
  return null;
}

/** Tiến trình cập nhật Rust gửi lên: "download" kèm số byte đã tải, rồi "install" khi app sắp tự đóng để cài. */
export interface UpdateProgress { phase: "download" | "install"; loaded: number }
export async function onUpdateProgress(fn: (p: UpdateProgress) => void): Promise<() => void> {
  if (!inTauri) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<UpdateProgress>("update-progress", (ev) => fn(ev.payload));
}

/** Tải và cài đặt bản mới ngay trên máy này (Windows .exe /S, Linux .AppImage tự thay thế hoặc .deb qua pkexec). */
export async function installRemoteUpdate(base: string, update: AppUpdateInfo, platform?: RuntimePlatform): Promise<void> {
  const plat = platform ?? (await runtimePlatform());
  const pkg = pickUpdatePackage(update, plat);
  if (!pkg) {
    throw new Error(`Trạm chủ chưa nạp bộ cài cho hệ điều hành này (${plat === "win" ? "Windows .exe" : "Linux .deb/.AppImage"}). Hãy tải bản mới từ Google Drive APP ADMIN.`);
  }
  const downloadUrl = `${base}/api/update/download?platform=${pkg.platform}`;
  if (!inTauri) {
    const a = document.createElement("a");
    a.href = downloadUrl;
    a.download = pkg.fileName;
    a.click();
    return;
  }
  await invoke<void>("install_update", {
    downloadUrl,
    fileName: pkg.fileName,
    expectedSha256: pkg.sha256,
  });
}

// ---- Việc hôm nay (Task list today – cá nhân theo từng ngày) ----
export const daily = {
  list: (base: string, date: string) => api<DailyTaskList>(base, `/api/daily-tasks?date=${encodeURIComponent(date)}`),
  create: (base: string, body: NewDailyTask) => api<DailyTask>(base, "/api/daily-tasks", { method: "POST", body }),
  patch: (base: string, id: number, body: DailyTaskPatch) => api<DailyTask>(base, `/api/daily-tasks/${id}`, { method: "PATCH", body }),
  remove: (base: string, id: number) => api<{ ok: true; id: number }>(base, `/api/daily-tasks/${id}`, { method: "DELETE" }),
  carryOver: (base: string, fromDate: string, toDate: string) =>
    api<{ added: DailyTask[] }>(base, "/api/daily-tasks/carry-over", { method: "POST", body: { fromDate, toDate } }),
};

// ---- Bình luận trong việc (đính kèm: tải lên /api/chat/files trước rồi gửi kèm attachments) ----
export const issueComments = {
  list: (base: string, issueId: number) => api<IssueComment[]>(base, `/api/issues/${issueId}/comments`),
  add: (base: string, issueId: number, body: NewIssueComment) =>
    api<IssueComment>(base, `/api/issues/${issueId}/comments`, { method: "POST", body }),
  remove: (base: string, id: number) =>
    api<{ ok: true; id: number; issueId: number; commentCount: number }>(base, `/api/issue-comments/${id}`, { method: "DELETE" }),
};

// ---- Việc của tôi (mọi dự án), tìm toàn cục, sửa/ghim/tìm tin nhắn ----
export const listMyIssues = (base: string) => api<MyIssue[]>(base, "/api/my-issues");
export const globalSearch = (base: string, q: string, limit?: number) =>
  api<GlobalSearchResult>(base, `/api/search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ""}`);
/** Chỉ tác giả sửa được. Kết quả là ChatMessage (kênh dự án) hoặc ConversationMessage (nhóm/cá nhân). */
export const editChatMessage = (base: string, id: number, body: string) =>
  api<ChatMessage | ConversationMessage>(base, `/api/messages/${id}`, { method: "PATCH", body: { body } satisfies ChatMessageEdit });
export const pinChatMessage = (base: string, id: number, pinned: boolean) =>
  api<ChatMessage | ConversationMessage>(base, `/api/messages/${id}/pin`, { method: "POST", body: { pinned } satisfies ChatMessagePin });
const msgQuery = (opts: { q?: string; pinned?: boolean }) =>
  opts.pinned ? "?pinned=1" : opts.q?.trim() ? `?q=${encodeURIComponent(opts.q.trim())}` : "";
/** pinned: mọi tin ghim (mới ghim trước). q: tối đa 60 tin khớp không dấu (cũ → mới). Không truyền gì = 50 tin mới nhất. */
export const queryProjectMessages = (base: string, key: string, opts: { q?: string; pinned?: boolean }) =>
  api<ChatMessage[]>(base, `/api/projects/${key}/messages${msgQuery(opts)}`);
export const queryConvMessages = (base: string, convId: number, opts: { q?: string; pinned?: boolean }) =>
  api<ConversationMessage[]>(base, `/api/conversations/${convId}/messages${msgQuery(opts)}`);

// ---- Đợt 4: lịch sử tài liệu, thùng rác 7 ngày, đổi thư mục file, xóa lỗi ----
export const docVersions = {
  list: (base: string, docId: number) => api<DocVersion[]>(base, `/api/docs/${docId}/versions`),
  restore: (base: string, docId: number, versionId: number) =>
    api<Doc>(base, `/api/docs/${docId}/restore`, { method: "POST", body: { versionId } }),
};
/** Ảnh của tài liệu, trỏ tới theo tên file. */
export const docImages = {
  list: (base: string, docId: number) => api<DocImage[]>(base, `/api/docs/${docId}/images`),
  url: (base: string, docId: number, img: DocImage) =>
    withToken(`${base}/api/docs/${docId}/images/${encodeURIComponent(img.name)}?v=${Date.parse(img.updatedAt)}`),
  upload: async (base: string, docId: number, name: string, data: Blob): Promise<DocImage> => {
    const r = await fetch(`${base}/api/docs/${docId}/images/${encodeURIComponent(name)}`, {
      method: "PUT", headers: { ...authHeaders(), "content-type": "application/octet-stream" }, body: data,
    });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
    return r.json();
  },
  remove: (base: string, docId: number, name: string) =>
    api<{ ok: true }>(base, `/api/docs/${docId}/images/${encodeURIComponent(name)}`, { method: "DELETE" }),
};
export const trashApi = {
  list: (base: string, projectKey: string) => api<TrashItem[]>(base, `/api/projects/${projectKey}/trash`),
  restore: (base: string, id: number) =>
    api<{ kind: "issue" | "doc"; projectId: number; issue?: Issue; doc?: Doc }>(base, `/api/trash/${id}/restore`, { method: "POST" }),
  remove: (base: string, id: number) => api<{ ok: true; id: number }>(base, `/api/trash/${id}`, { method: "DELETE" }),
};
export const updateFileFolder = (base: string, fileId: number, folder: string) =>
  api<FileInfo>(base, `/api/files/${fileId}`, { method: "PATCH", body: { folder } });
export const deleteErrorApi = (base: string, errorId: number) =>
  api<{ ok: true; id: number }>(base, `/api/errors/${errorId}`, { method: "DELETE" });

// ---- quyền của phiên đang đăng nhập (máy trạm chủ đủ quyền). Server vẫn kiểm lại từng API. ----
let myPerms: Permission[] = [];
let myHost = false;
let permVer = 0;
const permSubs = new Set<() => void>();
export function setMySession(s: { perms?: Permission[]; isHost: boolean }) {
  myPerms = s.isHost ? ALL_PERMS : (s.perms ?? []);
  myHost = s.isHost;
  permVer++;
  permSubs.forEach((f) => f());
}
/** Có quyền này không (để làm mờ nút). */
export const can = (p: Permission) => myHost || myPerms.includes(p);
/** Dùng trong component: vẽ lại khi quyền đổi, trả về hàm can. */
export function useCan(): (p: Permission) => boolean {
  useSyncExternalStore((f) => { permSubs.add(f); return () => { permSubs.delete(f); }; }, () => permVer);
  return can;
}
// Trạm chủ vừa tích lại quyền của mình: áp ngay, không cần đăng nhập lại.
subscribeEvents((e) => {
  if (e.type === "member.updated" && !myHost && e.member.name === apiUser) setMySession({ perms: e.member.perms, isHost: false });
});
