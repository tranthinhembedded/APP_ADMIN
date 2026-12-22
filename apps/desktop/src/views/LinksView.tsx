import { useEffect, useMemo, useState } from "react";
import { foldVi, LINK_GROUP_MAX, LINK_NOTE_MAX, LINK_TITLE_MAX, normalizeLinkUrl, type LinkPatch, type NewLink, type Project, type ProjectLink } from "@app/shared";
import { can } from "../api";
import { IconClose, IconCopy, IconEdit, IconExternal, IconFolder, IconPin, IconPlus, IconSearch } from "../icons";
import { avatarStyle, fmtDateTime, initials } from "../ui";

const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
const EMPTY = { url: "", title: "", group: "", note: "" };

export function LinksView({ project, links, focusId, onAdd, onUpdate, onDelete, onOpen, onFlash }: {
  project: Project; links: ProjectLink[]; focusId: number | null;
  onAdd: (l: NewLink) => Promise<boolean>;
  onUpdate: (id: number, p: LinkPatch) => Promise<boolean>;
  onDelete: (id: number) => void;
  onOpen: (url: string) => void;
  onFlash: (m: string, ok?: boolean) => void;
}) {
  const [form, setForm] = useState(EMPTY);
  const [editId, setEditId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [group, setGroup] = useState("__all__");
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const editable = can("doc.edit");

  useEffect(() => { setForm(EMPTY); setEditId(null); setQ(""); setGroup("__all__"); }, [project.key]);
  useEffect(() => {
    if (focusId == null) return;
    setQ(""); setGroup("__all__");
    window.setTimeout(() => document.getElementById(`link-${focusId}`)?.scrollIntoView({ block: "center" }), 50);
  }, [focusId]);

  const groups = useMemo(() => [...new Set(links.map((l) => l.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, "vi")), [links]);
  const visible = useMemo(() => {
    const s = foldVi(q.trim());
    return links.filter((l) => (group === "__all__" || l.group === group) && (!s || foldVi(`${l.title} ${l.url} ${l.group} ${l.note}`).includes(s)));
  }, [links, q, group]);

  const urlOk = normalizeLinkUrl(form.url) != null;
  const submit = async () => {
    if (!urlOk || busy) return;
    setBusy(true);
    const body = { url: form.url, title: form.title.trim(), group: form.group, note: form.note };
    const ok = editId != null
      ? await onUpdate(editId, body.title ? body : { ...body, title: undefined })
      : await onAdd({ ...body, group: body.group || (group !== "__all__" ? group : "") });
    setBusy(false);
    if (ok) { setForm(EMPTY); setEditId(null); }
  };
  const startEdit = (l: ProjectLink) => { setEditId(l.id); setForm({ url: l.url, title: l.title, group: l.group, note: l.note }); };
  const copy = (url: string) => void navigator.clipboard?.writeText(url).then(() => onFlash("Đã chép địa chỉ", true), () => onFlash("Không chép được"));

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Liên kết</b></div>
      <div className="ph">
        <div>
          <h2>Liên kết</h2>
          <div className="muted num">{visible.length}{visible.length !== links.length ? `/${links.length}` : ""} liên kết</div>
        </div>
      </div>

      {editable && (
        <form className="row" style={{ gap: 8, marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <input className="inp" style={{ flex: "2 1 0", minWidth: 0 }} value={form.url} autoFocus={editId != null}
            placeholder="Dán địa chỉ, VD: https://www.st.com/…" aria-label="Địa chỉ liên kết"
            onChange={(e) => setForm({ ...form, url: e.target.value })} />
          <input className="inp" style={{ flex: "1 1 0", minWidth: 0 }} value={form.title} maxLength={LINK_TITLE_MAX}
            placeholder={editId != null ? "Tên liên kết" : "Tên (trống: tự lấy)"} aria-label="Tên liên kết"
            onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <input className="inp" style={{ flex: "0 1 170px", minWidth: 0 }} value={form.group} maxLength={LINK_GROUP_MAX} list="link-groups"
            placeholder="Nhóm, VD: Mua hàng" aria-label="Nhóm"
            onChange={(e) => setForm({ ...form, group: e.target.value })} />
          <datalist id="link-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
          <input className="inp" style={{ flex: "1 1 0", minWidth: 0 }} value={form.note} maxLength={LINK_NOTE_MAX}
            placeholder="Ghi chú ngắn" aria-label="Ghi chú"
            onChange={(e) => setForm({ ...form, note: e.target.value })} />
          <button className="btnp" type="submit" disabled={!urlOk || busy}>
            {editId != null ? "Lưu" : <><IconPlus size={15} />{busy ? "Đang lấy tên trang…" : "Thêm"}</>}
          </button>
          {editId != null && <button className="btn2" type="button" onClick={() => { setEditId(null); setForm(EMPTY); }}>Hủy</button>}
        </form>
      )}

      <div className="file-bar" role="search" aria-label="Tìm và lọc liên kết">
        <div className="bf-search">
          <IconSearch size={13} />
          <input value={q} placeholder="Tìm theo tên, địa chỉ, nhóm, ghi chú…" aria-label="Tìm liên kết"
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setQ(""); }} />
          {q && <button type="button" className="xbtn" aria-label="Xóa từ khóa" onClick={() => setQ("")}><IconClose size={11} /></button>}
        </div>
        {groups.length > 0 && (
          <div className="file-folders">
            <button type="button" className={`ff-chip ${group === "__all__" ? "on" : ""}`} onClick={() => setGroup("__all__")}>Tất cả ({links.length})</button>
            {groups.map((g) => (
              <button key={g} type="button" className={`ff-chip ${group === g ? "on" : ""}`} onClick={() => setGroup(g)}>
                <IconFolder size={12} />{g} ({links.filter((l) => l.group === g).length})
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="tbl">
        <div className="tr th ftr"><div>TÊN</div><div>NHÓM</div><div>GHIM</div><div /><div>THỜI GIAN</div><div /></div>
        <div className="tbody">
          {visible.map((l) => (
            <div key={l.id} id={`link-${l.id}`} className="tr ftr">
              <div className="wrap">
                <a href={l.url} onClick={(e) => { e.preventDefault(); onOpen(l.url); }} title={l.url}><b>{l.title}</b></a>
                <div className="muted sm">{host(l.url)}{l.note ? ` · ${l.note}` : ""}</div>
              </div>
              <div className="muted sm">{l.group || "—"}</div>
              <div>
                <button className="xbtn" disabled={!editable} aria-label={l.pinned ? "Bỏ ghim" : "Ghim lên đầu"} title={l.pinned ? "Bỏ ghim" : "Ghim lên đầu"}
                  style={l.pinned ? { color: "var(--warn)" } : undefined} onClick={() => void onUpdate(l.id, { pinned: !l.pinned })}>
                  <IconPin size={14} />
                </button>
              </div>
              <div title={l.createdBy}><span className="av sm" style={avatarStyle(l.createdBy)}>{initials(l.createdBy)}</span></div>
              <div className="muted num">{fmtDateTime(l.createdAt)}</div>
              <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                {confirmId === l.id ? (
                  <><button className="btnbad" onClick={() => { onDelete(l.id); setConfirmId(null); }}>Xóa</button>
                    <button className="btn2" onClick={() => setConfirmId(null)}>Hủy</button></>
                ) : (
                  <><button className="xbtn" aria-label="Mở" title="Mở" onClick={() => onOpen(l.url)}><IconExternal size={14} /></button>
                    <button className="xbtn" aria-label="Chép địa chỉ" title="Chép địa chỉ" onClick={() => copy(l.url)}><IconCopy size={14} /></button>
                    <button className="xbtn" disabled={!editable} aria-label="Sửa" title="Sửa" onClick={() => startEdit(l)}><IconEdit size={14} /></button>
                    <button className="xbtn" disabled={!editable} aria-label="Xóa" title="Xóa" onClick={() => setConfirmId(l.id)}><IconClose size={14} /></button></>
                )}
              </div>
            </div>
          ))}
          {!visible.length && <div className="empty-row">{links.length ? "Không có liên kết phù hợp bộ lọc" : "Chưa có liên kết. Dán địa chỉ vào ô phía trên để lưu"}</div>}
        </div>
      </div>
    </>
  );
}
