import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import {
  ISSUE_STATUSES, STATUS_LABEL,
  type Activity, type BackupInfo, type ChecklistItem, type ErrorLog, type ErrorPatch, type HealthInfo, type Issue, type IssueStatus, type NewErrorLog, type Project,
} from "@app/shared";
import {
  DEFAULT_BACKUP_DIR, api, baseUrl, connectEvents, hostServerExitCode, inTauri, lanIp, tailscaleIp, loadConfig, saveConfig, setApiUser, startHostServer,
  type HostInfo, type LinkState, type MachineConfig,
} from "./api";
import { STATUS_COLOR, avatarStyle, fmtDate, initials, lateDays } from "./ui";
import { IssueDetail } from "./views/IssueDetail";
import { ErrorLogView } from "./views/ErrorLogView";
import { ActivityView } from "./views/ActivityView";

type View = "board" | "errors" | "activity";
const VIEW_LABEL: Record<View, string> = { board: "Board", errors: "Error log", activity: "Nhật ký" };

export default function App() {
  const [cfg, setCfg] = useState<MachineConfig | null>(loadConfig);
  if (!cfg) return <Setup onDone={(c) => { saveConfig(c); setCfg(c); }} />;
  return <Shell cfg={cfg} onReset={() => { saveConfig(null); setCfg(null); }} />;
}

// ================= khung cửa sổ =================
function TitleBar({ tab }: { tab?: string }) {
  const win = inTauri ? getCurrentWindow() : null;
  return (
    <div className="title" data-tauri-drag-region>
      <div className="brandbox" data-tauri-drag-region><span className="logo">A</span>APP ADMIN</div>
      <div className="tabs" data-tauri-drag-region>
        {tab && <div className="tabx on">{tab}</div>}
      </div>
      <div className="grow" data-tauri-drag-region />
      <div className="win">
        <button onClick={() => win?.minimize()} aria-label="Thu nhỏ">—</button>
        <button onClick={() => win?.toggleMaximize()} aria-label="Phóng to">☐</button>
        <button className="close" onClick={() => win?.close()} aria-label="Đóng">✕</button>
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
            <b>TRẠM CHỦ</b><span>Lưu dữ liệu của cả nhóm. Server chạy khi mở app.</span>
          </button>
          <button className={`role ${role === "member" ? "on" : ""}`} onClick={() => setRole("member")}>
            <b>THÀNH VIÊN</b><span>Kết nối tới trạm chủ trong mạng LAN.</span>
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
                <label>Thư mục dữ liệu<input value={dataDir} onChange={(e) => setDataDir(e.target.value)} placeholder="Để trống = thư mục của app trên ổ C" /></label>
                <label>Thư mục sao lưu (Google Drive)<input value={backupDir} onChange={(e) => setBackupDir(e.target.value)} placeholder="Để trống = không sao lưu. VD: G:\My Drive\APP_ADMIN_BACKUP" /></label>
              </>
            )}
            <button className="btnp big" disabled={!ready}
              onClick={() => onDone({ role, userName: name.trim(), hostAddress: host.trim(), dataDir: dataDir.trim(), backupDir: backupDir.trim() })}>
              BẮT ĐẦU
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
  const [selIssue, setSelIssue] = useState<number | null>(null);
  const [checklists, setChecklists] = useState<Record<number, ChecklistItem[]>>({});
  const [errors, setErrors] = useState<ErrorLog[]>([]);
  const [activity, setActivity] = useState<Activity[]>([]);
  useEffect(() => setApiUser(cfg.userName), [cfg]);
  const project = projects.find((p) => p.key === active);
  // Sự kiện realtime chỉ nhận khi đúng dự án đang mở.
  const projectId = useRef<number | null>(null);
  projectId.current = project?.id ?? null;
  const [toast, setToast] = useState<string | null>(null);
  const [backup, setBackup] = useState<BackupInfo | null>(null);
  // Thành viên phải cùng phiên bản với trạm chủ, khác thì chỉ xem, không sửa.
  const [versionGap, setVersionGap] = useState<{ mine: string; host: string } | null>(null);
  useEffect(() => {
    if (link !== "online" || cfg.role !== "member" || !inTauri) return;
    Promise.all([getVersion(), api<HealthInfo>(base, "/api/health")])
      .then(([mine, h]) => setVersionGap(h.version !== "dev" && h.version !== mine ? { mine, host: h.version } : null))
      .catch(() => {});
  }, [link, cfg, base]);

  const flash = (m: string) => { setToast(m); window.setTimeout(() => setToast(null), 3000); };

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
    const [is, es, as] = await Promise.all([
      api<Issue[]>(base, `/api/projects/${key}/issues`),
      api<ErrorLog[]>(base, `/api/projects/${key}/errors`),
      api<Activity[]>(base, `/api/projects/${key}/activity?limit=300`),
    ]);
    setIssues(is); setErrors(es); setActivity(as);
  }, [base]);

  // Realtime: nối lại xong thì tải lại toàn bộ cho chắc.
  useEffect(() => connectEvents(base, (ev) => {
    if (ev.type === "hello" || ev.type === "presence") setOnline(ev.online);
    if (ev.type === "hello" || ev.type === "backup") setBackup(ev.backup);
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
    if (ev.type === "activity.added") {
      setActivity((list) => ev.activity.projectId !== projectId.current || list.some((a) => a.id === ev.activity.id)
        ? list : [ev.activity, ...list]);
    }
  }, (s) => {
    setLink(s);
    if (s === "online") loadProjects().catch(() => {});
  }), [base, loadProjects]);

  useEffect(() => { if (active && link === "online") loadIssues(active).catch(() => {}); }, [active, link, loadIssues]);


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

  const alert =
    hostErr ? `TRẠM CHỦ KHÔNG CHẠY ĐƯỢC – ${hostErr}`
    : link === "offline" ? (cfg.role === "host" ? "SERVER TRẠM CHỦ ĐANG KHỞI ĐỘNG LẠI…" : `MẤT KẾT NỐI TRẠM CHỦ ${cfg.hostAddress} – ĐANG THỬ LẠI`)
    : null;

  return (
    <div className="frame">
      <TitleBar tab={project ? `${project.name.split(" –")[0]} · ${VIEW_LABEL[view]}` : undefined} />
      {alert && <div className="alert">{alert}</div>}
      {!alert && versionGap && (
        <div className="alert warn">
          KHÁC PHIÊN BẢN TRẠM CHỦ: MÁY NÀY {versionGap.mine} – TRẠM CHỦ {versionGap.host}. CÀI BẢN MỚI NHẤT, TRONG LÚC NÀY CHỈ XEM
        </div>
      )}
      <div className="body">
        <aside className="side">
          <div className="search">Tìm task, tài liệu, tin nhắn, file…</div>
          <div className="it">Việc của tôi <span className="r">{issues.filter((i) => i.assignee === cfg.userName && i.status !== "done").length}</span></div>
          <div className="it off">Thông báo</div>
          <div className="sec">DỰ ÁN</div>
          {projects.map((p) => (
            <div key={p.id}>
              <div className={`it ${p.key === active ? "" : "click"}`} onClick={() => { setActive(p.key); setView("board"); setSelIssue(null); }}>
                <span className="chev">{p.key === active ? "⌄" : "›"}</span>{p.name}
              </div>
              {p.key === active && (
                <>
                  {(["board", "errors", "activity"] as const).map((v) => (
                    <div key={v} className={`it sub click ${view === v ? "on" : ""}`} onClick={() => setView(v)}>
                      {VIEW_LABEL[v]}
                      {v === "errors" && openErrors > 0 && <span className="r badge">{openErrors}</span>}
                    </div>
                  ))}
                  {["Timeline", "Tài liệu", "File Drive", "Lịch họp"].map((s) => <div key={s} className="it sub off">{s}</div>)}
                </>
              )}
            </div>
          ))}
          <div className="me">
            <span className="av" style={avatarStyle(cfg.userName)}>{initials(cfg.userName)}</span>
            <div className="grow">{cfg.userName} <span className="lv">· {cfg.role === "host" ? "Trạm chủ" : "Thành viên"}</span></div>
            <button className="link" onClick={onReset}>Đổi</button>
          </div>
        </aside>
        <main className="main">
          {project ? (
            view === "errors" ? <ErrorLogView project={project} errors={errors} issues={issues} activity={activity} onCreate={createError} onPatch={patchError} />
            : view === "activity" ? <ActivityView project={project} activity={activity} />
            : <Board project={project} issues={issues} onMove={move} onCreate={create} selected={selIssue} onSelect={setSelIssue}
                detail={(() => {
                  const it = issues.find((i) => i.id === selIssue);
                  return it ? <IssueDetail issue={it} items={checklists[it.id]} onClose={() => setSelIssue(null)}
                    onAdd={(t) => addCheck(it.id, t)} onToggle={toggleCheck} onRename={renameCheck} onRemove={removeCheck} /> : null;
                })()} />
          ) : (
            <div className="empty">{link === "online" ? "Chưa có dự án" : "Đang kết nối…"}</div>
          )}
        </main>
      </div>
      <div className="status">
        <span><i className="dot" style={{ background: link === "online" ? "var(--good)" : link === "offline" ? "var(--bad)" : "var(--warn)" }} />
          {cfg.role === "host"
            ? `Trạm chủ: máy này${ip ? ` · LAN ${ip}` : ""}${tsIp ? ` · Tailscale ${tsIp}` : ""} · ${link === "online" ? "đang chạy" : "đang khởi động"}`
            : `Trạm chủ: ${cfg.hostAddress} · ${link === "online" ? "đã kết nối" : "mất kết nối"}`}
        </span>
        {hostInfo && <span className="path" title={hostInfo.data_dir}>Dữ liệu: {hostInfo.data_dir}</span>}
        {backup && (
          <span title={backup.error ?? backup.dir ?? ""}>
            <i className="dot" style={{ background: !backup.dir ? "var(--grey)" : backup.error ? "var(--bad)" : backup.lastAt ? "var(--good)" : "var(--warn)" }} />
            {!backup.dir ? "Sao lưu: tắt"
              : backup.error ? <b style={{ color: "var(--bad)" }}>SAO LƯU LỖI – {backup.error}</b>
              : backup.lastAt ? `Sao lưu Drive: ${new Date(backup.lastAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}`
              : "Sao lưu: đang chạy"}
          </span>
        )}
        <span><i className="dot" style={{ background: "var(--grey)" }} />Kho file Drive: chưa liên kết</span>
        <div className="grow" />
        <span>{online} máy đang mở</span>
      </div>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

// ================= board =================

function Board({ project, issues, onMove, onCreate, selected, onSelect, detail }: {
  project: Project; issues: Issue[];
  onMove: (id: number, s: IssueStatus) => void; onCreate: (title: string) => void;
  selected: number | null; onSelect: (id: number | null) => void; detail: ReactNode;
}) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  const [over, setOver] = useState<IssueStatus | null>(null);
  const done = issues.filter((i) => i.status === "done").length;

  return (
    <>
      <div className="crumb"><span>{project.name}</span>/<b>Board</b></div>
      <div className="ph">
        <div><h2>Board</h2><div className="muted">{done}/{issues.length} việc đã xong</div></div>
        <div className="grow" />
        <div className="seg"><div className="on">Board</div><div className="off">Danh sách</div><div className="off">Timeline</div><div className="off">Lịch</div></div>
        <button className="btnp" onClick={() => setAdding(true)}>+ Tạo việc</button>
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
                <span className="dot" style={{ background: STATUS_COLOR[s] }} />{STATUS_LABEL[s]}<span className="grow" />{list.length}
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
        {late ? <span className="late">TRỄ {late} NGÀY</span> : issue.dueDate && issue.status !== "done" && <span className="due">{fmtDate(issue.dueDate)}</span>}
        {issue.assignee && <span className="av" style={avatarStyle(issue.assignee)}>{initials(issue.assignee)}</span>}
      </div>
    </div>
  );
}
