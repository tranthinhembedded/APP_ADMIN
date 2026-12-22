import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { DOC_IMAGE_MAX_MB, DOC_MAX_DEPTH, foldVi, type Doc, type DocImage, type DocPatch, type DocVersion, type Project } from "@app/shared";
import { can, docImages, docVersions } from "../api";
import { saveBlobDownload } from "../downloads";
import { IconActivity, IconChevron, IconClose, IconDownload, IconFileText, IconFolder, IconFolderOpen, IconImage, IconPlus, IconTrash } from "../icons";
import { Markdown, toggleTaskLine } from "../markdown";
import { fmtDateTime } from "../ui";
import { makeZip } from "../zip";

export type DocPatchResult = { ok: true } | { ok: false; conflict?: Doc };

function safeFileName(raw: string): string {
  return raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, 80) || "tai-lieu";
}

/** Tên file trong đường dẫn ảnh: "hinh/h1%20a.png" -> "h1 a.png". */
const imageFileName = (src: string) => {
  const n = src.split(/[\\/]/).pop() ?? "";
  try { return decodeURIComponent(n); } catch { return n; }
};
/** Tên gọn cho ảnh dán/kéo vào: bỏ khoảng trắng để dùng được trong ![](...). */
const pastedName = (f: File, i: number) => {
  const ext = (f.type.split("/")[1] ?? "png").replace("jpeg", "jpg").replace("svg+xml", "svg");
  const generic = !f.name || /^image\.\w+$/i.test(f.name);
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  return generic ? `anh-${stamp}${i ? `-${i}` : ""}.${ext}` : f.name.replace(/\s+/g, "-");
};

/** Xuất .md; tài liệu có ảnh thì xuất .zip gồm file .md và ảnh đúng đường dẫn trong bài (mặc định hinh/). */
async function exportDoc(title: string, body: string, images: { img: DocImage; url: string }[]): Promise<string> {
  const cleanTitle = title.trim();
  const content = cleanTitle && !body.trimStart().startsWith(`# ${cleanTitle}`)
    ? `# ${cleanTitle}\n\n${body}`
    : body;
  const name = safeFileName(cleanTitle);
  if (!images.length) {
    void saveBlobDownload(new Blob([content], { type: "text/markdown;charset=utf-8" }), `${name}.md`);
    return `${name}.md`;
  }
  const refs = [...body.matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((u) => !/^https?:/i.test(u) && !u.includes(".."));
  const files = [{ path: `${name}.md`, data: new TextEncoder().encode(content) }];
  for (const { img, url } of images) {
    const ref = refs.find((r) => imageFileName(r) === img.name);
    const path = ref ? ref.replace(/^\.?\//, "").split("/").map((x) => { try { return decodeURIComponent(x); } catch { return x; } }).join("/") : `hinh/${img.name}`;
    files.push({ path, data: new Uint8Array(await (await fetch(url)).arrayBuffer()) });
  }
  void saveBlobDownload(makeZip(files), `${name}.zip`);
  return `${name}.zip`;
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

function depthOf(docId: number, byId: Map<number, Doc>): number {
  let d = 0;
  let cur: number | null = docId;
  const seen = new Set<number>();
  while (cur != null && !seen.has(cur)) {
    seen.add(cur);
    d++;
    cur = byId.get(cur)?.parentId ?? null;
  }
  return d;
}

function subtreeHeight(docId: number, childrenMap: Map<number | null, Doc[]>): number {
  const kids = childrenMap.get(docId) ?? [];
  if (!kids.length) return 1;
  return 1 + Math.max(...kids.map((k) => subtreeHeight(k.id, childrenMap)));
}

function descendantsOf(docId: number, childrenMap: Map<number | null, Doc[]>): Set<number> {
  const out = new Set<number>();
  const stack = [...(childrenMap.get(docId) ?? [])];
  while (stack.length) {
    const cur = stack.pop()!;
    if (out.has(cur.id)) continue;
    out.add(cur.id);
    for (const k of childrenMap.get(cur.id) ?? []) stack.push(k);
  }
  return out;
}

function pathOf(docId: number, byId: Map<number, Doc>): Doc[] {
  const chain: Doc[] = [];
  let cur: number | null = docId;
  const seen = new Set<number>();
  while (cur != null && !seen.has(cur)) {
    seen.add(cur);
    const d = byId.get(cur);
    if (!d) break;
    chain.unshift(d);
    cur = d.parentId ?? null;
  }
  return chain;
}

export function DocsView({ project, docs, me, base, focusId, trashCount = 0, onOpenTrash, onCreate, onPatch, onDelete, onRestored, onLink, onFlash }: {
  project: Project; docs: Doc[]; me: string; base?: string; focusId?: number | null;
  trashCount?: number;
  onOpenTrash?: () => void;
  onCreate: (title: string, body: string, parentId?: number | null) => Promise<Doc | null>;
  onPatch: (id: number, p: DocPatch) => Promise<DocPatchResult>;
  onDelete: (id: number) => void;
  onRestored?: (doc: Doc) => void;
  onLink: (url: string) => void;
  onFlash?: (msg: string, ok?: boolean) => void;
}) {
  const [selId, setSelId] = useState<number | null>(focusId ?? docs[0]?.id ?? null);
  // Tạo mới ở gốc (parentId = null) hoặc tạo trang con dưới một mục cha cụ thể
  const [creating, setCreating] = useState<{ parentId: number | null; title: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const [q, setQ] = useState("");
  const [createdId, setCreatedId] = useState<number | null>(null);

  const byId = useMemo(() => new Map(docs.map((d) => [d.id, d])), [docs]);
  const childrenMap = useMemo(() => {
    const m = new Map<number | null, Doc[]>();
    for (const d of docs) {
      const pid = d.parentId != null && byId.has(d.parentId) ? d.parentId : null;
      const arr = m.get(pid);
      if (arr) arr.push(d);
      else m.set(pid, [d]);
    }
    for (const arr of m.values()) arr.sort((a, b) => a.title.localeCompare(b.title, "vi") || a.id - b.id);
    return m;
  }, [docs, byId]);

  const sel = docs.find((d) => d.id === selId) ?? null;
  useEffect(() => { if (focusId != null) setSelId(focusId); }, [focusId]);
  useEffect(() => {
    if (selId == null && docs.length) setSelId(docs[0].id);
    else if (selId != null && !byId.has(selId)) setSelId(docs[0]?.id ?? null);
  }, [docs, selId, byId]);

  // Lọc theo từ khóa: giữ lại các trang khớp VÀ toàn bộ đường dẫn cha của nó.
  const query = q.trim().toLowerCase();
  const visibleIds = useMemo(() => {
    if (!query) return null;
    const keep = new Set<number>();
    for (const d of docs) {
      if ((d.title + " " + d.body).toLowerCase().includes(query)) {
        for (const anc of pathOf(d.id, byId)) keep.add(anc.id);
      }
    }
    return keep;
  }, [docs, query, byId]);

  const create = async () => {
    const t = creating?.title.trim();
    if (!t || !creating) return;
    const pid = creating.parentId;
    const d = await onCreate(t, TEMPLATE, pid);
    if (d) {
      setCreating(null);
      setCreatedId(d.id);
      setSelId(d.id);
      if (pid != null) setCollapsed((c) => ({ ...c, [pid]: false }));
    }
  };

  const openCreateChild = (parentId: number | null) => {
    if (parentId != null) setCollapsed((c) => ({ ...c, [parentId]: false }));
    setCreating({ parentId, title: "" });
  };

  const renderTree = (parentId: number | null, level: number) => {
    const items = (childrenMap.get(parentId) ?? []).filter((d) => !visibleIds || visibleIds.has(d.id));
    return (
      <>
        {items.map((d) => {
          const kids = (childrenMap.get(d.id) ?? []).filter((k) => !visibleIds || visibleIds.has(k.id));
          const hasKids = (childrenMap.get(d.id)?.length ?? 0) > 0;
          const isOpen = query ? true : !collapsed[d.id];
          const canAddChild = level < DOC_MAX_DEPTH;
          const isSel = d.id === selId;
          return (
            <div key={d.id} className="dtree-node">
              <div
                className={`ditem dtree-row click ${isSel ? "on" : ""}`}
                style={{ paddingLeft: 8 + (level - 1) * 16 }}
                onClick={() => setSelId(d.id)}
              >
                {hasKids ? (
                  <button
                    type="button"
                    className={`chev dtree-chev ${isOpen ? "open" : ""}`}
                    aria-label={isOpen ? "Thu gọn" : "Mở rộng"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setCollapsed((c) => ({ ...c, [d.id]: !c[d.id] }));
                    }}
                  >
                    <IconChevron size={11} />
                  </button>
                ) : (
                  <span className="dtree-spacer" />
                )}
                {hasKids ? (
                  isOpen ? <IconFolderOpen size={14} className="dtree-ico folder" /> : <IconFolder size={14} className="dtree-ico folder" />
                ) : (
                  <IconFileText size={13} className="dtree-ico" />
                )}
                <div className="dtree-meta grow">
                  <div className="ell" style={{ fontWeight: isSel ? 600 : 500 }} title={d.title}>{d.title}</div>
                  {level === 1 && <div className="muted sm num">{d.updatedBy} · {fmtDateTime(d.updatedAt)}</div>}
                </div>
                {canAddChild && (
                  <button
                    type="button"
                    className="dtree-add"
                    title={`Thêm trang con cấp ${level + 1} trong "${d.title}"`}
                    aria-label={`Thêm trang con trong ${d.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      openCreateChild(d.id);
                    }}
                  >
                    <IconPlus size={12} />
                  </button>
                )}
              </div>

              {creating && creating.parentId === d.id && (
                <div className="dtree-new" style={{ paddingLeft: 12 + level * 16 }}>
                  <input
                    className="inp"
                    autoFocus
                    value={creating.title}
                    placeholder={`Tên trang con cấp ${level + 1}…`}
                    onChange={(e) => setCreating({ ...creating, title: e.target.value })}
                    onBlur={() => !creating.title.trim() && setCreating(null)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void create();
                      if (e.key === "Escape") setCreating(null);
                    }}
                  />
                </div>
              )}

              {kids.length > 0 && isOpen && (
                <div className="dtree-kids">{renderTree(d.id, level + 1)}</div>
              )}
            </div>
          );
        })}
      </>
    );
  };

  const selPath = sel ? pathOf(sel.id, byId) : [];
  const selDescCount = sel ? descendantsOf(sel.id, childrenMap).size : 0;
  // Danh sách mục cha hợp lệ cho trang đang chọn (không tạo vòng lặp và tổng độ sâu <= 3)
  const parentOptions = useMemo(() => {
    if (!sel) return [];
    const desc = descendantsOf(sel.id, childrenMap);
    const myHeight = subtreeHeight(sel.id, childrenMap);
    const opts: Array<{ id: number; label: string }> = [];
    const walk = (pid: number | null, prefix: string) => {
      for (const d of childrenMap.get(pid) ?? []) {
        if (d.id === sel.id || desc.has(d.id)) continue;
        const dep = depthOf(d.id, byId);
        if (dep + myHeight <= DOC_MAX_DEPTH) {
          opts.push({ id: d.id, label: prefix ? `${prefix} / ${d.title}` : d.title });
        }
        walk(d.id, prefix ? `${prefix} / ${d.title}` : d.title);
      }
    };
    walk(null, "");
    return opts;
  }, [sel, childrenMap, byId]);

  return (
    <>
      <div className="crumb">
        <span>{project.name}</span><span>/</span><b>Tài liệu</b>
        {selPath.map((node, idx) => (
          <Fragment key={node.id}>
            <span>/</span>
            {idx < selPath.length - 1 ? (
              <button className="link" style={{ padding: 0, fontSize: 12.5 }} onClick={() => setSelId(node.id)}>
                {node.title}
              </button>
            ) : (
              <b>{node.title}</b>
            )}
          </Fragment>
        ))}
      </div>
      <div className="split">
        <aside className="doclist">
          <div className="row" style={{ gap: 6 }}>
            <input className="inp grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Lọc tài liệu…" />
            <button className="btnp" disabled={!can("doc.edit")} onClick={() => openCreateChild(null)} title="Tạo mục tài liệu cấp 1">
              <IconPlus size={15} />Mới
            </button>
          </div>
          {onOpenTrash && (
            <button type="button" className="btn2 doc-trash-btn" onClick={onOpenTrash}>
              <IconTrash size={13} />Thùng rác{trashCount > 0 ? ` (${trashCount})` : ""}
            </button>
          )}
          {creating && creating.parentId === null && (
            <input
              className="inp"
              autoFocus
              value={creating.title}
              placeholder="VD: Cấu hình, Hướng dẫn lắp đặt…"
              onChange={(e) => setCreating({ ...creating, title: e.target.value })}
              onBlur={() => !creating.title.trim() && setCreating(null)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void create();
                if (e.key === "Escape") setCreating(null);
              }}
            />
          )}
          <div className="dlist">
            {renderTree(null, 1)}
            {!docs.length && creating === null && <div className="empty-row">Chưa có tài liệu</div>}
            {docs.length > 0 && visibleIds && visibleIds.size === 0 && <div className="empty-row">Không thấy tài liệu phù hợp</div>}
          </div>
        </aside>
        {sel ? (
          <DocEditor
            key={sel.id}
            doc={sel}
            base={base}
            level={depthOf(sel.id, byId)}
            descCount={selDescCount}
            parentOptions={parentOptions}
            me={me}
            fresh={sel.id === createdId}
            onPatch={(p) => onPatch(sel.id, p)}
            onDelete={() => { onDelete(sel.id); setSelId(null); }}
            onRestored={onRestored}
            onAddChild={depthOf(sel.id, byId) < DOC_MAX_DEPTH ? () => openCreateChild(sel.id) : undefined}
            onLink={onLink}
            onRelLink={(url) => {
              // [SO_THIET_KE_SERVER.md](SO_THIET_KE_SERVER.md) -> mở tài liệu cùng tên trong dự án
              const want = foldVi(imageFileName(url).replace(/\.md$/i, "")).replace(/[_\-\s]+/g, " ").trim();
              const hit = docs.find((d) => foldVi(d.title).replace(/[_\-\s]+/g, " ").trim() === want);
              if (hit) setSelId(hit.id);
              else onFlash?.(`Không thấy tài liệu "${imageFileName(url)}" trong dự án này`);
            }}
            onFlash={onFlash}
          />
        ) : (
          <div className="docpane"><div className="empty">Chọn hoặc tạo một tài liệu</div></div>
        )}
      </div>
    </>
  );
}

function DocEditor({ doc, base, level, descCount, parentOptions, me, fresh, onPatch, onDelete, onRestored, onAddChild, onLink, onRelLink, onFlash }: {
  doc: Doc; base?: string; level: number; descCount: number;
  parentOptions: Array<{ id: number; label: string }>;
  me: string; fresh: boolean;
  onPatch: (p: DocPatch) => Promise<DocPatchResult>;
  onDelete: () => void;
  onRestored?: (doc: Doc) => void;
  onAddChild?: () => void;
  onLink: (url: string) => void;
  onRelLink: (url: string) => void;
  onFlash?: (msg: string, ok?: boolean) => void;
}) {
  const [mode, setMode] = useState<"view" | "edit">(fresh || !doc.body.trim() ? "edit" : "view");
  const [title, setTitle] = useState(doc.title);
  const [body, setBody] = useState(doc.body);
  const [baseVer, setBaseVer] = useState<number>(doc.version ?? 1);
  const [state, setState] = useState<"saved" | "dirty" | "saving" | "conflict">("saved");
  const [conflictDoc, setConflictDoc] = useState<Doc | null>(null);
  const [pendingPatch, setPendingPatch] = useState<DocPatch | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const [histOpen, setHistOpen] = useState(false);
  const [versions, setVersions] = useState<DocVersion[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [restoringId, setRestoringId] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const editing = mode === "edit" && state !== "saved";
  const [images, setImages] = useState<DocImage[]>([]);
  const [delImg, setDelImg] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const pick = useRef<HTMLInputElement>(null);
  const loadImages = () => { if (base) docImages.list(base, doc.id).then(setImages).catch(() => setImages([])); };
  useEffect(loadImages, [base, doc.id, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const imgUrl = (img: DocImage) => docImages.url(base ?? "", doc.id, img);
  const imageSrc = (src: string) => { const img = images.find((x) => x.name === imageFileName(src)); return img ? imgUrl(img) : null; };

  /** Tải ảnh lên; insert = chèn ![](hinh/tên) vào chỗ con trỏ (dán, kéo thả). */
  const uploadImages = async (files: File[], insert: boolean) => {
    if (!base || !can("doc.edit")) return;
    const added: string[] = [];
    for (const [i, f] of files.filter((x) => x.type.startsWith("image/")).entries()) {
      if (f.size > DOC_IMAGE_MAX_MB * 1048576) { onFlash?.(`${f.name}: quá ${DOC_IMAGE_MAX_MB} MB`); continue; }
      const name = insert ? pastedName(f, i) : f.name;
      try { await docImages.upload(base, doc.id, name, f); added.push(name); }
      catch (e) { onFlash?.(`Không tải được ${name}: ${(e as Error).message}`); }
    }
    loadImages();
    if (!added.length) return;
    if (insert) {
      const el = area.current, at = el?.selectionStart ?? body.length;
      const text = added.map((n) => `![](hinh/${n})`).join("\n");
      change(`${body.slice(0, at)}${text}\n${body.slice(at)}`);
    } else onFlash?.(`Đã thêm ${added.length} ảnh`, true);
  };
  const insertRef = (name: string) => {
    const at = area.current?.selectionStart ?? body.length;
    change(`${body.slice(0, at)}![](hinh/${name.replace(/\s/g, "%20")})${body.slice(at)}`);
  };
  useEffect(() => { if (fresh) setMode("edit"); }, [fresh]);

  // Người khác sửa: cập nhật ngay nếu mình không đang gõ dở.
  useEffect(() => {
    if (!editing && !conflictDoc) {
      setBody(doc.body);
      setTitle(doc.title);
      setBaseVer(doc.version ?? 1);
    }
  }, [doc.body, doc.title, doc.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const otherEdited = editing && doc.updatedBy !== me && doc.body !== body;

  const loadHistory = async () => {
    if (!base) return;
    setHistLoading(true);
    try {
      const list = await docVersions.list(base, doc.id);
      setVersions(list);
    } catch (e) {
      onFlash?.(`Không tải được lịch sử: ${(e as Error).message}`);
    } finally {
      setHistLoading(false);
    }
  };

  const toggleHistory = () => {
    const next = !histOpen;
    setHistOpen(next);
    if (next) void loadHistory();
  };

  const save = async (p: DocPatch, force = false) => {
    window.clearTimeout(timer.current);
    setState("saving");
    const payload: DocPatch = force ? p : { ...p, expectedVersion: baseVer };
    const res = await onPatch(payload);
    if (res.ok) {
      setConflictDoc(null);
      setPendingPatch(null);
      setBaseVer((v) => Math.max(v + 1, doc.version ?? 1));
      setState("saved");
      if (histOpen) void loadHistory();
    } else if (res.conflict) {
      setConflictDoc(res.conflict);
      setPendingPatch(p);
      setState("conflict");
    } else {
      setState("dirty");
    }
  };

  const change = (v: string) => {
    setBody(v); setState("dirty");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save({ body: v }), 1200);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const restoreVer = async (v: DocVersion) => {
    if (!base) return;
    setRestoringId(v.id);
    try {
      const restored = await docVersions.restore(base, doc.id, v.id);
      setTitle(restored.title);
      setBody(restored.body);
      setBaseVer(restored.version ?? 1);
      setConflictDoc(null);
      setState("saved");
      onRestored?.(restored);
      onFlash?.(`Đã khôi phục tài liệu về phiên bản v${v.version}`, true);
      void loadHistory();
    } catch (e) {
      onFlash?.(`Không khôi phục được: ${(e as Error).message}`);
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div className="docpane">
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <input className="dtitle grow" value={title} onChange={(e) => setTitle(e.target.value)}
          onBlur={() => title.trim() && title.trim() !== doc.title && void save({ title: title.trim() })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
        <div className="seg">
          <div className={`click ${mode === "view" ? "on" : ""}`} onClick={() => { if (state === "dirty") void save({ body }); setMode("view"); }}>Xem</div>
          <div className={`click ${mode === "edit" ? "on" : ""}`} onClick={() => setMode("edit")}>Sửa</div>
        </div>
        {base && (
          <button type="button" className={`btn2 ${histOpen ? "on" : ""}`} onClick={toggleHistory} title="Xem và khôi phục các phiên bản đã lưu">
            <IconActivity size={14} />Lịch sử
          </button>
        )}
        {onAddChild && (
          <button className="btn2" disabled={!can("doc.edit")} onClick={onAddChild} title={`Tạo trang con cấp ${level + 1} trong mục này`}>
            <IconPlus size={14} />Trang con
          </button>
        )}
        <button
          className="btn2"
          title={images.length ? "Xuất .zip gồm file .md và ảnh" : "Xuất tài liệu ra file Markdown (.md)"}
          onClick={() => {
            exportDoc(title || doc.title, body, images.map((img) => ({ img, url: imgUrl(img) })))
              .then((name) => onFlash?.(`Đã xuất ${name}`, true), (e) => onFlash?.(`Không xuất được: ${(e as Error).message}`));
          }}
        >
          <IconDownload size={14} />{images.length ? "Xuất .zip" : "Xuất .md"}
        </button>
        {confirmDel
          ? (
            <>
              <button className="btnbad" onClick={onDelete}>
                {descCount > 0 ? `Xóa (+${descCount} trang con)` : "Xác nhận xóa"}
              </button>
              <button className="btn2" onClick={() => setConfirmDel(false)}>Hủy</button>
            </>
          )
          : <button className="btn2" disabled={!can("doc.delete")} onClick={() => setConfirmDel(true)}><IconTrash size={14} />Xóa</button>}
      </div>
      <div className="row doc-meta-row">
        <span className="tag">Cấp {level}/{DOC_MAX_DEPTH} · v{doc.version ?? 1}</span>
        <label className="doc-parent-pick">
          <span className="muted sm">Mục cha:</span>
          <select
            className="code-sel"
            value={doc.parentId ?? ""}
            aria-label="Chọn mục cha"
            onChange={(e) => {
              const v = e.target.value ? Number(e.target.value) : null;
              if (v !== doc.parentId) void save({ parentId: v });
            }}
          >
            <option value="">Cấp 1 (gốc)</option>
            {parentOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>{opt.label}</option>
            ))}
          </select>
        </label>
        <div className="muted sm num grow" style={{ textAlign: "right" }}>
          {state === "saving" ? "Đang lưu…"
            : state === "conflict" ? "Xung đột phiên bản — chưa lưu"
            : state === "dirty" ? "Chưa lưu"
            : `Đã lưu · ${doc.updatedBy} sửa lúc ${fmtDateTime(doc.updatedAt)}`}
          {otherEdited && !conflictDoc && <b style={{ color: "var(--warn)" }}> · {doc.updatedBy} vừa sửa trang này</b>}
        </div>
      </div>

      {conflictDoc && (
        <div className="doc-conflict" role="alert">
          <div className="grow">
            <b>Phát hiện xung đột chỉnh sửa:</b> {conflictDoc.updatedBy} vừa lưu bản <b>v{conflictDoc.version}</b> lúc {fmtDateTime(conflictDoc.updatedAt)}.
            Bạn muốn tải bản mới hay ghi đè bằng nội dung của mình?
          </div>
          <div className="row" style={{ gap: 6, flexShrink: 0 }}>
            <button
              type="button"
              className="btn2"
              onClick={() => {
                setTitle(conflictDoc.title);
                setBody(conflictDoc.body);
                setBaseVer(conflictDoc.version);
                setConflictDoc(null);
                setPendingPatch(null);
                setState("saved");
                onRestored?.(conflictDoc);
                onFlash?.(`Đã tải bản v${conflictDoc.version} của ${conflictDoc.updatedBy}`, true);
              }}
            >
              Tải bản mới
            </button>
            <button
              type="button"
              className="btnp"
              onClick={() => void save(pendingPatch ?? { title: title.trim() || doc.title, body }, true)}
            >
              Ghi đè bằng bản của tôi
            </button>
          </div>
        </div>
      )}

      {histOpen && (
        <div className="doc-hist">
          <div className="row" style={{ gap: 8, marginBottom: 8 }}>
            <b>Lịch sử phiên bản ({versions.length})</b>
            <span className="muted sm">Bản hiện tại: v{doc.version ?? 1}</span>
            <div className="grow" />
            <button type="button" className="xbtn" aria-label="Đóng lịch sử" onClick={() => setHistOpen(false)}>
              <IconClose size={13} />
            </button>
          </div>
          {histLoading ? (
            <div className="muted sm">Đang tải lịch sử…</div>
          ) : versions.length === 0 ? (
            <div className="muted sm">Chưa có bản lưu cũ nào. Mỗi lần sửa nội dung sẽ tự tạo 1 bản lưu dự phòng.</div>
          ) : (
            <div className="doc-hist-list">
              {versions.map((v) => (
                <div key={v.id} className="doc-hist-row">
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="row" style={{ gap: 6 }}>
                      <span className="tag">v{v.version}</span>
                      <b className="ell">{v.title}</b>
                      <span className="muted sm num">{v.savedBy} · {fmtDateTime(v.createdAt)}</span>
                    </div>
                    <div className="muted sm ell" style={{ marginTop: 2 }}>
                      {v.body.replace(/\s+/g, " ").trim().slice(0, 120) || "(trống)"}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn2"
                    disabled={!can("doc.edit") || restoringId === v.id}
                    onClick={() => void restoreVer(v)}
                  >
                    {restoringId === v.id ? "Đang khôi phục…" : "Khôi phục"}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {mode === "edit" && base && (
        <div className="doc-imgs" aria-label="Ảnh của tài liệu">
          <span className="doc-imgs-h">ẢNH ({images.length})</span>
          <button className="btn2" disabled={!can("doc.edit")} onClick={() => pick.current?.click()} title="Chọn một hoặc nhiều ảnh, VD: cả thư mục hinh/">
            <IconImage size={14} />Thêm ảnh
          </button>
          <input ref={pick} type="file" accept="image/*" multiple hidden
            onChange={(e) => { void uploadImages(Array.from(e.target.files ?? []), false); e.target.value = ""; }} />
          {!images.length && <span className="muted">hoặc dán (Ctrl+V), kéo ảnh vào ô soạn</span>}
          {images.map((img) => (
            <div key={img.name} className="doc-img" title={`Bấm ảnh để chèn ![](hinh/${img.name})`}>
              <img src={imgUrl(img)} alt={img.name} loading="lazy" onClick={() => insertRef(img.name)} />
              <span className="ell">{img.name}</span>
              {delImg === img.name ? (
                <><button className="btnbad" onClick={() => {
                  setDelImg(null);
                  if (base) docImages.remove(base, doc.id, img.name).then(loadImages, (e) => onFlash?.(`Không xóa được: ${(e as Error).message}`));
                }}>Xóa</button>
                  <button className="btn2" onClick={() => setDelImg(null)}>Hủy</button></>
              ) : (
                <button className="xbtn" disabled={!can("doc.edit")} aria-label={`Xóa ảnh ${img.name}`} onClick={() => setDelImg(img.name)}><IconClose size={12} /></button>
              )}
            </div>
          ))}
        </div>
      )}

      {mode === "edit" ? (
        <textarea ref={area} className="inp mdedit" value={body} onChange={(e) => change(e.target.value)} onBlur={() => state === "dirty" && void save({ body })}
          onPaste={(e) => { const f = Array.from(e.clipboardData.files); if (f.some((x) => x.type.startsWith("image/"))) { e.preventDefault(); void uploadImages(f, true); } }}
          onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
          onDrop={(e) => { const f = Array.from(e.dataTransfer.files); if (f.length) { e.preventDefault(); void uploadImages(f, true); } }}
          placeholder={"VD:\n# Bước 1\n- [ ] Cấp nguồn 24 V\n| Thông số | Giá trị |\n|---|---|\n| Exposure | 3 ms |"} />
      ) : (
        <div className="mdview">
          {body.trim() ? <Markdown text={body} onLink={onLink} onRelLink={onRelLink} image={imageSrc} onToggle={(line) => { const v = toggleTaskLine(body, line); setBody(v); void save({ body: v }); }} />
            : <div className="empty-row">Trang trống</div>}
        </div>
      )}
    </div>
  );
}
