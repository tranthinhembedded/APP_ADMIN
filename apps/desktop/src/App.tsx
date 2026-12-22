import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import {
  CHAT_PAGE, ISSUE_STATUSES, STATUS_LABEL, chatSnippet, formatAssignees, hasAssignee, parseAssignees,
  type Activity, type AppNotification, type AppUpdateInfo, type BoardInfo, type ChatAttachment, type ChatMessage, type BackupInfo, type ChecklistItem, type Conversation, type ConversationInfo,
  type ConversationMessage, type ConversationPatch, type DailyDateSummary, type DailyTask, type DailyTaskPatch, type Doc, type DocPatch, type FileInfo, type GmailAccount, type LinkPatch, type NewLink, type ProjectLink,
  type GoogleClientConfig, type GoogleStatus, type IssueComment, type IssuePatch, type MailSummary, type Meeting, type MeetingPatch, type MeetingResult,
  type Member, type MyIssue, type NewConversation, type NewIssueComment, type NewMeeting, type NewProject, type ErrorLog, type ErrorPatch, type HealthInfo,
  type Issue, type IssueStatus, type NewErrorLog, type Project, type Repo, type TrashItem,
} from "@app/shared";
import {
  ApiError, DEFAULT_BACKUP_DIR, api, auth, baseUrl, code, useServerBase, connectEvents, daily, deleteErrorApi, editChatMessage, getApiToken, getLatestUpdate, hostServerExitCode, inTauri, installRemoteUpdate, onUpdateProgress, type UpdateProgress, issueComments, lanIp, listBoards, listMails, listMyIssues, listNotifications, onAuthLost, openExternal, osNotify, pickUpdatePackage, pinChatMessage, queryConvMessages, queryProjectMessages, readNotifications, runtimePlatform, setApiToken, tailscaleIp, trashApi, updateFileFolder, loadConfig, saveConfig, setApiUser, startHostServer,
  type HostInfo, type LinkState, type MachineConfig, type RuntimePlatform,
  setMySession, can,
} from "./api";
import { accountRows, attention, checkAccounts } from "./accounts";
import {
  clearFinishedDownloads, dismissDownload, fmtDownloadBytes, openDownloadedFile, revealDownloadedFile, subscribeDownloads,
  type DownloadItem,
} from "./downloads";
import { ACCOUNTS_EVENT, loadGmail } from "./gmail";
import {
  IconActivity, IconBoard, IconCalendar, IconChat, IconCheck, IconChevron, IconClose, IconCode, IconCoreDeskLogo, IconDocs, IconDownload, IconErrors, IconExternal, IconFiles, IconFilter, IconFlag, IconLaptop, IconList, IconLogOut, IconMail, IconMeetings,
  IconPlus, IconRefresh, IconSearch, IconServer, IconSettings, IconTimeline, IconTrash, IconUpload, IconUserCheck, IconUserPlus, IconUsers, IconWhiteboard, IconWinClose, IconWinMax, IconWinMin,
} from "./icons";
import { STATUS_COLOR, avatarStyle, convTitle, fmtDate, initials, lateDays, loadNotifyMuted, otherMember, playNotifySound, saveNotifyMuted, sortConversations, sortNotifications } from "./ui";
import { IssueDetail } from "./views/IssueDetail";
import { ErrorLogView } from "./views/ErrorLogView";
import { ActivityView } from "./views/ActivityView";
import { TimelineView } from "./views/TimelineView";
import { DocsView, type DocPatchResult } from "./views/DocsView";
import { FilesView } from "./views/FilesView";
import { LinksView } from "./views/LinksView";
import { TrashModal } from "./views/TrashModal";
import { MeetingsView, meetCode } from "./views/MeetingsView";
import { NewProjectDialog } from "./views/NewProject";
import { CommandPalette } from "./views/CommandPalette";
import { ChatView, type ChatRefAction } from "./views/ChatView";
import { CodeView, type CodeFocus } from "./views/CodeView";
import { ConversationView } from "./views/ConversationView";
import { NewConversationDialog } from "./views/NewConversation";
import { NotificationBell } from "./views/NotificationBell";
import { ReportView, sortMails } from "./views/ReportView";
import { SettingsPanel, type SettingsTab } from "./views/SettingsPanel";
import { ImportKanbanModal } from "./views/ImportKanbanModal";
import { DailyTasksView, localTodayYmd } from "./views/DailyTasksView";
import { MyTasksView } from "./views/MyTasksView";
import { ProjectMembersView } from "./views/ProjectMembersView";
import { PinGate, type AuthCheckState } from "./views/PinGate";
import type { ParsedKanbanRow } from "./kanbanImport";

const WhiteboardView = lazy(() => import("./views/WhiteboardView"));

type View = "today" | "my" | "board" | "timeline" | "chat" | "code" | "docs" | "whiteboard" | "files" | "links" | "meetings" | "errors" | "report" | "activity" | "members";
const VIEWS: Exclude<View, "today" | "my">[] = ["board", "timeline", "chat", "code", "docs", "whiteboard", "files", "links", "meetings", "errors", "report", "activity", "members"];
const VIEW_LABEL: Record<View, string> = {
  today: "Việc hôm nay", my: "Việc của tôi", board: "Board", timeline: "Timeline", chat: "Chat", code: "Mã nguồn", docs: "Tài liệu", whiteboard: "Bảng trắng", files: "File Drive", links: "Liên kết", meetings: "Lịch họp", errors: "Error log", report: "Báo cáo", activity: "Nhật ký", members: "Thành viên",
};
const VIEW_ICON: Record<View, ReactNode> = {
  today: <IconCheck size={15} />,
  my: <IconUserCheck size={15} />,
  board: <IconBoard size={15} />,
  timeline: <IconTimeline size={15} />,
  chat: <IconChat size={15} />,
  code: <IconCode size={15} />,
  docs: <IconDocs size={15} />,
  whiteboard: <IconWhiteboard size={15} />,
  files: <IconFiles size={15} />,
  links: <IconExternal size={15} />,
  meetings: <IconMeetings size={15} />,
  errors: <IconErrors size={15} />,
  report: <IconMail size={15} />,
  activity: <IconActivity size={15} />,
  members: <IconUsers size={15} />,
};

/** Cập nhật danh sách theo id: có thì thay, chưa có thì thêm. */
const upsert = <T extends { id: number }>(list: T[], x: T, front = false) =>
  list.some((y) => y.id === x.id) ? list.map((y) => (y.id === x.id ? x : y)) : front ? [x, ...list] : [...list, x];
/** Giống thứ tự server: ghim lên đầu, mới trước. */
const sortLinks = (l: ProjectLink[]) => [...l].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));

function parseSemver(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isNewerVersion(remote: string, mine: string): boolean {
  const r = parseSemver(remote);
  const m = parseSemver(mine);
  if (!r) return false;
  if (!m) return true;
  for (let i = 0; i < 3; i++) {
    if (r[i] !== m[i]) return r[i] > m[i];
  }
  return false;
}

export default function App() {
  const [cfg, setCfg] = useState<MachineConfig | null>(loadConfig);
  if (!cfg) return <Setup onDone={(c) => { saveConfig(c); setCfg(c); }} />;
  return (
    <AppSession
      cfg={cfg}
      onUpdateCfg={(next) => { saveConfig(next); setCfg(next); }}
      onReset={() => { setApiToken(""); saveConfig(null); setCfg(null); }}
    />
  );
}

// ================= khởi động server + kiểm tra phiên PIN =================
function AppSession({
  cfg,
  onUpdateCfg,
  onReset,
}: {
  cfg: MachineConfig;
  onUpdateCfg: (c: MachineConfig) => void;
  onReset: () => void;
}) {
  const base = useServerBase(cfg);
  const [hostInfo, setHostInfo] = useState<HostInfo | null>(null);
  const [hostErr, setHostErr] = useState<string | null>(null);
  const [ip, setIp] = useState<string | null>(null);
  const [tsIp, setTsIp] = useState<string | null>(null);
  const [serverReady, setServerReady] = useState(false);
  const [authState, setAuthState] = useState<AuthCheckState>({ state: "checking" });

  // Trạm chủ: khởi động server nội bộ một lần duy nhất cho phiên làm việc.
  useEffect(() => {
    if (cfg.role !== "host" || !inTauri) return;
    startHostServer(cfg.dataDir, cfg.backupDir ?? "").then(setHostInfo).catch((e) => setHostErr(String(e)));
    lanIp().then(setIp);
    tailscaleIp().then(setTsIp);
  }, [cfg.role, cfg.dataDir, cfg.backupDir]);

  // Chờ /api/health sẵn sàng rồi xác thực token đang lưu (nếu có).
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const check = async () => {
      try {
        const r = await fetch(`${base}/api/health`);
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        if (cancelled) return;
        setServerReady(true);
        const tok = getApiToken();
        if (!tok) {
          setAuthState({ state: "locked", reason: "" });
          return;
        }
        try {
          const me = await auth.me(base);
          if (cancelled) return;
          setApiUser(me.name);
          if (me.name !== cfg.userName.trim()) {
            onUpdateCfg({ ...cfg, userName: me.name });
          }
          setMySession(me);
          setAuthState({ state: "ready", session: me });
        } catch (e) {
          if (cancelled) return;
          // 503 = server vừa chuyển sang chờ: giữ phiên, đợi app chuyển sang máy kia.
          if (e instanceof ApiError && e.status === 503) { timer = window.setTimeout(check, 2000); return; }
          setApiToken("");
          setAuthState({ state: "locked", reason: "" });
        }
      } catch {
        if (!cancelled) timer = window.setTimeout(check, 900);
      }
    };
    void check();
    return () => { cancelled = true; if (timer) window.clearTimeout(timer); };
  }, [base]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mất phiên (401 no_token hoặc WS 4401 do đổi/xóa PIN, xóa thành viên) -> về ngay màn PIN.
  useEffect(() => onAuthLost((reason) => {
    setApiToken("");
    setAuthState({ state: "locked", reason });
  }), []);

  const handleLogout = useCallback(async () => {
    await auth.logout(base);
    setAuthState({ state: "locked", reason: "Đã đăng xuất khỏi máy này." });
  }, [base]);

  if (authState.state !== "ready") {
    return (
      <div className="frame">
        <TitleBar />
        <PinGate
          cfg={cfg}
          base={base}
          reason={authState.state === "locked" ? authState.reason : ""}
          serverReady={serverReady}
          hostErr={hostErr}
          onSuccess={(session) => {
            setApiUser(session.name);
            if (session.name !== cfg.userName.trim()) {
              onUpdateCfg({ ...cfg, userName: session.name });
            }
            setMySession(session);
            setAuthState({
              state: "ready",
              session: {
                name: session.name,
                isHost: session.isHost,
                isSuperAdmin: session.isSuperAdmin,
                createdAt: session.createdAt,
                perms: session.perms,
              },
            });
          }}
          onSwitchMachine={onReset}
        />
      </div>
    );
  }

  return (
    <Shell
      cfg={cfg}
      sessionIsHost={authState.session.isHost}
      sessionIsSuperAdmin={Boolean(authState.session.isSuperAdmin)}
      hostInfo={hostInfo}
      hostErr={hostErr}
      setHostErr={setHostErr}
      ip={ip}
      tsIp={tsIp}
      onLogout={handleLogout}
      onReset={onReset}
    />
  );
}

// ================= khung cửa sổ =================
function TitleBar({ tab, icon, right }: { tab?: string; icon?: ReactNode; right?: ReactNode }) {
  const win = inTauri ? getCurrentWindow() : null;
  return (
    <div className="title" data-tauri-drag-region>
      <div className="brandbox" data-tauri-drag-region>
        <span className="logo"><IconCoreDeskLogo size={26} /></span>
        <span className="brand-word">Core<span>Desk</span></span>
      </div>
      <div className="tabs" data-tauri-drag-region>
        {tab && <div className="tabx on">{icon}{tab}</div>}
      </div>
      <div className="grow" data-tauri-drag-region />
      {right}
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
function Shell({
  cfg,
  sessionIsHost,
  sessionIsSuperAdmin,
  hostInfo,
  hostErr,
  setHostErr,
  ip,
  tsIp,
  onLogout,
  onReset,
}: {
  cfg: MachineConfig;
  sessionIsHost: boolean;
  sessionIsSuperAdmin: boolean;
  hostInfo: HostInfo | null;
  hostErr: string | null;
  setHostErr: (e: string | null) => void;
  ip: string | null;
  tsIp: string | null;
  onLogout: () => Promise<void>;
  onReset: () => void;
}) {
  const isLocalHost = cfg.role === "host";
  const isAdmin = isLocalHost || sessionIsHost;
  const isSuperAdmin = sessionIsSuperAdmin;
  const base = useServerBase(cfg);
  const [link, setLink] = useState<LinkState>("connecting");
  const [online, setOnline] = useState(0);
  const [projects, setProjects] = useState<Project[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const activeRef = useRef<string | null>(active);
  activeRef.current = active;
  const [issues, setIssues] = useState<Issue[]>([]);
  const [view, setView] = useState<View>("board");
  const viewRef = useRef<View>(view);
  viewRef.current = view;
  const [selIssue, setSelIssue] = useState<number | null>(null);
  const selIssueRef = useRef<number | null>(selIssue);
  selIssueRef.current = selIssue;
  // Thông báo cá nhân + tắt tiếng + popup góc màn hình (lưu localStorage)
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadNotifs, setUnreadNotifs] = useState(0);
  const [ringSeq, setRingSeq] = useState(0);
  const [notifyMuted, setNotifyMuted] = useState<boolean>(loadNotifyMuted);
  const notifyMutedRef = useRef(notifyMuted);
  notifyMutedRef.current = notifyMuted;
  const toggleNotifyMuted = useCallback((muted: boolean) => {
    setNotifyMuted(muted);
    saveNotifyMuted(muted);
  }, []);
  const [notifyPopup, setNotifyPopup] = useState<boolean>(() => localStorage.getItem("app-admin.notify-popup") !== "0");
  const notifyPopupRef = useRef(notifyPopup);
  notifyPopupRef.current = notifyPopup;
  const toggleNotifyPopup = useCallback((on: boolean) => {
    setNotifyPopup(on);
    localStorage.setItem("app-admin.notify-popup", on ? "1" : "0");
  }, []);
  const [popupQueue, setPopupQueue] = useState<AppNotification[]>([]);
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  useEffect(() => subscribeDownloads(setDownloads), []);
  const popupTimers = useRef<Map<number, number>>(new Map());
  const dismissPopup = useCallback((id: number) => {
    const t = popupTimers.current.get(id);
    if (t) { window.clearTimeout(t); popupTimers.current.delete(id); }
    setPopupQueue((q) => q.filter((x) => x.id !== id));
  }, []);
  const pushPopup = useCallback((n: AppNotification) => {
    const oldT = popupTimers.current.get(n.id);
    if (oldT) window.clearTimeout(oldT);
    setPopupQueue((q) => [n, ...q.filter((x) => x.id !== n.id)].slice(0, 3));
    const timerId = window.setTimeout(() => dismissPopup(n.id), 7000);
    popupTimers.current.set(n.id, timerId);
  }, [dismissPopup]);
  useEffect(() => () => {
    popupTimers.current.forEach((t) => window.clearTimeout(t));
    popupTimers.current.clear();
  }, []);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [myOnly, setMyOnly] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [focusDoc, setFocusDoc] = useState<number | null>(null);
  const [focusError, setFocusError] = useState<number | null>(null);
  const [focusMeeting, setFocusMeeting] = useState<number | null>(null);
  const [checklists, setChecklists] = useState<Record<number, ChecklistItem[]>>({});
  const [commentsMap, setCommentsMap] = useState<Record<number, IssueComment[]>>({});
  const [myIssues, setMyIssues] = useState<MyIssue[]>([]);
  const [myLoading, setMyLoading] = useState(false);
  const [errors, setErrors] = useState<ErrorLog[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [boards, setBoards] = useState<BoardInfo[]>([]);
  const [mails, setMails] = useState<MailSummary[]>([]);
  const [gmail, setGmail] = useState<GmailAccount | null>(loadGmail);
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [links, setLinks] = useState<ProjectLink[]>([]);
  const [focusLink, setFocusLink] = useState<number | null>(null);
  const [trash, setTrash] = useState<TrashItem[]>([]);
  const [trashOpen, setTrashOpen] = useState(false);
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [gitVersion, setGitVersion] = useState<string | null | undefined>(undefined);
  const [repoRev, setRepoRev] = useState({ repoId: 0, seq: 0 });
  const [focusCode, setFocusCode] = useState<CodeFocus | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatMore, setChatMore] = useState(false); // còn tin cũ hơn chưa tải
  // Tin cuối đã xem của dự án đang mở, lưu trên máy để tắt app mở lại vẫn biết tin nào chưa đọc.
  const [chatSeen, setChatSeen] = useState({ key: "", id: 0 });
  const seenUpTo = (id: number) => setChatSeen((s) => (id > s.id ? { ...s, id } : s));
  useEffect(() => { if (chatSeen.key) localStorage.setItem(`app-admin.chatSeen.${chatSeen.key}`, String(chatSeen.id)); }, [chatSeen]);
  // Trò chuyện kiểu Teams (nhóm / cá nhân), dùng chung mọi dự án.
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const conversationsRef = useRef<Conversation[]>(conversations);
  conversationsRef.current = conversations;
  const [members, setMembers] = useState<Member[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<Set<string>>(() => new Set());
  const [chatOpen, setChatOpen] = useState(true);
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const activeConvIdRef = useRef<number | null>(null);
  activeConvIdRef.current = activeConvId;
  const meName = cfg.userName.trim();
  const userNameRef = useRef(meName);
  userNameRef.current = meName;
  const [convMessages, setConvMessages] = useState<ConversationMessage[]>([]);
  const [convMore, setConvMore] = useState(false);
  const [newConvMode, setNewConvMode] = useState<"direct" | "group" | null>(null);
  const convReqRef = useRef(0);
  const [filesDir, setFilesDir] = useState<string | null>(null);
  const [newProject, setNewProject] = useState(false);
  const [newProjectParent, setNewProjectParent] = useState<number | null>(null);
  const openNewProject = (parentId: number | null = null) => {
    setNewProjectParent(parentId);
    setNewProject(true);
  };
  const [delProject, setDelProject] = useState<Project | null>(null);
  const [delConfirmKey, setDelConfirmKey] = useState("");
  const [delBusy, setDelBusy] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [boardLayout, setBoardLayout] = useState<"board" | "list">("board");
  const [addSignal, setAddSignal] = useState(0);
  setApiUser(meName);
  useEffect(() => setApiUser(meName), [meName]);
  const project = projects.find((p) => p.key === active);
  const rootProjects = useMemo(
    () => projects.filter((p) => !p.parentId || !projects.some((x) => x.id === p.parentId)),
    [projects],
  );
  const parentProject = project?.parentId ? (projects.find((p) => p.id === project.parentId) ?? null) : null;
  const activeRoot = parentProject ?? project;
  // Sự kiện realtime chỉ nhận khi đúng dự án đang mở.
  const projectId = useRef<number | null>(null);
  projectId.current = project?.id ?? null;
  const [toast, setToast] = useState<{ m: string; ok: boolean } | null>(null);
  const [backup, setBackup] = useState<BackupInfo | null>(null);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const googleRef = useRef<GoogleStatus | null>(google);
  googleRef.current = google;
  const [accTick, setAccTick] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("general");
  const [checkingAccounts, setCheckingAccounts] = useState(false);
  // Thành viên phải cùng phiên bản với trạm chủ, khác thì chỉ xem, không sửa.
  const [versionGap, setVersionGap] = useState<{ mine: string; host: string } | null>(null);
  // Cập nhật từ xa qua trạm chủ.
  const [myVersion, setMyVersion] = useState<string>(() => {
    if (inTauri) return "";
    try { return localStorage.getItem("app-admin.testVersion") || "dev"; } catch { return "dev"; }
  });
  const myVersionRef = useRef(myVersion);
  myVersionRef.current = myVersion;
  const [myPlatform, setMyPlatform] = useState<RuntimePlatform>("win");
  const [remoteUpdate, setRemoteUpdate] = useState<AppUpdateInfo | null>(null);
  const lastNotifiedUpdRef = useRef<string>("");
  const [updateDismissedVer, setUpdateDismissedVer] = useState<string | null>(null);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updProgress, setUpdProgress] = useState<UpdateProgress | null>(null);

  // Việc hôm nay (Task list today – cá nhân theo từng ngày, tự reset khi qua 00:00)
  const [todayYmd, setTodayYmd] = useState<string>(localTodayYmd);
  const todayYmdRef = useRef(todayYmd);
  todayYmdRef.current = todayYmd;
  const [dailyDate, setDailyDate] = useState<string>(localTodayYmd);
  const dailyDateRef = useRef(dailyDate);
  dailyDateRef.current = dailyDate;
  const [dailyItems, setDailyItems] = useState<DailyTask[]>([]);
  const [dailyDates, setDailyDates] = useState<DailyDateSummary[]>([]);
  const [dailyLoading, setDailyLoading] = useState(false);

  const loadDaily = useCallback(async (dateStr: string) => {
    setDailyLoading(true);
    try {
      const res = await daily.list(base, dateStr);
      if (dateStr === dailyDateRef.current) setDailyItems(res.items);
      setDailyDates(res.dates);
    } catch {
      /* giữ dữ liệu cũ nếu mất mạng tạm */
    } finally {
      setDailyLoading(false);
    }
  }, [base]);

  useEffect(() => {
    if (link !== "online") return;
    void loadDaily(dailyDate);
  }, [link, dailyDate, meName, loadDaily]);

  // Tự động kiểm tra qua ngày mới (mỗi 30 s + khi quay lại cửa sổ app): tự chuyển về ngày mới nếu đang ở Hôm nay.
  useEffect(() => {
    const checkDayRollover = () => {
      const now = localTodayYmd();
      if (now === todayYmdRef.current) return;
      const prevToday = todayYmdRef.current;
      todayYmdRef.current = now;
      setTodayYmd(now);
      if (dailyDateRef.current === prevToday) {
        dailyDateRef.current = now;
        setDailyDate(now);
      }
    };
    const timer = window.setInterval(checkDayRollover, 30_000);
    const onVis = () => { if (!document.hidden) checkDayRollover(); };
    window.addEventListener("focus", checkDayRollover);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("app-admin:check-day", checkDayRollover);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", checkDayRollover);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("app-admin:check-day", checkDayRollover);
    };
  }, []);

  useEffect(() => {
    if (!inTauri) return;
    let cancelled = false;
    void getVersion().then((v) => { if (!cancelled) setMyVersion(v); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const sync = () => {
      setGmail(loadGmail());
      setAccTick((t) => t + 1);
    };
    window.addEventListener(ACCOUNTS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(ACCOUNTS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const accRows = useMemo(() => accountRows(cfg, google), [cfg, google, accTick]);
  const accAttention = useMemo(() => attention(accRows), [accRows]);

  const runCheckAccounts = useCallback(async (force: boolean) => {
    if (link !== "online") return;
    setCheckingAccounts(true);
    try {
      const next = await checkAccounts(base, cfg, googleRef.current, force);
      if (next) setGoogle(next);
      setAccTick((t) => t + 1);
    } finally {
      setCheckingAccounts(false);
    }
  }, [base, cfg, link]);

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
    let cancelled = false;
    api<HealthInfo>(base, "/api/health").then((h) => {
      if (cancelled) return;
      setFilesDir(h.filesDir ?? null);
      setGitVersion(h.git ?? null);
    }).catch(() => {});
    api<GoogleStatus>(base, "/api/google/status").then((g) => {
      if (cancelled) return;
      setGoogle(g);
      void checkAccounts(base, cfg, g, false).then((next) => {
        if (cancelled) return;
        if (next) setGoogle(next);
        setAccTick((t) => t + 1);
      });
    }).catch(() => {});
    getLatestUpdate(base).then((u) => {
      if (!cancelled) setRemoteUpdate(u.update);
    }).catch(() => {});
    runtimePlatform().then((p) => { if (!cancelled) setMyPlatform(p); }).catch(() => {});
    if (cfg.role !== "member" || !inTauri) return () => { cancelled = true; };
    Promise.all([getVersion(), api<HealthInfo>(base, "/api/health")])
      .then(([mine, h]) => { if (!cancelled) setVersionGap(h.version !== "dev" && h.version !== mine ? { mine, host: h.version } : null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [link, cfg, base]);

  const flash = (m: string, ok = false) => { setToast({ m, ok }); window.setTimeout(() => setToast(null), 3000); };

  // Chưa nối được: xem server có chết không, chết thì báo rõ thay vì chờ mãi.
  useEffect(() => {
    if (cfg.role !== "host" || !inTauri || !hostInfo || link === "online") return;
    const t = window.setInterval(async () => {
      const code = await hostServerExitCode().catch(() => null);
      if (code !== null) setHostErr(`SERVER DỪNG (MÃ ${code}) – XEM LOG ${hostInfo.log_file}`);
    }, 1500);
    return () => clearInterval(t);
  }, [cfg, hostInfo, link, setHostErr]);

  const loadProjects = useCallback(async () => {
    const ps = await api<Project[]>(base, "/api/projects");
    setProjects(ps);
    setActive((a) => a ?? ps[0]?.key ?? null);
  }, [base]);

  const loadConversations = useCallback(async () => {
    const list = await api<Conversation[]>(base, "/api/conversations").catch(() => null);
    if (list) setConversations(sortConversations(list));
  }, [base]);

  const loadMembers = useCallback(async () => {
    const list = await api<Member[]>(base, "/api/members").catch(() => null);
    if (list) setMembers(list);
  }, [base]);

  const loadMyIssues = useCallback(async () => {
    setMyLoading(true);
    try {
      const list = await listMyIssues(base);
      setMyIssues(list);
    } catch { /* bỏ qua khi offline */ }
    finally { setMyLoading(false); }
  }, [base]);

  const loadNotifications = useCallback(async () => {
    const res = await listNotifications(base).catch(() => null);
    if (res) {
      setNotifications(sortNotifications(res.items));
      setUnreadNotifs(res.unread);
    }
  }, [base]);

  const markConvRead = useCallback((id: number, lastId: number) => {
    if (lastId <= 0) return;
    setConversations((list) => list.map((c) => (
      c.id === id ? { ...c, lastReadId: Math.max(c.lastReadId, lastId), unread: 0 } : c
    )));
    api<{ id: number; lastReadId: number }>(base, `/api/conversations/${id}/read`, { method: "POST", body: { lastId } })
      .catch(() => {});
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
    // Trạm chủ bản cũ chưa có chat/mã nguồn/bảng trắng/báo cáo/thùng rác: bỏ qua, các màn khác vẫn chạy.
    const [cm, rs, bs, ml, tr, lk] = await Promise.all([
      api<ChatMessage[]>(base, `/api/projects/${key}/messages`).catch(() => []),
      code.listRepos(base, key).catch(() => []),
      listBoards(base, key).catch(() => []),
      listMails(base, key).catch(() => []),
      trashApi.list(base, key).catch(() => []),
      api<ProjectLink[]>(base, `/api/projects/${key}/links`).catch(() => []),
    ]);
    setLinks(lk);
    setMessages(cm); setChatMore(cm.length === CHAT_PAGE); setChatSeen({ key, id: Number(localStorage.getItem(`app-admin.chatSeen.${key}`)) || (cm.at(-1)?.id ?? 0) });
    setRepos(rs);
    setBoards(bs);
    setMails(sortMails(ml));
    setTrash(tr);
  }, [base]);

  // Realtime: nối lại xong thì tải lại toàn bộ cho chắc.
  useEffect(() => connectEvents(base, (ev) => {
    if (ev.type === "hello" || ev.type === "presence") {
      setOnline(ev.online);
      if (ev.users) {
        const uSet = new Set(ev.users);
        setOnlineUsers(uSet);
        setMembers((list) => list.map((m) => ({ ...m, online: uSet.has(m.name) })));
      }
    }
    if (ev.type === "member.added" || ev.type === "member.updated") {
      setMembers((list) => {
        const next = list.some((m) => m.name === ev.member.name)
          ? list.map((m) => (m.name === ev.member.name ? ev.member : m))
          : [...list, ev.member];
        return next.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      });
      if (ev.member.online) {
        setOnlineUsers((prev) => {
          if (prev.has(ev.member.name)) return prev;
          const next = new Set(prev);
          next.add(ev.member.name);
          return next;
        });
      }
    }
    if (ev.type === "member.removed") {
      setMembers((list) => list.filter((m) => m.name !== ev.name));
    }
    if (ev.type === "hello" || ev.type === "backup") setBackup(ev.backup);
    if (ev.type === "google") setGoogle(ev.google);
    if (ev.type === "hello") {
      if (inTauri && cfg.role === "member") {
        Promise.all([getVersion(), api<HealthInfo>(base, "/api/health")])
          .then(([mine, h]) => setVersionGap(h.version !== "dev" && h.version !== mine ? { mine, host: h.version } : null))
          .catch(() => {});
      }
      getLatestUpdate(base).then((u) => { if (u.update) setRemoteUpdate(u.update); }).catch(() => {});
    }
    if (ev.type === "update.available") {
      setRemoteUpdate(ev.update);
      if (ev.force) {
        const cur = myVersionRef.current;
        const need = cur === "dev" ? cfg.role === "member" : (Boolean(cur) && isNewerVersion(ev.update.version, cur));
        const sig = `${ev.update.version}|${ev.update.fileName}|${Object.keys(ev.update.packages ?? {}).join(",")}`;
        if (need && lastNotifiedUpdRef.current !== sig) {
          lastNotifiedUpdRef.current = sig;
          setUpdateDismissedVer(null);
          if (!notifyMutedRef.current) playNotifySound();
          const nowIso = new Date().toISOString();
          if (notifyPopupRef.current) {
            pushPopup({
              id: -100001,
              kind: "chat",
              title: `Có bản cập nhật mới v${ev.update.version}`,
              body: ev.update.notes || "Trạm chủ vừa có bản mới. Bấm Cập nhật ngay ở thanh trên để cài đặt.",
              actor: "Trạm chủ",
              link: {},
              count: 1,
              read: false,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
          }
          void osNotify(`CoreDesk · Bản mới v${ev.update.version}`, ev.update.notes || "Mở app và bấm Cập nhật ngay.");
        }
      }
    }
    if (ev.type === "issue.upserted") {
      setIssues((list) => {
        if (ev.issue.projectId !== projectId.current) return list;
        const i = list.findIndex((x) => x.id === ev.issue.id);
        return i < 0 ? [...list, ev.issue] : list.map((x) => (x.id === ev.issue.id ? ev.issue : x));
      });
      void loadMyIssues();
    }
    if (ev.type === "issue.deleted" && ev.projectId === projectId.current) {
      setIssues((list) => list.filter((x) => x.id !== ev.id));
      setChecklists((c) => {
        if (!(ev.id in c)) return c;
        const next = { ...c };
        delete next[ev.id];
        return next;
      });
      setSelIssue((cur) => (cur === ev.id ? null : cur));
    }
    if (ev.type === "issue.deleted") {
      setMyIssues((list) => list.filter((x) => x.id !== ev.id));
    }
    if (ev.type === "checklist.changed") {
      setChecklists((c) => (ev.issueId in c ? { ...c, [ev.issueId]: ev.items } : c));
    }
    if (ev.type === "issue.comment.added") {
      setIssues((list) => list.map((x) => (x.id === ev.issueId ? { ...x, commentCount: ev.commentCount } : x)));
      setCommentsMap((m) => (
        ev.issueId in m
          ? { ...m, [ev.issueId]: m[ev.issueId].some((c) => c.id === ev.comment.id) ? m[ev.issueId] : [...m[ev.issueId], ev.comment] }
          : m
      ));
    }
    if (ev.type === "issue.comment.deleted") {
      setIssues((list) => list.map((x) => (x.id === ev.issueId ? { ...x, commentCount: ev.commentCount } : x)));
      setCommentsMap((m) => (
        ev.issueId in m ? { ...m, [ev.issueId]: m[ev.issueId].filter((c) => c.id !== ev.id) } : m
      ));
    }
    if (ev.type === "error.upserted") {
      setErrors((list) => {
        if (ev.error.projectId !== projectId.current) return list;
        const i = list.findIndex((x) => x.id === ev.error.id);
        return i < 0 ? [ev.error, ...list] : list.map((x) => (x.id === ev.error.id ? ev.error : x));
      });
    }
    if (ev.type === "error.deleted" && ev.projectId === projectId.current) {
      setErrors((list) => list.filter((x) => x.id !== ev.id));
    }
    const mine = (pid: number) => pid === projectId.current;
    if (ev.type === "project.created") setProjects((l) => upsert(l, ev.project));
    if (ev.type === "project.updated") {
      setProjects((l) => upsert(l, ev.project));
      if (ev.project.key === activeRef.current) {
        api<ChatMessage[]>(base, `/api/projects/${ev.project.key}/messages`)
          .then((cm) => { setMessages(cm); setChatMore(cm.length === CHAT_PAGE); })
          .catch(() => { setMessages([]); setChatMore(false); });
      }
    }
    if (ev.type === "project.deleted") {
      setProjects((l) => {
        const next = l.filter((p) => p.key !== ev.key);
        setActive((cur) => (cur === ev.key ? (next[0]?.key ?? null) : cur));
        return next;
      });
      setDelProject((cur) => (cur?.key === ev.key ? null : cur));
    }
    if (ev.type === "doc.upserted" && mine(ev.doc.projectId)) setDocs((l) => upsert(l, ev.doc));
    if (ev.type === "doc.deleted" && mine(ev.projectId)) setDocs((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "board.upserted" && mine(ev.board.projectId)) {
      setBoards((l) => upsert(l, ev.board).sort((a, b) => a.position - b.position || a.id - b.id));
    }
    if (ev.type === "board.deleted" && mine(ev.projectId)) setBoards((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "mail.upserted" && mine(ev.mail.projectId)) {
      setMails((l) => sortMails(upsert(l, ev.mail, true)));
    }
    if (ev.type === "mail.deleted" && mine(ev.projectId)) setMails((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "daily.upserted") {
      if (ev.task.owner.toLowerCase() !== userNameRef.current.toLowerCase()) return;
      if (ev.task.taskDate === dailyDateRef.current) {
        setDailyItems((l) => upsert(l, ev.task).sort((a, b) => a.position - b.position || a.id - b.id));
      }
      void loadDaily(dailyDateRef.current);
    }
    if (ev.type === "daily.deleted") {
      if (ev.taskDate === dailyDateRef.current) {
        setDailyItems((l) => l.filter((x) => x.id !== ev.id));
      }
      void loadDaily(dailyDateRef.current);
    }
    if (ev.type === "file.added" && mine(ev.file.projectId)) setFiles((l) => upsert(l, ev.file, true));
    if (ev.type === "file.updated" && mine(ev.file.projectId)) setFiles((l) => l.map((x) => (x.id === ev.file.id ? ev.file : x)));
    if (ev.type === "file.deleted" && mine(ev.projectId)) setFiles((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "link.upserted" && mine(ev.link.projectId)) setLinks((l) => sortLinks(upsert(l, ev.link, true)));
    if (ev.type === "link.deleted" && mine(ev.projectId)) setLinks((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "trash.changed" && mine(ev.projectId) && activeRef.current) {
      void trashApi.list(base, activeRef.current).then(setTrash).catch(() => {});
    }
    if (ev.type === "meeting.upserted" && mine(ev.meeting.projectId)) setMeetings((l) => upsert(l, ev.meeting).sort((a, b) => a.startsAt.localeCompare(b.startsAt)));
    if (ev.type === "meeting.deleted" && mine(ev.projectId)) setMeetings((l) => l.filter((x) => x.id !== ev.id));
    if (ev.type === "chat.added" && mine(ev.message.projectId)) {
      setMessages((l) => (l.some((x) => x.id === ev.message.id) ? l : [...l, ev.message]));
      if (viewRef.current === "chat" && activeConvIdRef.current === null) seenUpTo(ev.message.id);
    }
    if (ev.type === "chat.updated" && mine(ev.message.projectId)) {
      setMessages((l) => l.map((x) => (x.id === ev.message.id ? ev.message : x)));
    }
    if (ev.type === "chat.deleted" && mine(ev.projectId)) {
      setMessages((l) => l.filter((x) => x.id !== ev.id).map((x) => (x.replyToId === ev.id ? { ...x, replyToId: null, reply: null } : x)));
    }
    if (ev.type === "conversation.upserted") {
      const existed = conversationsRef.current.some((c) => c.id === ev.conversation.id);
      setConversations((list) => {
        const prev = list.find((c) => c.id === ev.conversation.id);
        const merged: Conversation = {
          ...ev.conversation,
          lastReadId: prev?.lastReadId ?? 0,
          unread: prev?.unread ?? 0,
        };
        const next = sortConversations(prev ? list.map((c) => (c.id === merged.id ? merged : c)) : [merged, ...list]);
        conversationsRef.current = next;
        return next;
      });
      if (!existed) {
        setChatOpen(true);
        if (activeRef.current) setCollapsed((c) => (c[activeRef.current!] ? { ...c, [activeRef.current!]: false } : c));
      }
    }
    if (ev.type === "conversation.removed") {
      setConversations((list) => {
        const next = list.filter((c) => c.id !== ev.id);
        conversationsRef.current = next;
        return next;
      });
      if (activeConvIdRef.current === ev.id) {
        setActiveConvId(null);
        setConvMessages([]);
      }
    }
    if (ev.type === "conversation.read") {
      setConversations((list) => {
        const next = list.map((c) => (
          c.id === ev.id ? { ...c, lastReadId: Math.max(c.lastReadId, ev.lastReadId), unread: 0 } : c
        ));
        conversationsRef.current = next;
        return next;
      });
    }
    if (ev.type === "dm.added") {
      const m = ev.message;
      const isOpen = viewRef.current === "chat" && activeConvIdRef.current === m.conversationId;
      const isMine = m.sender === userNameRef.current;
      if (isOpen) {
        setConvMessages((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]));
        if (!isMine) markConvRead(m.conversationId, m.id);
      }
      if (!isMine) {
        setChatOpen(true);
        if (activeRef.current) setCollapsed((c) => (c[activeRef.current!] ? { ...c, [activeRef.current!]: false } : c));
      }
      if (!conversationsRef.current.some((c) => c.id === m.conversationId)) {
        // Hiện ngay ở mục Cá nhân khi nhận tin lần đầu (trước cả khi tải xong /api/conversations).
        if (!isMine) {
          const tempConv: Conversation = {
            id: m.conversationId,
            kind: "direct",
            name: "",
            members: [userNameRef.current, m.sender],
            createdBy: m.sender,
            createdAt: m.createdAt,
            lastMessage: { id: m.id, sender: m.sender, body: chatSnippet(m.body, m.attachments), createdAt: m.createdAt },
            lastReadId: isOpen ? m.id : 0,
            unread: isOpen ? 0 : 1,
          };
          setConversations((list) => {
            if (list.some((c) => c.id === m.conversationId)) return list;
            const next = sortConversations([tempConv, ...list]);
            conversationsRef.current = next;
            return next;
          });
        }
        void loadConversations();
      } else {
        setConversations((list) => {
          const next = sortConversations(list.map((c) => {
            if (c.id !== m.conversationId) return c;
            const isNewer = m.id > (c.lastMessage?.id ?? 0);
            const lastMessage = isNewer
              ? { id: m.id, sender: m.sender, body: chatSnippet(m.body, m.attachments), createdAt: m.createdAt }
              : c.lastMessage;
            const unread = isOpen || isMine ? 0 : (isNewer ? c.unread + 1 : c.unread);
            const lastReadId = isOpen || isMine ? Math.max(c.lastReadId, m.id) : c.lastReadId;
            return { ...c, lastMessage, unread, lastReadId };
          }));
          conversationsRef.current = next;
          return next;
        });
      }
    }
    if (ev.type === "dm.updated") {
      if (activeConvIdRef.current === ev.message.conversationId) {
        setConvMessages((l) => l.map((x) => (x.id === ev.message.id ? ev.message : x)));
      }
    }
    if (ev.type === "dm.deleted") {
      if (activeConvIdRef.current === ev.conversationId) {
        setConvMessages((l) => l.filter((x) => x.id !== ev.id).map((x) => (x.replyToId === ev.id ? { ...x, replyToId: null, reply: null } : x)));
      }
      const c = conversationsRef.current.find((x) => x.id === ev.conversationId);
      if (!c || c.lastMessage?.id === ev.id || c.unread > 0) void loadConversations();
    }
    if (ev.type === "activity.added") {
      setActivity((list) => ev.activity.projectId !== projectId.current || list.some((a) => a.id === ev.activity.id)
        ? list : [ev.activity, ...list]);
    }
    if (ev.type === "repo.upserted") {
      if (mine(ev.repo.projectId)) {
        setRepos((list) => upsert(list, ev.repo).sort((a, b) => a.name.localeCompare(b.name)));
      }
      setRepoRev((r) => ({ repoId: ev.repo.id, seq: r.seq + 1 }));
    }
    if (ev.type === "notification.upserted") {
      const n = ev.notification;
      const l = n.link;
      const isBg = document.hidden || !document.hasFocus();
      const viewing = !isBg && !!l && (
        (l.view === "chat" && (
          l.conversationId != null
            ? (viewRef.current === "chat" && activeConvIdRef.current === l.conversationId)
            : (!!l.projectKey && viewRef.current === "chat" && activeConvIdRef.current === null && activeRef.current === l.projectKey)
        ))
        || (l.view === "issue" && (viewRef.current === "board" || viewRef.current === "timeline")
          && selIssueRef.current != null && selIssueRef.current === l.issueId
          && (!l.projectKey || activeRef.current === l.projectKey))
        || (l.view === "meetings" && viewRef.current === "meetings" && (!l.projectKey || activeRef.current === l.projectKey))
        || (l.view === "errors" && viewRef.current === "errors" && (!l.projectKey || activeRef.current === l.projectKey))
      );
      if (viewing && !n.read) {
        const readItem: AppNotification = { ...n, read: true };
        setNotifications((list) => sortNotifications(upsert(list, readItem, true)));
        setUnreadNotifs(Math.max(0, ev.unread - 1));
        readNotifications(base, [n.id]).then((r) => setUnreadNotifs(r.unread)).catch(() => {});
      } else {
        setNotifications((list) => sortNotifications(upsert(list, n, true)));
        setUnreadNotifs(ev.unread);
        if (!n.read) {
          setRingSeq((s) => s + 1);
          if (!notifyMutedRef.current) playNotifySound();
          if (notifyPopupRef.current) {
            pushPopup(n);
            void osNotify(n.title, n.body);
          }
        }
      }
    }
    if (ev.type === "notification.read") {
      setUnreadNotifs(ev.unread);
      setNotifications((list) => {
        if (ev.ids === "all") return list.map((x) => (x.read ? x : { ...x, read: true }));
        const idSet = new Set(ev.ids);
        return list.map((x) => (idSet.has(x.id) ? { ...x, read: true } : x));
      });
    }
  }, (s) => {
    setLink(s);
    if (s === "online") {
      loadProjects().catch(() => {});
      void loadConversations();
      void loadMembers();
      void loadNotifications();
      void loadMyIssues();
    }
  }), [base, meName, loadProjects, loadConversations, loadMembers, loadNotifications, loadMyIssues, markConvRead, pushPopup]);

  useEffect(() => { if (active && link === "online") loadIssues(active).catch(() => {}); }, [active, link, loadIssues]);
  useEffect(() => { if (view === "chat" && activeConvId === null) seenUpTo(messages.at(-1)?.id ?? 0); }, [view, activeConvId, messages]);
  // Mở cuộc trò chuyện: tải tin và báo đã đọc tới tin cuối.
  useEffect(() => {
    if (view !== "chat" || activeConvId == null || link !== "online") return;
    const reqId = ++convReqRef.current;
    const cid = activeConvId;
    setConvMessages([]);
    setConvMore(false);
    api<ConversationMessage[]>(base, `/api/conversations/${cid}/messages?limit=${CHAT_PAGE}`)
      .then((list) => {
        if (convReqRef.current !== reqId) return;
        setConvMessages(list);
        setConvMore(list.length === CHAT_PAGE);
        const lastId = list.at(-1)?.id ?? 0;
        if (lastId > 0) markConvRead(cid, lastId);
      })
      .catch((e) => {
        if (convReqRef.current === reqId) flash(`Không tải được tin nhắn: ${(e as Error).message}`);
      });
  }, [view, activeConvId, link, base, markConvRead]);
  // Tin chưa đọc: tin người khác gửi sau lần xem cuối; tin bị xóa tự mất khỏi số đếm.
  const chatUnread = messages.filter((m) => m.id > chatSeen.id && m.sender !== cfg.userName).length;
  const groupConvs = useMemo(() => conversations.filter((c) => c.kind === "group"), [conversations]);
  const directConvs = useMemo(() => conversations.filter((c) => c.kind === "direct"), [conversations]);
  const activeConv = useMemo(() => conversations.find((c) => c.id === activeConvId) ?? null, [conversations, activeConvId]);
  const totalChatUnread = chatUnread + conversations.reduce((sum, c) => sum + c.unread, 0);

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

  const create = async (title: string, assignee: string | null = null, status: IssueStatus = "todo") => {
    if (!active || !canEdit()) return;
    try { await api(base, `/api/projects/${active}/issues`, { method: "POST", body: { title, assignee, status } }); }
    catch (e) { flash(`Không tạo được: ${(e as Error).message}`); }
  };

  const createIssueFromBoard = async (title: string): Promise<Issue | null> => {
    if (!active || !canEdit()) return null;
    try {
      const it = await api<Issue>(base, `/api/projects/${active}/issues`, { method: "POST", body: { title } });
      setIssues((l) => upsert(l, it));
      flash(`Đã tạo ${it.key}`, true);
      return it;
    } catch (e) {
      flash(`Không tạo được việc: ${(e as Error).message}`);
      return null;
    }
  };
  const importKanbanRows = async (
    rows: ParsedKanbanRow[],
    onProgress: (done: number, total: number) => void,
  ): Promise<{ created: number; subtasks: number; failed: number }> => {
    if (!active || !canEdit()) return { created: 0, subtasks: 0, failed: rows.length };
    let created = 0;
    let subtasks = 0;
    let failed = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      try {
        const it = await api<Issue>(base, `/api/projects/${active}/issues`, { method: "POST", body: r.issue });
        let latest = it;
        for (const text of r.subtasks) {
          try {
            await api<ChecklistItem>(base, `/api/issues/${it.id}/checklist`, { method: "POST", body: { text } });
            subtasks++;
            latest = { ...latest, checkTotal: latest.checkTotal + 1 };
          } catch { /* bỏ qua việc con lỗi, giữ nguyên việc chính */ }
        }
        setIssues((l) => upsert(l, latest));
        created++;
      } catch {
        failed++;
      }
      onProgress(i + 1, rows.length);
    }
    return { created, subtasks, failed };
  };

  // Mở chi tiết việc thì tải checklist + bình luận; nối lại mạng thì tải lại cho chắc.
  useEffect(() => {
    if (selIssue == null || link !== "online") return;
    api<ChecklistItem[]>(base, `/api/issues/${selIssue}/checklist`)
      .then((items) => setChecklists((c) => ({ ...c, [selIssue]: items })))
      .catch(() => {});
    issueComments.list(base, selIssue)
      .then((list) => setCommentsMap((m) => ({ ...m, [selIssue]: list })))
      .catch(() => {});
  }, [selIssue, link, base]);

  const addIssueComment = async (issueId: number, input: NewIssueComment) => {
    if (!canEdit()) return;
    try {
      const c = await issueComments.add(base, issueId, input);
      setCommentsMap((m) => {
        const cur = m[issueId] ?? [];
        return { ...m, [issueId]: cur.some((x) => x.id === c.id) ? cur : [...cur, c] };
      });
      setIssues((list) => list.map((x) => (x.id === issueId ? { ...x, commentCount: (x.commentCount ?? 0) + 1 } : x)));
    } catch (e) {
      flash(`Không gửi được bình luận: ${(e as Error).message}`);
    }
  };
  const deleteIssueComment = async (issueId: number, commentId: number) => {
    if (!canEdit()) return;
    try {
      const res = await issueComments.remove(base, commentId);
      setCommentsMap((m) => ({ ...m, [issueId]: (m[issueId] ?? []).filter((x) => x.id !== commentId) }));
      setIssues((list) => list.map((x) => (x.id === issueId ? { ...x, commentCount: res.commentCount } : x)));
    } catch (e) {
      flash(`Không xóa được bình luận: ${(e as Error).message}`);
    }
  };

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

  const deleteError = async (id: number) => {
    if (!canEdit()) return;
    try {
      await deleteErrorApi(base, id);
      setErrors((l) => l.filter((x) => x.id !== id));
      flash("Đã xóa lỗi", true);
    } catch (e) { flash(`Không xóa được lỗi: ${(e as Error).message}`); }
  };

  const openErrors = errors.filter((e) => e.status === "open").length;
  const myCount = myIssues.filter((i) => i.status !== "done").length;
  const visibleIssues = useMemo(
    () => (myOnly ? issues.filter((i) => hasAssignee(i.assignee, cfg.userName)) : issues),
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
  const deleteIssue = async (id: number): Promise<boolean> => {
    const cur = issues.find((x) => x.id === id);
    const res = await call<{ ok: true; id: number }>(`/api/issues/${id}`, "DELETE");
    if (!res) return false;
    setIssues((l) => l.filter((x) => x.id !== id));
    setChecklists((c) => {
      if (!(id in c)) return c;
      const next = { ...c };
      delete next[id];
      return next;
    });
    setSelIssue((s) => (s === id ? null : s));
    if (active) void trashApi.list(base, active).then(setTrash).catch(() => {});
    flash(cur ? `Đã chuyển việc ${cur.key} vào thùng rác (giữ 7 ngày)` : "Đã chuyển việc vào thùng rác", true);
    return true;
  };
  const createProject = async (p: NewProject) => {
    const pr = await call<Project>("/api/projects", "POST", p);
    if (!pr) return false;
    setProjects((l) => upsert(l, pr));
    setActive(pr.key);
    setCollapsed((c) => ({ ...c, [pr.key]: false }));
    setView("board");
    setSelIssue(null);
    setNewProject(false);
    setNewProjectParent(null);
    flash(pr.parentId ? `Đã tạo dự án con ${pr.key}` : `Đã tạo dự án ${pr.key}`, true);
    return true;
  };
  const createDoc = async (title: string, body: string, parentId: number | null = null) => {
    const d = active ? await call<Doc>(`/api/projects/${active}/docs`, "POST", { title, body, parentId }) : null;
    if (d) setDocs((l) => upsert(l, d));
    return d;
  };
  const patchDoc = async (id: number, p: DocPatch): Promise<DocPatchResult> => {
    if (!canEdit()) return { ok: false };
    try {
      const d = await api<Doc>(base, `/api/docs/${id}`, { method: "PATCH", body: p });
      setDocs((l) => upsert(l, d));
      return { ok: true };
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.raw?.conflict && e.raw?.current) {
        return { ok: false, conflict: e.raw.current as Doc };
      }
      flash(`Không lưu được: ${(e as Error).message}`);
      return { ok: false };
    }
  };
  const deleteDoc = async (id: number) => {
    if (await call(`/api/docs/${id}`, "DELETE")) {
      setDocs((l) => {
        const drop = new Set<number>([id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const d of l) if (d.parentId != null && drop.has(d.parentId) && !drop.has(d.id)) { drop.add(d.id); grew = true; }
        }
        return l.filter((x) => !drop.has(x.id));
      });
      if (active) void trashApi.list(base, active).then(setTrash).catch(() => {});
      flash("Đã chuyển tài liệu vào thùng rác (giữ 7 ngày)", true);
    }
  };
  const deleteFile = async (id: number) => { if (await call(`/api/files/${id}`, "DELETE")) setFiles((l) => l.filter((x) => x.id !== id)); };
  const changeFileFolder = async (id: number, folder: string) => {
    if (!canEdit()) return;
    try {
      const updated = await updateFileFolder(base, id, folder);
      setFiles((l) => l.map((x) => (x.id === updated.id ? updated : x)));
      flash(folder ? `Đã chuyển vào thư mục "${folder}"` : "Đã bỏ phân loại thư mục", true);
    } catch (e) { flash(`Không đổi được thư mục: ${(e as Error).message}`); }
  };
  const addLink = async (body: NewLink) => {
    const it = await call<ProjectLink>(`/api/projects/${active}/links`, "POST", body);
    if (it) setLinks((l) => sortLinks(upsert(l, it, true)));
    return !!it;
  };
  const patchLink = async (id: number, p: LinkPatch) => {
    const it = await call<ProjectLink>(`/api/links/${id}`, "PATCH", p);
    if (it) setLinks((l) => sortLinks(upsert(l, it)));
    return !!it;
  };
  const deleteLink = async (id: number) => { if (await call(`/api/links/${id}`, "DELETE")) setLinks((l) => l.filter((x) => x.id !== id)); };
  const restoreTrash = async (id: number) => {
    if (!canEdit()) return;
    try {
      const res = await trashApi.restore(base, id);
      setTrash((l) => l.filter((x) => x.id !== id));
      if (res.kind === "issue" && res.issue) {
        setIssues((l) => upsert(l, res.issue!));
        flash(`Đã khôi phục việc ${res.issue.key}`, true);
      } else if (res.kind === "doc" && res.doc) {
        setDocs((l) => upsert(l, res.doc!));
        flash(`Đã khôi phục tài liệu "${res.doc.title}"`, true);
      }
    } catch (e) { flash(`Không khôi phục được: ${(e as Error).message}`); }
  };
  const removeTrash = async (id: number) => {
    if (!canEdit()) return;
    try {
      await trashApi.remove(base, id);
      setTrash((l) => l.filter((x) => x.id !== id));
      flash("Đã xóa hẳn khỏi thùng rác", true);
    } catch (e) { flash(`Không xóa được: ${(e as Error).message}`); }
  };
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
  const sendMessage = async (body: string, replyToId: number | null, attachments: ChatAttachment[] = []) => {
    const m = active ? await call<ChatMessage>(`/api/projects/${active}/messages`, "POST", { body, replyToId, attachments }) : null;
    if (m) setMessages((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]));
    return !!m;
  };
  const deleteMessage = async (id: number) => {
    if (await call(`/api/messages/${id}`, "DELETE")) {
      setMessages((l) => l.filter((x) => x.id !== id).map((x) => (x.replyToId === id ? { ...x, replyToId: null, reply: null } : x)));
    }
  };
  const editMessage = async (id: number, body: string): Promise<boolean> => {
    if (!canEdit()) return false;
    try {
      const updated = await editChatMessage(base, id, body);
      setMessages((l) => l.map((x) => (x.id === id ? (updated as ChatMessage) : x)));
      setConvMessages((l) => l.map((x) => (x.id === id ? (updated as ConversationMessage) : x)));
      return true;
    } catch (e) {
      flash(`Không sửa được tin: ${(e as Error).message}`);
      return false;
    }
  };
  const pinMessage = async (id: number, pinned: boolean) => {
    if (!canEdit()) return;
    try {
      const updated = await pinChatMessage(base, id, pinned);
      setMessages((l) => l.map((x) => (x.id === id ? (updated as ChatMessage) : x)));
      setConvMessages((l) => l.map((x) => (x.id === id ? (updated as ConversationMessage) : x)));
      flash(pinned ? "Đã ghim tin nhắn" : "Đã bỏ ghim tin nhắn", true);
    } catch (e) {
      flash(`Không ghim được tin: ${(e as Error).message}`);
    }
  };
  const patchProjectMembers = async (projectKey: string, add: string[], remove: string[]): Promise<boolean> => {
    if (!canEdit()) return false;
    try {
      const updated = await api<Project>(base, `/api/projects/${encodeURIComponent(projectKey)}/members`, {
        method: "PATCH",
        body: { add, remove },
      });
      const stillIn = isSuperAdmin || (
        updated.members.length === 0
          ? isAdmin
          : updated.members.some((n) => n.trim().toLowerCase() === meName.trim().toLowerCase())
      );
      if (stillIn) {
        setProjects((l) => upsert(l, updated));
      } else {
        setProjects((l) => {
          const rest = l.filter((x) => x.id !== updated.id);
          if (active === updated.key) setActive(rest[0]?.key ?? null);
          return rest;
        });
      }
      if (add.length) void loadMembers();
      flash(
        add.length
          ? `Đã thêm ${add.join(", ")} vào dự án ${projectKey}`
          : `Đã gỡ ${remove.join(", ")} khỏi dự án ${projectKey}`,
        true,
      );
      return true;
    } catch (e) {
      flash((e as Error).message);
      return false;
    }
  };

  const addMember = async (name: string): Promise<string | null> => {
    if (!canEdit()) return "Đang mất kết nối trạm chủ";
    try {
      const member = await api<Member>(base, "/api/members", { method: "POST", body: { name } });
      setMembers((list) => {
        const next = list.some((m) => m.name === member.name)
          ? list.map((m) => (m.name === member.name ? member : m))
          : [...list, member];
        return next.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      });
      if (project && project.members?.length) {
        try {
          const updated = await api<Project>(base, `/api/projects/${encodeURIComponent(project.key)}/members`, {
            method: "PATCH",
            body: { add: [member.name] },
          });
          setProjects((l) => upsert(l, updated));
        } catch { /* giữ nguyên nếu dự án vừa đổi */ }
      }
      flash(`Đã thêm thành viên ${member.name}`, true);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };
  const removeMember = async (name: string): Promise<string | null> => {
    if (!canEdit()) return "Đang mất kết nối trạm chủ";
    try {
      await api(base, `/api/members/${encodeURIComponent(name)}`, { method: "DELETE" });
      setMembers((list) => list.filter((m) => m.name !== name));
      void loadConversations();
      flash(`Đã xóa thành viên ${name} khỏi nhóm`, true);
      return null;
    } catch (e) {
      const msg = (e as Error).message;
      flash(msg);
      return msg;
    }
  };
  const confirmDeleteProject = async () => {
    if (!delProject || delBusy) return;
    if (delConfirmKey.trim().toUpperCase() !== delProject.key) return;
    setDelBusy(true);
    try {
      await api(base, `/api/projects/${encodeURIComponent(delProject.key)}`, { method: "DELETE" });
      const goneId = delProject.id;
      const goneKey = delProject.key;
      const goneName = delProject.name;
      setProjects((l) => {
        const dropIds = new Set<number>([goneId]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const p of l) {
            if (p.parentId != null && dropIds.has(p.parentId) && !dropIds.has(p.id)) {
              dropIds.add(p.id);
              grew = true;
            }
          }
        }
        const dropKeys = new Set(l.filter((p) => dropIds.has(p.id)).map((p) => p.key));
        const next = l.filter((p) => !dropIds.has(p.id));
        setActive((cur) => (cur && dropKeys.has(cur) ? (next[0]?.key ?? null) : cur));
        return next;
      });
      setDelProject(null);
      setDelConfirmKey("");
      flash(`Đã xóa dự án ${goneName} (${goneKey})`, true);
    } catch (e) {
      flash(`Không xóa được dự án: ${(e as Error).message}`);
    } finally {
      setDelBusy(false);
    }
  };
  const createConversation = async (input: NewConversation): Promise<string | null> => {
    if (!canEdit()) return "Đang mất kết nối trạm chủ";
    try {
      const conv = await api<ConversationInfo>(base, "/api/conversations", { method: "POST", body: input });
      setConversations((list) => {
        const prev = list.find((c) => c.id === conv.id);
        const merged: Conversation = { ...conv, lastReadId: prev?.lastReadId ?? 0, unread: prev?.unread ?? 0 };
        const next = sortConversations(prev ? list.map((c) => (c.id === merged.id ? merged : c)) : [merged, ...list]);
        conversationsRef.current = next;
        return next;
      });
      setChatOpen(true);
      setActiveConvId(conv.id);
      setView("chat");
      setNewConvMode(null);
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };
  const startDirect = async (person: string) => {
    if (!members.some((m) => m.name === person)) {
      const addErr = await addMember(person);
      if (addErr) { flash(addErr); return; }
    }
    const err = await createConversation({ kind: "direct", members: [person] });
    if (err) flash(err);
  };
  const patchConversation = async (id: number, patch: ConversationPatch): Promise<string | null> => {
    if (!canEdit()) return "Đang mất kết nối trạm chủ";
    try {
      const res = await api<ConversationInfo | { ok: true; removed: true }>(base, `/api/conversations/${id}`, { method: "PATCH", body: patch });
      const leftSelf = !!patch.removeMembers?.includes(cfg.userName) || ("removed" in res && res.removed);
      if (leftSelf) {
        setConversations((list) => list.filter((c) => c.id !== id));
        if (activeConvIdRef.current === id) { setActiveConvId(null); setConvMessages([]); }
        flash("Đã rời nhóm", true);
      } else if ("id" in res) {
        setConversations((list) => {
          const prev = list.find((c) => c.id === res.id);
          const merged: Conversation = { ...res, lastReadId: prev?.lastReadId ?? 0, unread: prev?.unread ?? 0 };
          return sortConversations(prev ? list.map((c) => (c.id === merged.id ? merged : c)) : [merged, ...list]);
        });
      }
      return null;
    } catch (e) {
      return (e as Error).message;
    }
  };
  const loadOlderConvMessages = async () => {
    if (activeConvId == null || !convMessages.length) return;
    const cid = activeConvId;
    try {
      const older = await api<ConversationMessage[]>(base, `/api/conversations/${cid}/messages?before=${convMessages[0].id}&limit=${CHAT_PAGE}`);
      if (activeConvIdRef.current !== cid) return;
      setConvMessages((l) => [...older.filter((o) => !l.some((x) => x.id === o.id)), ...l]);
      setConvMore(older.length === CHAT_PAGE);
    } catch (e) { flash(`Không tải được tin cũ: ${(e as Error).message}`); }
  };
  const sendConvMessage = async (body: string, replyToId: number | null, attachments: ChatAttachment[] = []) => {
    if (activeConvId == null) return false;
    const cid = activeConvId;
    const m = await call<ConversationMessage>(`/api/conversations/${cid}/messages`, "POST", { body, replyToId, attachments });
    if (m) {
      if (activeConvIdRef.current === cid) setConvMessages((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]));
      setConversations((list) => sortConversations(list.map((c) => (
        c.id === cid && m.id > (c.lastMessage?.id ?? 0)
          ? { ...c, lastMessage: { id: m.id, sender: m.sender, body: chatSnippet(m.body, m.attachments), createdAt: m.createdAt }, lastReadId: Math.max(c.lastReadId, m.id), unread: 0 }
          : c
      ))));
    }
    return !!m;
  };
  const handleChatRef = (action: ChatRefAction) => {
    if (action.kind === "url") { open(action.url); return; }
    if (action.kind === "issue") { setMyOnly(false); setView("board"); setSelIssue(action.id); return; }
    if (action.kind === "meeting") { setFocusMeeting(action.id); setView("meetings"); return; }
    if (action.kind === "doc") { setFocusDoc(action.id); setView("docs"); return; }
    if (action.kind === "error") { setFocusError(action.id); setView("errors"); return; }
    if (action.kind === "whiteboard") { setView("whiteboard"); return; }
    if (action.kind === "file") { setView("files"); return; }
    if (action.kind === "tab") {
      if (action.tab === "code") setFocusCode(null);
      setView(action.tab);
    }
  };
  const deleteConvMessage = async (id: number) => {
    if (await call(`/api/messages/${id}`, "DELETE")) {
      setConvMessages((l) => l.filter((x) => x.id !== id).map((x) => (x.replyToId === id ? { ...x, replyToId: null, reply: null } : x)));
      void loadConversations();
    }
  };
  const open = (target: string) => openExternal(target).catch((e) => flash(String(e)));

  const openNotification = useCallback((n: AppNotification) => {
    if (!n.read) {
      setNotifications((list) => list.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
      setUnreadNotifs((c) => Math.max(0, c - 1));
    }
    readNotifications(base, [n.id]).then((r) => setUnreadNotifs(r.unread)).catch(() => {});

    const l = n.link;
    if (!l) return;
    if (l.view === "chat") {
      if (l.conversationId != null) {
        if (!conversationsRef.current.some((c) => c.id === l.conversationId)) void loadConversations();
        setChatOpen(true);
        setActiveConvId(l.conversationId);
        setView("chat");
      } else if (l.projectKey) {
        setActive(l.projectKey);
        setCollapsed((c) => ({ ...c, [l.projectKey!]: false }));
        setChatOpen(true);
        setActiveConvId(null);
        setView("chat");
      }
      return;
    }
    if (l.projectKey) {
      setActive(l.projectKey);
      setCollapsed((c) => ({ ...c, [l.projectKey!]: false }));
    }
    if (l.view === "issue") {
      setMyOnly(false);
      setView("board");
      if (l.issueId != null) setSelIssue(l.issueId);
    } else if (l.view === "meetings") {
      if (l.meetingId != null) setFocusMeeting(l.meetingId);
      setView("meetings");
    } else if (l.view === "errors") {
      if (l.errorId != null) setFocusError(l.errorId);
      setView("errors");
    }
  }, [base, loadConversations]);

  const readAllNotifications = useCallback(() => {
    setNotifications((list) => list.map((x) => (x.read ? x : { ...x, read: true })));
    setUnreadNotifs(0);
    readNotifications(base).then((r) => setUnreadNotifs(r.unread)).catch(() => {});
  }, [base]);

  const teamNames = useMemo(() => {
    const map = new Map<string, string>();
    const add = (n: string) => {
      const clean = n.trim();
      if (clean && !map.has(clean.toLowerCase())) map.set(clean.toLowerCase(), clean);
    };
    if (project?.members?.length) {
      for (const n of project.members) add(n);
    } else {
      if (meName) add(meName);
      for (const m of members) if (m.name) add(m.name);
    }
    for (const i of issues) for (const n of parseAssignees(i.assignee)) add(n);
    return Array.from(map.values()).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }, [project?.members, members, meName, issues]);

  const detailOf = (id: number | null) => {
    const it = issues.find((i) => i.id === id);
    return it ? <IssueDetail issue={it} items={checklists[it.id]} comments={commentsMap[it.id]} base={base} repoRev={repoRev.seq} members={teamNames}
      me={meName} isHost={isAdmin} canEdit={can("issue.edit")} canDelete={can("issue.delete")}
      onClose={() => setSelIssue(null)} onPatch={(p) => patchIssue(it.id, p)}
      onAdd={(t) => addCheck(it.id, t)} onToggle={toggleCheck} onRename={renameCheck} onRemove={removeCheck}
      onAddComment={(c) => addIssueComment(it.id, c)}
      onDeleteComment={(cid) => deleteIssueComment(it.id, cid)}
      onOpenLink={open} onFlash={flash}
      onOpenCode={(repoId, commitSha, ref) => {
        setFocusCode((f) => ({ repoId, commitSha, ref, seq: (f?.seq ?? 0) + 1 }));
        setView("code");
      }} /> : null;
  };
  const viewSwitch = (
    <div className="seg board-seg" role="tablist" aria-label="Chế độ xem dự án">
      <button
        type="button"
        role="tab"
        aria-selected={view === "board" && boardLayout === "board"}
        className={`click ${view === "board" && boardLayout === "board" ? "on" : ""}`}
        onClick={() => { setView("board"); setBoardLayout("board"); }}
      >
        <IconBoard size={14} />Board
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "board" && boardLayout === "list"}
        className={`click ${view === "board" && boardLayout === "list" ? "on" : ""}`}
        onClick={() => { setView("board"); setBoardLayout("list"); }}
      >
        <IconList size={14} />Danh sách
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === "timeline"}
        className={`click ${view === "timeline" ? "on" : ""}`}
        onClick={() => setView("timeline")}
      >
        <IconTimeline size={14} />Timeline
      </button>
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

  const titleTab = view === "today"
    ? `Việc hôm nay · ${cfg.userName}`
    : view === "my"
      ? `Việc của tôi · ${cfg.userName}`
      : view === "chat" && activeConv
        ? `Chat · ${convTitle(activeConv, cfg.userName)}`
        : project
          ? `${parentProject ? `${parentProject.name.split(" –")[0]} / ` : ""}${project.name.split(" –")[0]} · ${VIEW_LABEL[view]}`
          : undefined;

  const todayBadge = useMemo(() => {
    if (dailyDate === todayYmd) return { done: dailyItems.filter((i) => i.done).length, total: dailyItems.length };
    const found = dailyDates.find((d) => d.date === todayYmd);
    return found ? { done: found.done, total: found.total } : { done: 0, total: 0 };
  }, [dailyDate, todayYmd, dailyItems, dailyDates]);

  const myAssignedIssues = useMemo(
    () => issues.filter((i) => hasAssignee(i.assignee, meName)),
    [issues, meName],
  );

  const addDailyTask = async (title: string, note: string, done: boolean, issueId?: number | null) => {
    if (!canEdit()) return;
    try {
      const created = await daily.create(base, { taskDate: dailyDate, title, note, done, issueId: issueId ?? null });
      setDailyItems((l) => upsert(l, created).sort((a, b) => a.position - b.position || a.id - b.id));
      void loadDaily(dailyDate);
    } catch (e) { flash((e as Error).message); }
  };

  const patchDailyTask = async (id: number, patch: DailyTaskPatch) => {
    if (!canEdit()) return;
    try {
      const updated = await daily.patch(base, id, patch);
      setDailyItems((l) => upsert(l, updated).sort((a, b) => a.position - b.position || a.id - b.id));
      void loadDaily(dailyDate);
    } catch (e) { flash((e as Error).message); }
  };

  const deleteDailyTask = async (id: number) => {
    if (!canEdit()) return;
    try {
      await daily.remove(base, id);
      setDailyItems((l) => l.filter((x) => x.id !== id));
      void loadDaily(dailyDate);
    } catch (e) { flash((e as Error).message); }
  };

  const carryOverDaily = async (fromDate: string) => {
    if (!canEdit()) return;
    try {
      const { added } = await daily.carryOver(base, fromDate, todayYmd);
      await loadDaily(todayYmd);
      flash(added.length ? `Đã chuyển ${added.length} việc chưa xong sang hôm nay` : "Các việc đó đã có trong danh sách hôm nay", true);
    } catch (e) { flash((e as Error).message); }
  };

  const updateAvailable = Boolean(
    remoteUpdate && myVersion && (myVersion === "dev" ? cfg.role === "member" : isNewerVersion(remoteUpdate.version, myVersion)),
  );
  const showUpdateBanner = Boolean(remoteUpdate && updateAvailable && updateDismissedVer !== remoteUpdate.version);

  const myUpdatePkg = useMemo(() => pickUpdatePackage(remoteUpdate, myPlatform), [remoteUpdate, myPlatform]);
  const triggerRemoteUpdate = async () => {
    if (!remoteUpdate || updatingApp) return;
    setUpdatingApp(true);
    setUpdProgress(null);
    // Màn hình tiến trình (xem dưới) hiện tới khi app tự đóng để cài; cài xong bộ cài tự mở lại bản mới.
    const off = await onUpdateProgress(setUpdProgress);
    try {
      await installRemoteUpdate(base, remoteUpdate, myPlatform);
      if (!inTauri) {
        flash(`Đã tải bộ cài ${myUpdatePkg?.fileName ?? remoteUpdate.fileName}`, true);
        setUpdatingApp(false);
      }
    } catch (e) {
      off();
      setUpdProgress(null);
      flash(`Cập nhật thất bại: ${(e as Error).message}`);
      setUpdatingApp(false);
    }
  };
  const updTotal = myUpdatePkg?.size ?? 0;
  const updPct = updProgress?.phase === "install" ? 100
    : updProgress && updTotal ? Math.min(99, Math.round((updProgress.loaded / updTotal) * 100)) : 0;
  const mb = (n: number) => (n / 1048576).toFixed(1);

  return (
    <div className="frame">
      <TitleBar
        tab={titleTab}
        icon={titleTab ? VIEW_ICON[view] : undefined}
        right={
          <div className="title-tools">
            <NotificationBell
              items={notifications}
              unread={unreadNotifs}
              ringSeq={ringSeq}
              muted={notifyMuted}
              onToggleMuted={toggleNotifyMuted}
              onSelect={openNotification}
              onReadAll={readAllNotifications}
              onOpen={() => { if (link === "online") void loadNotifications(); }}
            />
            <button
              type="button"
              className={`set-btn top ${settingsOpen ? "on" : ""} ${accAttention !== "ok" ? `att-${accAttention}` : ""}`}
              aria-label={
                accAttention === "error" ? "Cài đặt – có tài khoản cần đăng nhập lại"
                : accAttention === "warn" ? "Cài đặt – có tài khoản cần chú ý"
                : "Cài đặt"
              }
              aria-expanded={settingsOpen}
              aria-haspopup="dialog"
              title={
                accAttention === "error" ? "Cài đặt – có tài khoản cần đăng nhập lại"
                : accAttention === "warn" ? "Cài đặt – có tài khoản cần chú ý"
                : "Cài đặt"
              }
              onClick={() => {
                if (settingsOpen) { setSettingsOpen(false); return; }
                setSettingsTab(accAttention !== "ok" ? "accounts" : "general");
                setSettingsOpen(true);
              }}
            >
              <IconSettings size={16} />
              {accAttention !== "ok" && (
                <span className={`set-att ${accAttention}`} aria-hidden="true" />
              )}
            </button>
          </div>
        }
      />
      {alert && <div className="alert">{alert}</div>}
      {!alert && versionGap && (
        <div className="alert warn upd-row">
          <span>
            Máy chủ đã cập nhật lên <b>v{versionGap.host}</b> (máy này đang dùng v{versionGap.mine}).
            {!myUpdatePkg && " Tải bản mới từ Google Drive APP ADMIN hoặc nhờ quản trị nạp bộ cài lên server."}
          </span>
          {remoteUpdate && myUpdatePkg && (remoteUpdate.version === versionGap.host || isNewerVersion(remoteUpdate.version, versionGap.mine)) && (
            <button type="button" className="btnp upd-btn" disabled={updatingApp} onClick={() => void triggerRemoteUpdate()}>
              {updatingApp ? "Đang tải & cài đặt…" : `Cập nhật ngay lên v${remoteUpdate.version}`}
            </button>
          )}
        </div>
      )}
      {!alert && !versionGap && showUpdateBanner && remoteUpdate && (
        <div className="upd-bar" role="status">
          <span className="upd-badge">Cập nhật mới</span>
          <span className="upd-text ell">
            <b>v{remoteUpdate.version}</b>
            {remoteUpdate.notes ? ` — ${remoteUpdate.notes}` : " đã sẵn sàng."}
          </span>
          <div className="grow" />
          {myUpdatePkg ? (
            <button type="button" className="btnp upd-btn" disabled={updatingApp} onClick={() => void triggerRemoteUpdate()}>
              {updatingApp ? "Đang tải & cài đặt…" : "Cập nhật ngay"}
            </button>
          ) : (
            <span className="muted sm">Tải bản mới ở Drive APP ADMIN</span>
          )}
          {!updatingApp && (
            <button type="button" className="btn2 upd-btn" onClick={() => setUpdateDismissedVer(remoteUpdate.version)}>
              Để sau
            </button>
          )}
        </div>
      )}
      <div className="body">
        {rootProjects.length > 0 && (
          // Cột dự án: bấm một lần là đổi dự án, số là thông báo chưa đọc của dự án đó (gồm dự án con). Style tạm inline, agy chuyển vào styles.css.
          <nav className="proj-rail" aria-label="Dự án"
            style={{ width: 56, flex: "none", display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "12px 0", overflowY: "auto", background: "var(--side)", borderRight: "1px solid var(--split)" }}>
            {rootProjects.map((p) => {
              const keys = new Set([p.key, ...projects.filter((x) => x.parentId === p.id).map((x) => x.key)]);
              const unread = notifications.reduce((n, x) => n + (!x.read && x.link.projectKey && keys.has(x.link.projectKey) ? Math.max(1, x.count) : 0), 0);
              const on = p.id === activeRoot?.id;
              return (
                <button key={p.id} type="button" className="proj-tile" title={`${p.name} (${p.key})`} aria-label={p.name} aria-current={on || undefined}
                  onClick={() => {
                    setActiveConvId(null);
                    if (on) return;
                    setActive(p.key); setCollapsed((c) => ({ ...c, [p.key]: false })); setView("board"); setSelIssue(null);
                  }}
                  style={{ position: "relative", width: 40, height: 40, flex: "none", borderRadius: 10, cursor: "pointer", font: "inherit", fontSize: 11.5, fontWeight: 700, letterSpacing: 0.3,
                    color: on ? "#ffffff" : "var(--muted)", background: on ? "var(--acc-soft)" : "rgba(255, 255, 255, 0.04)", border: `1px solid ${on ? "var(--acc)" : "var(--line)"}` }}>
                  {p.key.slice(0, 3)}
                  {unread > 0 && (
                    <span style={{ position: "absolute", top: -5, right: -6, minWidth: 18, height: 18, padding: "0 5px", borderRadius: 9, background: "var(--acc)", color: "#ffffff", fontSize: 10.5, lineHeight: "18px" }}>
                      {unread > 99 ? "99+" : unread}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        )}
        <aside className="side">
          <button className="searchbtn" onClick={() => setSearchOpen(true)}>
            <IconSearch size={14} />
            <span className="ell grow">Tìm nhanh…</span>
            <span className="kbd">Ctrl K</span>
          </button>
          <div className={`it click ${view === "today" ? "on" : ""}`}
            onClick={() => { setMyOnly(false); setActiveConvId(null); setView("today"); setSelIssue(null); }}>
            <IconCheck size={15} />
            <span>Việc hôm nay</span>
            <span className="r num">{todayBadge.total > 0 ? `${todayBadge.done}/${todayBadge.total}` : "0"}</span>
          </div>
          <div className={`it click ${view === "my" ? "on" : ""}`}
            onClick={() => { setMyOnly(false); setActiveConvId(null); setView("my"); setSelIssue(null); void loadMyIssues(); }}>
            <IconUserCheck size={15} />
            <span>Việc của tôi</span>
            <span className="r num">{myCount}</span>
          </div>
          <div className="sec row">DỰ ÁN<div className="grow" />
            <button className="addp" disabled={!can("project.manage")} onClick={() => canEdit() && openNewProject(null)} aria-label="Thêm dự án" title={can("project.manage") ? "Thêm dự án" : "Chưa có quyền tạo dự án"}>
              <IconPlus size={14} />
            </button>
          </div>
          <div className="side-scroll">
            {(() => {
              const selectProject = (p: Project) => {
                if (p.key === active) {
                  setCollapsed((c) => ({ ...c, [p.key]: !c[p.key] }));
                } else {
                  setActive(p.key);
                  setCollapsed((c) => ({ ...c, [p.key]: false }));
                  setView("board");
                  setSelIssue(null);
                }
              };
              const renderViews = (p: Project, isSub: boolean) => (
                <>
                  {VIEWS.map((v) => {
                    const subCls = isSub ? "it sub sub-in click" : "it sub click";
                    if (v === "chat") {
                      return (
                        <div key={v} className={`${subCls} ${view === "chat" && activeConvId === null ? "on" : ""}`}
                          onClick={() => { setView("chat"); setActiveConvId(null); }}>
                          {VIEW_ICON[v]}
                          <span className="ell">Chat nhóm {p.key}</span>
                          {chatUnread > 0 && <span className="r unread" title="Tin chưa đọc">{chatUnread}</span>}
                        </div>
                      );
                    }
                    return (
                      <div key={v} className={`${subCls} ${view === v ? "on" : ""}`} onClick={() => { if (v === "code") setFocusCode(null); if (v === "board") setMyOnly(false); setActiveConvId(null); setView(v); }}>
                        {VIEW_ICON[v]}
                        <span>{VIEW_LABEL[v]}</span>
                        {v === "errors" && openErrors > 0 && <span className="r badge">{openErrors}</span>}
                        {v === "code" && repos.length > 0 && <span className="r">{repos.length}</span>}
                        {v === "docs" && docs.length > 0 && <span className="r">{docs.length}</span>}
                        {v === "whiteboard" && boards.length > 0 && <span className="r">{boards.length}</span>}
                        {v === "report" && mails.length > 0 && <span className="r">{mails.length}</span>}
                        {v === "files" && files.length > 0 && <span className="r">{files.length}</span>}
                        {v === "links" && links.length > 0 && <span className="r">{links.length}</span>}
                        {v === "meetings" && (() => { const n = meetings.filter((m) => new Date(m.startsAt).getTime() + m.minutes * 60_000 > Date.now()).length; return n > 0 && <span className="r">{n}</span>; })()}
                        {v === "members" && <span className="r">{p.members.length}</span>}
                      </div>
                    );
                  })}
                </>
              );

              return rootProjects.filter((p) => p.id === activeRoot?.id).map((p) => {
                const isAct = p.key === active;
                const openMenu = isAct && !collapsed[p.key];
                const subs = projects.filter((x) => x.parentId === p.id);
                return (
                  <div key={p.id}>
                    <div className={`it proj click ${isAct ? "act" : ""}`} onClick={() => selectProject(p)}>
                      <span className={`chev ${openMenu ? "open" : ""}`}><IconChevron size={13} /></span>
                      <span className="ell grow" title={`${p.name} (${p.key})`}>{p.name}</span>
                      <button
                        type="button"
                        className="xbtn proj-add"
                        aria-label={`Thêm dự án con cho ${p.key}`}
                        disabled={!can("project.manage")}
                        title="Thêm dự án con"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (canEdit()) openNewProject(p.id);
                        }}
                      >
                        <IconPlus size={12} />
                      </button>
                      {can("project.delete") && (
                        <button
                          type="button"
                          className="xbtn proj-del"
                          aria-label={`Xóa dự án ${p.key}`}
                          title={`Xóa dự án ${p.key}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!canEdit()) return;
                            setDelProject(p);
                            setDelConfirmKey("");
                          }}
                        >
                          <IconTrash size={12} />
                        </button>
                      )}
                    </div>
                    {subs.length > 0 && (
                      <div className="subproj-tree">
                        {subs.map((sp) => {
                          const spAct = sp.key === active;
                          const spOpen = spAct && !collapsed[sp.key];
                          return (
                            <div key={sp.id}>
                              <div className={`it proj subproj click ${spAct ? "act" : ""}`} onClick={() => selectProject(sp)}>
                                <span className={`chev ${spOpen ? "open" : ""}`}><IconChevron size={12} /></span>
                                <span className="ell grow" title={`${sp.name} (${sp.key})`}>{sp.name}</span>
                                {can("project.delete") && (
                                  <button
                                    type="button"
                                    className="xbtn proj-del"
                                    aria-label={`Xóa dự án con ${sp.key}`}
                                    title={`Xóa dự án con ${sp.key}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!canEdit()) return;
                                      setDelProject(sp);
                                      setDelConfirmKey("");
                                    }}
                                  >
                                    <IconTrash size={12} />
                                  </button>
                                )}
                              </div>
                              {spOpen && renderViews(sp, true)}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {openMenu && renderViews(p, false)}
                  </div>
                );
              });
            })()}

            <div className="side-chat-sec">
              <div className="sec row" style={{ paddingLeft: 2, paddingRight: 0 }}>
                <button type="button" className="side-chat-toggle row grow" onClick={() => setChatOpen((o) => !o)}>
                  <span className={`chev ${chatOpen ? "open" : ""}`}><IconChevron size={11} /></span>
                  <span>TRÒ CHUYỆN</span>
                  {!chatOpen && totalChatUnread - chatUnread > 0 && (
                    <span className="r unread" style={{ marginLeft: "auto" }}>{totalChatUnread - chatUnread}</span>
                  )}
                </button>
                <button
                  type="button"
                  className="addp"
                  title="Cuộc trò chuyện mới"
                  aria-label="Cuộc trò chuyện mới"
                  onClick={() => canEdit() && setNewConvMode("direct")}
                >
                  <IconPlus size={13} />
                </button>
              </div>
              {chatOpen && (
                <div className="side-chat-list">
                  {groupConvs.length > 0 && (
                    <>
                      <div className="chat-subsec">NHÓM RIÊNG</div>
                      {groupConvs.map((c) => (
                        <div key={c.id} className={`it sub2 click ${view === "chat" && activeConvId === c.id ? "on" : ""}`}
                          onClick={() => { setView("chat"); setActiveConvId(c.id); }}>
                          <IconUsers size={13} />
                          <span className="ell">{c.name}</span>
                          {c.unread > 0 && <span className="r unread" title="Tin chưa đọc">{c.unread}</span>}
                        </div>
                      ))}
                    </>
                  )}
                  {directConvs.length > 0 && (
                    <>
                      <div className="chat-subsec">CÁ NHÂN</div>
                      {directConvs.map((c) => {
                        const other = otherMember(c, meName);
                        const isOn = onlineUsers.has(other);
                        return (
                          <div key={c.id} className={`it sub2 click ${view === "chat" && activeConvId === c.id ? "on" : ""}`}
                            onClick={() => { setView("chat"); setActiveConvId(c.id); }}>
                            <span className="chat-avwrap">
                              <span className="av xs" style={avatarStyle(other)}>{initials(other)}</span>
                              <i className={`chat-presence ${isOn ? "on" : ""}`} />
                            </span>
                            <span className="ell">{other}</span>
                            {c.unread > 0 && <span className="r unread" title="Tin chưa đọc">{c.unread}</span>}
                          </div>
                        );
                      })}
                    </>
                  )}
                  <button className="chat-newbtn" onClick={() => canEdit() && setNewConvMode("direct")}>
                    <IconPlus size={12} />Cuộc trò chuyện mới
                  </button>
                </div>
              )}
            </div>
          </div>
          <div className="me">
            <span className="av" style={avatarStyle(cfg.userName)}>{initials(cfg.userName)}</span>
            <div className="grow ell">{cfg.userName} <span className="lv">· {isSuperAdmin ? "Toàn quyền" : isLocalHost ? "Trạm chủ" : isAdmin ? "Quản trị" : "Thành viên"}</span></div>
            <button className="xbtn" title="Đăng xuất / Khóa PIN" aria-label="Đăng xuất" onClick={() => void onLogout()}>
              <IconLogOut size={14} />
            </button>
            <button className="link" onClick={onReset}>Đổi</button>
          </div>
        </aside>
        <main className={`main ${view === "whiteboard" || view === "report" ? "main-wb" : ""}`} key={`${active ?? ""}-${view}-${view === "chat" ? (activeConvId ?? "proj") : ""}`}>
          {view === "today" ? (
            <DailyTasksView
              owner={meName || cfg.userName}
              today={todayYmd}
              selectedDate={dailyDate}
              items={dailyItems}
              dates={dailyDates}
              loading={dailyLoading}
              myIssues={myIssues}
              onSelectDate={(d) => setDailyDate(d)}
              onAdd={addDailyTask}
              onPatch={patchDailyTask}
              onDelete={deleteDailyTask}
              onCarryOver={carryOverDaily}
            />
          ) : view === "my" ? (
            <MyTasksView
              me={meName || cfg.userName}
              items={myIssues}
              loading={myLoading}
              canEdit={can("issue.edit")}
              onOpenIssue={(projectKey, issueId) => {
                setActive(projectKey);
                setCollapsed((c) => ({ ...c, [projectKey]: false }));
                setMyOnly(false);
                setActiveConvId(null);
                setView("board");
                setSelIssue(issueId);
              }}
              onChangeStatus={(issueId, status) => {
                void patchIssue(issueId, { status }).then(() => loadMyIssues());
              }}
            />
          ) : view === "chat" && activeConv ? (
            <ConversationView
              conversation={activeConv}
              messages={convMessages}
              hasMore={convMore}
              me={cfg.userName}
              base={base}
              projectKey={project?.key}
              issues={issues}
              meetings={meetings}
              docs={docs}
              errors={errors}
              boards={boards}
              files={files}
              allMembers={members}
              onlineUsers={onlineUsers}
              onLoadMore={loadOlderConvMessages}
              onSend={sendConvMessage}
              onDelete={deleteConvMessage}
              onEdit={editMessage}
              onPin={pinMessage}
              onSearch={(opts) => queryConvMessages(base, activeConv.id, opts)}
              onPatch={(patch) => patchConversation(activeConv.id, patch)}
              onRefreshMembers={loadMembers}
              onRef={handleChatRef}
              onFlash={flash}
            />
          ) : project ? (
            view === "timeline" ? <TimelineView project={project} issues={visibleIssues} selected={selIssue} onSelect={setSelIssue}
                onCreate={() => { setView("board"); setAddSignal((n) => n + 1); }} detail={detailOf(selIssue)} viewSwitch={viewSwitch} filterChip={filterChip} />
            : view === "chat" ? <ChatView project={project} messages={messages} hasMore={chatMore} me={meName} isHost={isAdmin} base={base}
                issues={issues} meetings={meetings} docs={docs} errors={errors} boards={boards} files={files}
                allMembers={members} onlineUsers={onlineUsers}
                onLoadMore={loadOlderMessages} onSend={sendMessage} onDelete={deleteMessage}
                onEdit={editMessage}
                onPin={pinMessage}
                onSearch={(opts) => queryProjectMessages(base, project.key, opts)}
                onRef={handleChatRef}
                onAddMember={isAdmin ? addMember : undefined}
                onRemoveMember={isAdmin ? removeMember : undefined}
                onCreateGroup={() => canEdit() && setNewConvMode("group")}
                onStartDirect={startDirect}
                onFlash={flash} />
            : view === "code" ? <CodeView project={project} repos={repos} base={base} gitVersion={gitVersion}
                isHost={isLocalHost} lanIp={ip} tsIp={tsIp} issues={issues}
                canEditNow={link === "online" && !versionGap} repoRev={repoRev} focus={focusCode}
                onRepoCreated={(r) => setRepos((l) => upsert(l, r).sort((a, b) => a.name.localeCompare(b.name)))}
                onOpenIssue={(id) => { setMyOnly(false); setView("board"); setSelIssue(id); }}
                onOpenExternal={open} onFlash={flash} />
            : view === "docs" ? <DocsView project={project} docs={docs} me={meName} base={base} focusId={focusDoc}
                trashCount={trash.length} onOpenTrash={() => setTrashOpen(true)}
                onCreate={createDoc} onPatch={patchDoc} onDelete={deleteDoc}
                onRestored={(d) => setDocs((l) => upsert(l, d))} onLink={open} onFlash={flash} />
            : view === "whiteboard" ? (
              <Suspense fallback={<div className="empty">Đang tải bảng trắng…</div>}>
                <WhiteboardView
                  project={project}
                  boards={boards}
                  base={base}
                  me={cfg.userName}
                  link={link}
                  canEditNow={link === "online" && !versionGap}
                  onBoardsChange={setBoards}
                  onCreateIssue={createIssueFromBoard}
                  onFlash={flash}
                />
              </Suspense>
            )
            : view === "files" ? <FilesView project={project} files={files} base={base} user={cfg.userName} filesDir={filesDir} isHost={isLocalHost}
                canEdit={canEdit} onDelete={deleteFile} onChangeFolder={changeFileFolder} onFlash={flash}
                onOpenFolder={() => filesDir && open(files.length ? `${filesDir}${filesDir.includes("\\") ? "\\" : "/"}${project.key}` : filesDir)} />
            : view === "links" ? <LinksView project={project} links={links} focusId={focusLink}
                onAdd={addLink} onUpdate={patchLink} onDelete={deleteLink} onOpen={open} onFlash={flash} />
            : view === "meetings" ? <MeetingsView project={project} meetings={meetings} me={cfg.userName} focusId={focusMeeting}
                google={google} isHost={isAdmin} onCreate={createMeeting} onPatch={patchMeeting} onDelete={deleteMeeting}
                onCreateMeetRoom={createMeetRoom} onGoogleConfig={saveGoogleConfig} onGoogleConnect={connectGoogle} onGoogleDisconnect={disconnectGoogle} onOpen={open} />
            : view === "errors" ? <ErrorLogView project={project} errors={errors} issues={issues} activity={activity} members={teamNames} focusId={focusError} onCreate={createError} onPatch={patchError} onDelete={deleteError} />
            : view === "report" ? (
              <ReportView
                project={project}
                mails={mails}
                base={base}
                gmail={gmail}
                canEditNow={link === "online" && !versionGap}
                onGmailChange={setGmail}
                onMailsChange={setMails}
                onFlash={flash}
              />
            )
            : view === "activity" ? <ActivityView project={project} activity={activity} />
            : view === "members" ? (
              <ProjectMembersView
                project={project}
                allMembers={members}
                onlineUsers={onlineUsers}
                me={meName}
                isHost={isAdmin}
                onPatchMembers={(add, remove) => patchProjectMembers(project.key, add, remove)}
              />
            )
            : <Board project={project} parentProject={parentProject} onOpenParent={() => {
                if (!parentProject) return;
                setActive(parentProject.key);
                setCollapsed((c) => ({ ...c, [parentProject.key]: false }));
                setView("board");
                setSelIssue(null);
              }} issues={visibleIssues} members={teamNames} onMove={move} onCreate={create}
                onAssign={(id, assignee) => void patchIssue(id, { assignee })}
                onDelete={deleteIssue} onImport={() => canEdit() && setImportOpen(true)}
                trashCount={trash.length} onOpenTrash={() => setTrashOpen(true)}
                layout={boardLayout}
                selected={selIssue} onSelect={setSelIssue}
                detail={detailOf(selIssue)} viewSwitch={viewSwitch} filterChip={filterChip} addSignal={addSignal} />
          ) : (
            <div className="empty">{link === "online" ? <button className="btnp big" onClick={() => openNewProject(null)}><IconPlus size={17} />Thêm dự án đầu tiên</button> : "Đang kết nối trạm chủ…"}</div>
          )}
        </main>
      </div>
      <div className="status">
        <span><i className={`dot ${link === "online" ? "live" : ""}`} style={{ background: link === "online" ? "var(--good)" : link === "offline" ? "var(--bad)" : "var(--warn)" }} />
          {cfg.role === "host"
            ? `Trạm chủ: máy này${ip ? ` · LAN ${ip}` : ""}${tsIp ? ` · Tailscale ${tsIp}` : ""} · ${link === "online" ? "đang chạy" : "đang khởi động"}`
            : base !== baseUrl(cfg)
              ? `Server chính ${cfg.hostAddress} mất · đang dùng máy dự phòng ${new URL(base).hostname} · ${link === "online" ? "đã kết nối" : "mất kết nối"}`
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
      {newProject && (
        <NewProjectDialog
          taken={projects.map((p) => p.key)}
          parents={rootProjects}
          defaultParentId={newProjectParent}
          members={members}
          onlineUsers={onlineUsers}
          me={meName}
          isHost={isAdmin}
          onSubmit={createProject}
          onCancel={() => { setNewProject(false); setNewProjectParent(null); }}
        />
      )}
      {delProject && (() => {
        const subCount = projects.filter((p) => p.parentId === delProject.id).length;
        return (
        <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && !delBusy && setDelProject(null)}>
          <div className="dialog delp-dialog" role="dialog" aria-modal="true" aria-label="Xóa dự án">
            <h3>Xóa dự án {delProject.key}?</h3>
            <p className="muted delp-desc">
              Xóa dự án <b>{delProject.name}</b>{subCount > 0 ? <> cùng <b>{subCount} dự án con</b></> : null} sẽ xóa toàn bộ việc, tài liệu, bảng trắng, file, mã nguồn, lịch họp, lỗi và báo cáo thuộc dự án này. Không thể hoàn tác.
            </p>
            <label className="delp-lbl">
              <span>Nhập mã dự án <b>{delProject.key}</b> để xác nhận</span>
              <input
                className="inp"
                autoFocus
                value={delConfirmKey}
                disabled={delBusy}
                placeholder={delProject.key}
                onChange={(e) => setDelConfirmKey(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !delBusy) setDelProject(null);
                  if (e.key === "Enter" && delConfirmKey.trim().toUpperCase() === delProject.key) void confirmDeleteProject();
                }}
              />
            </label>
            <div className="row" style={{ gap: 8, justifyContent: "flex-end", marginTop: 14 }}>
              <button type="button" className="btn2" disabled={delBusy} onClick={() => setDelProject(null)}>Hủy</button>
              <button
                type="button"
                className="btnbad"
                disabled={delBusy || delConfirmKey.trim().toUpperCase() !== delProject.key}
                onClick={() => void confirmDeleteProject()}
              >
                {delBusy ? "Đang xóa…" : "Xóa dự án"}
              </button>
            </div>
          </div>
        </div>
        );
      })()}
      {importOpen && project && (
        <ImportKanbanModal
          project={project}
          existingIssues={issues}
          onImportRows={importKanbanRows}
          onFlash={flash}
          onClose={() => setImportOpen(false)}
        />
      )}
      {newConvMode && (
        <NewConversationDialog
          members={members}
          onlineUsers={onlineUsers}
          me={meName}
          initialMode={newConvMode}
          onRefreshMembers={loadMembers}
          onAddMember={isAdmin ? addMember : undefined}
          onSubmit={createConversation}
          onCancel={() => setNewConvMode(null)}
        />
      )}
      {trashOpen && project && (
        <TrashModal
          project={project}
          items={trash}
          onRestore={restoreTrash}
          onDelete={removeTrash}
          onClose={() => setTrashOpen(false)}
        />
      )}
      {searchOpen && (
        <CommandPalette
          base={base}
          projects={projects} activeKey={active} issues={issues} docs={docs} files={files} links={links} errors={errors} meetings={meetings}
          onSelectProject={(k) => { setActive(k); setCollapsed((c) => ({ ...c, [k]: false })); setActiveConvId(null); setView("board"); setSelIssue(null); }}
          onJumpIssue={(id, pk) => { if (pk && pk !== active) { setActive(pk); setCollapsed((c) => ({ ...c, [pk]: false })); } setMyOnly(false); setActiveConvId(null); setView("board"); setSelIssue(id); }}
          onJumpDoc={(id, pk) => { if (pk && pk !== active) { setActive(pk); setCollapsed((c) => ({ ...c, [pk]: false })); } setActiveConvId(null); setFocusDoc(id); setView("docs"); }}
          onJumpFiles={(pk) => { if (pk && pk !== active) { setActive(pk); setCollapsed((c) => ({ ...c, [pk]: false })); } setActiveConvId(null); setView("files"); }}
          onJumpLink={(id, pk) => { if (pk && pk !== active) { setActive(pk); setCollapsed((c) => ({ ...c, [pk]: false })); } setActiveConvId(null); setFocusLink(id); setView("links"); }}
          onJumpError={(id, pk) => { if (pk && pk !== active) { setActive(pk); setCollapsed((c) => ({ ...c, [pk]: false })); } setActiveConvId(null); setFocusError(id); setView("errors"); }}
          onJumpMeeting={(id, pk) => { if (pk && pk !== active) { setActive(pk); setCollapsed((c) => ({ ...c, [pk]: false })); } setActiveConvId(null); setFocusMeeting(id); setView("meetings"); }}
          onJumpChat={(pk) => { if (pk !== active) { setActive(pk); setCollapsed((c) => ({ ...c, [pk]: false })); } setActiveConvId(null); setView("chat"); }}
          onJumpConv={(cid) => { setActiveConvId(cid); setView("chat"); }}
          onClose={() => setSearchOpen(false)}
        />
      )}
      {settingsOpen && (
        <SettingsPanel
          open={settingsOpen}
          tab={settingsTab}
          onTabChange={setSettingsTab}
          onClose={() => setSettingsOpen(false)}
          base={base}
          rows={accRows}
          attentionLevel={accAttention}
          gmail={gmail}
          google={google}
          online={link === "online"}
          checkingAll={checkingAccounts}
          onOpenAccounts={() => { void runCheckAccounts(false); }}
          onCheckAll={() => runCheckAccounts(true)}
          onGmailChange={(acc) => { setGmail(acc); setAccTick((t) => t + 1); }}
          onGoogleChange={(g) => { setGoogle(g); setAccTick((t) => t + 1); }}
          onGoogleConfig={saveGoogleConfig}
          onGoogleConnect={connectGoogle}
          onGoogleDisconnect={disconnectGoogle}
          isHost={isAdmin}
          meName={meName}
          membersList={members}
          onlineUsers={onlineUsers}
          onLogout={async () => { setSettingsOpen(false); await onLogout(); }}
          onRefreshMembers={loadMembers}
          myVersion={myVersion}
          remoteUpdate={remoteUpdate}
          updateAvailable={updateAvailable}
          updatingApp={updatingApp}
          onInstallUpdate={triggerRemoteUpdate}
          onRemoteUpdateChange={setRemoteUpdate}
          muted={notifyMuted}
          onToggleMuted={toggleNotifyMuted}
          popupOn={notifyPopup}
          onTogglePopup={toggleNotifyPopup}
          onTestNotify={() => {
            if (!notifyMuted) playNotifySound();
            const nowIso = new Date().toISOString();
            pushPopup({
              id: -Date.now(),
              kind: "chat",
              title: "CoreDesk · Thông báo thử",
              body: "Popup thông báo góc màn hình đã hoạt động. Bấm vào để mở nhanh nội dung.",
              actor: meName,
              link: {},
              count: 1,
              read: false,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            void osNotify("CoreDesk", "Popup thông báo Windows đang hoạt động!");
          }}
          onError={(m) => flash(m)}
          onOk={(m) => flash(m, true)}
        />
      )}
      {updatingApp && inTauri && remoteUpdate && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="Đang cập nhật CoreDesk">
          <div className="dl-tray" style={{ width: 400 }}>
            <div className="dl-tray-hd">
              <IconRefresh size={13} className="spin" />
              <span>Cập nhật CoreDesk v{myVersion} → v{remoteUpdate.version}</span>
            </div>
            <div className="dl-item">
              <div className="dl-bar" role="progressbar" aria-valuenow={updPct} aria-valuemin={0} aria-valuemax={100}>
                <i className={updProgress?.phase === "install" ? "done" : ""} style={{ width: `${updPct}%` }} />
              </div>
              <div className="dl-meta">
                <span>
                  {!updProgress
                    ? "Đang kết nối máy chủ…"
                    : updProgress.phase === "download"
                      ? `Đang tải ${mb(updProgress.loaded)} / ${mb(updTotal)} MB`
                      : myPlatform === "deb"
                        ? "Nhập mật khẩu trong hộp thoại hệ thống để cài. Cài xong app tự mở lại."
                        : "Đã tải và kiểm tra xong. App sẽ đóng, cài bản mới rồi tự mở lại…"}
                </span>
                <span>{updPct}%</span>
              </div>
              {updProgress?.phase === "install" && myPlatform === "deb" && (
                <button type="button" className="btn2" onClick={() => { setUpdatingApp(false); setUpdProgress(null); }}>Đóng</button>
              )}
            </div>
          </div>
        </div>
      )}
      {(popupQueue.length > 0 || downloads.length > 0) && (
        <div className="corner-stack" aria-live="polite">
          {downloads.length > 0 && (
            <div className="dl-tray" role="region" aria-label="Tiến trình tải xuống">
              <div className="dl-tray-hd">
                <IconDownload size={13} />
                <span>
                  {downloads.some((d) => d.status === "downloading")
                    ? `Đang tải xuống (${downloads.filter((d) => d.status === "downloading").length})`
                    : `Tải xuống (${downloads.length})`}
                </span>
                <div className="grow" />
                {downloads.length > 1 && downloads.some((d) => d.status !== "downloading") && (
                  <button type="button" className="dl-clear" onClick={clearFinishedDownloads}>
                    Xóa đã xong
                  </button>
                )}
              </div>
              {downloads.map((d) => (
                <div key={d.id} className={`dl-item ${d.status}`}>
                  <div className="dl-top">
                    <span className={`dl-ico ${d.status}`}>
                      {d.status === "done" ? <IconCheck size={12} /> : <IconDownload size={12} />}
                    </span>
                    <span className="dl-name ell grow" title={d.fileName}>{d.fileName}</span>
                    <span className={`dl-st ${d.status}`}>
                      {d.status === "downloading" ? `${d.pct}%` : d.status === "done" ? "Hoàn tất" : "Lỗi"}
                    </span>
                    <button
                      type="button"
                      className="xbtn dl-x"
                      aria-label={`Đóng mục tải ${d.fileName}`}
                      onClick={() => dismissDownload(d.id)}
                    >
                      <IconClose size={12} />
                    </button>
                  </div>
                  <div className="dl-bar" role="progressbar" aria-valuenow={d.pct} aria-valuemin={0} aria-valuemax={100}>
                    <i className={d.status} style={{ width: `${d.status === "error" ? 100 : Math.max(4, d.pct)}%` }} />
                  </div>
                  <div className="dl-meta">
                    {d.status === "error" ? (
                      <span className="dl-err">{d.error || "Tải xuống thất bại"}</span>
                    ) : (
                      <span className="num">
                        {d.total > 0
                          ? `${fmtDownloadBytes(d.loaded)} / ${fmtDownloadBytes(d.total)}`
                          : d.loaded > 0 ? fmtDownloadBytes(d.loaded) : "Đang kết nối…"}
                      </span>
                    )}
                  </div>
                  {d.savedPath && (
                    <div className="dl-path" title={d.savedPath}>
                      <span className="dl-path-lbl">Lưu tại:</span>
                      <span className="dl-path-val">{d.savedPath}</span>
                    </div>
                  )}
                  {d.status === "done" && d.savedPath && (
                    <div className="dl-acts">
                      {inTauri && (
                        <>
                          <button
                            type="button"
                            className="btn2 dl-btn"
                            onClick={() => void revealDownloadedFile(d.savedPath!).catch((e) => flash((e as Error).message))}
                          >
                            <IconFiles size={12} />Mở thư mục
                          </button>
                          <button
                            type="button"
                            className="btn2 dl-btn"
                            onClick={() => void openDownloadedFile(d.savedPath!).catch((e) => flash((e as Error).message))}
                          >
                            <IconExternal size={12} />Mở file
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn2 dl-btn"
                        onClick={() => {
                          void navigator.clipboard?.writeText(d.savedPath!).then(
                            () => flash("Đã sao chép đường dẫn file", true),
                            () => flash("Không sao chép được đường dẫn"),
                          );
                        }}
                      >
                        Chép đường dẫn
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          {popupQueue.map((n) => (
            <div
              key={n.id}
              className="npop click"
              role="status"
              onClick={() => {
                dismissPopup(n.id);
                if (n.id > 0) openNotification(n);
              }}
            >
              <div className="npop-hd">
                <span className="npop-logo"><IconCoreDeskLogo size={18} /></span>
                <span className="npop-app">CoreDesk</span>
                <div className="grow" />
                <button
                  type="button"
                  className="xbtn npop-x"
                  aria-label="Đóng thông báo"
                  onClick={(e) => { e.stopPropagation(); dismissPopup(n.id); }}
                >
                  <IconClose size={12} />
                </button>
              </div>
              <div className="npop-title ell">{n.title}</div>
              <div className="npop-body">{n.body}</div>
            </div>
          ))}
        </div>
      )}
      {toast && <div className={`toast ${toast.ok ? "ok" : ""}`}>{toast.m}</div>}
    </div>
  );
}

// ================= board =================

/** Gỡ cú pháp Markdown cơ bản để hiện 2 dòng mô tả gọn gàng trên thẻ Kanban. */
function plainDesc(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*_>#~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Vòng tròn tiến độ SVG kiểu donut (16×16). */
function ProgressRing({ pct, color }: { pct: number; color: string }) {
  const r = 6;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = c - (clamped / 100) * c;
  return (
    <svg className="pring" width={16} height={16} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx={8} cy={8} r={r} fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth={2.2} />
      {clamped > 0 && (
        <circle
          cx={8} cy={8} r={r} fill="none" stroke={color} strokeWidth={2.2}
          strokeDasharray={c} strokeDashoffset={offset} strokeLinecap="round"
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}

/** Biểu tượng trạng thái đầu cột: vòng nét đứt cho Cần làm, chấm màu cho các cột còn lại. */
function StageMark({ status }: { status: IssueStatus }) {
  if (status === "todo") return <span className="ch-ring" aria-hidden="true" />;
  return <span className="dot" style={{ background: STATUS_COLOR[status] }} aria-hidden="true" />;
}

function Board({ project, parentProject, onOpenParent, issues, members, onMove, onCreate, onAssign, onDelete, onImport, trashCount = 0, onOpenTrash, layout = "board", selected, onSelect, detail, viewSwitch, filterChip, addSignal }: {
  project: Project; parentProject: Project | null; onOpenParent: () => void; issues: Issue[]; members: string[];
  onMove: (id: number, s: IssueStatus) => void; onCreate: (title: string, assignee: string | null, status?: IssueStatus) => void;
  onAssign: (id: number, assignee: string | null) => void; onDelete: (id: number) => Promise<boolean>; onImport: () => void;
  trashCount?: number; onOpenTrash?: () => void; layout?: "board" | "list";
  selected: number | null; onSelect: (id: number | null) => void; detail: ReactNode; viewSwitch: ReactNode; filterChip?: ReactNode; addSignal: number;
}) {
  const [addingCol, setAddingCol] = useState<IssueStatus | null>(null);
  useEffect(() => { if (addSignal) setAddingCol("todo"); }, [addSignal]);
  const [title, setTitle] = useState("");
  const [assignees, setAssignees] = useState<string[]>([]);
  const [over, setOver] = useState<IssueStatus | null>(null);
  // Thanh lọc Board (tìm không dấu + popover lọc gọn)
  const [q, setQ] = useState("");
  const [filterAsg, setFilterAsg] = useState("");
  const [filterTag, setFilterTag] = useState("");
  const [lateOnly, setLateOnly] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [collapsedList, setCollapsedList] = useState<Record<string, boolean>>({});
  const filterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setQ(""); setFilterAsg(""); setFilterTag(""); setLateOnly(false); setFilterOpen(false); setAddingCol(null);
  }, [project.key]);

  useEffect(() => {
    if (!filterOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) setFilterOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFilterOpen(false); };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); window.removeEventListener("keydown", onKey); };
  }, [filterOpen]);

  const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();
  const tags = useMemo(() => {
    const s = new Set<string>();
    for (const i of issues) if (i.tag?.trim()) s.add(i.tag.trim());
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [issues]);
  const lateTotal = useMemo(() => issues.filter((i) => lateDays(i) > 0).length, [issues]);
  const activeFilters = (filterAsg ? 1 : 0) + (filterTag ? 1 : 0) + (lateOnly ? 1 : 0);
  const hasFilter = Boolean(q.trim() || activeFilters > 0);
  const filteredIssues = useMemo(() => {
    const f = fold(q.trim());
    return issues.filter((i) => {
      if (lateOnly && lateDays(i) <= 0) return false;
      if (filterTag && (i.tag?.trim() ?? "") !== filterTag) return false;
      if (filterAsg === "__unassigned__") {
        if (parseAssignees(i.assignee).length > 0) return false;
      } else if (filterAsg) {
        if (!hasAssignee(i.assignee, filterAsg)) return false;
      }
      if (f) {
        const hay = fold([i.key, i.title, i.description ?? "", i.tag ?? "", i.assignee ?? ""].join(" "));
        if (!hay.includes(f)) return false;
      }
      return true;
    });
  }, [issues, q, filterAsg, filterTag, lateOnly]);
  const done = filteredIssues.filter((i) => i.status === "done").length;

  const toggleNewAsg = (name: string) => {
    setAssignees((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
  };
  const openAddIn = (status: IssueStatus) => {
    if (!can("issue.edit")) return;
    setAddingCol(status);
    setTitle("");
    setAssignees([]);
  };
  const cancelAdd = () => { setAddingCol(null); setTitle(""); setAssignees([]); };
  const submitNew = () => {
    const t = title.trim();
    if (!t || !addingCol) return;
    onCreate(t, formatAssignees(assignees), addingCol);
    cancelAdd();
  };

  const renderInlineCreator = () => (
    <div className="newcard-box" onKeyDown={(e) => { if (e.key === "Escape") cancelAdd(); }}>
      <input
        className="newcard"
        autoFocus
        value={title}
        placeholder="VD: Viết driver CAN cho board băng tải"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && title.trim()) submitNew(); }}
      />
      {members.length > 0 && (
        <div className="newcard-asgs" role="group" aria-label="Phân công khi tạo việc">
          {members.map((m) => {
            const on = assignees.includes(m);
            return (
              <button
                key={m}
                type="button"
                className={`newcard-mpill ${on ? "on" : ""}`}
                aria-pressed={on}
                onClick={() => toggleNewAsg(m)}
              >
                <span className="av xs" style={avatarStyle(m)}>{initials(m)}</span>
                <span className="ell">{m}</span>
              </button>
            );
          })}
        </div>
      )}
      <div className="newcard-foot">
        <span className="muted sm ell grow">
          {assignees.length ? `Phân công: ${assignees.length} người` : "Chưa phân công"}
        </span>
        <button type="button" className="btnp newcard-btn" disabled={!title.trim()} onClick={submitNew}>Tạo</button>
        <button type="button" className="btn2 newcard-btn" onClick={cancelAdd}>Hủy</button>
      </div>
    </div>
  );

  return (
    <>
      <div className="crumb">
        {parentProject && (
          <>
            <span className="crumb-link click" onClick={onOpenParent}>{parentProject.name}</span>
            <span>/</span>
          </>
        )}
        <span>{project.name}</span><span>/</span><b>{layout === "list" ? "Danh sách" : "Board"}</b>
      </div>
      <div className="ph board-ph">
        <div>
          <div className="row" style={{ gap: 10 }}><h2>{project.name}</h2>{filterChip}</div>
          <div className="muted num board-sub">
            {hasFilter
              ? `Hiện ${filteredIssues.length}/${issues.length} việc · ${done} đã xong`
              : `${issues.length} việc qua 4 trạng thái · ${done} đã xong`}
          </div>
        </div>
        <div className="grow" />
        {onOpenTrash && (
          <button className="btn2" onClick={onOpenTrash} title="Mở thùng rác dự án (giữ tạm 7 ngày)">
            <IconTrash size={14} />Thùng rác{trashCount > 0 ? ` (${trashCount})` : ""}
          </button>
        )}
        <button className="btn2" onClick={onImport}><IconUpload size={14} />Nhập Excel / CSV</button>
        <button className="btnp" disabled={!can("issue.edit")} onClick={() => openAddIn("todo")}><IconPlus size={15} />Tạo việc</button>
      </div>

      {/* Thanh công cụ 1 hàng kiểu mẫu: Switcher (Board | Danh sách | Timeline) + Tìm kiếm + Lọc */}
      <div className="board-toolbar" role="search" aria-label="Công cụ và lọc việc">
        {viewSwitch}
        <div className="bt-search">
          <IconSearch size={14} />
          <input
            value={q}
            placeholder="Tìm việc theo mã, tiêu đề, mô tả…"
            aria-label="Tìm việc trên Board"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setQ(""); }}
          />
          {q && <button type="button" className="xbtn sm" aria-label="Xóa từ khóa" onClick={() => setQ("")}><IconClose size={11} /></button>}
        </div>
        <div ref={filterRef} className="bt-filter-wrap">
          <button
            type="button"
            className={`bt-filter-btn ${activeFilters > 0 || filterOpen ? "on" : ""}`}
            aria-expanded={filterOpen}
            onClick={() => setFilterOpen((v) => !v)}
          >
            <IconFilter size={13} />
            <span>Lọc</span>
            {activeFilters > 0 && <span className="bt-fbadge num">{activeFilters}</span>}
          </button>
          {filterOpen && (
            <div className="bt-filter-pop" role="dialog" aria-label="Bộ lọc việc">
              <div className="bt-fp-hd">
                <b>Bộ lọc</b>
                {activeFilters > 0 && (
                  <button
                    type="button"
                    className="link sm"
                    onClick={() => { setFilterAsg(""); setFilterTag(""); setLateOnly(false); }}
                  >
                    Xóa lọc
                  </button>
                )}
              </div>
              <label className="bt-fp-fld">
                <span>Người làm</span>
                <select className="bf-sel" aria-label="Lọc theo người được phân công" value={filterAsg} onChange={(e) => setFilterAsg(e.target.value)}>
                  <option value="">Tất cả người làm</option>
                  <option value="__unassigned__">Chưa phân công</option>
                  {members.map((m) => <option key={m} value={m}>{m}</option>)}
                </select>
              </label>
              {tags.length > 0 && (
                <label className="bt-fp-fld">
                  <span>Nhãn</span>
                  <select className="bf-sel" aria-label="Lọc theo nhãn" value={filterTag} onChange={(e) => setFilterTag(e.target.value)}>
                    <option value="">Tất cả nhãn</option>
                    {tags.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </label>
              )}
              <button
                type="button"
                className={`bf-pill ${lateOnly ? "on" : ""} ${lateTotal > 0 ? "has" : ""}`}
                style={{ width: "100%", justifyContent: "center" }}
                aria-pressed={lateOnly}
                onClick={() => setLateOnly((v) => !v)}
              >
                <IconFlag size={11} />Chỉ hiện trễ hạn{lateTotal > 0 ? ` (${lateTotal})` : ""}
              </button>
            </div>
          )}
        </div>
        {filterAsg && (
          <button type="button" className="bt-active-chip" onClick={() => setFilterAsg("")}>
            {filterAsg === "__unassigned__" ? "Chưa phân công" : filterAsg}<IconClose size={11} />
          </button>
        )}
        {filterTag && (
          <button type="button" className="bt-active-chip" onClick={() => setFilterTag("")}>
            {filterTag}<IconClose size={11} />
          </button>
        )}
        {lateOnly && (
          <button type="button" className="bt-active-chip late" onClick={() => setLateOnly(false)}>
            <IconFlag size={10} />Trễ hạn<IconClose size={11} />
          </button>
        )}
      </div>

      <div className="split">
        {layout === "board" ? (
          <div className="cols board-anim" key="view-board">
            {ISSUE_STATUSES.map((s) => {
              const list = filteredIssues.filter((i) => i.status === s).sort((a, b) => a.position - b.position);
              return (
                <section key={s} className={`col ${over === s ? "over" : ""}`}
                  onDragOver={(e) => { e.preventDefault(); setOver(s); }}
                  onDragLeave={() => setOver(null)}
                  onDrop={(e) => { e.preventDefault(); setOver(null); onMove(Number(e.dataTransfer.getData("text/plain")), s); }}>
                  <div className="ch">
                    <StageMark status={s} />
                    <span className="ch-name">{STATUS_LABEL[s]}</span>
                    <span className="ch-cnt">{list.length}</span>
                    <span className="grow" />
                    <button
                      type="button"
                      className="ch-add"
                      disabled={!can("issue.edit")}
                      title={`Thêm việc vào ${STATUS_LABEL[s]}`}
                      aria-label={`Thêm việc vào ${STATUS_LABEL[s]}`}
                      onClick={() => openAddIn(s)}
                    >
                      <IconPlus size={14} />
                    </button>
                  </div>
                  {addingCol === s && renderInlineCreator()}
                  <div className="cards">
                    {list.map((i) => (
                      <Card
                        key={i.id}
                        issue={i}
                        members={members}
                        on={i.id === selected}
                        onClick={() => onSelect(i.id === selected ? null : i.id)}
                        onAssign={(a) => onAssign(i.id, a)}
                        onDelete={onDelete}
                      />
                    ))}
                    {addingCol !== s && (
                      <button
                        type="button"
                        className="quickadd"
                        disabled={!can("issue.edit")}
                        onClick={() => openAddIn(s)}
                      >
                        <IconPlus size={13} />Thêm việc
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <div className="blist board-anim" key="view-list">
            {ISSUE_STATUSES.map((s) => {
              const list = filteredIssues.filter((i) => i.status === s).sort((a, b) => a.position - b.position);
              const isCol = !!collapsedList[s];
              return (
                <section key={s} className="blist-grp">
                  <div className="blist-hd">
                    <button
                      type="button"
                      className="blist-toggle"
                      onClick={() => setCollapsedList((c) => ({ ...c, [s]: !c[s] }))}
                    >
                      <span className={`chev ${!isCol ? "open" : ""}`}><IconChevron size={12} /></span>
                      <StageMark status={s} />
                      <span className="ch-name">{STATUS_LABEL[s]}</span>
                      <span className="ch-cnt">{list.length}</span>
                    </button>
                    <div className="grow" />
                    <button
                      type="button"
                      className="ch-add"
                      disabled={!can("issue.edit")}
                      title={`Thêm việc vào ${STATUS_LABEL[s]}`}
                      onClick={() => { setCollapsedList((c) => ({ ...c, [s]: false })); openAddIn(s); }}
                    >
                      <IconPlus size={14} />
                    </button>
                  </div>
                  {!isCol && (
                    <div className="blist-rows">
                      {addingCol === s && <div style={{ padding: "8px 12px" }}>{renderInlineCreator()}</div>}
                      {list.map((i) => {
                        const late = lateDays(i);
                        const desc = plainDesc(i.description);
                        const assigned = parseAssignees(i.assignee);
                        const pct = i.checkTotal > 0 ? Math.round((i.checkDone / i.checkTotal) * 100) : 0;
                        const ringColor = late > 0 ? "var(--bad)" : pct === 100 ? "var(--good)" : STATUS_COLOR[i.status];
                        return (
                          <div
                            key={i.id}
                            className={`blist-row click ${i.id === selected ? "sel" : ""}`}
                            onClick={() => onSelect(i.id === selected ? null : i.id)}
                          >
                            <span className="key">{i.key}</span>
                            <div className="blist-main">
                              <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
                                <span className="blist-title ell">{i.title}</span>
                                {i.tag && <span className="card-tag">{i.tag}</span>}
                                {late > 0 && <span className="card-urgent"><IconFlag size={10} />Trễ {late} ngày</span>}
                              </div>
                              {desc && <div className="blist-desc ell">{desc}</div>}
                            </div>
                            <div className="blist-prog num">
                              {i.checkTotal > 0 ? (
                                <>
                                  <ProgressRing pct={pct} color={ringColor} />
                                  <span>{i.checkDone}/{i.checkTotal}</span>
                                  <b>{pct}%</b>
                                </>
                              ) : (
                                <span className="muted sm">—</span>
                              )}
                            </div>
                            <div className="blist-meta num">
                              {(i.commentCount ?? 0) > 0 && (
                                <span className="card-stat" title={`${i.commentCount} bình luận`}>
                                  <IconChat size={12} />{i.commentCount}
                                </span>
                              )}
                              {i.dueDate && (
                                <span className={`card-stat ${late > 0 ? "late-txt" : ""}`}>
                                  <IconCalendar size={12} />{fmtDate(i.dueDate)}
                                </span>
                              )}
                            </div>
                            <div className="blist-avs" title={assigned.join(", ") || "Chưa phân công"}>
                              {assigned.length > 0 ? (
                                <span className="card-asg-avs">
                                  {assigned.slice(0, 3).map((n) => (
                                    <span key={n} className="av xs ring" style={avatarStyle(n)}>{initials(n)}</span>
                                  ))}
                                  {assigned.length > 3 && <span className="av xs ring more">+{assigned.length - 3}</span>}
                                </span>
                              ) : (
                                <span className="muted sm">—</span>
                              )}
                            </div>
                            <select
                              className="blist-st"
                              aria-label={`Đổi trạng thái ${i.key}`}
                              disabled={!can("issue.edit")}
                              value={i.status}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => onMove(i.id, e.target.value as IssueStatus)}
                            >
                              {ISSUE_STATUSES.map((st) => <option key={st} value={st}>{STATUS_LABEL[st]}</option>)}
                            </select>
                          </div>
                        );
                      })}
                      {list.length === 0 && addingCol !== s && (
                        <div className="blist-empty">Chưa có việc nào trong {STATUS_LABEL[s]}</div>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
        {detail}
      </div>
    </>
  );
}

function Card({ issue, members, on, onClick, onAssign, onDelete }: {
  issue: Issue; members: string[]; on: boolean; onClick: () => void;
  onAssign: (assignee: string | null) => void; onDelete: (id: number) => Promise<boolean>;
}) {
  const [confirmDel, setConfirmDel] = useState(false);
  const [delBusy, setDelBusy] = useState(false);
  const [pickAsg, setPickAsg] = useState(false);
  const asgRef = useRef<HTMLDivElement>(null);
  const late = lateDays(issue);
  const desc = useMemo(() => plainDesc(issue.description), [issue.description]);
  const hasChecks = issue.checkTotal > 0;
  const pct = hasChecks ? Math.round((issue.checkDone / issue.checkTotal) * 100) : 0;
  const ringColor = late > 0 ? "var(--bad)" : pct === 100 ? "var(--good)" : issue.status === "review" ? "var(--rev)" : "var(--acc)";

  useEffect(() => {
    if (!pickAsg) return;
    const onDoc = (e: MouseEvent) => {
      if (asgRef.current && !asgRef.current.contains(e.target as Node)) setPickAsg(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPickAsg(false); };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); window.removeEventListener("keydown", onKey); };
  }, [pickAsg]);

  const assigned = parseAssignees(issue.assignee);
  const assigneeOpts = (() => {
    const map = new Map<string, string>();
    for (const n of [...assigned, ...members]) {
      const k = n.toLowerCase();
      if (n && !map.has(k)) map.set(k, n);
    }
    return Array.from(map.values()).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  })();
  const toggleAssignee = (name: string) => {
    const exists = assigned.some((x) => x.toLowerCase() === name.toLowerCase());
    const next = exists ? assigned.filter((x) => x.toLowerCase() !== name.toLowerCase()) : [...assigned, name];
    onAssign(formatAssignees(next));
  };

  return (
    <div className={`card ${late ? "late-card" : ""} ${on ? "sel" : ""} ${pickAsg ? "asg-open" : ""}`} draggable={!confirmDel && !pickAsg} onClick={onClick}
      onDragStart={(e) => e.dataTransfer.setData("text/plain", String(issue.id))}>
      {/* Tầng 1: Nhãn / Mã + Badge Trễ hạn (kiểu Urgent) + nút xóa */}
      <div className="card-top">
        <span className="card-tag" title={issue.tag?.trim() || issue.key}>{issue.tag?.trim() || issue.key}</span>
        {issue.tag?.trim() && late === 0 && <span className="key sm">{issue.key}</span>}
        {late > 0 && (
          <span className="card-urgent" title={`${issue.key} · Trễ ${late} ngày`}>
            <IconFlag size={10} />Trễ {late} ngày
          </span>
        )}
        <div className="grow" />
        {confirmDel ? (
          <span className="card-del-cfm" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="card-del-go"
              disabled={delBusy}
              onClick={async (e) => {
                e.stopPropagation();
                setDelBusy(true);
                const ok = await onDelete(issue.id);
                if (!ok) { setDelBusy(false); setConfirmDel(false); }
              }}
            >
              {delBusy ? "…" : "Xóa"}
            </button>
            <button
              type="button"
              className="card-del-no"
              disabled={delBusy}
              onClick={(e) => { e.stopPropagation(); setConfirmDel(false); }}
            >
              Hủy
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="xbtn card-del"
            aria-label={`Xóa việc ${issue.key}`}
            title={can("issue.delete") ? `Xóa việc ${issue.key}` : "Chưa có quyền xóa việc"}
            disabled={!can("issue.delete")}
            onClick={(e) => { e.stopPropagation(); setConfirmDel(true); }}
          >
            <IconTrash size={12} />
          </button>
        )}
      </div>

      {/* Tầng 2: Tiêu đề + Mô tả 2 dòng */}
      <div className="card-title">{issue.title}</div>
      {desc && <div className="card-desc">{desc}</div>}

      {/* Tầng 3: Vòng tròn tiến độ SVG + số mục + % */}
      {hasChecks && (
        <div className="card-prog num">
          <div className="card-prog-l">
            <ProgressRing pct={pct} color={ringColor} />
            <span>{issue.checkDone}/{issue.checkTotal} mục</span>
          </div>
          <b className={`card-prog-pct ${pct === 100 ? "full" : ""}`}>{pct}%</b>
        </div>
      )}

      {/* Tầng 4: Đường kẻ phân tách mảnh */}
      <div className="card-div" />

      {/* Tầng 5: Footer — Cụm avatar xếp chồng (trái) + Bình luận & Hạn (phải) */}
      <div className="card-foot">
        <div ref={asgRef} className="card-asg-wrap" onClick={(e) => e.stopPropagation()}>
          {assigned.length > 0 ? (
            <button
              type="button"
              className="card-asg-stack"
              aria-label={`Người được phân công ${issue.key}: ${assigned.join(", ")}`}
              title={`Phân công: ${assigned.join(", ")} (bấm để đổi)`}
              onClick={() => setPickAsg((v) => !v)}
            >
              <span className="card-asg-avs">
                {assigned.slice(0, 3).map((name) => (
                  <span key={name} className="av xs ring" style={avatarStyle(name)}>{initials(name)}</span>
                ))}
                {assigned.length > 3 && <span className="av xs ring more">+{assigned.length - 3}</span>}
              </span>
              {assigned.length === 1 && <span className="card-asg-one ell">{assigned[0]}</span>}
            </button>
          ) : (
            <button
              type="button"
              className="card-asg"
              aria-label={`Phân công việc ${issue.key}`}
              title="Phân công người thực hiện"
              onClick={() => setPickAsg((v) => !v)}
            >
              <IconUserPlus size={12} /><span>Giao</span>
            </button>
          )}
          {pickAsg && (
            <div className="card-asg-pop" role="menu" aria-label="Chọn người được phân công">
              {assigneeOpts.map((name) => {
                const cur = assigned.some((x) => x.toLowerCase() === name.toLowerCase());
                return (
                  <button
                    key={name}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={cur}
                    className={`card-asg-opt ${cur ? "on" : ""}`}
                    onClick={() => toggleAssignee(name)}
                  >
                    <span className={`mem-chk sm ${cur ? "on" : ""}`}>{cur && <IconCheck size={10} />}</span>
                    <span className="av xs" style={avatarStyle(name)}>{initials(name)}</span>
                    <span className="ell grow">{name}</span>
                  </button>
                );
              })}
              {assigned.length > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  className="card-asg-opt clear"
                  onClick={() => { onAssign(null); setPickAsg(false); }}
                >
                  <IconClose size={12} /><span>Bỏ tất cả</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="card-stats num">
          {(issue.commentCount ?? 0) > 0 && (
            <span className="card-stat" title={`${issue.commentCount} bình luận`}>
              <IconChat size={12} />{issue.commentCount}
            </span>
          )}
          {desc && !hasChecks && (
            <span className="card-stat" title="Có mô tả chi tiết">
              <IconDocs size={12} />
            </span>
          )}
          {issue.dueDate && (
            <span className={`card-stat ${late > 0 ? "late-txt" : ""}`} title={`Hạn: ${fmtDate(issue.dueDate)}`}>
              <IconCalendar size={12} />{fmtDate(issue.dueDate)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
