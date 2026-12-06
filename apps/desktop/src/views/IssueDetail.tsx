import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from "react";
import {
  CHAT_FILE_MAX_MB, CHAT_MAX_ATTACHMENTS, CHAT_MAX_LEN, CHAT_MIME_HEADER, FILE_NAME_HEADER,
  ISSUE_DESC_MAX, ISSUE_STATUSES, STATUS_LABEL, formatAssignees, parseAssignees,
  type ChatAttachment, type ChecklistItem, type Issue, type IssueCode, type IssueComment, type IssuePatch, type IssueStatus, type NewIssueComment,
} from "@app/shared";
import { authHeaders, code, withToken } from "../api";
import { downloadFromUrl } from "../downloads";
import {
  IconCheck, IconClose, IconDownload, IconFileText, IconGitBranch, IconGitCommit, IconPaperclip, IconPlus, IconSend, IconTrash,
} from "../icons";
import { Markdown } from "../markdown";
import { STATUS_COLOR, STATUS_PILL, avatarStyle, fmtDateTime, fmtRelativeTime, initials } from "../ui";

const foldVi = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();

async function uploadAttachment(base: string, file: File): Promise<ChatAttachment> {
  if (file.size > CHAT_FILE_MAX_MB * 1024 * 1024) {
    throw new Error(`Tệp "${file.name}" vượt quá ${CHAT_FILE_MAX_MB} MB`);
  }
  const r = await fetch(`${base}/api/chat/files`, {
    method: "POST",
    headers: {
      ...authHeaders(),
      "Content-Type": "application/octet-stream",
      [FILE_NAME_HEADER]: encodeURIComponent(file.name || "tep-dinh-kem"),
      [CHAT_MIME_HEADER]: file.type || "application/octet-stream",
    },
    body: file,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error ?? `Tải tệp thất bại (HTTP ${r.status})`);
  return data as ChatAttachment;
}

const IMG_MD_RE = /!\[([^\]]*)\]\((\/api\/chat\/files\/[A-Za-z0-9_-]+)\)/g;

/** Hiển thị mô tả Markdown kèm ảnh nội bộ `/api/chat/files/<id>` gắn token. */
function DescriptionPreview({
  text,
  base,
  onLink,
  onPreviewImg,
}: {
  text: string;
  base?: string;
  onLink: (url: string) => void;
  onPreviewImg: (src: string, alt: string) => void;
}) {
  const parts: Array<{ kind: "md"; text: string } | { kind: "img"; alt: string; path: string }> = [];
  let last = 0;
  let m: RegExpExecArray | null;
  IMG_MD_RE.lastIndex = 0;
  while ((m = IMG_MD_RE.exec(text))) {
    if (m.index > last) parts.push({ kind: "md", text: text.slice(last, m.index) });
    parts.push({ kind: "img", alt: m[1] || "Ảnh đính kèm", path: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ kind: "md", text: text.slice(last) });

  return (
    <div className="id-desc-view md">
      {parts.map((p, idx) =>
        p.kind === "md" ? (
          p.text.trim() ? <Markdown key={idx} text={p.text} onLink={onLink} /> : null
        ) : (
          base ? (
            <button
              key={idx}
              type="button"
              className="id-desc-imgbtn"
              onClick={() => onPreviewImg(withToken(`${base}${p.path}`), p.alt)}
              title="Bấm để phóng to"
            >
              <img src={withToken(`${base}${p.path}`)} alt={p.alt} loading="lazy" />
            </button>
          ) : null
        ),
      )}
    </div>
  );
}

/** Tô nổi @tên thành viên trong bình luận việc. */
function CommentBody({ body, members }: { body: string; members: string[] }) {
  if (!body) return null;
  const sorted = [...members].filter(Boolean).sort((a, b) => b.length - a.length);
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = sorted.length
    ? new RegExp(`(@(?:${sorted.map(esc).join("|")})(?=$|[\\s,.;:!?()]))`, "gi")
    : /(@[^\s,.;:!?()]+)/g;
  const parts = body.split(re);
  return (
    <div className="id-cmt-body wrap">
      {parts.map((part, i) =>
        part.startsWith("@") ? <span key={i} className="chat-mention">{part}</span> : part,
      )}
    </div>
  );
}

/** Khung chi tiết việc bên phải board/timeline: sửa tiêu đề, mô tả, trạng thái, phân công, checklist, bình luận và Mã nguồn. */
export function IssueDetail({
  issue,
  items,
  comments,
  base,
  repoRev,
  members = [],
  me = "",
  isHost = false,
  canEdit = true,
  canDelete = false,
  onClose,
  onPatch,
  onAdd,
  onToggle,
  onRename,
  onRemove,
  onAddComment,
  onDeleteComment,
  onOpenCode,
  onOpenLink,
  onFlash,
}: {
  issue: Issue;
  items: ChecklistItem[] | undefined;
  comments?: IssueComment[];
  base?: string;
  repoRev?: number;
  members?: string[];
  me?: string;
  isHost?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  onClose: () => void;
  onPatch: (p: IssuePatch) => void;
  onAdd: (text: string) => void;
  onToggle: (it: ChecklistItem) => void;
  onRename: (it: ChecklistItem, text: string) => void;
  onRemove: (it: ChecklistItem) => void;
  onAddComment?: (c: NewIssueComment) => Promise<void>;
  onDeleteComment?: (id: number) => Promise<void>;
  onOpenCode?: (repoId: number, commitSha?: string, ref?: string) => void;
  onOpenLink?: (url: string) => void;
  onFlash?: (msg: string, ok?: boolean) => void;
}) {
  const [text, setText] = useState("");
  const [pickOpen, setPickOpen] = useState(false);
  const pickRef = useRef<HTMLDivElement>(null);
  const [issueCode, setIssueCode] = useState<IssueCode | null | undefined>(undefined);

  // Sửa tiêu đề tại chỗ
  const [editTitle, setEditTitle] = useState<string | null>(null);
  // Sửa mô tả Markdown + dán ảnh
  const [editDesc, setEditDesc] = useState<string | null>(null);
  const [descUploading, setDescUploading] = useState(false);
  const descRef = useRef<HTMLTextAreaElement>(null);
  // Bình luận + @mention + đính kèm ảnh/file
  const [cmtBody, setCmtBody] = useState("");
  const [cmtFiles, setCmtFiles] = useState<ChatAttachment[]>([]);
  const [cmtBusy, setCmtBusy] = useState(false);
  const [cmtUploading, setCmtUploading] = useState(false);
  const [atStart, setAtStart] = useState<number | null>(null);
  const [atQuery, setAtQuery] = useState("");
  const [atIdx, setAtIdx] = useState(0);
  const cmtRef = useRef<HTMLTextAreaElement>(null);
  const cmtFileInp = useRef<HTMLInputElement>(null);
  // Lightbox ảnh
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

  useEffect(() => {
    setEditTitle(null);
    setEditDesc(null);
    setCmtBody("");
    setCmtFiles([]);
    setAtStart(null);
  }, [issue.id]);

  const total = items?.length ?? issue.checkTotal;
  const done = items ? items.filter((i) => i.done).length : issue.checkDone;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const assigned = parseAssignees(issue.assignee);
  const assigneeOpts = useMemo(() => {
    const map = new Map<string, string>();
    for (const n of [...assigned, ...members]) {
      const k = n.toLowerCase();
      if (n && !map.has(k)) map.set(k, n);
    }
    return Array.from(map.values()).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }, [assigned, members]);

  const atOptions = useMemo(() => {
    if (atStart === null) return [];
    const q = foldVi(atQuery.trim());
    return assigneeOpts.filter((n) => !q || foldVi(n).includes(q)).slice(0, 6);
  }, [atStart, atQuery, assigneeOpts]);

  const toggleAssignee = (name: string) => {
    if (!canEdit) return;
    const exists = assigned.some((x) => x.toLowerCase() === name.toLowerCase());
    const next = exists ? assigned.filter((x) => x.toLowerCase() !== name.toLowerCase()) : [...assigned, name];
    onPatch({ assignee: formatAssignees(next) });
  };

  useEffect(() => {
    if (!pickOpen) return;
    const onDoc = (e: MouseEvent) => { if (pickRef.current && !pickRef.current.contains(e.target as Node)) setPickOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setPickOpen(false); };
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); window.removeEventListener("keydown", onKey); };
  }, [pickOpen]);

  useEffect(() => {
    if (!base) { setIssueCode(null); return; }
    let alive = true;
    setIssueCode(undefined);
    code.issueCode(base, issue.id)
      .then((d) => { if (alive) setIssueCode(d); })
      .catch(() => { if (alive) setIssueCode(null); });
    return () => { alive = false; };
  }, [base, issue.id, repoRev]);

  const saveTitle = () => {
    if (editTitle === null) return;
    const next = editTitle.trim();
    setEditTitle(null);
    if (next && next !== issue.title) onPatch({ title: next });
  };

  const saveDesc = () => {
    if (editDesc === null) return;
    const next = editDesc.slice(0, ISSUE_DESC_MAX);
    setEditDesc(null);
    if (next !== (issue.description ?? "")) onPatch({ description: next });
  };

  const handleDescPaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!base || editDesc === null) return;
    const imgItem = Array.from(e.clipboardData.items).find((it) => it.kind === "file" && it.type.startsWith("image/"));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    e.preventDefault();
    setDescUploading(true);
    try {
      const att = await uploadAttachment(base, file);
      const mdImg = `\n![${att.name}](/api/chat/files/${att.id})\n`;
      const el = descRef.current;
      const pos = el?.selectionStart ?? editDesc.length;
      setEditDesc((cur) => cur === null ? null : cur.slice(0, pos) + mdImg + cur.slice(pos));
    } catch (err) {
      onFlash?.((err as Error).message);
    } finally {
      setDescUploading(false);
    }
  };

  const uploadCommentFiles = async (list: File[]) => {
    if (!base || !list.length) return;
    const room = CHAT_MAX_ATTACHMENTS - cmtFiles.length;
    if (room <= 0) { onFlash?.(`Tối đa ${CHAT_MAX_ATTACHMENTS} tệp mỗi bình luận`); return; }
    setCmtUploading(true);
    try {
      const added: ChatAttachment[] = [];
      for (const f of list.slice(0, room)) {
        added.push(await uploadAttachment(base, f));
      }
      setCmtFiles((cur) => [...cur, ...added].slice(0, CHAT_MAX_ATTACHMENTS));
    } catch (err) {
      onFlash?.((err as Error).message);
    } finally {
      setCmtUploading(false);
    }
  };

  const handleCmtChange = (val: string, caret: number) => {
    setCmtBody(val);
    const before = val.slice(0, caret);
    const m = /(?:^|\s)@([^\s@]{0,24})$/.exec(before);
    if (m) {
      setAtStart(caret - m[1].length - 1);
      setAtQuery(m[1]);
      setAtIdx(0);
    } else {
      setAtStart(null);
      setAtQuery("");
    }
  };

  const pickAt = (name: string) => {
    if (atStart === null) return;
    const caret = cmtRef.current?.selectionStart ?? cmtBody.length;
    const next = `${cmtBody.slice(0, atStart)}@${name} ${cmtBody.slice(caret)}`;
    setCmtBody(next);
    setAtStart(null);
    setAtQuery("");
    window.setTimeout(() => {
      if (!cmtRef.current) return;
      const pos = atStart + name.length + 2;
      cmtRef.current.focus();
      cmtRef.current.setSelectionRange(pos, pos);
    }, 10);
  };

  const sendComment = async () => {
    if (!onAddComment || !canEdit || cmtBusy || cmtUploading) return;
    const clean = cmtBody.trim();
    if (!clean && cmtFiles.length === 0) return;
    setCmtBusy(true);
    try {
      await onAddComment({ body: clean, attachments: cmtFiles });
      setCmtBody("");
      setCmtFiles([]);
      setAtStart(null);
    } finally {
      setCmtBusy(false);
    }
  };

  const cmtCount = comments?.length ?? issue.commentCount ?? 0;

  return (
    <aside className="detail idetail">
      <div className="dcard">
        <div className="row">
          <span className="key">{issue.key}</span>
          <span className="pill" style={STATUS_PILL[issue.status]}>{STATUS_LABEL[issue.status]}</span>
          {issue.createdBy && <span className="muted sm ell" title={`Người tạo: ${issue.createdBy}`}>· Tạo bởi {issue.createdBy}</span>}
          <div className="grow" />
          <button className="xbtn" onClick={onClose} aria-label="Đóng chi tiết"><IconClose size={15} /></button>
        </div>

        {editTitle !== null ? (
          <input
            className="inp id-title-inp"
            autoFocus
            value={editTitle}
            maxLength={240}
            aria-label="Sửa tiêu đề việc"
            onChange={(e) => setEditTitle(e.target.value)}
            onBlur={saveTitle}
            onKeyDown={(e) => {
              if (e.key === "Enter") saveTitle();
              if (e.key === "Escape") setEditTitle(null);
            }}
          />
        ) : (
          <h3
            className={canEdit ? "id-title-edit click" : ""}
            title={canEdit ? "Bấm để sửa tiêu đề" : undefined}
            onClick={() => canEdit && setEditTitle(issue.title)}
          >
            {issue.title}
          </h3>
        )}

        <div className="statpick" role="group" aria-label="Đổi trạng thái">
          {ISSUE_STATUSES.map((s: IssueStatus) => {
            const active = issue.status === s;
            return (
              <button key={s} className={active ? "on" : ""} disabled={!canEdit && !active}
                style={active ? { borderColor: STATUS_COLOR[s], boxShadow: `inset 0 0 0 1px ${STATUS_COLOR[s]}` } : undefined}
                onClick={() => canEdit && !active && onPatch({ status: s })}>
                <i className="dot" style={{ background: STATUS_COLOR[s] }} />{STATUS_LABEL[s]}
              </button>
            );
          })}
        </div>
        <div className="kv kvin">
          <div>Phân công</div>
          <div ref={pickRef} className="id-asg-wrap">
            <div className="id-asg-chips">
              {assigned.map((name) => (
                <span key={name} className="id-asg-chip">
                  <span className="av xs" style={avatarStyle(name)}>{initials(name)}</span>
                  <span className="ell">{name}</span>
                  {canEdit && (
                    <button type="button" className="id-asg-x" aria-label={`Bỏ ${name}`} onClick={() => toggleAssignee(name)}>
                      <IconClose size={10} />
                    </button>
                  )}
                </span>
              ))}
              {canEdit && (
                <button
                  type="button"
                  className="id-asg-add"
                  aria-label="Chọn người phân công"
                  aria-expanded={pickOpen}
                  onClick={() => setPickOpen((v) => !v)}
                >
                  <IconPlus size={11} />{assigned.length ? "Thêm" : "Chọn người"}
                </button>
              )}
            </div>
            {pickOpen && canEdit && (
              <div className="card-asg-pop id-asg-pop" role="menu" aria-label="Danh sách phân công">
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
                    onClick={() => { onPatch({ assignee: null }); setPickOpen(false); }}
                  >
                    <IconClose size={12} /><span>Bỏ tất cả</span>
                  </button>
                )}
              </div>
            )}
          </div>
          <div>Bắt đầu</div><input type="date" className="inp" disabled={!canEdit} value={issue.startDate ?? ""} max={issue.dueDate ?? undefined}
            onChange={(e) => onPatch({ startDate: e.target.value || null })} />
          <div>Hạn</div><input type="date" className="inp" disabled={!canEdit} value={issue.dueDate ?? ""} min={issue.startDate ?? undefined}
            onChange={(e) => onPatch({ dueDate: e.target.value || null })} />
          <div>Nhãn</div><TextField value={issue.tag} disabled={!canEdit} placeholder="VD: Firmware" onSave={(v) => onPatch({ tag: v })} />
        </div>
      </div>

      {/* Mô tả chi tiết (Markdown + dán ảnh Ctrl+V) */}
      <div className="dcard">
        <div className="row">
          <b>Mô tả</b>
          <div className="grow" />
          {canEdit && editDesc === null && (
            <button type="button" className="link sm" onClick={() => setEditDesc(issue.description ?? "")}>
              {issue.description?.trim() ? "Sửa" : "+ Thêm mô tả"}
            </button>
          )}
        </div>
        {editDesc !== null ? (
          <div className="id-desc-ed">
            <textarea
              ref={descRef}
              className="inp id-desc-ta"
              autoFocus
              rows={5}
              maxLength={ISSUE_DESC_MAX}
              value={editDesc}
              placeholder="Ghi yêu cầu kỹ thuật, thông số đo, link hoặc Ctrl+V dán ảnh…"
              onChange={(e) => setEditDesc(e.target.value)}
              onPaste={(e) => void handleDescPaste(e)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); saveDesc(); }
                if (e.key === "Escape") setEditDesc(null);
              }}
            />
            <div className="row" style={{ gap: 6 }}>
              <span className="muted sm grow">{descUploading ? "Đang tải ảnh…" : "Hỗ trợ Markdown · Ctrl+V dán ảnh · Ctrl+Enter lưu"}</span>
              <button type="button" className="btn2 chat-xsbtn" onClick={() => setEditDesc(null)}>Hủy</button>
              <button type="button" className="btnp chat-xsbtn" disabled={descUploading} onClick={saveDesc}>Lưu</button>
            </div>
          </div>
        ) : issue.description?.trim() ? (
          <div onDoubleClick={() => canEdit && setEditDesc(issue.description ?? "")}>
            <DescriptionPreview
              text={issue.description}
              base={base}
              onLink={(u) => onOpenLink?.(u)}
              onPreviewImg={(src, alt) => setLightbox({ src, alt })}
            />
          </div>
        ) : (
          <div
            className={`id-desc-empty ${canEdit ? "click" : ""}`}
            onClick={() => canEdit && setEditDesc("")}
          >
            {canEdit ? "Bấm để thêm mô tả chi tiết, thông số hoặc dán ảnh…" : "Chưa có mô tả"}
          </div>
        )}
      </div>

      {/* Việc con */}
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
          {items?.map((it) => <CheckRow key={it.id} it={it} canEdit={canEdit} onToggle={onToggle} onRename={onRename} onRemove={onRemove} />)}
        </div>
        {canEdit && (
          <input className="inp" value={text} placeholder="+ Thêm việc con"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setText("");
              if (e.key === "Enter" && text.trim()) { onAdd(text.trim()); setText(""); }
            }} />
        )}
      </div>

      {/* Bình luận việc */}
      {onAddComment && (
        <div className="dcard">
          <div className="row">
            <b>Bình luận</b>
            <div className="grow" />
            <span className="muted num sm">{cmtCount}</span>
          </div>
          <div className="id-cmt-list">
            {comments === undefined ? (
              <div className="muted sm">Đang tải…</div>
            ) : comments.length === 0 ? (
              <div className="muted sm">Chưa có bình luận nào cho {issue.key}</div>
            ) : (
              comments.map((c) => {
                const canDelCmt = isHost || canDelete || c.author.toLowerCase() === me.toLowerCase();
                return (
                  <div key={c.id} className="id-cmt">
                    <span className="av xs" style={avatarStyle(c.author)}>{initials(c.author)}</span>
                    <div className="id-cmt-main grow">
                      <div className="id-cmt-hd">
                        <b>{c.author}</b>
                        <span className="muted sm num" title={fmtDateTime(c.createdAt)}>{fmtRelativeTime(c.createdAt)}</span>
                        <div className="grow" />
                        {canDelCmt && onDeleteComment && (
                          <button
                            type="button"
                            className="xbtn id-cmt-del"
                            aria-label="Xóa bình luận"
                            onClick={() => void onDeleteComment(c.id)}
                          >
                            <IconTrash size={11} />
                          </button>
                        )}
                      </div>
                      <CommentBody body={c.body} members={assigneeOpts} />
                      {c.attachments.length > 0 && base && (
                        <div className="id-cmt-atts">
                          {c.attachments.map((att) => {
                            const url = withToken(`${base}/api/chat/files/${encodeURIComponent(att.id)}`);
                            const dlUrl = withToken(`${base}/api/chat/files/${encodeURIComponent(att.id)}?download=1`);
                            return att.mime.startsWith("image/") ? (
                              <button
                                key={att.id}
                                type="button"
                                className="id-cmt-imgbtn"
                                onClick={() => setLightbox({ src: url, alt: att.name })}
                              >
                                <img src={url} alt={att.name} loading="lazy" />
                              </button>
                            ) : (
                              <button
                                key={att.id}
                                type="button"
                                className="id-cmt-file"
                                onClick={() => void downloadFromUrl(dlUrl, att.name, att.size)}
                              >
                                <IconFileText size={13} />
                                <span className="ell">{att.name}</span>
                                <IconDownload size={12} />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {canEdit && (
            <div className="id-cmt-box">
              {atOptions.length > 0 && (
                <div className="id-at-pop" role="listbox" aria-label="Nhắc thành viên">
                  {atOptions.map((n, idx) => (
                    <button
                      key={n}
                      type="button"
                      className={`id-at-opt ${idx === atIdx ? "on" : ""}`}
                      onMouseDown={(e) => { e.preventDefault(); pickAt(n); }}
                    >
                      <span className="av xs" style={avatarStyle(n)}>{initials(n)}</span>
                      <span className="ell">{n}</span>
                    </button>
                  ))}
                </div>
              )}
              {cmtFiles.length > 0 && (
                <div className="id-cmt-draft-atts">
                  {cmtFiles.map((f) => (
                    <span key={f.id} className="id-cmt-chip">
                      <span className="ell">{f.name}</span>
                      <button type="button" onClick={() => setCmtFiles((l) => l.filter((x) => x.id !== f.id))}>
                        <IconClose size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <textarea
                ref={cmtRef}
                className="inp id-cmt-ta"
                rows={2}
                maxLength={CHAT_MAX_LEN}
                value={cmtBody}
                disabled={cmtBusy}
                placeholder="Viết bình luận… (@ nhắc người, Ctrl+V dán ảnh, Enter gửi)"
                onChange={(e) => handleCmtChange(e.target.value, e.target.selectionStart)}
                onPaste={(e) => {
                  const files = Array.from(e.clipboardData.items)
                    .filter((it) => it.kind === "file")
                    .map((it) => it.getAsFile())
                    .filter((f): f is File => Boolean(f));
                  if (files.length) {
                    e.preventDefault();
                    void uploadCommentFiles(files);
                  }
                }}
                onKeyDown={(e) => {
                  if (atOptions.length > 0) {
                    if (e.key === "ArrowDown") { e.preventDefault(); setAtIdx((i) => (i + 1) % atOptions.length); return; }
                    if (e.key === "ArrowUp") { e.preventDefault(); setAtIdx((i) => (i - 1 + atOptions.length) % atOptions.length); return; }
                    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pickAt(atOptions[atIdx]); return; }
                    if (e.key === "Escape") { e.preventDefault(); setAtStart(null); return; }
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendComment();
                  }
                }}
              />
              <div className="row" style={{ gap: 6 }}>
                <input
                  ref={cmtFileInp}
                  type="file"
                  multiple
                  hidden
                  onChange={(e) => {
                    const list = e.target.files ? Array.from(e.target.files) : [];
                    if (list.length) void uploadCommentFiles(list);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  className="xbtn"
                  title="Đính kèm ảnh / tệp"
                  aria-label="Đính kèm tệp bình luận"
                  disabled={cmtUploading || cmtBusy}
                  onClick={() => cmtFileInp.current?.click()}
                >
                  <IconPaperclip size={14} />
                </button>
                <span className="muted sm grow">{cmtUploading ? "Đang tải tệp…" : ""}</span>
                <button
                  type="button"
                  className="btnp chat-xsbtn"
                  disabled={cmtBusy || cmtUploading || (!cmtBody.trim() && cmtFiles.length === 0)}
                  onClick={() => void sendComment()}
                >
                  <IconSend size={12} />{cmtBusy ? "…" : "Gửi"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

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

      {lightbox && (
        <div className="modal chat-lb" onClick={() => setLightbox(null)}>
          <div className="chat-lb-box" onClick={(e) => e.stopPropagation()}>
            <img src={lightbox.src} alt={lightbox.alt} />
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              <span className="muted sm ell grow">{lightbox.alt}</span>
              <button type="button" className="btn2 chat-xsbtn" onClick={() => setLightbox(null)}>Đóng</button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

function CheckRow({ it, canEdit, onToggle, onRename, onRemove }: {
  it: ChecklistItem; canEdit: boolean; onToggle: (it: ChecklistItem) => void; onRename: (it: ChecklistItem, t: string) => void; onRemove: (it: ChecklistItem) => void;
}) {
  const [edit, setEdit] = useState<string | null>(null);
  const save = () => { if (edit !== null && edit.trim() && edit.trim() !== it.text) onRename(it, edit.trim()); setEdit(null); };
  return (
    <div className={`crow ${it.done ? "done" : ""}`}>
      <button className="cbox" disabled={!canEdit} onClick={() => canEdit && onToggle(it)} aria-label={it.done ? "Bỏ đánh dấu" : "Đánh dấu xong"}>
        {it.done && <IconCheck size={13} />}
      </button>
      <div className="grow">
        {edit !== null ? (
          <input className="inp" autoFocus value={edit} onChange={(e) => setEdit(e.target.value)} onBlur={save}
            onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEdit(null); }} />
        ) : (
          <div className="ctext" onDoubleClick={() => canEdit && setEdit(it.text)}>{it.text}</div>
        )}
        {it.done && it.doneBy && <div className="cmeta">{it.doneBy} · {it.doneAt ? fmtDateTime(it.doneAt) : ""}</div>}
      </div>
      {canEdit && <button className="xbtn del" onClick={() => onRemove(it)} aria-label="Xóa việc con"><IconClose size={13} /></button>}
    </div>
  );
}

/** Ô chữ lưu khi rời ô hoặc Enter; trống = bỏ giá trị. */
function TextField({ value, placeholder, disabled, onSave }: { value: string | null; placeholder: string; disabled?: boolean; onSave: (v: string | null) => void }) {
  const [v, setV] = useState(value ?? "");
  useEffect(() => setV(value ?? ""), [value]);
  const save = () => { const t = v.trim() || null; if (t !== value) onSave(t); };
  return <input className="inp" disabled={disabled} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={save}
    onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />;
}
