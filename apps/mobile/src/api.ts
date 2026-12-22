import {
  CHAT_MIME_HEADER, FILE_NAME_HEADER, NOTIFICATION_PAGE, TOKEN_HEADER, TOKEN_QUERY, USER_HEADER,
  type AuthError, type AuthFailReason, type AuthLogin, type AuthMe, type AuthSession,
  type ChatAttachment, type ChatMessage, type ChatMessageEdit, type ChatMessagePin,
  type Conversation, type ConversationMessage, type Member, type NewChatMessage,
  type NotificationList, type PinChange, type Project, type PushDeviceInfo, type PushStatus,
  type ProjectLink, type PushSubscriptionInput, type ServerEvent,
} from "@app/shared";

const TOKEN_KEY = "coredesk.mobile.token";
const USER_KEY = "coredesk.mobile.user";

let token = localStorage.getItem(TOKEN_KEY) ?? "";
let userName = localStorage.getItem(USER_KEY) ?? "";

export const getToken = () => token;
export const getSavedUser = () => userName;
export const setSessionCreds = (t: string, u: string) => {
  token = t;
  userName = u;
  if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY);
  if (u) localStorage.setItem(USER_KEY, u); else localStorage.removeItem(USER_KEY);
};

export const baseOrigin = () => window.location.origin;

export const authHeaders = (): Record<string, string> => ({
  ...(token ? { [TOKEN_HEADER]: token } : {}),
  ...(userName ? { [USER_HEADER]: encodeURIComponent(userName) } : {}),
});

export const withToken = (url: string) =>
  token ? `${url}${url.includes("?") ? "&" : "?"}${TOKEN_QUERY}=${encodeURIComponent(token)}` : url;

export const chatFileUrl = (id: string, download = false) =>
  withToken(`${baseOrigin()}/api/chat/files/${encodeURIComponent(id)}${download ? "?download=1" : ""}`);

const authLostHandlers = new Set<(reason: string) => void>();
export function onAuthLost(fn: (reason: string) => void): () => void {
  authLostHandlers.add(fn);
  return () => { authLostHandlers.delete(fn); };
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: AuthFailReason,
    readonly detail?: AuthError,
  ) { super(message); }
}

async function req<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const headers = authHeaders();
  if (init?.body !== undefined) headers["content-type"] = "application/json";
  const r = await fetch(baseOrigin() + path, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) {
    if (r.status === 401 && j?.reason === "no_token") {
      authLostHandlers.forEach((fn) => fn(j?.error ?? "Phiên đăng nhập đã hết hạn"));
    }
    throw new ApiError(j?.error ?? `HTTP ${r.status}`, r.status, j?.reason, j?.reason ? (j as AuthError) : undefined);
  }
  return j as T;
}

export const authApi = {
  login: async (body: AuthLogin): Promise<AuthSession> => {
    const s = await req<AuthSession>("/api/auth/login", { method: "POST", body });
    setSessionCreds(s.token, s.name);
    return s;
  },
  me: () => req<AuthMe>("/api/auth/me"),
  logout: async () => {
    try { await req<{ ok: true }>("/api/auth/logout", { method: "POST" }); } finally { setSessionCreds("", userName); }
  },
  changePin: (body: PinChange) => req<{ ok: true }>("/api/auth/pin", { method: "POST", body }),
};

export const projectsApi = {
  list: () => req<Project[]>("/api/projects"),
};

export const membersApi = {
  list: () => req<Member[]>("/api/members"),
};

export const conversationsApi = {
  list: () => req<Conversation[]>("/api/conversations"),
  openDirect: (member: string) =>
    req<Conversation>("/api/conversations", { method: "POST", body: { kind: "direct", members: [member] } }),
  messages: (id: number, opts?: { before?: number; q?: string; pinned?: boolean }) => {
    const p = new URLSearchParams();
    if (opts?.before) p.set("before", String(opts.before));
    if (opts?.pinned) p.set("pinned", "1");
    else if (opts?.q?.trim()) p.set("q", opts.q.trim());
    const qs = p.toString();
    return req<ConversationMessage[]>(`/api/conversations/${id}/messages${qs ? `?${qs}` : ""}`);
  },
  send: (id: number, body: NewChatMessage) =>
    req<ConversationMessage>(`/api/conversations/${id}/messages`, { method: "POST", body }),
  markRead: (id: number, lastId: number) =>
    req<{ id: number; lastReadId: number }>(`/api/conversations/${id}/read`, { method: "POST", body: { lastId } }),
};

export const projectChatApi = {
  messages: (key: string, opts?: { before?: number; q?: string; pinned?: boolean }) => {
    const p = new URLSearchParams();
    if (opts?.before) p.set("before", String(opts.before));
    if (opts?.pinned) p.set("pinned", "1");
    else if (opts?.q?.trim()) p.set("q", opts.q.trim());
    const qs = p.toString();
    return req<ChatMessage[]>(`/api/projects/${encodeURIComponent(key)}/messages${qs ? `?${qs}` : ""}`);
  },
  send: (key: string, body: NewChatMessage) =>
    req<ChatMessage>(`/api/projects/${encodeURIComponent(key)}/messages`, { method: "POST", body }),
  markRead: (key: string) =>
    req<{ ids: number[]; unread: number }>(`/api/projects/${encodeURIComponent(key)}/chat/read`, { method: "POST" }),
};

export const linksApi = {
  list: (key: string) => req<ProjectLink[]>(`/api/projects/${encodeURIComponent(key)}/links`),
};

export const messagesApi = {
  edit: (id: number, body: string) =>
    req<ChatMessage | ConversationMessage>(`/api/messages/${id}`, { method: "PATCH", body: { body } satisfies ChatMessageEdit }),
  pin: (id: number, pinned: boolean) =>
    req<ChatMessage | ConversationMessage>(`/api/messages/${id}/pin`, { method: "POST", body: { pinned } satisfies ChatMessagePin }),
  remove: (id: number) => req<{ ok: true }>(`/api/messages/${id}`, { method: "DELETE" }),
  uploadFile: async (file: File): Promise<ChatAttachment> => {
    const r = await fetch(`${baseOrigin()}/api/chat/files`, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "content-type": "application/octet-stream",
        [FILE_NAME_HEADER]: encodeURIComponent(file.name),
        ...(file.type ? { [CHAT_MIME_HEADER]: file.type } : {}),
      },
      body: file,
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw new ApiError(j?.error ?? `Tải tệp lỗi (${r.status})`, r.status);
    return j as ChatAttachment;
  },
};

export const notificationsApi = {
  list: (limit = NOTIFICATION_PAGE) => req<NotificationList>(`/api/notifications?limit=${limit}`),
  markRead: (ids?: number[]) =>
    req<{ ids: number[]; unread: number }>("/api/notifications/read", { method: "POST", body: ids ? { ids } : {} }),
};

export const pushApi = {
  status: () => req<PushStatus>("/api/push/status"),
  subscribe: (body: PushSubscriptionInput) =>
    req<PushDeviceInfo>("/api/push/subscribe", { method: "POST", body }),
  unsubscribe: (endpoint: string) =>
    req<{ ok: true; removed: boolean }>("/api/push/unsubscribe", { method: "POST", body: { endpoint } }),
  test: () => req<{ ok: true; sent: number; failed: number; removed: number }>("/api/push/test", { method: "POST" }),
};

// ---- Web Push browser helpers ----
function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function ensureServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  return navigator.serviceWorker.register("/m/sw.js", { scope: "/m/" });
}

export async function getCurrentPushSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration("/m/");
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

export async function enableBrowserPush(publicKey: string, deviceLabel: string): Promise<PushDeviceInfo> {
  const reg = await ensureServiceWorker();
  if (!reg) throw new Error("Trình duyệt không hỗ trợ Service Worker");
  await navigator.serviceWorker.ready;
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Bạn chưa cấp quyền thông báo cho CoreDesk");
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }
  const json = sub.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys?.auth) {
    throw new Error("Không lấy được khóa đăng ký Web Push từ thiết bị");
  }
  return pushApi.subscribe({
    endpoint: json.endpoint,
    keys: { p256dh: json.keys.p256dh, auth: json.keys.auth },
    deviceLabel,
  });
}

export async function disableBrowserPush(): Promise<void> {
  const sub = await getCurrentPushSubscription();
  if (!sub) return;
  const endpoint = sub.endpoint;
  try { await pushApi.unsubscribe(endpoint); } catch {}
  try { await sub.unsubscribe(); } catch {}
}

// ---- WebSocket realtime (tự nối lại khi chuyển app / mở khóa màn hình) ----
export type LinkState = "connecting" | "online" | "offline";
const WS_UNAUTHORIZED = 4401;

export function connectWs(onEvent: (e: ServerEvent) => void, onState: (s: LinkState) => void): () => void {
  let ws: WebSocket | null = null;
  let timer: number | undefined;
  let stopped = false;

  const open = () => {
    if (stopped || !token) return;
    clearTimeout(timer);
    onState("connecting");
    const wsBase = baseOrigin().replace(/^http/, "ws");
    ws = new WebSocket(withToken(`${wsBase}/ws`));
    let revokedReason = "";
    ws.onopen = () => onState("online");
    ws.onmessage = (m) => {
      try {
        const ev = JSON.parse(m.data) as ServerEvent;
        if (ev.type === "auth.revoked") revokedReason = ev.reason;
        onEvent(ev);
      } catch {}
    };
    ws.onclose = (ev) => {
      ws = null;
      if (stopped) return;
      onState("offline");
      if (ev.code === WS_UNAUTHORIZED) {
        authLostHandlers.forEach((fn) => fn(revokedReason || "Phiên đăng nhập đã hết hạn"));
        return;
      }
      timer = window.setTimeout(open, 2500);
    };
  };

  const kickReconnect = () => {
    if (stopped || document.hidden) return;
    if (!ws || ws.readyState === WebSocket.CLOSED) open();
  };

  document.addEventListener("visibilitychange", kickReconnect);
  window.addEventListener("online", kickReconnect);
  open();

  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", kickReconnect);
    window.removeEventListener("online", kickReconnect);
    ws?.close();
  };
}
