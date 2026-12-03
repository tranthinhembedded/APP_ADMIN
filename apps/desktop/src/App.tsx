import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import {
  CHAT_PAGE, ISSUE_STATUSES, STATUS_LABEL,
  type Activity, type ChatMessage, type BackupInfo, type ChecklistItem, type Doc, type DocPatch, type FileInfo,
  type GoogleClientConfig, type GoogleStatus, type IssuePatch, type Meeting, type MeetingPatch, type MeetingResult,
  type NewMeeting, type NewProject, type ErrorLog, type ErrorPatch, type HealthInfo, type Issue, type IssueStatus, type NewErrorLog, type Project,
} from "@app/shared";
import {
  DEFAULT_BACKUP_DIR, api, baseUrl, connectEvents, hostServerExitCode, inTauri, lanIp, openExternal, tailscaleIp, loadConfig, saveConfig, setApiUser, startHostServer,
  type HostInfo, type LinkState, type MachineConfig,
} from "./api";
import {
  IconActivity, IconBoard, IconChat, IconChevron, IconClose, IconDocs, IconErrors, IconFiles, IconLaptop, IconMeetings,
  IconPlus, IconSearch, IconServer, IconTimeline, IconUserCheck, IconWinClose, IconWinMax, IconWinMin,
} from "./icons";
import { STATUS_COLOR, avatarStyle, fmtDate, initials, lateDays } from "./ui";
import { IssueDetail } from "./views/IssueDetail";
import { ErrorLogView } from "./views/ErrorLogView";
import { ActivityView } from "./views/ActivityView";
import { TimelineView } from "./views/TimelineView";
import { DocsView } from "./views/DocsView";
import { FilesView } from "./views/FilesView";
import { MeetingsView, meetCode } from "./views/MeetingsView";
import { NewProjectDialog } from "./views/NewProject";
import { CommandPalette } from "./views/CommandPalette";
import { ChatView } from "./views/ChatView";

type View = "board" | "timeline" | "chat" | "docs" | "files" | "meetings" | "errors" | "activity";
const VIEWS: View[] = ["board", "timeline", "chat", "docs", "files", "meetings", "errors", "activity"];
const VIEW_LABEL: Record<View, string> = {
  board: "Board", timeline: "Timeline", chat: "Chat", docs: "Tài liệu", files: "File Drive", meetings: "Lịch họp", errors: "Error log", activity: "Nhật ký",
};
const VIEW_ICON: Record<View, ReactNode> = {
  board: <IconBoard size={15} />,
  timeline: <IconTimeline size={15} />,
  chat: <IconChat size={15} />,
  docs: <IconDocs size={15} />,
  files: <IconFiles size={15} />,
  meetings: <IconMeetings size={15} />,
  errors: <IconErrors size={15} />,
  activity: <IconActivity size={15} />,
};

/** Cập nhật danh sách theo id: có thì thay, chưa có thì thêm. */
const upsert = <T extends { id: number }>(list: T[], x: T, front = false) =>
  list.some((y) => y.id === x.id) ? list.map((y) => (y.id === x.id ? x : y)) : front ? [x, ...list] : [...list, x];

export default function App() {
  const [cfg, setCfg] = useState<MachineConfig | null>(loadConfig);
  if (!cfg) return <Setup onDone={(c) => { saveConfig(c); setCfg(c); }} />;
  return <Shell cfg={cfg} onReset={() => { saveConfig(null); setCfg(null); }} />;
}

// ================= khung cửa sổ =================
function TitleBar({ tab, icon }: { tab?: string; icon?: ReactNode }) {
  const win = inTauri ? getCurrentWindow() : null;
  return (
    <div className="title" data-tauri-drag-region>
      <div className="brandbox" data-tauri-drag-region><span className="logo">A</span>APP ADMIN</div>
      <div className="tabs" data-tauri-drag-region>
        {tab && <div className="tabx on">{icon}{tab}</div>}
      </div>
      <div className="grow" data-tauri-drag-region />
      <div className="win">
        <button onClick={() => win?.minimize()} aria-label="Thu nhỏ"><IconWinMin /></button>
        <button onClick={() => win?.toggleMaximize()} aria-label="Phóng to"><IconWinMax /></button>
        <button className="close" onClick={() => win?.close()} aria-label="Đóng"><IconWinClose /></button>
      </div>
    </div>
  );
}

// ================= lần đầu mở app =================
function Setup({ onDone }: { onDone: (c: MachineConfig) => void }) {
  const [role, setRole] = useState<"host" | "member" | null>(null);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [dataDir, setDataDir] = useState("");
  const [backupDir, setBackupDir] = useState(DEFAULT_BACKUP_DIR);
  const ipOk = /^\d{1,3}(\.\d{1,3}){3}$/.test(host.trim());
  const ready = name.trim() && (role === "host" || (role === "member" && ipOk));
  return (
    <div className="frame">
      <TitleBar />
      <div className="setup">
        <h1>Thiết lập máy này</h1>
        <div className="roles">
          <button className={`role ${role === "host" ? "on" : ""}`} onClick={() => setRole("host")}>
            <div className="role-ico"><IconServer size={18} /></div>
            <b>Trạm chủ</b><span>Lưu dữ liệu của cả nhóm. Server tự chạy khi mở app và tắt theo app.</span>
          </button>
          <button className={`role ${role === "member" ? "on" : ""}`} onClick={() => setRole("member")}>
            <div className="role-ico"><IconLaptop size={18} /></div>
            <b>Thành viên</b><span>Kết nối tới trạm chủ trong cùng mạng LAN hoặc qua Tailscale.</span>
          </button>
        </div>
        {role && (
          <div className="form">
            <label>Tên của bạn<input value={name} onChange={(e) => setName(e.target.value)} placeholder="VD: Thịnh" autoFocus /></label>
            {role === "member" && (
              <label>IP trạm chủ<input value={host} onChange={(e) => setHost(e.target.value)} placeholder="VD: 100.123.247.112 (Tailscale) hoặc 192.168.1.20 (cùng LAN)" /></label>
            )}
            {role === "host" && (
              <>
                <label>Thư mục dữ liệu<input value={dataDir} onChange={(e) => setDataDir(e.target.value)} placeholder="Để trống = thư mục mặc định trên ổ C" /></label>
                <label>Thư mục sao lưu (Google Drive)<input value={backupDir} onChange={(e) => setBackupDir(e.target.value)} placeholder="Để trống = không sao lưu. VD: G:\My Drive\APP_ADMIN_BACKUP" /></label>
              </>
            )}
            <button className="btnp big" disabled={!ready}
              onClick={() => onDone({ role, userName: name.trim(), hostAddress: host.trim(), dataDir: dataDir.trim(), backupDir: backupDir.trim() })}>
              Bắt đầu làm việc
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// ================= màn chính =================
function Shell({ cfg, onReset }: { cfg: MachineConfig; onReset: () => void }) {
  const base = useMemo(() => baseUrl(cfg), [cfg]);
  const [link, setLink] = useState<LinkState>("connecting");
  const [online, setOnline] = useState(0);
  const [hostInfo, setHostInfo] = useState<HostInfo | null>(null);
  const [hostErr, setHostErr] = useState<string | null>(null);
  const [ip, setIp] = useState<string | null>(null);
  const [tsIp, setTsIp] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [view, setView] = useState<View>("board");
  const viewRef = useRef<View>(view);
  viewRef.current = view;
  const [selIssue, setSelIssue] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [myOnly, setMyOnly] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [focusDoc, setFocusDoc] = useState<number | null>(null);
  const [focusError, setFocusError] = useState<number | null>(null);
  const [focusMeeting, setFocusMeeting] = useState<number | null>(null);
  const [checklists, setChecklists] = useState<Record<number, ChecklistItem[]>>({});
  const [errors, setErrors] = useState<ErrorLog[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatMore, setChatMore] = useState(false); // còn tin cũ hơn chưa tải
  // Tin cuối đã xem của dự án đang mở, lưu trên máy để tắt app mở lại vẫn biết tin nào chưa đọc.
  const [chatSeen, setChatSeen] = useState({ key: "", id: 0 });
  const seenUpTo = (id: number) => setChatSeen((s) => (id > s.id ? { ...s, id } : s));
  useEffect(() => { if (chatSeen.key) localStorage.setItem(`app-admin.chatSeen.${chatSeen.key}`, String(chatSeen.id)); }, [chatSeen]);
  const [filesDir, setFilesDir] = useState<string | null>(null);
  const [newProject, setNewProject] = useState(false);
  const [addSignal, setAddSignal] = useState(0);
  useEffect(() => setApiUser(cfg.userName), [cfg]);
  const project = projects.find((p) => p.key === active);
  // Sự kiện realtime chỉ nhận khi đúng dự án đang mở.
  const projectId = useRef<number | null>(null);
  projectId.current = project?.id ?? null;
  const [toast, setToast] = useState<{ m: string; ok: boolean } | null>(null);
  const [backup, setBackup] = useState<BackupInfo | null>(null);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  // Thành viên phải cùng phiên bản với trạm chủ, khác thì chỉ xem, không sửa.
  const [versionGap, setVersionGap] = useState<{ mine: string; host: string } | null>(null);

  // Phím tắt toàn cục Ctrl+K / Cmd+K mở tìm kiếm nhanh.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (link !== "online") return;
    api<HealthInfo>(base, "/api/health").then((h) => setFilesDir(h.filesDir ?? null)).catch(() => {});
    api<GoogleStatus>(base, "/api/google/status").then(setGoogle).catch(() => {});
    if (cfg.role !== "member" || !inTauri) return;
    Promise.all([getVersion(), api<HealthInfo>(base, "/api/health")])
      .then(([mine, h]) => setVersionGap(h.version !== "dev" && h.version !== mine ? { mine, host: h.version } : null))
      .catch(() => {});
  }, [link, cfg, base]);

  const flash = (m: string, ok = false) => { setToast({ m, ok }); window.setTimeout(() => setToast(null), 3000); };

  // Trạm chủ: chạy server kèm app.
  useEffect(() => {
    if (cfg.role !== "host" || !inTauri) return;
    startHostServer(cfg.dataDir, cfg.backupDir ?? "").then(setHostInfo).catch((e) => setHostErr(String(e)));
    lanIp().then(setIp);
    tailscaleIp().then(setTsIp);
  }, [cfg]);

  // Chưa nối được: xem server có chết không, chết thì báo rõ thay vì chờ mãi.
  useEffect(() => {
    if (cfg.role !== "host" || !inTauri || !hostInfo || link === "online") return;
    const t = window.setInterval(async () => {
      const code = await hostServerExitCode().catch(() => null);
      if (code !== null) setHostErr(`SERVER DỪNG (MÃ ${code}) – XEM LOG ${hostInfo.log_file}`);
    }, 1500);
    return () => clearInterval(t);
  }, [cfg, hostInfo, link]);

  const loadProjects = useCallback(async () => {
    const ps = await api<Project[]>(base, "/api/projects");
    setProjects(ps);
    setActive((a) => a ?? ps[0]?.key ?? null);
  }, [base]);

  const loadIssues = useCallback(async (key: string) => {
    const [is, es, as, ds, fs, ms] = await Promise.all([
      api<Issue[]>(base, `/api/projects/${key}/issues`),
      api<ErrorLog[]>(base, `/api/projects/${key}/errors`),
      api<Activity[]>(base, `/api/projects/${key}/activity?limit=300`),
      api<Doc[]>(base, `/api/projects/${key}/docs`),
      api<FileInfo[]>(base, `/api/projects/${key}/files`),
      api<Meeting[]>(base, `/api/projects/${key}/meetings`),
    ]);
    setIssues(is); setErrors(es); setActivity(as); setDocs(ds); setFiles(fs); setMeetings(ms);
    // Trạm chủ bản cũ chưa có chat: bỏ qua, các màn khác vẫn chạy.
    const cm = await api<ChatMessage[]>(base, `/api/projects/${key}/messages`).catch(() => []);
    setMessages(cm); setChatMore(cm.length === CHAT_PAGE); setChatSeen({ key, id: Number(localStorage.getItem(`app-admin.chatSeen.${key}`)) || (cm.at(-1)?.id ?? 0) });
  }, [base]);

  // Realtime: nối lại xong thì tải lại toàn bộ cho chắc.
  useEffect(() => connectEvents(base, (ev) => {
    if (ev.type === "hello" || ev.type === "presence") setOnline(ev.online);
    if (ev.type === "hello" || ev.type === "backup") setBackup(ev.backup);
    if (ev.type === "google") setGoogle(ev.google);
    if (ev.type === "issue.upserted") {
      setIssues((list) => {
        if (ev.issue.projectId !== projectId.current) return list;
        const i = list.findIndex((x) => x.id === ev.issue.id);
        return i < 0 ? [...list, ev.issue] : list.map((x) => (x.id === ev.issue.id ? ev.issue : x));
      });
    }
    if (ev.type === "checklist.changed") {
      setChecklists((c) => (ev.issueId in c ? { ...c, [ev.issueId]: ev.items } : c));
    }
    if (ev.type === "error.upserted") {
      setErrors((list) => {
        if (ev.error.projectId !== projectId.current) return list;
        const i = list.findIndex((x) => x.id === ev.error.id);
        return i < 0 ? [ev.error, ...list] : list.map((x) => (x.id === ev.error.id ? ev.error : x));
      });
    }
    const mine = (pid: number) => pid === projectId.current;
    if (ev.type === "project.created") setProjects((l) => upsert(l, ev.project));
    if (ev.type === "doc.upserted" && mine(ev.doc.projectId)) setDocs((l) => upsert(l, ev.doc));
    if (ev.type === "doc.deleted" && mine(ev.projectId)) setDocs((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "file.added" && mine(ev.file.projectId)) setFiles((l) => upsert(l, ev.file, true));
    if (ev.type === "file.deleted" && mine(ev.projectId)) setFiles((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "meeting.upserted" && mine(ev.meeting.projectId)) setMeetings((l) => upsert(l, ev.meeting).sort((a, b) => a.startsAt.localeCompare(b.startsAt)));
    if (ev.type === "meeting.deleted" && mine(ev.projectId)) setMeetings((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "chat.added" && mine(ev.message.projectId)) {
      setMessages((l) => (l.some((x) => x.id === ev.message.id) ? l : [...l, ev.message]));
      if (viewRef.current === "chat") seenUpTo(ev.message.id);
    }
    if (ev.type === "chat.deleted" && mine(ev.projectId)) {
      setMessages((l) => l.filter((x) => x.id !== ev.id).map((x) => (x.replyToId === ev.id ? { ...x, replyToId: null, reply: null } : x)));
    }
    if (ev.type === "activity.added") {
      setActivity((list) => ev.activity.projectId !== projectId.current || list.some((a) => a.id === ev.activity.id)
        ? list : [ev.activity, ...list]);
    }
  }, (s) => {
    setLink(s);
    if (s === "online") loadProjects().catch(() => {});
  }), [base, loadProjects]);

  useEffect(() => { if (active && link === "online") loadIssues(active).catch(() => {}); }, [active, link, loadIssues]);
  useEffect(() => { if (view === "chat") seenUpTo(messages.at(-1)?.id ?? 0); }, [view, messages]);
  // Tin chưa đọc: tin người khác gửi sau lần xem cuối; tin bị xóa tự mất khỏi số đếm.
  const chatUnread = messages.filter((m) => m.id > chatSeen.id && m.sender !== cfg.userName).length;

  // Mất kết nối thì không cho sửa: dữ liệu chỉ có một bản ở trạm chủ, tránh lệch giữa các máy.
  const canEdit = () => {
    if (link !== "online") { flash("Đang mất kết nối trạm chủ – chưa sửa được"); return false; }
    if (versionGap) { flash("Khác phiên bản trạm chủ – cài bản mới nhất rồi mới sửa được"); return false; }
    return true;
  };

  const move = async (id: number, status: IssueStatus) => {
    if (!canEdit()) return;
    const cur = issues.find((x) => x.id === id);
    if (!cur || cur.status === status) return;
    const pos = Math.max(0, ...issues.filter((x) => x.status === status).map((x) => x.position)) + 1;
    setIssues((l) => l.map((x) => (x.id === id ? { ...x, status, position: pos } : x)));
    try { await api(base, `/api/issues/${id}`, { method: "PATCH", body: { status, position: pos } }); }
    catch (e) { flash(`Không lưu được: ${(e as Error).message}`); if (active) loadIssues(active); }
  };

  const create = async (title: string) => {
    if (!active || !canEdit()) return;
    try { await api(base, `/api/projects/${active}/issues`, { method: "POST", body: { title, assignee: cfg.userName } }); }
    catch (e) { flash(`Không tạo được: ${(e as Error).message}`); }
  };

  // Mở chi tiết việc thì tải checklist; nối lại mạng thì tải lại cho chắc.
  useEffect(() => {
    if (selIssue == null || link !== "online") return;
    api<ChecklistItem[]>(base, `/api/issues/${selIssue}/checklist`)
      .then((items) => setChecklists((c) => ({ ...c, [selIssue]: items })))
      .catch(() => {});
  }, [selIssue, link, base]);

  const checkCall = async (path: string, method: string, body?: unknown) => {
    if (!canEdit()) return;
    try { await api(base, path, { method, body }); }
    catch (e) { flash(`Không lưu được: ${(e as Error).message}`); }
  };
  const addCheck = (issueId: number, text: string) => checkCall(`/api/issues/${issueId}/checklist`, "POST", { text });
  const toggleCheck = (it: ChecklistItem) => {
    if (!canEdit()) return;
    setChecklists((c) => ({ ...c, [it.issueId]: (c[it.issueId] ?? []).map((x) => (x.id === it.id ? { ...x, done: !x.done } : x)) }));
    void checkCall(`/api/checklist/${it.id}`, "PATCH", { done: !it.done });
  };
  const renameCheck = (it: ChecklistItem, text: string) => checkCall(`/api/checklist/${it.id}`, "PATCH", { text });
  const removeCheck = (it: ChecklistItem) => checkCall(`/api/checklist/${it.id}`, "DELETE");

  const createError = async (input: NewErrorLog): Promise<ErrorLog | null> => {
    if (!active || !canEdit()) return null;
    try {
      const e = await api<ErrorLog>(base, `/api/projects/${active}/errors`, { method: "POST", body: input });
      setErrors((l) => (l.some((x) => x.id === e.id) ? l : [e, ...l]));
      return e;
    } catch (e) { flash(`Không ghi được lỗi: ${(e as Error).message}`); return null; }
  };

  const patchError = async (id: number, p: ErrorPatch) => {
    if (!canEdit()) return;
    try {
      const e = await api<ErrorLog>(base, `/api/errors/${id}`, { method: "PATCH", body: p });
      setErrors((l) => l.map((x) => (x.id === e.id ? e : x)));
    } catch (e) { flash(`Không lưu được: ${(e as Error).message}`); }
  };

  const openErrors = errors.filter((e) => e.status === "open").length;
  const myCount = issues.filter((i) => i.assignee?.toLowerCase() === cfg.userName.toLowerCase() && i.status !== "done").length;
  const visibleIssues = useMemo(
    () => (myOnly ? issues.filter((i) => i.assignee?.toLowerCase() === cfg.userName.toLowerCase()) : issues),
    [issues, myOnly, cfg.userName],
  );

  /** Gọi API có kiểm tra kết nối; lỗi thì báo, trả null. */
  const call = async <T,>(path: string, method: string, body?: unknown): Promise<T | null> => {
    if (!canEdit()) return null;
    try { return await api<T>(base, path, { method, body }); }
    catch (e) { flash(`Không lưu được: ${(e as Error).message}`); return null; }
  };
  const patchIssue = async (id: number, p: IssuePatch) => {
    const it = await call<Issue>(`/api/issues/${id}`, "PATCH", p);
    if (it) setIssues((l) => upsert(l, it));
  };
  const createProject = async (p: NewProject) => {
    const pr = await call<Project>("/api/projects", "POST", p);
    if (!pr) return false;
    setProjects((l) => upsert(l, pr)); setActive(pr.key); setView("board"); setSelIssue(null); setNewProject(false);
    flash(`Đã tạo dự án ${pr.key}`, true);
    return true;
  };
  const createDoc = async (title: string, body: string) => {
    const d = active ? await call<Doc>(`/api/projects/${active}/docs`, "POST", { title, body }) : null;
    if (d) setDocs((l) => upsert(l, d));
    return d;
  };
  const patchDoc = async (id: number, p: DocPatch) => {
    const d = await call<Doc>(`/api/docs/${id}`, "PATCH", p);
    if (d) setDocs((l) => upsert(l, d));
    return !!d;
  };
  const deleteDoc = async (id: number) => { if (await call(`/api/docs/${id}`, "DELETE")) setDocs((l) => l.filter((x) => x.id !== id)); };
  const deleteFile = async (id: number) => { if (await call(`/api/files/${id}`, "DELETE")) setFiles((l) => l.filter((x) => x.id !== id)); };
  const createMeeting = async (m: NewMeeting) => {
    const r = active ? await call<MeetingResult>(`/api/projects/${active}/meetings`, "POST", m) : null;
    if (r) {
      setMeetings((l) => upsert(l, r).sort((a, b) => a.startsAt.localeCompare(b.startsAt)));
      if (r.googleError) flash(`Đã lưu lịch họp, chưa tạo được phòng Meet: ${r.googleError}`);
      else if (m.mode === "meet" && !m.meetUrl && r.meetUrl) {
        const c = meetCode(r.meetUrl);
        flash(c ? `Đã tạo phòng Meet ${c}` : "Đã tạo phòng Google Meet", true);
      }
    }
    return r;
  };
  const createMeetRoom = async (id: number) => {
    const r = await call<Meeting>(`/api/meetings/${id}/meet`, "POST");
    if (r) {
      setMeetings((l) => upsert(l, r));
      const c = meetCode(r.meetUrl);
      flash(c ? `Đã tạo phòng Meet ${c}` : "Đã tạo phòng Google Meet", true);
    }
    return r;
  };
  const saveGoogleConfig = async (gcfg: GoogleClientConfig) => {
    const s = await call<GoogleStatus>("/api/google/config", "PUT", gcfg);
    if (s) { setGoogle(s); flash("Đã lưu cấu hình Google", true); }
    return !!s;
  };
  const connectGoogle = async () => {
    const r = await call<{ url: string }>("/api/google/connect", "POST");
    if (r?.url) open(r.url);
  };
  const disconnectGoogle = async () => {
    const s = await call<GoogleStatus>("/api/google/disconnect", "POST");
    if (s) { setGoogle(s); flash("Đã ngắt kết nối Google", true); }
    return !!s;
  };
  const patchMeeting = async (id: number, p: MeetingPatch) => {
    const r = await call<Meeting>(`/api/meetings/${id}`, "PATCH", p);
    if (r) setMeetings((l) => upsert(l, r));
  };
  const deleteMeeting = async (id: number) => { if (await call(`/api/meetings/${id}`, "DELETE")) setMeetings((l) => l.filter((x) => x.id !== id)); };
  const loadOlderMessages = async () => {
    if (!active || !messages.length) return;
    try {
      const older = await api<ChatMessage[]>(base, `/api/projects/${active}/messages?before=${messages[0].id}`);
      setMessages((l) => [...older.filter((o) => !l.some((x) => x.id === o.id)), ...l]);
      setChatMore(older.length === CHAT_PAGE);
    } catch (e) { flash(`Không tải được tin cũ: ${(e as Error).message}`); }
  };
  const sendMessage = async (body: string, replyToId: number | null) => {
    const m = active ? await call<ChatMessage>(`/api/projects/${active}/messages`, "POST", { body, replyToId }) : null;
    if (m) setMessages((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]));
    return !!m;
  };
  const deleteMessage = async (id: number) => {
    if (await call(`/api/messages/${id}`, "DELETE")) {
      setMessages((l) => l.filter((x) => x.id !== id).map((x) => (x.replyToId === id ? { ...x, replyToId: null, reply: null } : x)));
    }
  };
  const open = (target: string) => openExternal(target).catch((e) => flash(String(e)));

  const detailOf = (id: number | null) => {
    const it = issues.find((i) => i.id === id);
    return it ? <IssueDetail issue={it} items={checklists[it.id]} onClose={() => setSelIssue(null)} onPatch={(p) => patchIssue(it.id, p)}
      onAdd={(t) => addCheck(it.id, t)} onToggle={toggleCheck} onRename={renameCheck} onRemove={removeCheck} /> : null;
  };
  const viewSwitch = (
    <div className="seg">
      {(["board", "timeline"] as const).map((v) => (
        <div key={v} className={`click ${view === v ? "on" : ""}`} onClick={() => setView(v)}>
          {VIEW_ICON[v]}{VIEW_LABEL[v]}
        </div>
      ))}
    </div>
  );
  const filterChip = myOnly ? (
    <button className="filterchip" onClick={() => setMyOnly(false)} title="Bấm để hiện tất cả việc">
      Việc của tôi ({visibleIssues.length}) <IconClose size={12} />
    </button>
  ) : null;

  const alert =
    hostErr ? `Trạm chủ không chạy được – ${hostErr}`
    : link === "offline" ? (cfg.role === "host" ? "Server trạm chủ đang khởi động lại…" : `Mất kết nối trạm chủ ${cfg.hostAddress} – đang thử lại`)
    : null;

  return (
    <div className="frame">
      <TitleBar tab={project ? `${project.name.split(" –")[0]} · ${VIEW_LABEL[view]}` : undefined} icon={project ? VIEW_ICON[view] : undefined} />
      {alert && <div className="alert">{alert}</div>}
      {!alert && versionGap && (
        <div className="alert warn">
          Khác phiên bản trạm chủ: máy này {versionGap.mine} – trạm chủ {versionGap.host}. Cài bản mới nhất, trong lúc này chỉ xem.
        </div>
      )}
      <div className="body">
        <aside className="side">
          <button className="searchbtn" onClick={() => setSearchOpen(true)}>
            <IconSearch size={14} />
            <span className="ell grow">Tìm nhanh…</span>
            <span className="kbd">Ctrl K</span>
          </button>
          <div className={`it click ${myOnly ? "on" : ""}`}
            onClick={() => { setMyOnly((v) => !v); if (view !== "board" && view !== "timeline") setView("board"); }}>
            <IconUserCheck size={15} />
            <span>Việc của tôi</span>
            <span className="r">{myCount}</span>
          </div>
          <div className="sec row">DỰ ÁN<div className="grow" />
            <button className="addp" onClick={() => canEdit() && setNewProject(true)} aria-label="Thêm dự án" title="Thêm dự án">
              <IconPlus size={14} />
            </button>
          </div>
          <div className="side-scroll">
            {projects.map((p) => {
              const isAct = p.key === active;
              const openMenu = isAct && !collapsed[p.key];
              return (
                <div key={p.id}>
                  <div className="it proj click" onClick={() => {
                    if (isAct) {
                      setCollapsed((c) => ({ ...c, [p.key]: !c[p.key] }));
                    } else {
                      setActive(p.key);
                      setCollapsed((c) => ({ ...c, [p.key]: false }));
                      setView("board");
                      setSelIssue(null);
                    }
                  }}>
                    <span className={`chev ${openMenu ? "open" : ""}`}><IconChevron size={13} /></span>
                    <span className="ell">{p.name}</span>
                  </div>
                  {openMenu && (
                    <>
                      {VIEWS.map((v) => (
                        <div key={v} className={`it sub click ${view === v ? "on" : ""}`} onClick={() => setView(v)}>
                          {VIEW_ICON[v]}
                          <span>{VIEW_LABEL[v]}</span>
                          {v === "errors" && openErrors > 0 && <span className="r badge">{openErrors}</span>}
                          {v === "chat" && chatUnread > 0 && <span className="r unread" title="Tin chưa đọc">{chatUnread}</span>}
                          {v === "docs" && docs.length > 0 && <span className="r">{docs.length}</span>}
                          {v === "files" && files.length > 0 && <span className="r">{files.length}</span>}
                          {v === "meetings" && (() => { const n = meetings.filter((m) => new Date(m.startsAt).getTime() + m.minutes * 60_000 > Date.now()).length; return n > 0 && <span className="r">{n}</span>; })()}
                        </div>
                      ))}
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div className="me">
            <span className="av" style={avatarStyle(cfg.userName)}>{initials(cfg.userName)}</span>
            <div className="grow ell">{cfg.userName} <span className="lv">· {cfg.role === "host" ? "Trạm chủ" : "Thành viên"}</span></div>
            <button className="link" onClick={onReset}>Đổi</button>
          </div>
        </aside>
        <main className="main" key={`${active ?? ""}-${view}`}>
          {project ? (
            view === "timeline" ? <TimelineView project={project} issues={visibleIssues} selected={selIssue} onSelect={setSelIssue}
                onCreate={() => { setView("board"); setAddSignal((n) => n + 1); }} detail={detailOf(selIssue)} viewSwitch={viewSwitch} filterChip={filterChip} />
            : view === "chat" ? <ChatView project={project} messages={messages} hasMore={chatMore} me={cfg.userName} issues={issues}
                onLoadMore={loadOlderMessages} onSend={sendMessage} onDelete={deleteMessage}
                onOpenIssue={(id) => { setMyOnly(false); setView("board"); setSelIssue(id); }} />
            : view === "docs" ? <DocsView project={project} docs={docs} me={cfg.userName} focusId={focusDoc} onCreate={createDoc} onPatch={patchDoc} onDelete={deleteDoc} onLink={open} />
            : view === "files" ? <FilesView project={project} files={files} base={base} user={cfg.userName} filesDir={filesDir} isHost={cfg.role === "host"}
                canEdit={canEdit} onDelete={deleteFile} onFlash={flash}
                onOpenFolder={() => filesDir && open(files.length ? `${filesDir}${filesDir.includes("\\") ? "\\" : "/"}${project.key}` : filesDir)} />
            : view === "meetings" ? <MeetingsView project={project} meetings={meetings} me={cfg.userName} focusId={focusMeeting}
                google={google} isHost={cfg.role === "host"} onCreate={createMeeting} onPatch={patchMeeting} onDelete={deleteMeeting}
                onCreateMeetRoom={createMeetRoom} onGoogleConfig={saveGoogleConfig} onGoogleConnect={connectGoogle} onGoogleDisconnect={disconnectGoogle} onOpen={open} />
            : view === "errors" ? <ErrorLogView project={project} errors={errors} issues={issues} activity={activity} focusId={focusError} onCreate={createError} onPatch={patchError} />
            : view === "activity" ? <ActivityView project={project} activity={activity} />
            : <Board project={project} issues={visibleIssues} onMove={move} onCreate={create} selected={selIssue} onSelect={setSelIssue}
                detail={detailOf(selIssue)} viewSwitch={viewSwitch} filterChip={filterChip} addSignal={addSignal} />
          ) : (
            <div className="empty">{link === "online" ? <button className="btnp big" onClick={() => setNewProject(true)}><IconPlus size={17} />Thêm dự án đầu tiên</button> : "Đang kết nối trạm chủ…"}</div>
          )}
        </main>
      </div>
      <div className="status">
        <span><i className={`dot ${link === "online" ? "live" : ""}`} style={{ background: link === "online" ? "var(--good)" : link === "offline" ? "var(--bad)" : "var(--warn)" }} />
          {cfg.role === "host"
            ? `Trạm chủ: máy này${ip ? ` · LAN ${ip}` : ""}${tsIp ? ` · Tailscale ${tsIp}` : ""} · ${link === "online" ? "đang chạy" : "đang khởi động"}`
            : `Trạm chủ: ${cfg.hostAddress} · ${link === "online" ? "đã kết nối" : "mất kết nối"}`}
        </span>
        {hostInfo && <span className="path" title={hostInfo.data_dir}>Dữ liệu: {hostInfo.data_dir}</span>}
        {backup && (
          <span title={backup.error ?? backup.dir ?? ""}>
            <i className="dot" style={{ background: !backup.dir ? "var(--grey)" : backup.error ? "var(--bad)" : backup.lastAt ? "var(--good)" : "var(--warn)" }} />
            {!backup.dir ? "Sao lưu: tắt"
              : backup.error ? <b style={{ color: "var(--bad)" }}>Sao lưu lỗi – {backup.error}</b>
              : backup.lastAt ? `Sao lưu Drive: ${new Date(backup.lastAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}`
              : "Sao lưu: đang chạy"}
          </span>
        )}
        <span className="path" title={filesDir ?? ""}><i className="dot" style={{ background: filesDir ? (/drive/i.test(filesDir) ? "var(--good)" : "var(--warn)") : "var(--grey)" }} />
          {filesDir ? `Kho file: ${/drive/i.test(filesDir) ? "Google Drive" : "máy trạm chủ"}` : "Kho file: chưa kết nối"}</span>
        <div className="grow" />
        <span>{online} máy đang mở</span>
      </div>
      {newProject && <NewProjectDialog taken={projects.map((p) => p.key)} onSubmit={createProject} onCancel={() => setNewProject(false)} />}
      {searchOpen && (
        <CommandPalette
          projects={projects} activeKey={active} issues={issues} docs={docs} files={files} errors={errors} meetings={meetings}
          onSelectProject={(k) => { setActive(k); setView("board"); setSelIssue(null); }}
          onJumpIssue={(id) => { setMyOnly(false); setView("board"); setSelIssue(id); }}
          onJumpDoc={(id) => { setFocusDoc(id); setView("docs"); }}
          onJumpFiles={() => setView("files")}
          onJumpError={(id) => { setFocusError(id); setView("errors"); }}
          onJumpMeeting={(id) => { setFocusMeeting(id); setView("meetings"); }}
          onClose={() => setSearchOpen(false)}
        />
      )}
      {toast && <div className={`toast ${toast.ok ? "ok" : ""}`}>{toast.m}</div>}
    </div>
  );
}

// ================= board =================

function Board({ project, issues, onMove, onCreate, selected, onSelect, detail, viewSwitch, filterChip, addSignal }: {
  project: Project; issues: Issue[];
  onMove: (id: number, s: IssueStatus) => void; onCreate: (title: string) => void;
  selected: number | null; onSelect: (id: number | null) => void; detail: ReactNode; viewSwitch: ReactNode; filterChip?: ReactNode; addSignal: number;
}) {
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (addSignal) setAdding(true); }, [addSignal]);
  const [title, setTitle] = useState("");
  const [over, setOver] = useState<IssueStatus | null>(null);
  const done = issues.filter((i) => i.status === "done").length;

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Board</b></div>
      <div className="ph">
        <div>
          <div className="row" style={{ gap: 10 }}><h2>Board</h2>{filterChip}</div>
          <div className="muted num">{done}/{issues.length} việc đã xong</div>
        </div>
        <div className="grow" />
        {viewSwitch}
        <button className="btnp" onClick={() => setAdding(true)}><IconPlus size={15} />Tạo việc</button>
      </div>
      <div className="split">
        <div className="cols">
          {ISSUE_STATUSES.map((s) => {
            const list = issues.filter((i) => i.status === s).sort((a, b) => a.position - b.position);
            return (
              <section key={s} className={`col ${over === s ? "over" : ""}`}
                onDragOver={(e) => { e.preventDefault(); setOver(s); }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => { e.preventDefault(); setOver(null); onMove(Number(e.dataTransfer.getData("text/plain")), s); }}>
                <div className="ch" style={{ color: s === "todo" ? "var(--muted)" : STATUS_COLOR[s] }}>
                  <span className="dot" style={{ background: STATUS_COLOR[s] }} />
                  {STATUS_LABEL[s]}
                  <span className="grow" />
                  <span className="ch-cnt">{list.length}</span>
                </div>
                {s === "todo" && adding && (
                  <input className="newcard" autoFocus value={title} placeholder="VD: Viết driver CAN cho board băng tải"
                    onChange={(e) => setTitle(e.target.value)}
                    onBlur={() => { if (!title.trim()) setAdding(false); }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") { setAdding(false); setTitle(""); }
                      if (e.key === "Enter" && title.trim()) { onCreate(title.trim()); setTitle(""); setAdding(false); }
                    }} />
                )}
                <div className="cards">
                  {list.map((i) => <Card key={i.id} issue={i} on={i.id === selected} onClick={() => onSelect(i.id === selected ? null : i.id)} />)}
                  {s === "todo" && !adding && (
                    <button className="quickadd" onClick={() => setAdding(true)}><IconPlus size={14} />Thêm việc</button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
        {detail}
      </div>
    </>
  );
}

function Card({ issue, on, onClick }: { issue: Issue; on: boolean; onClick: () => void }) {
  const late = lateDays(issue);
  const full = issue.checkTotal > 0 && issue.checkDone === issue.checkTotal;
  return (
    <div className={`card ${late ? "late-card" : ""} ${on ? "sel" : ""}`} draggable onClick={onClick}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", String(issue.id))}>
      <div className="key">{issue.key}</div>
      <div className="t">{issue.title}</div>
      <div className="row">
        {issue.tag && <span className="tag">{issue.tag}</span>}
        {issue.checkTotal > 0 && (
          <span className={`chk ${full ? "full" : ""}`} title="Việc con đã xong">
            <span className="mbar"><i style={{ width: `${(issue.checkDone / issue.checkTotal) * 100}%` }} /></span>{issue.checkDone}/{issue.checkTotal}
          </span>
        )}
        <div className="grow" />
        {late ? <span className="late">Trễ {late} ngày</span> : issue.dueDate && issue.status !== "done" && <span className="due">{fmtDate(issue.dueDate)}</span>}
        {issue.assignee && <span className="av" style={avatarStyle(issue.assignee)}>{initials(issue.assignee)}</span>}
      </div>
    </div>
  );
}
