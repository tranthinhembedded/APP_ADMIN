import { useEffect, useMemo, useRef, useState } from "react";
import {
  ERROR_SEVERITIES, SEVERITY_LABEL,
  type Activity, type ErrorLog, type ErrorPatch, type ErrorSeverity, type Issue, type NewErrorLog, type Project,
} from "@app/shared";
import { can } from "../api";
import { IconCheck, IconClose, IconPlus, IconSearch, IconTrash } from "../icons";
import { SEVERITY_COLOR, TONE_PILL, avatarStyle, fmtDateTime, initials } from "../ui";
import { activityText } from "./ActivityView";

type Filter = "open" | "fixed" | "all";

const foldVi = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();

export function ErrorLogView({ project, errors, issues, activity, members = [], focusId, onCreate, onPatch, onDelete }: {
  project: Project; errors: ErrorLog[]; issues: Issue[]; activity: Activity[]; members?: string[]; focusId?: number | null;
  onCreate: (e: NewErrorLog) => Promise<ErrorLog | null>;
  onPatch: (id: number, p: ErrorPatch) => void;
  onDelete?: (id: number) => Promise<void>;
}) {
  const [filter, setFilter] = useState<Filter>("open");
  const [q, setQ] = useState("");
  const [sevFilter, setSevFilter] = useState<"" | ErrorSeverity>("");
  const [selId, setSelId] = useState<number | null>(focusId ?? null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setQ("");
    setSevFilter("");
  }, [project.key]);

  useEffect(() => {
    if (focusId == null) return;
    setSelId(focusId);
    setCreating(false);
    const e = errors.find((x) => x.id === focusId);
    if (e && e.status === "fixed") setFilter("all");
  }, [focusId, errors]);

  const open = errors.filter((e) => e.status === "open").length;
  const list = useMemo(() => {
    const f = foldVi(q.trim());
    return errors.filter((e) => {
      if (filter !== "all" && e.status !== filter) return false;
      if (sevFilter && e.severity !== sevFilter) return false;
      if (f) {
        const hay = foldVi([e.key, e.title, e.symptom, e.cause, e.fix, e.reporter, e.assignee ?? ""].join(" "));
        if (!hay.includes(f)) return false;
      }
      return true;
    });
  }, [errors, filter, sevFilter, q]);

  const sel = errors.find((e) => e.id === selId) ?? null;
  const hasSearch = Boolean(q.trim() || sevFilter);

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Error log</b></div>
      <div className="ph">
        <div><h2>Error log</h2><div className="muted num">{open} đang mở · {errors.length - open} đã xử lý</div></div>
        <div className="grow" />
        <div className="seg">
          {([["open", "Đang mở"], ["fixed", "Đã xử lý"], ["all", "Tất cả"]] as const).map(([f, l]) => (
            <div key={f} className={`click ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>{l}</div>
          ))}
        </div>
        <button className="btnp" disabled={!can("error.edit")} onClick={() => { setCreating(true); setSelId(null); }}><IconPlus size={15} />Ghi lỗi</button>
      </div>
      <div className="err-filter" role="search" aria-label="Tìm và lọc lỗi">
        <div className="bf-search">
          <IconSearch size={13} />
          <input
            value={q}
            placeholder="Tìm lỗi theo mã, tiêu đề, hiện tượng, nguyên nhân, người xử lý…"
            aria-label="Tìm lỗi"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setQ(""); }}
          />
          {q && <button type="button" className="xbtn" aria-label="Xóa từ khóa" onClick={() => setQ("")}><IconClose size={11} /></button>}
        </div>
        <select
          className="bf-sel"
          aria-label="Lọc theo mức độ lỗi"
          value={sevFilter}
          onChange={(e) => setSevFilter(e.target.value as "" | ErrorSeverity)}
        >
          <option value="">Tất cả mức độ</option>
          {ERROR_SEVERITIES.map((s) => (
            <option key={s} value={s}>{SEVERITY_LABEL[s]}</option>
          ))}
        </select>
        {hasSearch && (
          <button type="button" className="btn2" style={{ height: 30, padding: "0 10px" }} onClick={() => { setQ(""); setSevFilter(""); }}>
            Xóa lọc
          </button>
        )}
      </div>
      <div className="split">
        <div className="tbl">
          <div className="tr th"><div>MÃ</div><div>MỨC ĐỘ</div><div>LỖI</div><div>TRẠNG THÁI</div><div title="Người xử lý / Người ghi">NGƯỜI</div><div>THỜI GIAN</div></div>
          <div className="tbody">
            {list.map((e) => {
              const person = e.assignee || e.reporter;
              const tip = e.assignee ? `Người xử lý: ${e.assignee} (Ghi bởi ${e.reporter})` : `Ghi bởi ${e.reporter}`;
              return (
                <div key={e.id} className={`tr click ${e.id === selId ? "on" : ""}`} onClick={() => { setSelId(e.id); setCreating(false); }}>
                  <div className="key">{e.key}</div>
                  <div><Sev s={e.severity} /></div>
                  <div className="wrap">
                    <div>{e.title}</div>
                    {e.assignee && <div className="muted sm">Xử lý: {e.assignee}</div>}
                  </div>
                  <div><Stat e={e} /></div>
                  <div title={tip}><span className="av sm" style={avatarStyle(person)}>{initials(person)}</span></div>
                  <div className="muted num">{fmtDateTime(e.createdAt)}</div>
                </div>
              );
            })}
            {!list.length && (
              <div className="empty-row">
                {hasSearch ? "Không có lỗi nào khớp bộ lọc" : filter === "open" ? "Không có lỗi đang mở" : "Chưa có lỗi nào"}
              </div>
            )}
          </div>
        </div>
        <aside className="detail">
          {creating ? (
            <NewError issues={issues} members={members} onCancel={() => setCreating(false)}
              onSubmit={async (input) => { const e = await onCreate(input); if (e) { setCreating(false); setFilter("open"); setSelId(e.id); } }} />
          ) : sel ? (
            <ErrorDetail
              key={sel.id}
              e={sel}
              issues={issues}
              members={members}
              history={activity.filter((a) => a.targetKey === sel.key)}
              onPatch={(p) => onPatch(sel.id, p)}
              onDelete={onDelete ? async () => { await onDelete(sel.id); setSelId(null); } : undefined}
            />
          ) : (
            <div className="empty">Chọn một lỗi để xem chi tiết</div>
          )}
        </aside>
      </div>
    </>
  );
}

const Sev = ({ s }: { s: ErrorSeverity }) => (
  <span className="sev" style={{ color: SEVERITY_COLOR[s] }}><i className="dot" style={{ background: SEVERITY_COLOR[s] }} />{SEVERITY_LABEL[s]}</span>
);
const Stat = ({ e }: { e: ErrorLog }) =>
  e.status === "open"
    ? <span className="pill" style={TONE_PILL.bad}>Đang mở</span>
    : <span className="pill" style={TONE_PILL.good}>Đã xử lý</span>;

function SevPicker({ value, onChange }: { value: ErrorSeverity; onChange: (s: ErrorSeverity) => void }) {
  return (
    <div className="sevpick">
      {ERROR_SEVERITIES.map((s) => (
        <button key={s} type="button" className={value === s ? "on" : ""}
          style={value === s ? { borderColor: SEVERITY_COLOR[s], color: SEVERITY_COLOR[s] } : undefined}
          onClick={() => onChange(s)}>{SEVERITY_LABEL[s]}</button>
      ))}
    </div>
  );
}

function IssuePicker({ value, issues, onChange }: { value: string | null; issues: Issue[]; onChange: (k: string | null) => void }) {
  return (
    <select className="inp" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Không gắn việc nào</option>
      {issues.map((i) => <option key={i.id} value={i.key}>{i.key} · {i.title}</option>)}
    </select>
  );
}

function AssigneePicker({ value, members, onChange }: { value: string | null; members: string[]; onChange: (m: string | null) => void }) {
  const opts = value && !members.includes(value) ? [value, ...members] : members;
  return (
    <select className="inp" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Chưa gán người xử lý</option>
      {opts.map((m) => <option key={m} value={m}>{m}</option>)}
    </select>
  );
}

function NewError({ issues, members, onSubmit, onCancel }: { issues: Issue[]; members: string[]; onSubmit: (e: NewErrorLog) => void; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [symptom, setSymptom] = useState("");
  const [severity, setSeverity] = useState<ErrorSeverity>("medium");
  const [issueKey, setIssueKey] = useState<string | null>(null);
  const [assignee, setAssignee] = useState<string | null>(null);
  return (
    <div className="dform">
      <h3>Ghi lỗi mới</h3>
      <label>Lỗi<input className="inp" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="VD: Camera 2 mất frame khi băng tải chạy nhanh" /></label>
      <label>Hiện tượng<textarea className="inp" rows={4} value={symptom} onChange={(e) => setSymptom(e.target.value)} placeholder="VD: Đếm thiếu 3/2000 sản phẩm lúc 14:20, log báo timeout" /></label>
      <label>Mức độ<SevPicker value={severity} onChange={setSeverity} /></label>
      <label>Người xử lý<AssigneePicker value={assignee} members={members} onChange={setAssignee} /></label>
      <label>Việc liên quan<IssuePicker value={issueKey} issues={issues} onChange={setIssueKey} /></label>
      <div className="row" style={{ gap: 10, marginTop: 4 }}>
        <button className="btnp big grow" disabled={!title.trim()} onClick={() => onSubmit({ title: title.trim(), symptom: symptom.trim(), severity, issueKey, assignee })}>Ghi lỗi</button>
        <button className="btn2" onClick={onCancel}>Hủy</button>
      </div>
    </div>
  );
}

/** Ô chữ tự lưu khi rời ô; người khác sửa thì cập nhật, trừ lúc mình đang gõ. */
function AutoText({ value, placeholder, rows, onSave }: { value: string; placeholder: string; rows: number; onSave: (v: string) => void }) {
  const [v, setV] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setV(value); }, [value]);
  return (
    <textarea className="inp" rows={rows} value={v} placeholder={placeholder}
      onFocus={() => (focused.current = true)}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { focused.current = false; if (v.trim() !== value) onSave(v.trim()); }} />
  );
}

function ErrorDetail({ e, issues, members, history, onPatch, onDelete }: {
  e: ErrorLog; issues: Issue[]; members: string[]; history: Activity[];
  onPatch: (p: ErrorPatch) => void;
  onDelete?: () => Promise<void>;
}) {
  const [confirmDel, setConfirmDel] = useState(false);
  const [deleting, setDeleting] = useState(false);
  return (
    <div className="dform">
      <div className="row"><span className="key">{e.key}</span><div className="grow" /><Stat e={e} /></div>
      <h3>{e.title}</h3>
      <label>Mức độ<SevPicker value={e.severity} onChange={(s) => s !== e.severity && onPatch({ severity: s })} /></label>
      <label>Người xử lý<AssigneePicker value={e.assignee ?? null} members={members} onChange={(assignee) => onPatch({ assignee })} /></label>
      <label>Hiện tượng<AutoText rows={3} value={e.symptom} placeholder="VD: Đếm thiếu 3/2000 sản phẩm" onSave={(symptom) => onPatch({ symptom })} /></label>
      <label>Nguyên nhân<AutoText rows={3} value={e.cause} placeholder="VD: Exposure 8 ms quá dài khi băng tải 1,2 m/s" onSave={(cause) => onPatch({ cause })} /></label>
      <label>Cách xử lý<AutoText rows={3} value={e.fix} placeholder="VD: Giảm exposure còn 3 ms, tăng gain 6 dB" onSave={(fix) => onPatch({ fix })} /></label>
      <label>Việc liên quan<IssuePicker value={e.issueKey} issues={issues} onChange={(issueKey) => onPatch({ issueKey })} /></label>
      <div className="kv">
        <div>Người ghi</div><div>{e.reporter}</div>
        <div>Người xử lý</div><div>{e.assignee || <span className="muted">Chưa gán</span>}</div>
        <div>Ghi lúc</div><div className="num">{fmtDateTime(e.createdAt)}</div>
        {e.fixedAt && <><div>Xử lý xong</div><div className="num">{fmtDateTime(e.fixedAt)}</div></>}
      </div>
      <div className="dfoot" style={{ gap: 8 }}>
        {e.status === "open"
          ? <button className="btng big grow" disabled={!can("error.edit")} onClick={() => onPatch({ status: "fixed" })}><IconCheck size={16} />Đã xử lý</button>
          : <button className="btn2 big grow" disabled={!can("error.edit")} onClick={() => onPatch({ status: "open" })}>Mở lại lỗi</button>}
        {onDelete && (
          confirmDel ? (
            <>
              <button
                type="button"
                className="btnbad"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  try { await onDelete(); } finally { setDeleting(false); setConfirmDel(false); }
                }}
              >
                {deleting ? "Đang xóa…" : "Xác nhận xóa"}
              </button>
              <button type="button" className="btn2" disabled={deleting} onClick={() => setConfirmDel(false)}>Hủy</button>
            </>
          ) : (
            <button
              type="button"
              className="btn2"
              disabled={!can("error.edit")}
              title="Xóa lỗi này"
              onClick={() => setConfirmDel(true)}
            >
              <IconTrash size={14} />Xóa
            </button>
          )
        )}
      </div>
      {history.length > 0 && (
        <div className="hist">
          <div className="muted">Nhật ký của lỗi này</div>
          {history.map((a) => <div key={a.id} className="hrow"><span className="muted num">{fmtDateTime(a.createdAt)}</span> {a.actor} {activityText(a)}</div>)}
        </div>
      )}
    </div>
  );
}
