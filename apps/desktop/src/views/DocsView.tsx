import { useEffect, useRef, useState } from "react";
import type { Doc, DocPatch, Project } from "@app/shared";
import { IconDownload, IconPlus, IconTrash } from "../icons";
import { Markdown, toggleTaskLine } from "../markdown";
import { fmtDateTime } from "../ui";

function safeFileName(raw: string): string {
  return raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, 80) || "tai-lieu";
}

function downloadMarkdown(title: string, body: string): string {
  const cleanTitle = title.trim();
  const content = cleanTitle && !body.trimStart().startsWith(`# ${cleanTitle}`)
    ? `# ${cleanTitle}\n\n${body}`
    : body;
  const filename = `${safeFileName(cleanTitle)}.md`;
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  return filename;
}

const TEMPLATE = `# Mục đích

# Thông số
| Thông số | Giá trị | Ghi chú |
|---|---|---|
|  |  |  |

# Các bước
- [ ] Bước 1
- [ ] Bước 2
`;

export function DocsView({ project, docs, me, focusId, onCreate, onPatch, onDelete, onLink, onFlash }: {
  project: Project; docs: Doc[]; me: string; focusId?: number | null;
  onCreate: (title: string, body: string) => Promise<Doc | null>;
  onPatch: (id: number, p: DocPatch) => Promise<boolean>;
  onDelete: (id: number) => void;
  onLink: (url: string) => void;
  onFlash?: (msg: string, ok?: boolean) => void;
}) {
  const [selId, setSelId] = useState<number | null>(focusId ?? docs[0]?.id ?? null);
  const [newTitle, setNewTitle] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [createdId, setCreatedId] = useState<number | null>(null); // trang vừa tạo thì mở thẳng chế độ Sửa
  const sel = docs.find((d) => d.id === selId) ?? null;
  useEffect(() => { if (focusId != null) setSelId(focusId); }, [focusId]);
  useEffect(() => { if (selId == null && docs.length) setSelId(docs[0].id); }, [docs, selId]);
  const list = docs.filter((d) => !q.trim() || (d.title + " " + d.body).toLowerCase().includes(q.trim().toLowerCase()));

  const create = async () => {
    const t = newTitle?.trim();
    if (!t) return;
    const d = await onCreate(t, TEMPLATE);
    if (d) { setNewTitle(null); setCreatedId(d.id); setSelId(d.id); }
  };

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Tài liệu</b></div>
      <div className="split">
        <aside className="doclist">
          <div className="row" style={{ gap: 8 }}>
            <input className="inp grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Lọc tài liệu…" />
            <button className="btnp" onClick={() => setNewTitle("")}><IconPlus size={15} />Mới</button>
          </div>
          {newTitle !== null && (
            <input className="inp" autoFocus value={newTitle} placeholder="VD: Hướng dẫn lắp đặt"
              onChange={(e) => setNewTitle(e.target.value)} onBlur={() => !newTitle.trim() && setNewTitle(null)}
              onKeyDown={(e) => { if (e.key === "Enter") void create(); if (e.key === "Escape") setNewTitle(null); }} />
          )}
          <div className="dlist">
            {list.map((d) => (
              <div key={d.id} className={`ditem click ${d.id === selId ? "on" : ""}`} onClick={() => setSelId(d.id)}>
                <div className="wrap" style={{ fontWeight: d.id === selId ? 600 : 500 }}>{d.title}</div>
                <div className="muted sm num">{d.updatedBy} · {fmtDateTime(d.updatedAt)}</div>
              </div>
            ))}
            {!docs.length && newTitle === null && <div className="empty-row">Chưa có tài liệu</div>}
          </div>
        </aside>
        {sel ? <DocEditor key={sel.id} doc={sel} me={me} fresh={sel.id === createdId} onPatch={(p) => onPatch(sel.id, p)} onDelete={() => { onDelete(sel.id); setSelId(null); }} onLink={onLink} onFlash={onFlash} />
          : <div className="docpane"><div className="empty">Chọn hoặc tạo một tài liệu</div></div>}
      </div>
    </>
  );
}

function DocEditor({ doc, me, fresh, onPatch, onDelete, onLink, onFlash }: {
  doc: Doc; me: string; fresh: boolean; onPatch: (p: DocPatch) => Promise<boolean>; onDelete: () => void; onLink: (url: string) => void;
  onFlash?: (msg: string, ok?: boolean) => void;
}) {
  const [mode, setMode] = useState<"view" | "edit">(fresh || !doc.body.trim() ? "edit" : "view");
  const [title, setTitle] = useState(doc.title);
  const [body, setBody] = useState(doc.body);
  const [state, setState] = useState<"saved" | "dirty" | "saving">("saved");
  const [confirmDel, setConfirmDel] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const editing = mode === "edit" && state !== "saved";
  useEffect(() => { if (fresh) setMode("edit"); }, [fresh]);

  // Người khác sửa: cập nhật ngay nếu mình không đang gõ dở.
  useEffect(() => { if (!editing) { setBody(doc.body); setTitle(doc.title); } }, [doc.body, doc.title]); // eslint-disable-line react-hooks/exhaustive-deps
  const otherEdited = editing && doc.updatedBy !== me && doc.body !== body;

  const save = async (p: DocPatch) => {
    window.clearTimeout(timer.current);
    setState("saving");
    setState((await onPatch(p)) ? "saved" : "dirty");
  };
  const change = (v: string) => {
    setBody(v); setState("dirty");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save({ body: v }), 1200); // gõ xong 1,2 s thì tự lưu
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return (
    <div className="docpane">
      <div className="row" style={{ gap: 10 }}>
        <input className="dtitle grow" value={title} onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title.trim() !== doc.title && void save({ title: title.trim() })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        <div className="seg">
          <div className={`click ${mode === "view" ? "on" : ""}`} onClick={() => { if (state === "dirty") void save({ body }); setMode("view"); }}>Xem</div>
          <div className={`click ${mode === "edit" ? "on" : ""}`} onClick={() => setMode("edit")}>Sửa</div>
        </div>
        <button
          className="btn2"
          title="Xuất tài liệu ra file Markdown (.md)"
          onClick={() => {
            const name = downloadMarkdown(title || doc.title, body);
            onFlash?.(`Đã xuất ${name}`, true);
          }}
        >
          <IconDownload size={14} />Xuất .md
        </button>
        {confirmDel
          ? <><button className="btnbad" onClick={onDelete}>Xác nhận xóa</button><button className="btn2" onClick={() => setConfirmDel(false)}>Hủy</button></>
          : <button className="btn2" onClick={() => setConfirmDel(true)}><IconTrash size={14} />Xóa</button>}
      </div>
      <div className="muted sm num">
        {state === "saving" ? "Đang lưu…" : state === "dirty" ? "Chưa lưu" : `Đã lưu · ${doc.updatedBy} sửa lúc ${fmtDateTime(doc.updatedAt)}`}
        {otherEdited && <b style={{ color: "var(--warn)" }}> · {doc.updatedBy} vừa sửa trang này, bản của bạn sẽ ghi đè khi lưu</b>}
      </div>
      {mode === "edit" ? (
        <textarea className="inp mdedit" value={body} onChange={(e) => change(e.target.value)} onBlur={() => state === "dirty" && void save({ body })}
          placeholder={"VD:\n# Bước 1\n- [ ] Cấp nguồn 24 V\n| Thông số | Giá trị |\n|---|---|\n| Exposure | 3 ms |"} />
      ) : (
        <div className="mdview">
          {body.trim() ? <Markdown text={body} onLink={onLink} onToggle={(line) => { const v = toggleTaskLine(body, line); setBody(v); void save({ body: v }); }} />
            : <div className="empty-row">Trang trống</div>}
        </div>
      )}
    </div>
  );
}
