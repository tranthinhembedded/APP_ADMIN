import { useEffect, useState } from "react";
import { ISSUE_STATUSES, STATUS_LABEL, type ChecklistItem, type Issue, type IssueCode, type IssuePatch, type IssueStatus } from "@app/shared";
import { code } from "../api";
import { IconCheck, IconClose, IconGitBranch, IconGitCommit } from "../icons";
import { STATUS_COLOR, STATUS_PILL, fmtDateTime, fmtRelativeTime } from "../ui";

/** Khung chi tiết việc bên phải board/timeline: đổi trạng thái 1 chạm, thông tin chính, checklist và Mã nguồn liên quan. */
export function IssueDetail({ issue, items, base, repoRev, members = [], onClose, onPatch, onAdd, onToggle, onRename, onRemove, onOpenCode }: {
  issue: Issue; items: ChecklistItem[] | undefined;
  base?: string;
  repoRev?: number;
  members?: string[];
  onClose: () => void;
  onPatch: (p: IssuePatch) => void;
  onAdd: (text: string) => void;
  onToggle: (it: ChecklistItem) => void;
  onRename: (it: ChecklistItem, text: string) => void;
  onRemove: (it: ChecklistItem) => void;
  onOpenCode?: (repoId: number, commitSha?: string, ref?: string) => void;
}) {
  const [text, setText] = useState("");
  const [issueCode, setIssueCode] = useState<IssueCode | null | undefined>(undefined);
  const total = items?.length ?? issue.checkTotal;
  const done = items ? items.filter((i) => i.done).length : issue.checkDone;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const assigneeOpts = issue.assignee && !members.includes(issue.assignee) ? [issue.assignee, ...members] : members;

  useEffect(() => {
    if (!base) { setIssueCode(null); return; }
    let alive = true;
    setIssueCode(undefined);
    code.issueCode(base, issue.id)
      .then((d) => { if (alive) setIssueCode(d); })
      .catch(() => { if (alive) setIssueCode(null); });
    return () => { alive = false; };
  }, [base, issue.id, repoRev]);

  return (
    <aside className="detail idetail">
      <div className="dcard">
        <div className="row">
          <span className="key">{issue.key}</span>
          <span className="pill" style={STATUS_PILL[issue.status]}>{STATUS_LABEL[issue.status]}</span>
          <div className="grow" />
          <button className="xbtn" onClick={onClose} aria-label="Đóng chi tiết"><IconClose size={15} /></button>
        </div>
        <h3>{issue.title}</h3>
        <div className="statpick" role="group" aria-label="Đổi trạng thái">
          {ISSUE_STATUSES.map((s: IssueStatus) => {
            const active = issue.status === s;
            return (
              <button key={s} className={active ? "on" : ""}
                style={active ? { borderColor: STATUS_COLOR[s], boxShadow: `inset 0 0 0 1px ${STATUS_COLOR[s]}` } : undefined}
                onClick={() => !active && onPatch({ status: s })}>
                <i className="dot" style={{ background: STATUS_COLOR[s] }} />{STATUS_LABEL[s]}
              </button>
            );
          })}
        </div>
        <div className="kv kvin">
          <div>Phân công</div>
          <select
            className="inp"
            aria-label="Phân công"
            value={issue.assignee ?? ""}
            onChange={(e) => onPatch({ assignee: e.target.value || null })}
          >
            <option value="">Chưa phân công</option>
            {assigneeOpts.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
          <div>Bắt đầu</div><input type="date" className="inp" value={issue.startDate ?? ""} max={issue.dueDate ?? undefined}
            onChange={(e) => onPatch({ startDate: e.target.value || null })} />
          <div>Hạn</div><input type="date" className="inp" value={issue.dueDate ?? ""} min={issue.startDate ?? undefined}
            onChange={(e) => onPatch({ dueDate: e.target.value || null })} />
          <div>Nhãn</div><TextField value={issue.tag} placeholder="VD: Firmware" onSave={(v) => onPatch({ tag: v })} />
        </div>
      </div>

      <div className="dcard">
        <div className="row">
          <b>Việc con</b>
          <div className="grow" />
          <span className={done === total && total ? "ok num" : "muted num"}>
            {done}/{total}{done === total && total ? " · Xong" : ""}
          </span>
        </div>
        <div className="pbar"><i style={{ width: `${pct}%`, background: done === total && total ? "var(--good)" : "var(--acc)" }} /></div>
        <div className="checks">
          {items === undefined && <div className="muted">Đang tải…</div>}
          {items?.map((it) => <CheckRow key={it.id} it={it} onToggle={onToggle} onRename={onRename} onRemove={onRemove} />)}
        </div>
        <input className="inp" value={text} placeholder="+ Thêm việc con"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setText("");
            if (e.key === "Enter" && text.trim()) { onAdd(text.trim()); setText(""); }
          }} />
      </div>

      {base && (
        <div className="dcard">
          <div className="row">
            <b>Mã nguồn</b>
            <div className="grow" />
            {issueCode && (
              <span className="muted num sm">
                {issueCode.commits.length} commit{issueCode.branches.length ? ` · ${issueCode.branches.length} nhánh` : ""}
              </span>
            )}
          </div>
          {issueCode === undefined ? (
            <div className="muted sm">Đang tải…</div>
          ) : !issueCode || (issueCode.commits.length === 0 && issueCode.branches.length === 0) ? (
            <div className="muted sm">Chưa có commit hay nhánh nào nhắc tới {issue.key}</div>
          ) : (
            <div className="icode-list">
              {issueCode.branches.map((b) => (
                <button
                  key={`br:${b.repoId}:${b.branch.name}`}
                  className="icode-row"
                  onClick={() => onOpenCode?.(b.repoId, b.branch.sha, b.branch.name)}
                >
                  <div className="icode-head">
                    <IconGitBranch size={13} />
                    <span className="ref-tag branch">{b.branch.name}</span>
                    <span className="icode-repo ell">{b.repoName}</span>
                  </div>
                  <div className="icode-subj ell">{b.branch.subject}</div>
                </button>
              ))}
              {issueCode.commits.map((c) => (
                <button
                  key={`cm:${c.repoId}:${c.commit.sha}`}
                  className="icode-row"
                  onClick={() => onOpenCode?.(c.repoId, c.commit.sha)}
                >
                  <div className="icode-head">
                    <IconGitCommit size={13} />
                    <span className="icode-sha">{c.commit.shortSha}</span>
                    <span className="icode-repo ell">{c.repoName}</span>
                    <span className="grow" />
                    <span className="icode-meta num" title={fmtDateTime(c.commit.date)}>{fmtRelativeTime(c.commit.date)}</span>
                  </div>
                  <div className="icode-subj ell">{c.commit.subject}</div>
                  <div className="icode-meta">{c.commit.author}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

function CheckRow({ it, onToggle, onRename, onRemove }: {
  it: ChecklistItem; onToggle: (it: ChecklistItem) => void; onRename: (it: ChecklistItem, t: string) => void; onRemove: (it: ChecklistItem) => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const save = () => { if (edit !== null && edit.trim() && edit.trim() !== it.text) onRename(it, edit.trim()); setEdit(null); };
  return (
    <div className={`crow ${it.done ? "done" : ""}`}>
      <button className="cbox" onClick={() => onToggle(it)} aria-label={it.done ? "Bỏ đánh dấu" : "Đánh dấu xong"}>
        {it.done && <IconCheck size={13} />}
      </button>
      <div className="grow">
        {edit !== null ? (
          <input className="inp" autoFocus value={edit} onChange={(e) => setEdit(e.target.value)} onBlur={save}
            onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEdit(null); }} />
        ) : (
          <div className="ctext" onDoubleClick={() => setEdit(it.text)}>{it.text}</div>
        )}
        {it.done && it.doneBy && <div className="cmeta">{it.doneBy} · {it.doneAt ? fmtDateTime(it.doneAt) : ""}</div>}
      </div>
      <button className="xbtn del" onClick={() => onRemove(it)} aria-label="Xóa việc con"><IconClose size={13} /></button>
    </div>
  );
}

/** Ô chữ lưu khi rời ô hoặc Enter; trống = bỏ giá trị. */
function TextField({ value, placeholder, onSave }: { value: string | null; placeholder: string; onSave: (v: string | null) => void }) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  const save = () => { const t = v.trim() || null; if (t !== value) onSave(t); };
  return <input className="inp" value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={save}
    onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}
