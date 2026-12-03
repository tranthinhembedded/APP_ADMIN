import { DEFAULT_PORT, NOTIFICATION_PAGE, USER_HEADER, type NotificationList, type ServerEvent } from "@app/shared";
import { invoke } from "@tauri-apps/api/core";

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

// ---- gọi Rust ----
export interface HostInfo { port: number; data_dir: string; log_file: string }
export const startHostServer = (dataDir: string, backupDir: string) =>
  invoke<HostInfo>("start_host_server", { dataDir: dataDir || null, backupDir: backupDir || null });
export const hostServerExitCode = () => invoke<number | null>("host_server_exit_code");
export const lanIp = () => (inTauri ? invoke<string | null>("lan_ip") : Promise.resolve(null));
export const openExternal = (target: string) =>
  inTauri ? invoke<void>("open_external", { target }) : Promise.resolve(void window.open(target, "_blank"));
export const tailscaleIp = () => (inTauri ? invoke<string | null>("tailscale_ip") : Promise.resolve(null));

// ---- REST ----
// Tên người dùng gửi kèm mọi request để server ghi nhật ký hoạt động.
let apiUser = "";
export const setApiUser = (name: string) => { apiUser = name; };

export async function api<T>(base: string, path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const headers: Record<string, string> = { [USER_HEADER]: encodeURIComponent(apiUser) };
  if (init?.body) headers["content-type"] = "application/json";
  const r = await fetch(base + path, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
  return r.json();
}

// ---- WebSocket tự nối lại ----
export type LinkState = "connecting" | "online" | "offline";

export function connectEvents(base: string, onEvent: (e: ServerEvent) => void, onState: (s: LinkState) => void) {
  let ws: WebSocket | null = null;
  let timer: number | undefined;
  let stopped = false;
  const open = () => {
    onState("connecting");
    // Gửi kèm tên để server biết ai đang online và chỉ đẩy tin trò chuyện riêng tới đúng người.
    ws = new WebSocket(base.replace(/^http/, "ws") + "/ws?user=" + encodeURIComponent(apiUser));
    ws.onopen = () => onState("online");
    ws.onmessage = (m) => onEvent(JSON.parse(m.data));
    ws.onclose = () => {
      if (stopped) return;
      onState("offline");
      timer = window.setTimeout(open, 2000);
    };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); ws?.close(); };
}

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
