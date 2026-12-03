import { useState } from "react";
import { STATUS_LABEL, type ChecklistItem, type Issue } from "@app/shared";
import { STATUS_COLOR, STATUS_INK, fmtDateTime } from "../ui";

/** Khung chi tiết việc bên phải board: thông tin chính + checklist việc con. */
export function IssueDetail({ issue, items, onClose, onAdd, onToggle, onRename, onRemove }: {
  issue: Issue; items: ChecklistItem[] | undefined;
  onClose: () => void;
  onAdd: (text: string) => void;
  onToggle: (it: ChecklistItem) => void;
  onRename: (it: ChecklistItem, text: string) => void;
  onRemove: (it: ChecklistItem) => void;
}) {
  const [text, setText] = useState("");
  const total = items?.length ?? issue.checkTotal;
  const done = items ? items.filter((i) => i.done).length : issue.checkDone;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const due = issue.dueDate ? `${issue.dueDate.slice(8, 10)}/${issue.dueDate.slice(5, 7)}/${issue.dueDate.slice(0, 4)}` : "—";

  return (
    <aside className="detail idetail">
      <div className="dcard">
        <div className="row"><span className="key">{issue.key}</span><div className="grow" />
          <button className="xbtn" onClick={onClose} aria-label="Đóng chi tiết">✕</button></div>
        <h3>{issue.title}</h3>
        <div><span className="pill" style={{ background: STATUS_COLOR[issue.status], color: STATUS_INK[issue.status] }}>{STATUS_LABEL[issue.status]}</span></div>
        <div className="kv">
          <div>Người làm</div><div>{issue.assignee ?? "—"}</div>
          <div>Hạn</div><div>{due}</div>
          <div>Nhãn</div><div>{issue.tag ?? "—"}</div>
        </div>
      </div>

      <div className="dcard">
        <div className="row"><b>Việc con</b><div className="grow" />
          <span className={done === total && total ? "ok" : "muted"}>{done}/{total}{done === total && total ? " · XONG" : ""}</span></div>
        <div className="pbar"><i style={{ width: `${pct}%`, background: done === total && total ? "var(--good)" : "var(--acc)" }} /></div>
        <div className="checks">
          {items === undefined && <div className="muted">Đang tải…</div>}
          {items?.map((it) => <CheckRow key={it.id} it={it} onToggle={onToggle} onRename={onRename} onRemove={onRemove} />)}
        </div>
        <input className="inp" value={text} placeholder="VD: Đo lại tốc độ băng tải"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setText("");
            if (e.key === "Enter" && text.trim()) { onAdd(text.trim()); setText(""); }
          }} />
      </div>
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
      <button className="cbox" onClick={() => onToggle(it)} aria-label={it.done ? "Bỏ đánh dấu" : "Đánh dấu xong"}>{it.done ? "✓" : ""}</button>
      <div className="grow">
        {edit !== null ? (
          <input className="inp" autoFocus value={edit} onChange={(e) => setEdit(e.target.value)} onBlur={save}
            onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEdit(null); }} />
        ) : (
          <div className="ctext" onDoubleClick={() => setEdit(it.text)}>{it.text}</div>
        )}
        {it.done && it.doneBy && <div className="cmeta">{it.doneBy} · {it.doneAt ? fmtDateTime(it.doneAt) : ""}</div>}
      </div>
      <button className="xbtn del" onClick={() => onRemove(it)} aria-label="Xóa việc con">✕</button>
    </div>
  );
}
