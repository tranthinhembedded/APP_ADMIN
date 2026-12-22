import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  NOTIFICATION_KIND_LABEL,
  type AppNotification, type AuthMe, type ChatAttachment, type ChatMessage,
  type Conversation, type ConversationMessage, type Member, type Project,
  type ProjectLink, type PushStatus, type ServerEvent,
} from "@app/shared";
import {
  ApiError, authApi, chatFileUrl, connectWs, conversationsApi, disableBrowserPush,
  enableBrowserPush, ensureServiceWorker, getCurrentPushSubscription, getSavedUser,
  getToken, linksApi, membersApi, messagesApi, notificationsApi, onAuthLost, projectChatApi,
  projectsApi, pushApi, type LinkState,
} from "./api";
import {
  IconBack, IconBell, IconChat, IconCheck, IconClose, IconFile, IconHash, IconLink,
  IconLogo, IconPaperclip, IconPin, IconPlus, IconSearch, IconSend, IconUser, IconVideo,
} from "./icons";
import {
  avatarColor, detectDeviceLabel, fmtRelative, fmtSize, fmtTime, initials,
  isIos, isSecureForPush, isStandalone, stripAccents,
} from "./ui";

type Tab = "chat" | "notifs" | "account";
type ActiveRoom =
  | { kind: "project"; key: string }
  | { kind: "conv"; id: number };
type AnyMessage = (ChatMessage | ConversationMessage) & { conversationId?: number; projectId?: number };

function parseHash(): { tab: Tab; room: ActiveRoom | null } {
  const h = window.location.hash.replace(/^#/, "");
  if (h.startsWith("proj/")) return { tab: "chat", room: { kind: "project", key: decodeURIComponent(h.slice(5)) } };
  if (h.startsWith("conv/")) {
    const id = Number(h.slice(5));
    if (Number.isInteger(id) && id > 0) return { tab: "chat", room: { kind: "conv", id } };
  }
  if (h === "notifs") return { tab: "notifs", room: null };
  if (h === "account") return { tab: "account", room: null };
  return { tab: "chat", room: null };
}

function setHash(tab: Tab, room: ActiveRoom | null) {
  const next = room
    ? room.kind === "project" ? `#proj/${encodeURIComponent(room.key)}` : `#conv/${room.id}`
    : `#${tab}`;
  if (window.location.hash !== next) window.history.replaceState(null, "", `/m/${next}`);
}

export function App() {
  const [me, setMe] = useState<AuthMe | null>(null);
  const [booting, setBooting] = useState(true);
  const [authBanner, setAuthBanner] = useState("");
  const [linkState, setLinkState] = useState<LinkState>("connecting");

  const initNav = useMemo(parseHash, []);
  const [tab, setTab] = useState<Tab>(initNav.tab);
  const [room, setRoom] = useState<ActiveRoom | null>(initNav.room);

  const [projects, setProjects] = useState<Project[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<string[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [notifUnread, setNotifUnread] = useState(0);
  const [pushStatus, setPushStatus] = useState<PushStatus | null>(null);
  const [browserSubEndpoint, setBrowserSubEndpoint] = useState<string | null>(null);
  const [toast, setToast] = useState("");

  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2800);
  }, []);

  const refreshPushState = useCallback(async () => {
    try {
      const st = await pushApi.status();
      setPushStatus(st);
    } catch {}
    try {
      const sub = await getCurrentPushSubscription();
      setBrowserSubEndpoint(sub?.endpoint ?? null);
    } catch {
      setBrowserSubEndpoint(null);
    }
  }, []);

  const loadAll = useCallback(async () => {
    const [p, c, m, n] = await Promise.all([
      projectsApi.list(),
      conversationsApi.list(),
      membersApi.list().catch(() => [] as Member[]),
      notificationsApi.list(),
    ]);
    setProjects(p);
    setConversations(c);
    setMembers(m);
    setNotifications(n.items);
    setNotifUnread(n.unread);
    void refreshPushState();
  }, [refreshPushState]);

  // Kiểm tra phiên khi mở app & đăng ký Service Worker sớm
  useEffect(() => {
    void ensureServiceWorker().catch(() => {});
    const offLost = onAuthLost((reason) => {
      setMe(null);
      setAuthBanner(reason);
    });
    const onSwMessage = (ev: MessageEvent) => {
      if (ev.data?.type === "coredesk:navigate" && typeof ev.data.url === "string") {
        const idx = ev.data.url.indexOf("#");
        if (idx >= 0) {
          window.location.hash = ev.data.url.slice(idx);
          const next = parseHash();
          setTab(next.tab);
          setRoom(next.room);
        }
      }
    };
    navigator.serviceWorker?.addEventListener?.("message", onSwMessage);

    const onHashChange = () => {
      const next = parseHash();
      setTab(next.tab);
      setRoom(next.room);
    };
    window.addEventListener("hashchange", onHashChange);

    (async () => {
      if (!getToken()) { setBooting(false); return; }
      try {
        const info = await authApi.me();
        setMe(info);
        await loadAll();
      } catch {
        setMe(null);
      } finally {
        setBooting(false);
      }
    })();

    return () => {
      offLost();
      navigator.serviceWorker?.removeEventListener?.("message", onSwMessage);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, [loadAll]);

  // Đồng bộ badge icon ngoài màn hình chính
  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (!me) { void nav.clearAppBadge?.().catch(() => {}); return; }
    if (notifUnread > 0) void nav.setAppBadge?.(notifUnread).catch(() => {});
    else void nav.clearAppBadge?.().catch(() => {});
  }, [me, notifUnread]);

  // Lưu tham chiếu room hiện tại để WS handler xử lý không bị stale closure
  const roomRef = useRef<ActiveRoom | null>(room);
  roomRef.current = room;
  const meRef = useRef<AuthMe | null>(me);
  meRef.current = me;

  // Event bus nội bộ cho ChatRoom đang mở
  const roomEventListeners = useRef(new Set<(ev: ServerEvent) => void>());

  useEffect(() => {
    if (!me) return;
    return connectWs((ev) => {
      roomEventListeners.current.forEach((fn) => fn(ev));
      if (ev.type === "hello") {
        setOnlineUsers(ev.users ?? []);
        void loadAll().catch(() => {});
      } else if (ev.type === "presence") {
        setOnlineUsers(ev.users ?? []);
      } else if (ev.type === "project.created") {
        setProjects((xs) => [...xs.filter((x) => x.id !== ev.project.id), ev.project]);
      } else if (ev.type === "project.updated") {
        setProjects((xs) => xs.map((x) => (x.id === ev.project.id ? ev.project : x)));
      } else if (ev.type === "project.deleted") {
        setProjects((xs) => xs.filter((x) => x.id !== ev.id));
      } else if (ev.type === "conversation.upserted") {
        setConversations((xs) => {
          const prev = xs.find((x) => x.id === ev.conversation.id);
          const merged: Conversation = { ...ev.conversation, lastReadId: prev?.lastReadId ?? 0, unread: prev?.unread ?? 0 };
          return prev
            ? xs.map((x) => (x.id === ev.conversation.id ? merged : x))
            : [merged, ...xs];
        });
      } else if (ev.type === "conversation.removed") {
        setConversations((xs) => xs.filter((x) => x.id !== ev.id));
      } else if (ev.type === "conversation.read") {
        setConversations((xs) => xs.map((c) => (c.id === ev.id ? { ...c, lastReadId: Math.max(c.lastReadId, ev.lastReadId), unread: 0 } : c)));
      } else if (ev.type === "dm.added") {
        const msg = ev.message;
        const isViewing = roomRef.current?.kind === "conv" && roomRef.current.id === msg.conversationId;
        const fromMe = msg.sender.toLowerCase() === (meRef.current?.name ?? "").toLowerCase();
        setConversations((xs) => {
          const hit = xs.find((c) => c.id === msg.conversationId);
          if (!hit) { void conversationsApi.list().then(setConversations).catch(() => {}); return xs; }
          const updated: Conversation = {
            ...hit,
            lastMessage: { id: msg.id, sender: msg.sender, body: msg.body, createdAt: msg.createdAt },
            unread: isViewing || fromMe ? 0 : hit.unread + 1,
          };
          return [updated, ...xs.filter((c) => c.id !== msg.conversationId)];
        });
      } else if (ev.type === "notification.upserted") {
        setNotifUnread(ev.unread);
        setNotifications((xs) => [ev.notification, ...xs.filter((x) => x.id !== ev.notification.id)].slice(0, 80));
      } else if (ev.type === "notification.read") {
        setNotifUnread(ev.unread);
        setNotifications((xs) => xs.map((x) => (ev.ids === "all" || ev.ids.includes(x.id) ? { ...x, read: true } : x)));
      }
    }, setLinkState);
  }, [me, loadAll]);

  const navigate = (nextTab: Tab, nextRoom: ActiveRoom | null = null) => {
    setTab(nextTab);
    setRoom(nextRoom);
    setHash(nextTab, nextRoom);
  };

  // Tính số tin chưa đọc theo từng dự án (từ thông báo chưa đọc có link.view === "chat")
  const projUnreadMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of notifications) {
      if (!n.read && n.link.projectKey && n.link.view === "chat") {
        const k = n.link.projectKey.toUpperCase();
        map.set(k, (map.get(k) ?? 0) + Math.max(1, n.count));
      }
    }
    return map;
  }, [notifications]);

  const totalChatUnread = useMemo(() => {
    let n = 0;
    for (const c of conversations) n += c.unread;
    for (const v of projUnreadMap.values()) n += v;
    return n;
  }, [conversations, projUnreadMap]);

  if (booting) {
    return (
      <div className="login-wrap">
        <div className="empty">Đang kết nối CoreDesk...</div>
      </div>
    );
  }

  if (!me) {
    return (
      <PinLogin
        banner={authBanner}
        onLoggedIn={async (info) => {
          setAuthBanner("");
          setMe(info);
          await loadAll();
        }}
      />
    );
  }

  // Nếu đang mở phòng chat cụ thể -> màn hình chat toàn trang
  if (room) {
    const title = room.kind === "project"
      ? (projects.find((p) => p.key.toUpperCase() === room.key.toUpperCase())?.name || room.key)
      : (() => {
        const c = conversations.find((x) => x.id === room.id);
        if (!c) return "Trò chuyện";
        return c.kind === "group" ? c.name : (c.members.find((m) => m.toLowerCase() !== me.name.toLowerCase()) || c.members[0] || "Cá nhân");
      })();
    const subtitle = room.kind === "project"
      ? `Nhóm dự án · ${room.key.toUpperCase()}`
      : (() => {
        const c = conversations.find((x) => x.id === room.id);
        if (!c) return "";
        if (c.kind === "group") return `${c.members.length} thành viên`;
        const peer = c.members.find((m) => m.toLowerCase() !== me.name.toLowerCase());
        return peer && onlineUsers.some((u) => u.toLowerCase() === peer.toLowerCase()) ? "Đang trực tuyến" : "Ngoại tuyến";
      })();
    const mentionPool = room.kind === "project"
      ? (() => {
        const p = projects.find((x) => x.key.toUpperCase() === room.key.toUpperCase());
        return p?.members.length ? p.members : members.map((m) => m.name);
      })()
      : (conversations.find((x) => x.id === room.id)?.members ?? []);

    return (
      <div className="m-shell">
        <ChatRoomView
          room={room}
          me={me.name}
          title={title}
          subtitle={subtitle}
          mentionPool={mentionPool}
          subscribe={(fn) => { roomEventListeners.current.add(fn); return () => { roomEventListeners.current.delete(fn); }; }}
          onBack={() => navigate("chat", null)}
          onToast={showToast}
        />
        {toast && <div className="toast">{toast}</div>}
      </div>
    );
  }

  return (
    <div className="m-shell">
      <header className="m-header">
        <IconLogo size={30} />
        <div className="m-header-title">
          <h1>{tab === "chat" ? "CoreDesk · Chat" : tab === "notifs" ? "Thông báo" : "Tài khoản"}</h1>
          <div className="m-header-sub">
            <span className={`dot ${linkState}`} />
            <span>{linkState === "online" ? `${me.name} · Đã kết nối` : linkState === "connecting" ? "Đang nối máy chủ..." : "Mất kết nối"}</span>
          </div>
        </div>
        {tab === "notifs" && notifUnread > 0 && (
          <button
            className="btn sm secondary"
            onClick={async () => {
              const r = await notificationsApi.markRead();
              setNotifUnread(r.unread);
              setNotifications((xs) => xs.map((x) => ({ ...x, read: true })));
              showToast("Đã đánh dấu đọc hết");
            }}
          >
            <IconCheck size={14} /> Đọc hết
          </button>
        )}
      </header>

      <main className="m-content">
        {tab === "chat" && (
          <ChatListView
            me={me.name}
            projects={projects}
            conversations={conversations}
            members={members}
            onlineUsers={onlineUsers}
            projUnreadMap={projUnreadMap}
            onOpenRoom={(r) => navigate("chat", r)}
            onCreatedConv={(c) => {
              setConversations((xs) => [c, ...xs.filter((x) => x.id !== c.id)]);
              navigate("chat", { kind: "conv", id: c.id });
            }}
            onToast={showToast}
          />
        )}

        {tab === "notifs" && (
          <NotificationsView
            items={notifications}
            onOpenNotification={async (n) => {
              if (!n.read) {
                try {
                  const r = await notificationsApi.markRead([n.id]);
                  setNotifUnread(r.unread);
                  setNotifications((xs) => xs.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
                } catch {}
              }
              if (n.link.conversationId) {
                navigate("chat", { kind: "conv", id: n.link.conversationId });
              } else if (n.link.projectKey && n.link.view === "chat") {
                navigate("chat", { kind: "project", key: n.link.projectKey });
              }
            }}
          />
        )}

        {tab === "account" && (
          <AccountView
            me={me}
            linkState={linkState}
            pushStatus={pushStatus}
            browserSubEndpoint={browserSubEndpoint}
            onRefreshPush={refreshPushState}
            onLogout={async () => {
              await disableBrowserPush();
              await authApi.logout();
              setMe(null);
              navigate("chat", null);
            }}
            onToast={showToast}
          />
        )}
      </main>

      <nav className="m-tabs" aria-label="Điều hướng chính">
        <button className={`m-tab ${tab === "chat" ? "active" : ""}`} onClick={() => navigate("chat", null)}>
          <span className="m-tab-icon">
            <IconChat />
            {totalChatUnread > 0 && <span className="m-badge">{totalChatUnread > 99 ? "99+" : totalChatUnread}</span>}
          </span>
          <span>Chat</span>
        </button>
        <button className={`m-tab ${tab === "notifs" ? "active" : ""}`} onClick={() => navigate("notifs", null)}>
          <span className="m-tab-icon">
            <IconBell />
            {notifUnread > 0 && <span className="m-badge">{notifUnread > 99 ? "99+" : notifUnread}</span>}
          </span>
          <span>Thông báo</span>
        </button>
        <button className={`m-tab ${tab === "account" ? "active" : ""}`} onClick={() => navigate("account", null)}>
          <span className="m-tab-icon"><IconUser /></span>
          <span>Tài khoản</span>
        </button>
      </nav>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

// ============================================================================
// 1. Màn đăng nhập PIN
// ============================================================================
function PinLogin({ banner, onLoggedIn }: { banner: string; onLoggedIn: (me: AuthMe) => Promise<void> }) {
  const [name, setName] = useState(getSavedUser());
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [needSetup, setNeedSetup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(banner);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) { setErr("Nhập tên tài khoản của bạn"); return; }
    if (needSetup && pin !== confirmPin) { setErr("Mã PIN nhập lại không khớp"); return; }
    setBusy(true);
    setErr("");
    try {
      const s = await authApi.login({ name: clean, pin: pin.trim() || undefined, setupPin: needSetup || undefined });
      await onLoggedIn({ name: s.name, isHost: s.isHost, perms: s.perms, createdAt: new Date().toISOString() });
    } catch (ex) {
      if (ex instanceof ApiError) {
        if (ex.reason === "need_setup") {
          setNeedSetup(true);
          setErr("Tài khoản chưa có mã PIN. Hãy tạo mã PIN 4–6 số cho lần đăng nhập đầu.");
        } else if (ex.reason === "wrong_pin" && ex.detail?.triesLeft !== undefined) {
          setErr(`Sai mã PIN (còn ${ex.detail.triesLeft} lần thử)`);
        } else if (ex.reason === "locked" && ex.detail?.retryAfterSec) {
          setErr(`Tài khoản tạm khóa, thử lại sau ${Math.ceil(ex.detail.retryAfterSec / 60)} phút`);
        } else {
          setErr(ex.message);
        }
      } else {
        setErr("Không kết nối được tới máy chủ CoreDesk");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <IconLogo size={42} />
          <div>
            <h1>CoreDesk Mobile</h1>
            <p>{window.location.host} · Chat & Thông báo</p>
          </div>
        </div>

        {err && <div className="alert error">{err}</div>}

        <div className="field">
          <label htmlFor="m-name">Tên tài khoản</label>
          <input
            id="m-name"
            className="input"
            value={name}
            onChange={(e) => { setName(e.target.value); setNeedSetup(false); }}
            placeholder="VD: Thinh, Đạt"
            autoComplete="username"
            autoCapitalize="words"
          />
        </div>

        <div className="field">
          <label htmlFor="m-pin">{needSetup ? "Tạo mã PIN mới (4–6 số)" : "Mã PIN (4–6 số)"}</label>
          <input
            id="m-pin"
            className="input"
            type="password"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={6}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            placeholder="••••"
            autoComplete="current-password"
          />
        </div>

        {needSetup && (
          <div className="field">
            <label htmlFor="m-pin2">Nhập lại mã PIN</label>
            <input
              id="m-pin2"
              className="input"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={6}
              value={confirmPin}
              onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ""))}
              placeholder="••••"
            />
          </div>
        )}

        <button className="btn primary full" type="submit" disabled={busy}>
          {busy ? "Đang đăng nhập..." : needSetup ? "Đặt PIN & Đăng nhập" : "Đăng nhập"}
        </button>
      </form>
    </div>
  );
}

// ============================================================================
// 2. Danh sách phòng Chat (Nhóm dự án + Trò chuyện cá nhân/nhóm)
// ============================================================================
function ChatListView({
  me, projects, conversations, members, onlineUsers, projUnreadMap, onOpenRoom, onCreatedConv, onToast,
}: {
  me: string;
  projects: Project[];
  conversations: Conversation[];
  members: Member[];
  onlineUsers: string[];
  projUnreadMap: Map<string, number>;
  onOpenRoom: (r: ActiveRoom) => void;
  onCreatedConv: (c: Conversation) => void;
  onToast: (m: string) => void;
}) {
  const [q, setQ] = useState("");
  const [pickNew, setPickNew] = useState(false);

  const normQ = stripAccents(q.trim());
  const filteredProjects = useMemo(
    () => projects.filter((p) => !normQ || stripAccents(`${p.key} ${p.name}`).includes(normQ)),
    [projects, normQ],
  );
  const filteredConvs = useMemo(
    () => conversations.filter((c) => {
      if (!normQ) return true;
      const peer = c.kind === "group" ? c.name : c.members.filter((m) => m.toLowerCase() !== me.toLowerCase()).join(", ");
      return stripAccents(`${peer} ${c.lastMessage?.body ?? ""}`).includes(normQ);
    }),
    [conversations, normQ, me],
  );

  const otherMembers = useMemo(
    () => members.filter((m) => m.name.toLowerCase() !== me.toLowerCase()),
    [members, me],
  );

  return (
    <>
      <div className="search-box">
        <IconSearch size={17} />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Tìm dự án, thành viên..."
          aria-label="Tìm cuộc trò chuyện"
        />
        {q && (
          <button onClick={() => setQ("")} aria-label="Xóa tìm kiếm">
            <IconClose size={16} />
          </button>
        )}
      </div>

      <div className="sec-head">
        <span>Nhóm dự án ({filteredProjects.length})</span>
      </div>
      <div className="room-list">
        {filteredProjects.map((p) => {
          const unread = projUnreadMap.get(p.key.toUpperCase()) ?? 0;
          return (
            <button
              key={p.id}
              className={`room-row ${unread > 0 ? "unread" : ""}`}
              onClick={() => onOpenRoom({ kind: "project", key: p.key })}
            >
              <span className="avatar proj"><IconHash /></span>
              <span className="room-body">
                <span className="room-top">
                  <span className="room-name">{p.name}</span>
                  <span className="pill muted">{p.key}</span>
                </span>
                <span className="room-preview">
                  {p.members.length ? `${p.members.length} thành viên` : "Toàn nhóm"}
                </span>
              </span>
              {unread > 0 && <span className="unread-pill">{unread}</span>}
            </button>
          );
        })}
        {!filteredProjects.length && <div className="empty">Không có nhóm dự án phù hợp</div>}
      </div>

      <div className="sec-head">
        <span>Trò chuyện ({filteredConvs.length})</span>
        <button className="btn sm secondary" onClick={() => setPickNew(true)}>
          <IconPlus size={14} /> Nhắn mới
        </button>
      </div>
      <div className="room-list">
        {filteredConvs.map((c) => {
          const peer = c.kind === "group"
            ? c.name
            : (c.members.find((m) => m.toLowerCase() !== me.toLowerCase()) || c.members[0] || "Cá nhân");
          const isOnline = c.kind === "direct" && onlineUsers.some((u) => u.toLowerCase() === peer.toLowerCase());
          return (
            <button
              key={c.id}
              className={`room-row ${c.unread > 0 ? "unread" : ""}`}
              onClick={() => onOpenRoom({ kind: "conv", id: c.id })}
            >
              <span className="avatar" style={{ background: avatarColor(peer) }}>
                {initials(peer)}
                {isOnline && <span className="avatar-online" />}
              </span>
              <span className="room-body">
                <span className="room-top">
                  <span className="room-name">{peer}</span>
                  {c.lastMessage && <span className="room-time">{fmtRelative(c.lastMessage.createdAt)}</span>}
                </span>
                <span className="room-preview">
                  {c.lastMessage
                    ? `${c.lastMessage.sender === me ? "Bạn: " : c.kind === "group" ? `${c.lastMessage.sender}: ` : ""}${c.lastMessage.body || "[Tệp đính kèm]"}`
                    : "Chưa có tin nhắn"}
                </span>
              </span>
              {c.unread > 0 && <span className="unread-pill">{c.unread}</span>}
            </button>
          );
        })}
        {!filteredConvs.length && <div className="empty">Chưa có cuộc trò chuyện riêng</div>}
      </div>

      {pickNew && (
        <div className="sheet-bg" onClick={() => setPickNew(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-title">
              <span>Nhắn tin riêng với thành viên</span>
              <button onClick={() => setPickNew(false)} aria-label="Đóng"><IconClose /></button>
            </div>
            {otherMembers.map((m) => {
              const online = onlineUsers.some((u) => u.toLowerCase() === m.name.toLowerCase());
              return (
                <button
                  key={m.name}
                  className="room-row"
                  onClick={async () => {
                    try {
                      const c = await conversationsApi.openDirect(m.name);
                      setPickNew(false);
                      onCreatedConv(c);
                    } catch (e) {
                      onToast((e as Error).message);
                    }
                  }}
                >
                  <span className="avatar sm" style={{ background: avatarColor(m.name) }}>
                    {initials(m.name)}
                    {online && <span className="avatar-online" />}
                  </span>
                  <span className="room-body">
                    <span className="room-name">{m.name}</span>
                    <span className="room-preview">{online ? "Đang trực tuyến" : "Ngoại tuyến"}</span>
                  </span>
                </button>
              );
            })}
            {!otherMembers.length && <div className="empty">Chưa có thành viên khác</div>}
          </div>
        </div>
      )}
    </>
  );
}

// ============================================================================
// 3. Phòng Chat chi tiết (gửi tin, đính kèm ảnh/tệp, @nhắc, trả lời, sửa/ghim/xóa)
// ============================================================================
function ChatRoomView({
  room, me, title, subtitle, mentionPool, subscribe, onBack, onToast,
}: {
  room: ActiveRoom;
  me: string;
  title: string;
  subtitle: string;
  mentionPool: string[];
  subscribe: (fn: (ev: ServerEvent) => void) => () => void;
  onBack: () => void;
  onToast: (m: string) => void;
}) {
  const [msgs, setMsgs] = useState<AnyMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  const [mode, setMode] = useState<"normal" | "search" | "pinned" | "links">("normal");
  const [links, setLinks] = useState<ProjectLink[] | null>(null);
  const [searchQ, setSearchQ] = useState("");

  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<AnyMessage | null>(null);
  const [editing, setEditing] = useState<AnyMessage | null>(null);
  const [pendingAtts, setPendingAtts] = useState<ChatAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);

  const [selectedMsg, setSelectedMsg] = useState<AnyMessage | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  }, []);

  const markRoomRead = useCallback((list: AnyMessage[]) => {
    if (room.kind === "conv") {
      const lastId = list[list.length - 1]?.id ?? 0;
      if (lastId > 0) void conversationsApi.markRead(room.id, lastId).catch(() => {});
    } else {
      void projectChatApi.markRead(room.key).catch(() => {});
    }
  }, [room]);

  const loadMessages = useCallback(async (opts?: { q?: string; pinned?: boolean }) => {
    setLoading(true);
    try {
      const list = room.kind === "project"
        ? await projectChatApi.messages(room.key, opts)
        : await conversationsApi.messages(room.id, opts);
      setMsgs(list);
      setHasMore(!opts?.q && !opts?.pinned && list.length >= 50);
      if (!opts?.q && !opts?.pinned) {
        markRoomRead(list);
        scrollToBottom();
      }
    } catch (e) {
      onToast((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [room, markRoomRead, scrollToBottom, onToast]);

  useEffect(() => {
    setMode("normal");
    setSearchQ("");
    setReplyTo(null);
    setEditing(null);
    setPendingAtts([]);
    void loadMessages();
  }, [room, loadMessages]);

  // Realtime cập nhật tin nhắn
  useEffect(() => {
    return subscribe((ev) => {
      if (mode !== "normal") return;
      if (room.kind === "project") {
        if (ev.type === "chat.added" && ev.message) {
          setMsgs((xs) => {
            if (xs.some((x) => x.id === ev.message.id)) return xs;
            // Kiểm tra cùng projectId nếu đã có tin, hoặc tải nếu trùng kênh
            const knownPid = xs[0]?.projectId;
            if (knownPid && ev.message.projectId !== knownPid) return xs;
            const next = [...xs, ev.message];
            markRoomRead(next);
            scrollToBottom();
            return next;
          });
        } else if (ev.type === "chat.updated") {
          setMsgs((xs) => xs.map((x) => (x.id === ev.message.id ? ev.message : x)));
        } else if (ev.type === "chat.deleted") {
          setMsgs((xs) => xs.filter((x) => x.id !== ev.id));
        }
      } else {
        if (ev.type === "dm.added" && ev.message.conversationId === room.id) {
          setMsgs((xs) => {
            if (xs.some((x) => x.id === ev.message.id)) return xs;
            const next = [...xs, ev.message];
            markRoomRead(next);
            scrollToBottom();
            return next;
          });
        } else if (ev.type === "dm.updated" && ev.message.conversationId === room.id) {
          setMsgs((xs) => xs.map((x) => (x.id === ev.message.id ? ev.message : x)));
        } else if (ev.type === "dm.deleted" && ev.conversationId === room.id) {
          setMsgs((xs) => xs.filter((x) => x.id !== ev.id));
        }
      }
    });
  }, [room, mode, subscribe, markRoomRead, scrollToBottom]);

  // Gợi ý @nhắc tên khi đang gõ
  const mentionCandidates = useMemo(() => {
    const m = /(?:^|\s)@([^\s@]*)$/.exec(draft);
    if (!m) return [];
    const q = stripAccents(m[1]);
    return mentionPool
      .filter((n) => n.toLowerCase() !== me.toLowerCase() && (!q || stripAccents(n).includes(q)))
      .slice(0, 6);
  }, [draft, mentionPool, me]);

  const insertMention = (name: string) => {
    setDraft((d) => d.replace(/(^|\s)@[^\s@]*$/, `$1@${name} `));
    inputRef.current?.focus();
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const f of Array.from(files)) {
        const att = await messagesApi.uploadFile(f);
        setPendingAtts((xs) => [...xs, att]);
      }
    } catch (e) {
      onToast((e as Error).message);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const sendMessage = async () => {
    const text = draft.trim();
    if (editing) {
      if (!text) return;
      setSending(true);
      try {
        const updated = await messagesApi.edit(editing.id, text);
        setMsgs((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
        setEditing(null);
        setDraft("");
      } catch (e) {
        onToast((e as Error).message);
      } finally {
        setSending(false);
      }
      return;
    }

    if (!text && !pendingAtts.length) return;
    setSending(true);
    try {
      const payload = {
        body: text,
        replyToId: replyTo?.id ?? null,
        attachments: pendingAtts.length ? pendingAtts : undefined,
      };
      const added = room.kind === "project"
        ? await projectChatApi.send(room.key, payload)
        : await conversationsApi.send(room.id, payload);
      setMsgs((xs) => (xs.some((x) => x.id === added.id) ? xs : [...xs, added]));
      setDraft("");
      setReplyTo(null);
      setPendingAtts([]);
      scrollToBottom();
    } catch (e) {
      onToast((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const loadOlder = async () => {
    const first = msgs[0];
    if (!first || loadingMore) return;
    setLoadingMore(true);
    try {
      const older = room.kind === "project"
        ? await projectChatApi.messages(room.key, { before: first.id })
        : await conversationsApi.messages(room.id, { before: first.id });
      setMsgs((xs) => [...older, ...xs]);
      setHasMore(older.length >= 50);
    } catch (e) {
      onToast((e as Error).message);
    } finally {
      setLoadingMore(false);
    }
  };

  const renderBody = (text: string) => {
    if (!text) return null;
    const parts = text.split(/(@[\p{L}\p{N}_-]+(?:\s[\p{L}\p{N}_-]+)?)/gu);
    return parts.map((part, i) =>
      part.startsWith("@") && mentionPool.some((n) => `@${n.toLowerCase()}` === part.toLowerCase())
        ? <span key={i} className="msg-mention">{part}</span>
        : <span key={i}>{part}</span>,
    );
  };

  const header = (
      <header className="m-header">
        <button className="m-icon-btn ghost" onClick={onBack} aria-label="Quay lại">
          <IconBack />
        </button>
        <div className="m-header-title">
          <h1>{title}</h1>
          {subtitle && <div className="m-header-sub">{subtitle}</div>}
        </div>
        {room.kind === "project" && (
          <button
            className={`m-icon-btn ${mode === "links" ? "active" : ""}`}
            aria-label="Liên kết của dự án"
            onClick={() => {
              if (mode === "links") { setMode("normal"); return; }
              setMode("links"); setLinks(null);
              linksApi.list(room.key).then(setLinks).catch(() => { setLinks([]); onToast("Không tải được liên kết"); });
            }}
          >
            <IconLink />
          </button>
        )}
        <button
          className={`m-icon-btn ${mode === "search" ? "active" : ""}`}
          aria-label="Tìm tin nhắn"
          onClick={() => {
            if (mode === "search") { setMode("normal"); setSearchQ(""); void loadMessages(); }
            else setMode("search");
          }}
        >
          <IconSearch />
        </button>
        <button
          className={`m-icon-btn ${mode === "pinned" ? "active" : ""}`}
          aria-label="Tin nhắn đã ghim"
          onClick={() => {
            if (mode === "pinned") { setMode("normal"); void loadMessages(); }
            else { setMode("pinned"); void loadMessages({ pinned: true }); }
          }}
        >
          <IconPin />
        </button>
      </header>
  );

  if (mode === "links") return (
    <>
      {header}
      <div className="chat-toolbar">
        <span style={{ flex: 1, fontSize: 13, color: "var(--amber)" }}>Liên kết của dự án ({links?.length ?? 0})</span>
        <button className="btn sm secondary" onClick={() => setMode("normal")}>Đóng</button>
      </div>
      <div className="chat-scroll">
        {links === null && <div className="empty">Đang tải liên kết...</div>}
        {links?.length === 0 && <div className="empty">Chưa có liên kết. Thêm trên máy tính, mục Liên kết</div>}
        {links?.map((l) => (
          <a key={l.id} className="notif-card" href={l.url} target="_blank" rel="noreferrer">
            <div className="notif-top">
              {l.group ? <span className="pill amber">{l.group}</span> : <span />}
              {l.pinned && <span className="room-time">Đã ghim</span>}
            </div>
            <div className="notif-title">{l.title}</div>
            <div className="notif-body">{l.note || new URL(l.url).hostname.replace(/^www\./, "")}</div>
          </a>
        ))}
      </div>
    </>
  );

  return (
    <>
      {header}

      {mode === "search" && (
        <form
          className="chat-toolbar"
          onSubmit={(e) => { e.preventDefault(); void loadMessages({ q: searchQ }); }}
        >
          <input
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder="Tìm tin nhắn (không dấu)..."
            autoFocus
          />
          <button className="btn sm primary" type="submit">Tìm</button>
        </form>
      )}

      {mode === "pinned" && (
        <div className="chat-toolbar">
          <span style={{ flex: 1, fontSize: 13, color: "var(--amber)" }}>Đang xem tin nhắn đã ghim ({msgs.length})</span>
          <button className="btn sm secondary" onClick={() => { setMode("normal"); void loadMessages(); }}>Đóng</button>
        </div>
      )}

      <div className="chat-scroll" ref={scrollRef}>
        {hasMore && mode === "normal" && (
          <button className="btn sm secondary" style={{ alignSelf: "center" }} onClick={loadOlder} disabled={loadingMore}>
            {loadingMore ? "Đang tải..." : "Tải tin cũ hơn"}
          </button>
        )}

        {loading && <div className="empty">Đang tải tin nhắn...</div>}
        {!loading && !msgs.length && (
          <div className="empty">
            {mode === "pinned" ? "Chưa có tin nhắn ghim" : mode === "search" ? "Không tìm thấy tin khớp" : "Chưa có tin nhắn. Bắt đầu trò chuyện!"}
          </div>
        )}

        {msgs.map((m) => {
          const mine = m.sender.toLowerCase() === me.toLowerCase();
          const quoted = m.replyToId != null ? msgs.find((x) => x.id === m.replyToId) : null;
          return (
            <div key={m.id} className={`msg-row ${mine ? "mine" : ""}`}>
              {!mine && <div className="msg-sender">{m.sender}</div>}
              <button
                type="button"
                className={`msg-bubble ${m.pinnedAt ? "pinned" : ""}`}
                onClick={() => setSelectedMsg(m)}
              >
                {quoted && (
                  <div className="msg-reply">
                    <strong>{quoted.sender}</strong>
                    {quoted.body || "[Tệp đính kèm]"}
                  </div>
                )}
                {m.body && <div>{renderBody(m.body)}</div>}
                {m.attachments?.length > 0 && (
                  <div className="msg-atts" onClick={(e) => e.stopPropagation()}>
                    {m.attachments.map((att) =>
                      att.isImage ? (
                        <img
                          key={att.id}
                          className="msg-img"
                          src={chatFileUrl(att.id)}
                          alt={att.name}
                          loading="lazy"
                          onClick={() => setLightboxUrl(chatFileUrl(att.id))}
                        />
                      ) : (
                        <a
                          key={att.id}
                          className="msg-file"
                          href={chatFileUrl(att.id, true)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <IconFile size={16} />
                          <span>{att.name} ({fmtSize(att.size)})</span>
                        </a>
                      ),
                    )}
                  </div>
                )}
                <div className="msg-meta">
                  {m.pinnedAt && <span>📌 Đã ghim</span>}
                  {m.editedAt && <span>đã sửa</span>}
                  <span>{fmtTime(m.createdAt)}</span>
                </div>
              </button>
            </div>
          );
        })}
      </div>

      <div className="composer-wrap">
        {(replyTo || editing) && (
          <div className="composer-banner">
            <div style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {editing ? (
                <>Đang sửa tin nhắn: <strong>{editing.body}</strong></>
              ) : (
                <>Trả lời <strong>{replyTo?.sender}</strong>: {replyTo?.body || "[Tệp đính kèm]"}</>
              )}
            </div>
            <button
              onClick={() => { setReplyTo(null); if (editing) { setEditing(null); setDraft(""); } }}
              aria-label="Hủy"
            >
              <IconClose size={16} />
            </button>
          </div>
        )}

        {pendingAtts.length > 0 && (
          <div className="pending-atts">
            {pendingAtts.map((a) => (
              <span key={a.id} className="pending-chip">
                <span>{a.name.slice(0, 22)}</span>
                <button onClick={() => setPendingAtts((xs) => xs.filter((x) => x.id !== a.id))} aria-label="Bỏ tệp">
                  <IconClose size={13} />
                </button>
              </span>
            ))}
          </div>
        )}

        {mentionCandidates.length > 0 && (
          <div className="mention-bar">
            {mentionCandidates.map((n) => (
              <button key={n} className="mention-chip" onClick={() => insertMention(n)}>
                @{n}
              </button>
            ))}
          </div>
        )}

        <div className="composer-row">
          <input
            ref={fileRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={(e) => void handleUpload(e.target.files)}
          />
          {!editing && (
            <button
              className="m-icon-btn"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              aria-label="Đính kèm ảnh hoặc tệp"
            >
              <IconPaperclip size={19} />
            </button>
          )}
          <textarea
            ref={inputRef}
            className="composer-input"
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && window.innerWidth > 768) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder={uploading ? "Đang tải tệp..." : editing ? "Sửa nội dung tin nhắn..." : "Nhắn tin... (gõ @ để nhắc tên)"}
          />
          <button
            className="send-btn"
            onClick={() => void sendMessage()}
            disabled={sending || uploading || (!draft.trim() && !pendingAtts.length)}
            aria-label="Gửi tin nhắn"
          >
            <IconSend />
          </button>
        </div>
      </div>

      {selectedMsg && (
        <div className="sheet-bg" onClick={() => setSelectedMsg(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-title">
              <span>{selectedMsg.sender} · {fmtTime(selectedMsg.createdAt)}</span>
              <button onClick={() => setSelectedMsg(null)} aria-label="Đóng"><IconClose /></button>
            </div>
            <button
              className="sheet-btn"
              onClick={() => {
                setReplyTo(selectedMsg);
                setEditing(null);
                setSelectedMsg(null);
                inputRef.current?.focus();
              }}
            >
              Trả lời tin nhắn
            </button>
            <button
              className="sheet-btn"
              onClick={async () => {
                const target = selectedMsg;
                setSelectedMsg(null);
                try {
                  const updated = await messagesApi.pin(target.id, !target.pinnedAt);
                  setMsgs((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
                  onToast(updated.pinnedAt ? "Đã ghim tin nhắn" : "Đã bỏ ghim");
                } catch (e) {
                  onToast((e as Error).message);
                }
              }}
            >
              {selectedMsg.pinnedAt ? "Bỏ ghim tin nhắn" : "Ghim tin nhắn"}
            </button>
            {selectedMsg.sender.toLowerCase() === me.toLowerCase() && (
              <>
                <button
                  className="sheet-btn"
                  onClick={() => {
                    setEditing(selectedMsg);
                    setReplyTo(null);
                    setDraft(selectedMsg.body);
                    setSelectedMsg(null);
                    inputRef.current?.focus();
                  }}
                >
                  Sửa tin nhắn
                </button>
                <button
                  className="sheet-btn danger"
                  onClick={async () => {
                    const id = selectedMsg.id;
                    setSelectedMsg(null);
                    try {
                      await messagesApi.remove(id);
                      setMsgs((xs) => xs.filter((x) => x.id !== id));
                      onToast("Đã xóa tin nhắn");
                    } catch (e) {
                      onToast((e as Error).message);
                    }
                  }}
                >
                  Xóa tin nhắn
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {lightboxUrl && (
        <div className="lightbox" onClick={() => setLightboxUrl(null)}>
          <img src={lightboxUrl} alt="Xem ảnh lớn" />
          <button className="btn sm secondary" style={{ marginTop: 14 }} onClick={() => setLightboxUrl(null)}>
            Đóng ảnh
          </button>
        </div>
      )}
    </>
  );
}

// ============================================================================
// 4. Tab Thông báo
// ============================================================================
function NotificationsView({
  items, onOpenNotification,
}: {
  items: AppNotification[];
  onOpenNotification: (n: AppNotification) => Promise<void>;
}) {
  const [onlyUnread, setOnlyUnread] = useState(false);
  const shown = useMemo(() => (onlyUnread ? items.filter((n) => !n.read) : items), [items, onlyUnread]);

  const pillClass = (kind: AppNotification["kind"]) => {
    if (kind === "error.critical" || kind === "issue.due") return "red";
    if (kind === "meeting.soon") return "green";
    if (kind === "mention" || kind === "chat") return "violet";
    return "amber";
  };

  return (
    <>
      <div className="filter-row">
        <button className={`chip ${!onlyUnread ? "active" : ""}`} onClick={() => setOnlyUnread(false)}>
          Tất cả ({items.length})
        </button>
        <button className={`chip ${onlyUnread ? "active" : ""}`} onClick={() => setOnlyUnread(true)}>
          Chưa đọc ({items.filter((i) => !i.read).length})
        </button>
      </div>

      {shown.map((n) => {
        const isChat = Boolean(n.link.conversationId || (n.link.projectKey && n.link.view === "chat"));
        return (
          <div
            key={n.id}
            className={`notif-card ${!n.read ? "unread" : ""}`}
            onClick={() => void onOpenNotification(n)}
          >
            <div className="notif-top">
              <span className={`pill ${pillClass(n.kind)}`}>
                {NOTIFICATION_KIND_LABEL[n.kind] ?? n.kind}
                {n.count > 1 ? ` · ${n.count}` : ""}
              </span>
              <span className="room-time">{fmtRelative(n.updatedAt)}</span>
            </div>
            <div className="notif-title">{n.title}</div>
            {n.body && <div className="notif-body">{n.body}</div>}
            <div className="notif-actions">
              {n.link.meetUrl && (
                <a
                  className="btn sm green"
                  href={n.link.meetUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                >
                  <IconVideo size={15} /> Vào Google Meet
                </a>
              )}
              {isChat ? (
                <span className="pill violet">Mở phòng chat →</span>
              ) : (
                <span className="pill muted">Chi tiết mở trên máy tính</span>
              )}
            </div>
          </div>
        );
      })}

      {!shown.length && <div className="empty">{onlyUnread ? "Bạn đã đọc hết thông báo" : "Chưa có thông báo nào"}</div>}
    </>
  );
}

// ============================================================================
// 5. Tab Tài khoản & cài đặt Web Push
// ============================================================================
function AccountView({
  me, linkState, pushStatus, browserSubEndpoint, onRefreshPush, onLogout, onToast,
}: {
  me: AuthMe;
  linkState: LinkState;
  pushStatus: PushStatus | null;
  browserSubEndpoint: string | null;
  onRefreshPush: () => Promise<void>;
  onLogout: () => Promise<void>;
  onToast: (m: string) => void;
}) {
  const [busyPush, setBusyPush] = useState(false);
  const [pushMsg, setPushMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [showPinForm, setShowPinForm] = useState(false);
  const [curPin, setCurPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [pinBusy, setPinBusy] = useState(false);

  const iosBrowserNeedsInstall = isIos() && !isStandalone();
  const canPush = isSecureForPush();
  const isRegistered = Boolean(
    browserSubEndpoint && pushStatus?.subscriptions.some((s) => s.endpoint === browserSubEndpoint),
  );

  const togglePush = async () => {
    setBusyPush(true);
    setPushMsg(null);
    try {
      if (isRegistered) {
        await disableBrowserPush();
        await onRefreshPush();
        setPushMsg({ kind: "info", text: "Đã tắt thông báo đẩy trên thiết bị này." });
      } else {
        if (!pushStatus?.publicKey) throw new Error("Máy chủ chưa sẵn sàng khóa Web Push");
        await enableBrowserPush(pushStatus.publicKey, detectDeviceLabel());
        await onRefreshPush();
        setPushMsg({ kind: "ok", text: "Đã bật thông báo đẩy! Hãy bấm 'Gửi thử thông báo' để kiểm tra." });
      }
    } catch (e) {
      setPushMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusyPush(false);
    }
  };

  const sendTestPush = async () => {
    setBusyPush(true);
    setPushMsg(null);
    try {
      const r = await pushApi.test();
      if (r.sent > 0) setPushMsg({ kind: "ok", text: `Đã gửi thử tới ${r.sent} thiết bị.` });
      else setPushMsg({ kind: "error", text: "Chưa gửi được tới thiết bị nào. Hãy bật thông báo đẩy trước." });
      await onRefreshPush();
    } catch (e) {
      setPushMsg({ kind: "error", text: (e as Error).message });
    } finally {
      setBusyPush(false);
    }
  };

  const submitChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinBusy(true);
    try {
      await authApi.changePin({ currentPin: curPin, newPin });
      setCurPin("");
      setNewPin("");
      setShowPinForm(false);
      onToast("Đã đổi mã PIN thành công");
    } catch (ex) {
      onToast((ex as Error).message);
    } finally {
      setPinBusy(false);
    }
  };

  return (
    <>
      <div className="card">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span className="avatar" style={{ background: avatarColor(me.name) }}>{initials(me.name)}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>{me.name}</div>
            <div className="m-header-sub">
              <span className={`dot ${linkState}`} />
              <span>{me.isHost ? "Quản trị" : "Thành viên"} · {window.location.host}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <h2>
          <span>Thông báo đẩy (Android & iOS)</span>
          {isRegistered ? (
            <span className="pill green">Đang bật</span>
          ) : iosBrowserNeedsInstall ? (
            <span className="pill amber">Cần thêm MH chính</span>
          ) : !canPush ? (
            <span className="pill amber">Cần HTTPS</span>
          ) : (
            <span className="pill muted">Chưa bật</span>
          )}
        </h2>
        <p>Nhận tin nhắn mới, @nhắc tên, giao việc và nhắc họp ngay trên màn hình khóa kể cả khi đã đóng app.</p>

        {iosBrowserNeedsInstall && (
          <div className="alert warn">
            Trên iPhone/iPad: bấm nút <strong>Chia sẻ (↑)</strong> dưới Safari → chọn <strong>Thêm vào MH chính</strong>, sau đó mở lại CoreDesk từ icon trên màn hình chính để bật thông báo đẩy.
          </div>
        )}

        {!iosBrowserNeedsInstall && !canPush && (
          <div className="alert warn">
            Trình duyệt yêu cầu mở qua link <strong>HTTPS</strong> (VD: <code>https://tamnhinmoi.tailc58632.ts.net/m/</code>) để bật thông báo đẩy Web Push.
          </div>
        )}

        {pushMsg && <div className={`alert ${pushMsg.kind}`}>{pushMsg.text}</div>}

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            className={`btn ${isRegistered ? "secondary" : "primary"}`}
            style={{ flex: 1 }}
            disabled={busyPush || !canPush || iosBrowserNeedsInstall}
            onClick={() => void togglePush()}
          >
            {busyPush ? "Đang xử lý..." : isRegistered ? "Tắt trên máy này" : "Bật thông báo đẩy"}
          </button>
          {(pushStatus?.subscriptions.length ?? 0) > 0 && (
            <button className="btn secondary" disabled={busyPush} onClick={() => void sendTestPush()}>
              Gửi thử
            </button>
          )}
        </div>

        {(pushStatus?.subscriptions.length ?? 0) > 0 && (
          <div style={{ marginTop: 12 }}>
            <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 600 }}>
              Thiết bị đang nhận thông báo ({pushStatus?.subscriptions.length})
            </div>
            {pushStatus?.subscriptions.map((d) => (
              <div key={d.id} className="device-row">
                <div>
                  <div style={{ fontWeight: 600 }}>{d.deviceLabel || "Thiết bị di động"}</div>
                  <div style={{ color: "var(--dim)", fontSize: 11 }}>
                    {d.endpoint === browserSubEndpoint ? "Máy này · " : ""}Cập nhật {fmtRelative(d.lastUsedAt)}
                  </div>
                </div>
                <span className="pill green">Hoạt động</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card">
        <h2>
          <span>Bảo mật & PIN</span>
          <button className="btn sm secondary" onClick={() => setShowPinForm((v) => !v)}>
            {showPinForm ? "Đóng" : "Đổi PIN"}
          </button>
        </h2>
        {showPinForm && (
          <form onSubmit={submitChangePin} style={{ marginTop: 10 }}>
            <div className="field">
              <label>Mã PIN hiện tại</label>
              <input className="input" type="password" inputMode="numeric" maxLength={6} value={curPin} onChange={(e) => setCurPin(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="field">
              <label>Mã PIN mới (4–6 số)</label>
              <input className="input" type="password" inputMode="numeric" maxLength={6} value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ""))} />
            </div>
            <button className="btn primary full" type="submit" disabled={pinBusy}>
              {pinBusy ? "Đang lưu..." : "Lưu mã PIN mới"}
            </button>
          </form>
        )}
      </div>

      <button className="btn danger full" onClick={() => void onLogout()}>
        Đăng xuất khỏi máy này
      </button>
    </>
  );
}
