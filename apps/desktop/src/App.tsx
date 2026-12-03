import { useCallback, useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { ISSUE_STATUSES, STATUS_LABEL, type BackupInfo, type HealthInfo, type Issue, type IssueStatus, type Project } from "@app/shared";
import {
  DEFAULT_BACKUP_DIR, api, baseUrl, connectEvents, hostServerExitCode, inTauri, lanIp, tailscaleIp, loadConfig, saveConfig, startHostServer,
  type HostInfo, type LinkState, type MachineConfig,
} from "./api";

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
    setIssues(await api<Issue[]>(base, `/api/projects/${key}/issues`));
  }, [base]);

  // Realtime: nối lại xong thì tải lại toàn bộ cho chắc.
  useEffect(() => connectEvents(base, (ev) => {
    if (ev.type === "hello" || ev.type === "presence") setOnline(ev.online);
    if (ev.type === "hello" || ev.type === "backup") setBackup(ev.backup);
    if (ev.type === "issue.upserted") {
      setIssues((list) => {
        if (list.length && list[0].projectId !== ev.issue.projectId) return list;
        const i = list.findIndex((x) => x.id === ev.issue.id);
        return i < 0 ? [...list, ev.issue] : list.map((x) => (x.id === ev.issue.id ? ev.issue : x));
      });
    }
  }, (s) => {
    setLink(s);
    if (s === "online") loadProjects().catch(() => {});
  }), [base, loadProjects]);

  useEffect(() => { if (active && link === "online") loadIssues(active).catch(() => {}); }, [active, link, loadIssues]);

  const project = projects.find((p) => p.key === active);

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

  const alert =
    hostErr ? `TRẠM CHỦ KHÔNG CHẠY ĐƯỢC – ${hostErr}`
    : link === "offline" ? (cfg.role === "host" ? "SERVER TRẠM CHỦ ĐANG KHỞI ĐỘNG LẠI…" : `MẤT KẾT NỐI TRẠM CHỦ ${cfg.hostAddress} – ĐANG THỬ LẠI`)
    : null;

  return (
    <div className="frame">
      <TitleBar tab={project ? `${project.name.split(" –")[0]} · Board` : undefined} />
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
              <div className={`it ${p.key === active ? "" : "click"}`} onClick={() => setActive(p.key)}>
                <span className="chev">{p.key === active ? "⌄" : "›"}</span>{p.name}
              </div>
              {p.key === active && (
                <>
                  <div className="it sub on">Board</div>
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
            <Board project={project} issues={issues} onMove={move} onCreate={create} />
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
        {hostInfo && <span title={hostInfo.log_file}>Dữ liệu: {hostInfo.data_dir}</span>}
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
const STATUS_COLOR: Record<IssueStatus, string> = { todo: "var(--grey)", doing: "var(--warn)", review: "var(--rev)", done: "var(--good)" };

function Board({ project, issues, onMove, onCreate }: {
  project: Project; issues: Issue[];
  onMove: (id: number, s: IssueStatus) => void; onCreate: (title: string) => void;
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
                {list.map((i) => <Card key={i.id} issue={i} />)}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}

function Card({ issue }: { issue: Issue }) {
  const late = lateDays(issue);
  return (
    <div className={`card ${late ? "late-card" : ""}`} draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", String(issue.id))}>
      <div className="key">{issue.key}</div>
      <div className="t">{issue.title}</div>
      <div className="row">
        {issue.tag && <span className="tag">{issue.tag}</span>}
        <div className="grow" />
        {late ? <span className="late">TRỄ {late} NGÀY</span> : issue.dueDate && issue.status !== "done" && <span className="due">{fmtDate(issue.dueDate)}</span>}
        {issue.assignee && <span className="av" style={avatarStyle(issue.assignee)}>{initials(issue.assignee)}</span>}
      </div>
    </div>
  );
}

// ================= tiện ích =================
function lateDays(i: Issue): number {
  if (!i.dueDate || i.status === "done") return 0;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = Math.round((today.getTime() - new Date(i.dueDate + "T00:00:00").getTime()) / 86_400_000);
  return d > 0 ? d : 0;
}
const fmtDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const initials = (n: string) => n.trim().split(/\s+/).slice(-1)[0].slice(0, 2).toUpperCase();
const AV = [["#4fc3dc", "#06222a"], ["#c4b5fd", "#1b1030"], ["#86efac", "#08210d"], ["#8b7cf6", "#15132a"], ["#fca5a5", "#2a0808"], ["#fcd34d", "#221a02"]];
function avatarStyle(n: string) {
  let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [bg, fg] = AV[h % AV.length];
  return { background: bg, color: fg };
}
