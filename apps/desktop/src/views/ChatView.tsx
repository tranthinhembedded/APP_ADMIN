// Chat kênh chung của dự án và khung ChatThread dùng chung (dự án / nhóm / cá nhân)
// Hỗ trợ paste ảnh, đính kèm tệp, xem ảnh phóng to, và @ mention người + lịch họp + việc/tài liệu/lỗi/tab chức năng.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from "react";
import {
  CHAT_FILE_MAX_MB, CHAT_MAX_ATTACHMENTS, CHAT_MAX_LEN, CHAT_MIME_HEADER, CHAT_REF_RE, FILE_NAME_HEADER,
  STATUS_LABEL, USER_HEADER, chatSnippet, stripChatTokens,
  type BoardInfo, type ChatAttachment, type ChatMessage, type Doc, type ErrorLog, type FileInfo, type Issue, type Meeting, type Member, type Project,
} from "@app/shared";
import { authHeaders, can, withToken } from "../api";
import { downloadFromUrl } from "../downloads";
import {
  IconActivity, IconAt, IconBoard, IconChat, IconClose, IconCode, IconDocs, IconDownload, IconEdit, IconErrors,
  IconExternal, IconFiles, IconFileText, IconImage, IconMail, IconMeetings, IconPaperclip, IconPin, IconReply,
  IconSearch, IconSend, IconTimeline, IconTrash, IconUserPlus, IconUsers, IconVideo, IconWhiteboard,
} from "../icons";
import { STATUS_PILL, avatarStyle, dayLabel, fmtDateTime, fmtTime, initials } from "../ui";

/** Kiểu tin tối thiểu dùng chung giữa chat dự án và trò chuyện nhóm/cá nhân. */
export type ThreadMessage = Omit<ChatMessage, "projectId">;

export type ChatNavTab =
  | "board" | "timeline" | "code" | "docs" | "whiteboard" | "files" | "meetings" | "errors" | "report" | "activity";

export type ChatRefAction =
  | { kind: "issue"; id: number }
  | { kind: "meeting"; id: number }
  | { kind: "doc"; id: number }
  | { kind: "error"; id: number }
  | { kind: "whiteboard"; id?: number }
  | { kind: "file"; id?: number }
  | { kind: "tab"; tab: ChatNavTab }
  | { kind: "url"; url: string };

export interface ChatMentionSources {
  projectKey?: string;
  members: string[];
  onlineUsers: Set<string>;
  issues: Issue[];
  meetings: Meeting[];
  docs: Doc[];
  errors: ErrorLog[];
  boards: BoardInfo[];
  files: FileInfo[];
}

const NAV_TABS: Array<{ id: ChatNavTab; label: string; desc: string }> = [
  { id: "board", label: "Board", desc: "Bảng việc Kanban" },
  { id: "timeline", label: "Timeline", desc: "Tiến độ công việc" },
  { id: "meetings", label: "Lịch họp", desc: "Lịch họp & Google Meet" },
  { id: "docs", label: "Tài liệu", desc: "Tài liệu dự án" },
  { id: "errors", label: "Error log", desc: "Sổ ghi lỗi" },
  { id: "whiteboard", label: "Bảng trắng", desc: "Sơ đồ & phác thảo" },
  { id: "files", label: "File Drive", desc: "Kho tệp dự án" },
  { id: "code", label: "Mã nguồn", desc: "Kho Git dự án" },
  { id: "report", label: "Báo cáo", desc: "Báo cáo ngày / tuần / tháng" },
  { id: "activity", label: "Nhật ký", desc: "Nhật ký hoạt động" },
];

const TAB_ICON: Record<ChatNavTab, ReactNode> = {
  board: <IconBoard size={13} />,
  timeline: <IconTimeline size={13} />,
  code: <IconCode size={13} />,
  docs: <IconDocs size={13} />,
  whiteboard: <IconWhiteboard size={13} />,
  files: <IconFiles size={13} />,
  meetings: <IconMeetings size={13} />,
  errors: <IconErrors size={13} />,
  report: <IconMail size={13} />,
  activity: <IconActivity size={13} />,
};

const norm = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase().trim();

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const fmtBytes = (n: number) =>
  n < 1024 ? `${n} B`
  : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  : `${(n / (1024 * 1024)).toFixed(1)} MB`;

const fileExt = (name: string) => {
  const i = name.lastIndexOf(".");
  if (i < 0 || i === name.length - 1) return "FILE";
  return name.slice(i + 1, i + 6).toUpperCase();
};

export const chatFileUrl = (base: string, id: string, download = false, _user = "") => {
  const qs = new URLSearchParams();
  if (download) qs.set("download", "1");
  const q = qs.toString();
  return withToken(`${base}/api/chat/files/${encodeURIComponent(id)}${q ? `?${q}` : ""}`);
};

async function uploadChatFile(base: string, file: File, userName: string): Promise<ChatAttachment> {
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
      ...(userName ? { [USER_HEADER]: encodeURIComponent(userName) } : {}),
    },
    body: file,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error ?? `Tải tệp thất bại (HTTP ${r.status})`);
  return data as ChatAttachment;
}

/** Gom tin liên tiếp của cùng một người trong 5 phút để bớt lặp tên và avatar. */
const sameGroup = (a: ThreadMessage | undefined, b: ThreadMessage | undefined) =>
  !!a && !!b && a.sender === b.sender && dayLabel(a.createdAt) === dayLabel(b.createdAt)
  && new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() < 5 * 60_000;

/** Tách và hiển thị @tên (kể cả tên nhiều từ) + URL thuần trong một đoạn văn bản thường. */
function renderPlainSegment(
  seg: string,
  keyPrefix: string,
  me: string,
  sources: ChatMentionSources,
  onRef: (action: ChatRefAction) => void,
): ReactNode[] {
  const parts: string[] = [];
  if (sources.projectKey) {
    parts.push(`\\b${escRe(sources.projectKey)}-E\\d+\\b`);
    parts.push(`\\b${escRe(sources.projectKey)}-\\d+\\b`);
  }
  parts.push("https?:\\/\\/[^\\s<>()\"']+");
  const sortedMembers = [...sources.members].filter(Boolean).sort((a, b) => b.length - a.length);
  if (sortedMembers.length) {
    parts.push(`@(?:${sortedMembers.map(escRe).join("|")})(?![\\p{L}\\p{N}])`);
  }
  parts.push("@[\\p{L}\\d_]+");

  const re = new RegExp(`(${parts.join("|")})`, "giu");
  const out: ReactNode[] = [];
  let last = 0;
  let idx = 0;
  for (const m of seg.matchAll(re)) {
    const pos = m.index ?? 0;
    if (pos > last) out.push(seg.slice(last, pos));
    const tok = m[0];
    const k = `${keyPrefix}-${idx++}`;

    if (/^https?:\/\//i.test(tok)) {
      const cleaned = tok.replace(/[.,;:!?)]+$/, "");
      const tail = tok.slice(cleaned.length);
      out.push(
        <button key={k} type="button" className="chat-link" title={cleaned} onClick={() => onRef({ kind: "url", url: cleaned })}>
          {cleaned}
        </button>,
      );
      if (tail) out.push(tail);
    } else if (tok.startsWith("@")) {
      const name = tok.slice(1);
      const isMe = name.toLowerCase() === me.toLowerCase() || me.toLowerCase().split(/\s+/).includes(name.toLowerCase());
      out.push(<span key={k} className={`chat-mention ${isMe ? "chat-mention-me" : ""}`}>{tok}</span>);
    } else {
      const up = tok.toUpperCase();
      const err = sources.errors.find((e) => e.key.toUpperCase() === up);
      if (err) {
        out.push(
          <button key={k} type="button" className="chat-ref-chip err" title={`Lỗi: ${err.title}`} onClick={() => onRef({ kind: "error", id: err.id })}>
            <IconErrors size={12} /><span>{err.key}</span>
          </button>,
        );
      } else {
        const issue = sources.issues.find((i) => i.key.toUpperCase() === up);
        if (issue) {
          out.push(
            <button key={k} type="button" className="chat-issue" title={issue.title} onClick={() => onRef({ kind: "issue", id: issue.id })}>
              {issue.key}
            </button>,
          );
        } else {
          out.push(tok);
        }
      }
    }
    last = pos + tok.length;
  }
  if (last < seg.length) out.push(seg.slice(last));
  return out;
}

/** Hiển thị tin nhắn giàu tương tác: @người, lịch họp (+ mở Meet), việc, tài liệu, lỗi, bảng trắng, file, tab. */
export function renderRichBody(
  body: string,
  me: string,
  sources: ChatMentionSources,
  onRef: (action: ChatRefAction) => void,
): ReactNode[] {
  const re = new RegExp(CHAT_REF_RE.source, "g");
  const out: ReactNode[] = [];
  let last = 0;
  let idx = 0;
  for (const m of body.matchAll(re)) {
    const pos = m.index ?? 0;
    if (pos > last) {
      out.push(...renderPlainSegment(body.slice(last, pos), `p${idx++}`, me, sources, onRef));
    }
    const label = m[1];
    const kind = m[2];
    const refId = m[3];
    const k = `r${idx++}`;

    if (kind === "meet") {
      const id = Number(refId);
      const meet = sources.meetings.find((x) => x.id === id);
      const timeStr = meet ? fmtDateTime(meet.startsAt) : "";
      const hasUrl = !!meet?.meetUrl;
      out.push(
        <span key={k} className="chat-meet-wrap">
          <button
            type="button"
            className="chat-ref-chip meet"
            title={meet ? `Mở lịch họp: ${meet.title} (${timeStr})` : `Mở lịch họp: ${label}`}
            onClick={() => onRef({ kind: "meeting", id })}
          >
            {meet?.mode === "meet" ? <IconVideo size={12} /> : <IconMeetings size={12} />}
            <span className="chat-ref-lbl">{meet?.title ?? label}</span>
            {timeStr && <span className="chat-ref-meta num">{timeStr}</span>}
          </button>
          {hasUrl && (
            <button
              type="button"
              className="chat-meet-go"
              title="Mở phòng Google Meet"
              onClick={() => onRef({ kind: "url", url: meet!.meetUrl })}
            >
              <IconExternal size={11} />Meet
            </button>
          )}
        </span>,
      );
    } else if (kind === "doc") {
      const id = Number(refId);
      const doc = sources.docs.find((x) => x.id === id);
      out.push(
        <button key={k} type="button" className="chat-ref-chip doc" title={`Mở tài liệu: ${doc?.title ?? label}`} onClick={() => onRef({ kind: "doc", id })}>
          <IconDocs size={12} /><span className="chat-ref-lbl">{doc?.title ?? label}</span>
        </button>,
      );
    } else if (kind === "err") {
      const id = Number(refId);
      const err = sources.errors.find((x) => x.id === id);
      out.push(
        <button key={k} type="button" className="chat-ref-chip err" title={`Mở lỗi: ${err?.title ?? label}`} onClick={() => onRef({ kind: "error", id })}>
          <IconErrors size={12} /><span className="chat-ref-lbl">{err ? `${err.key} · ${err.title}` : label}</span>
        </button>,
      );
    } else if (kind === "issue") {
      const id = Number(refId);
      const issue = sources.issues.find((x) => x.id === id);
      out.push(
        <button key={k} type="button" className="chat-issue" title={issue?.title ?? label} onClick={() => onRef({ kind: "issue", id })}>
          {issue ? issue.key : label}
        </button>,
      );
    } else if (kind === "wb") {
      const id = Number(refId);
      const wb = sources.boards.find((x) => x.id === id);
      out.push(
        <button key={k} type="button" className="chat-ref-chip wb" title={`Mở bảng trắng: ${wb?.title ?? label}`} onClick={() => onRef({ kind: "whiteboard", id })}>
          <IconWhiteboard size={12} /><span className="chat-ref-lbl">{wb?.title ?? label}</span>
        </button>,
      );
    } else if (kind === "file") {
      const id = Number(refId);
      const fi = sources.files.find((x) => x.id === id);
      out.push(
        <button key={k} type="button" className="chat-ref-chip file" title={`Mở kho file: ${fi?.name ?? label}`} onClick={() => onRef({ kind: "file", id })}>
          <IconFiles size={12} /><span className="chat-ref-lbl">{fi?.name ?? label}</span>
        </button>,
      );
    } else if (kind === "tab") {
      const tab = NAV_TABS.find((t) => t.id === refId);
      if (tab) {
        out.push(
          <button key={k} type="button" className="chat-ref-chip tab" title={`Chuyển tới tab ${tab.label}`} onClick={() => onRef({ kind: "tab", tab: tab.id })}>
            {TAB_ICON[tab.id]}<span className="chat-ref-lbl">{tab.label}</span>
          </button>,
        );
      } else {
        out.push(label);
      }
    } else {
      out.push(m[0]);
    }
    last = pos + m[0].length;
  }
  if (last < body.length) {
    out.push(...renderPlainSegment(body.slice(last), `p${idx++}`, me, sources, onRef));
  }
  return out;
}

// ---- Mục gợi ý trong popup @ ----
type PopCat = "all" | "member" | "meeting" | "issue" | "doc" | "error" | "other";
interface MentionOption {
  uid: string;
  cat: Exclude<PopCat, "all">;
  label: string;
  sub?: string;
  badge?: string;
  insert: string;
  icon: ReactNode;
  search: string;
}

const POP_TABS: Array<{ id: PopCat; label: string }> = [
  { id: "all", label: "Tất cả" },
  { id: "member", label: "Người" },
  { id: "meeting", label: "Lịch họp" },
  { id: "issue", label: "Việc" },
  { id: "doc", label: "Tài liệu" },
  { id: "error", label: "Lỗi" },
  { id: "other", label: "Tab & tệp" },
];

const cleanTokenLabel = (s: string) => s.replace(/[\[\]()\r\n]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

interface StagedAttachment {
  localId: string;
  name: string;
  size: number;
  isImage: boolean;
  previewUrl?: string;
  uploading: boolean;
  att?: ChatAttachment;
}

/** Khung luồng tin nhắn + ô soạn tin dùng lại cho cả kênh dự án và trò chuyện nhóm/cá nhân. */
export function ChatThread({
  messages, hasMore, me, base, placeholder, showSender = true, sources, onRef, onLoadMore, onSend, onDelete, onEdit, onPin, onSearch, onFlash,
}: {
  messages: ThreadMessage[]; hasMore: boolean; me: string; base: string; placeholder: string; showSender?: boolean;
  sources: ChatMentionSources;
  onRef: (action: ChatRefAction) => void;
  onLoadMore: () => Promise<void>;
  onSend: (body: string, replyToId: number | null, attachments: ChatAttachment[]) => Promise<boolean>;
  onDelete: (id: number) => void;
  onEdit?: (id: number, body: string) => Promise<boolean>;
  onPin?: (id: number, pinned: boolean) => Promise<void>;
  onSearch?: (opts: { q?: string; pinned?: boolean }) => Promise<ThreadMessage[]>;
  onFlash?: (msg: string, ok?: boolean) => void;
}) {
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<ThreadMessage | null>(null);
  const [staged, setStaged] = useState<StagedAttachment[]>([]);
  const [sending, setSending] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [loadingOld, setLoadingOld] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [lightbox, setLightbox] = useState<ChatAttachment | null>(null);
  // Sửa tin tại chỗ + Tìm kiếm & Tin đã ghim
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchHits, setSearchHits] = useState<ThreadMessage[] | null>(null);
  const [searchBusy, setSearchBusy] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [pinnedList, setPinnedList] = useState<ThreadMessage[]>([]);
  const [pinBusy, setPinBusy] = useState(false);

  // @ mention / cross-tab autocomplete popup
  const [pop, setPop] = useState<{ start: number; end: number; query: string } | null>(null);
  const [popCat, setPopCat] = useState<PopCat>("all");
  const [popIdx, setPopIdx] = useState(0);

  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const imgInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const stagedRef = useRef<StagedAttachment[]>(staged);
  stagedRef.current = staged;

  // Giữ vị trí cuộn: tin mới tới mà đang ở cuối thì cuộn theo; tải tin cũ thì giữ nguyên chỗ đang đọc.
  const atBottom = useRef(true);
  const oldHeight = useRef<number | null>(null);
  const lastId = messages.at(-1)?.id;

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (oldHeight.current != null) { el.scrollTop += el.scrollHeight - oldHeight.current; oldHeight.current = null; }
    else if (atBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const m = messages.at(-1);
    if (m?.sender === me && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lastId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Đóng lightbox bằng Esc
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setLightbox(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  // Dọn ObjectURL khi gỡ component
  useEffect(() => () => {
    for (const s of stagedRef.current) if (s.previewUrl) URL.revokeObjectURL(s.previewUrl);
  }, []);

  // Danh sách toàn bộ mục có thể @ mention
  const allOptions = useMemo<MentionOption[]>(() => {
    const list: MentionOption[] = [];
    for (const name of sources.members) {
      if (!name) continue;
      const isOn = name === me || sources.onlineUsers.has(name);
      list.push({
        uid: `mem:${name}`,
        cat: "member",
        label: name,
        sub: isOn ? "Đang online" : "Thành viên",
        insert: `@${name} `,
        icon: (
          <span className="chat-avwrap">
            <span className="av xs" style={avatarStyle(name)}>{initials(name)}</span>
            <i className={`chat-presence ${isOn ? "on" : ""}`} />
          </span>
        ),
        search: norm(`nguoi ${name}`),
      });
    }
    const sortedMeetings = [...sources.meetings].sort((a, b) => b.startsAt.localeCompare(a.startsAt));
    for (const mt of sortedMeetings) {
      const when = fmtDateTime(mt.startsAt);
      const lbl = cleanTokenLabel(mt.title);
      list.push({
        uid: `meet:${mt.id}`,
        cat: "meeting",
        label: mt.title,
        sub: `${when}${mt.mode === "meet" ? " · Google Meet" : mt.location ? ` · ${mt.location}` : " · Trực tiếp"}`,
        badge: mt.meetUrl ? "Meet" : undefined,
        insert: `@[${lbl}](meet:${mt.id}) `,
        icon: mt.mode === "meet" ? <IconVideo size={14} /> : <IconMeetings size={14} />,
        search: norm(`hop lich hop meet ${mt.title} ${mt.attendees} ${when}`),
      });
    }
    for (const it of sources.issues) {
      list.push({
        uid: `issue:${it.id}`,
        cat: "issue",
        label: `${it.key} · ${it.title}`,
        sub: `${STATUS_LABEL[it.status]}${it.assignee ? ` · ${it.assignee}` : ""}`,
        insert: `${it.key} `,
        icon: <IconBoard size={14} />,
        search: norm(`viec board ${it.key} ${it.title} ${it.assignee ?? ""} ${it.tag ?? ""}`),
      });
    }
    for (const d of sources.docs) {
      const lbl = cleanTokenLabel(d.title);
      list.push({
        uid: `doc:${d.id}`,
        cat: "doc",
        label: d.title,
        sub: `Tài liệu · ${d.updatedBy || "Nhóm"}`,
        insert: `@[${lbl}](doc:${d.id}) `,
        icon: <IconDocs size={14} />,
        search: norm(`tai lieu doc ${d.title}`),
      });
    }
    for (const er of sources.errors) {
      list.push({
        uid: `err:${er.id}`,
        cat: "error",
        label: `${er.key} · ${er.title}`,
        sub: er.status === "open" ? "Đang mở" : "Đã xử lý",
        insert: `${er.key} `,
        icon: <IconErrors size={14} />,
        search: norm(`loi error ${er.key} ${er.title}`),
      });
    }
    for (const b of sources.boards) {
      const lbl = cleanTokenLabel(b.title);
      list.push({
        uid: `wb:${b.id}`,
        cat: "other",
        label: b.title,
        sub: "Bảng trắng",
        insert: `@[${lbl}](wb:${b.id}) `,
        icon: <IconWhiteboard size={14} />,
        search: norm(`bang trang whiteboard ${b.title}`),
      });
    }
    for (const f of sources.files) {
      const lbl = cleanTokenLabel(f.name);
      list.push({
        uid: `file:${f.id}`,
        cat: "other",
        label: f.name,
        sub: `File Drive · ${fmtBytes(f.size)}`,
        insert: `@[${lbl}](file:${f.id}) `,
        icon: <IconFiles size={14} />,
        search: norm(`file tep drive ${f.name}`),
      });
    }
    for (const t of NAV_TABS) {
      list.push({
        uid: `tab:${t.id}`,
        cat: "other",
        label: t.label,
        sub: `Tab · ${t.desc}`,
        insert: `@[${t.label}](tab:${t.id}) `,
        icon: TAB_ICON[t.id],
        search: norm(`tab ${t.id} ${t.label} ${t.desc}`),
      });
    }
    return list;
  }, [sources, me]);

  const popOptions = useMemo(() => {
    if (!pop) return [];
    const q = norm(pop.query);
    const filtered = allOptions.filter((o) => {
      if (popCat !== "all" && o.cat !== popCat) return false;
      if (!q) return true;
      return o.search.includes(q);
    });
    if (popCat === "all" && !q) {
      // Hiện nhanh mỗi nhóm vài mục tiêu biểu (Người, Lịch họp, Việc, Tài liệu, Tab)
      const pick = (cat: MentionOption["cat"], max: number) => filtered.filter((x) => x.cat === cat).slice(0, max);
      return [...pick("member", 4), ...pick("meeting", 3), ...pick("issue", 3), ...pick("doc", 2), ...pick("error", 2), ...pick("other", 4)];
    }
    return filtered.slice(0, 14);
  }, [pop, popCat, allOptions]);

  useEffect(() => { setPopIdx(0); }, [pop?.query, popCat]);

  const updateMentionTrigger = (val: string, caret: number) => {
    const before = val.slice(0, caret);
    const m = before.match(/(?:^|[\s(])@([^\r\n@]{0,36})$/);
    if (m) {
      const start = caret - m[1].length - 1;
      setPop({ start, end: caret, query: m[1] });
    } else {
      setPop(null);
    }
  };

  const applyMention = (opt: MentionOption) => {
    if (!pop) return;
    const next = text.slice(0, pop.start) + opt.insert + text.slice(pop.end);
    const nextCaret = pop.start + opt.insert.length;
    setText(next);
    setPop(null);
    setPopCat("all");
    requestAnimationFrame(() => {
      const el = input.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const triggerAtButton = () => {
    const el = input.current;
    const pos = el ? (el.selectionStart ?? text.length) : text.length;
    const needSpace = pos > 0 && !/[\s(]$/.test(text.slice(0, pos));
    const ins = needSpace ? " @" : "@";
    const next = text.slice(0, pos) + ins + text.slice(pos);
    const nextPos = pos + ins.length;
    setText(next);
    setPopCat("all");
    setPop({ start: nextPos - 1, end: nextPos, query: "" });
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const addFiles = async (rawFiles: File[]) => {
    if (!rawFiles.length) return;
    const avail = CHAT_MAX_ATTACHMENTS - stagedRef.current.length;
    if (avail <= 0) {
      onFlash?.(`Mỗi tin nhắn đính kèm tối đa ${CHAT_MAX_ATTACHMENTS} tệp`);
      return;
    }
    const batch = rawFiles.slice(0, avail);
    if (rawFiles.length > avail) onFlash?.(`Chỉ lấy ${avail} tệp đầu (tối đa ${CHAT_MAX_ATTACHMENTS} tệp/tin)`);

    for (const orig of batch) {
      // Ảnh dán từ clipboard hay không có tên hoặc trùng "image.png" → đặt tên gọn có giờ.
      let file = orig;
      if (!file.name || file.name === "image.png") {
        const ext = (file.type.split("/")[1] || "png").replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "png";
        const now = new Date();
        const hhmmss = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
        file = new File([orig], `anh-${hhmmss}.${ext}`, { type: orig.type || "image/png" });
      }
      const isImage = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type);
      const localId = `st-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
      setStaged((l) => [...l, { localId, name: file.name, size: file.size, isImage, previewUrl, uploading: true }]);
      try {
        const att = await uploadChatFile(base, file, me);
        setStaged((l) => l.map((x) => (x.localId === localId ? { ...x, uploading: false, att, isImage: att.isImage, size: att.size, name: att.name } : x)));
      } catch (e) {
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        setStaged((l) => l.filter((x) => x.localId !== localId));
        onFlash?.((e as Error).message);
      }
    }
  };

  const removeStaged = (localId: string) => {
    setStaged((l) => {
      const target = l.find((x) => x.localId === localId);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return l.filter((x) => x.localId !== localId);
    });
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;
    const files: File[] = [];
    if (dt.items?.length) {
      for (const item of Array.from(dt.items)) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    } else if (dt.files?.length) {
      files.push(...Array.from(dt.files));
    }
    if (files.length) {
      e.preventDefault();
      void addFiles(files);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length) void addFiles(files);
  };

  const loadOld = async () => {
    if (loadingOld || !box.current) return;
    setLoadingOld(true);
    oldHeight.current = box.current.scrollHeight;
    try { await onLoadMore(); } finally { setLoadingOld(false); }
  };

  const uploadingAny = staged.some((s) => s.uploading);
  const readyAtts = staged.map((s) => s.att).filter((x): x is ChatAttachment => !!x);
  const canSend = (!!text.trim() || readyAtts.length > 0) && !sending && !uploadingAny && text.trim().length <= CHAT_MAX_LEN;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    atBottom.current = true;
    const body = text.trim();
    const ok = await onSend(body, replyTo?.id ?? null, readyAtts);
    if (ok) {
      for (const s of staged) if (s.previewUrl) URL.revokeObjectURL(s.previewUrl);
      setText("");
      setReplyTo(null);
      setStaged([]);
      setPop(null);
    }
    setSending(false);
    input.current?.focus();
  };
  const tooLong = text.trim().length > CHAT_MAX_LEN;

  // Tìm tin trong kênh/hội thoại (debounced)
  useEffect(() => {
    const clean = searchQ.trim();
    if (!clean || !onSearch) { setSearchHits(null); setSearchBusy(false); return; }
    let cancelled = false;
    setSearchBusy(true);
    const t = window.setTimeout(() => {
      onSearch({ q: clean })
        .then((res) => { if (!cancelled) setSearchHits(res); })
        .catch(() => { if (!cancelled) setSearchHits([]); })
        .finally(() => { if (!cancelled) setSearchBusy(false); });
    }, 180);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [searchQ, onSearch]);

  const togglePins = async () => {
    if (!onSearch) return;
    const next = !pinOpen;
    setPinOpen(next);
    if (next) {
      setPinBusy(true);
      try { setPinnedList(await onSearch({ pinned: true })); }
      catch { setPinnedList([]); }
      finally { setPinBusy(false); }
    }
  };

  const handlePinToggle = async (m: ThreadMessage) => {
    if (!onPin) return;
    const nextPinned = !m.pinnedAt;
    await onPin(m.id, nextPinned);
    if (pinOpen && onSearch) {
      onSearch({ pinned: true }).then(setPinnedList).catch(() => {});
    }
  };

  const saveEdit = async () => {
    if (editingId == null || !onEdit || editBusy) return;
    const clean = editDraft.trim();
    if (!clean) return;
    setEditBusy(true);
    const ok = await onEdit(editingId, clean);
    setEditBusy(false);
    if (ok) { setEditingId(null); setEditDraft(""); }
  };

  const displayMessages = searchHits !== null ? searchHits : messages;
  const loadedPinCount = messages.filter((m) => Boolean(m.pinnedAt)).length;

  return (
    <div
      className={`chat-thread-wrap ${dragOver ? "drop-on" : ""}`}
      onDragEnter={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
          dragDepth.current++;
          setDragOver(true);
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) e.preventDefault();
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragOver(false);
      }}
      onDrop={handleDrop}
    >
      {dragOver && (
        <div className="chat-drop-mask">
          <IconPaperclip size={24} />
          <span>Thả ảnh hoặc tệp vào đây để gửi</span>
        </div>
      )}

      {onSearch && (
        <div className="chat-tools">
          <div className="chat-search-in">
            <IconSearch size={13} />
            <input
              value={searchQ}
              placeholder="Tìm tin nhắn cũ (hỗ trợ gõ không dấu)…"
              aria-label="Tìm tin nhắn trong cuộc trò chuyện"
              onChange={(e) => setSearchQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") setSearchQ(""); }}
            />
            {searchBusy && <span className="muted sm">…</span>}
            {searchQ && (
              <button type="button" className="xbtn" aria-label="Xóa tìm kiếm" onClick={() => setSearchQ("")}>
                <IconClose size={11} />
              </button>
            )}
          </div>
          {searchHits !== null && (
            <span className="muted sm num">{searchHits.length} kết quả</span>
          )}
          <button
            type="button"
            className={`btn2 chat-xsbtn ${pinOpen ? "on" : ""}`}
            onClick={() => void togglePins()}
            title="Xem các tin đã ghim"
          >
            <IconPin size={12} />Tin ghim{loadedPinCount > 0 ? ` (${loadedPinCount})` : ""}
          </button>
        </div>
      )}

      {pinOpen && (
        <div className="chat-pin-drawer" role="region" aria-label="Tin nhắn đã ghim">
          <div className="row" style={{ marginBottom: 6 }}>
            <IconPin size={13} />
            <b>Tin nhắn đã ghim ({pinnedList.length})</b>
            <div className="grow" />
            <button type="button" className="xbtn" aria-label="Đóng tin ghim" onClick={() => setPinOpen(false)}>
              <IconClose size={13} />
            </button>
          </div>
          {pinBusy ? (
            <div className="muted sm">Đang tải…</div>
          ) : pinnedList.length === 0 ? (
            <div className="muted sm">Chưa có tin nhắn nào được ghim.</div>
          ) : (
            <div className="chat-pin-list">
              {pinnedList.map((pm) => (
                <div key={pm.id} className="chat-pin-item">
                  <div className="ell grow">
                    <b>{pm.sender}: </b>
                    <span>{stripChatTokens(pm.body) || chatSnippet(pm.body, pm.attachments)}</span>
                    <div className="muted sm num">
                      {fmtDateTime(pm.createdAt)}{pm.pinnedBy ? ` · Ghim bởi ${pm.pinnedBy}` : ""}
                    </div>
                  </div>
                  {onPin && (
                    <button type="button" className="link sm" onClick={() => void handlePinToggle(pm)}>
                      Bỏ ghim
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div ref={box} className="chat-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          if (el.scrollTop < 40 && hasMore && searchHits === null) void loadOld();
        }}>
        {hasMore && searchHits === null && (
          <div className="chat-more">
            <button className="btn2" disabled={loadingOld} onClick={() => void loadOld()}>{loadingOld ? "Đang tải…" : "Tải tin cũ hơn"}</button>
          </div>
        )}
        {!displayMessages.length && <div className="empty-row">{searchHits !== null ? `Không tìm thấy tin nào khớp “${searchQ}”` : "Chưa có tin nhắn"}</div>}
        {displayMessages.map((m, i) => {
          const prev = displayMessages[i - 1];
          const next = displayMessages[i + 1];
          const newDay = !prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt);
          const grouped = !newDay && sameGroup(prev, m);
          const lastInGroup = !next || !sameGroup(m, next);
          const mine = m.sender === me;
          const confirming = confirmId === m.id;
          const atts = m.attachments ?? [];
          const imgs = atts.filter((a) => a.isImage);
          const docsAtt = atts.filter((a) => !a.isImage);
          return (
            <Fragment key={m.id}>
              {newDay && <div className="chat-day"><span>{dayLabel(m.createdAt)}</span></div>}
              <div className={`chat-msg ${mine ? "mine" : "other"} ${grouped ? "grouped" : ""} ${lastInGroup ? "tail" : ""} ${confirming ? "confirming" : ""}`}>
                {!mine && (
                  <div className="chat-gutter">
                    {!grouped && <span className="av chat-av" style={avatarStyle(m.sender)}>{initials(m.sender)}</span>}
                  </div>
                )}
                <div className="chat-bubble" title={fmtTime(m.createdAt)}>
                  {!mine && showSender && !grouped && <div className="chat-sender">{m.sender}</div>}
                  {m.reply && (
                    <div className="chat-quote">
                      <IconReply size={12} />
                      <b>{m.reply.sender}</b>
                      <span className="ell">{stripChatTokens(m.reply.body)}</span>
                    </div>
                  )}
                  {m.pinnedAt && (
                    <div className="chat-pinned-tag">
                      <IconPin size={10} />Đã ghim{m.pinnedBy ? ` bởi ${m.pinnedBy}` : ""}
                    </div>
                  )}
                  {editingId === m.id ? (
                    <div className="chat-edit-box">
                      <textarea
                        className="inp"
                        autoFocus
                        rows={2}
                        maxLength={CHAT_MAX_LEN}
                        value={editDraft}
                        disabled={editBusy}
                        onChange={(e) => setEditDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void saveEdit(); }
                          if (e.key === "Escape") { setEditingId(null); setEditDraft(""); }
                        }}
                      />
                      <div className="row" style={{ gap: 6, marginTop: 4 }}>
                        <button type="button" className="btnp chat-xsbtn" disabled={editBusy || !editDraft.trim()} onClick={() => void saveEdit()}>Lưu</button>
                        <button type="button" className="btn2 chat-xsbtn" disabled={editBusy} onClick={() => { setEditingId(null); setEditDraft(""); }}>Hủy</button>
                      </div>
                    </div>
                  ) : m.body ? (
                    <div className="chat-body">
                      {renderRichBody(m.body, me, sources, onRef)}
                    </div>
                  ) : null}
                  {imgs.length > 0 && (
                    <div className={`chat-imgs ${imgs.length > 1 ? "multi" : ""}`}>
                      {imgs.map((img) => (
                        <button
                          key={img.id}
                          type="button"
                          className="chat-img-btn"
                          title={`Xem ảnh ${img.name}`}
                          onClick={() => setLightbox(img)}
                        >
                          <img
                            src={chatFileUrl(base, img.id, false, me)}
                            alt={img.name}
                            loading="lazy"
                            onLoad={() => { if (atBottom.current && box.current) box.current.scrollTop = box.current.scrollHeight; }}
                          />
                        </button>
                      ))}
                    </div>
                  )}
                  {docsAtt.length > 0 && (
                    <div className="chat-files">
                      {docsAtt.map((f) => (
                        <div key={f.id} className="chat-file-card">
                          <span className="chat-file-ext">{fileExt(f.name)}</span>
                          <div className="chat-file-meta">
                            <div className="ell chat-file-name" title={f.name}>{f.name}</div>
                            <div className="muted sm num">{fmtBytes(f.size)}</div>
                          </div>
                          <button
                            type="button"
                            className="xbtn chat-file-dl"
                            title={`Tải ${f.name}`}
                            aria-label={`Tải ${f.name}`}
                            onClick={() => void downloadFromUrl(chatFileUrl(base, f.id, true, me), f.name, f.size)}
                          >
                            <IconDownload size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  {(lastInGroup || m.editedAt) && (
                    <div className="chat-time num">
                      {fmtTime(m.createdAt)}{m.editedAt ? " · đã sửa" : ""}
                    </div>
                  )}
                </div>
                <div className="chat-act">
                  {confirming ? (
                    <>
                      <button className="btnbad chat-smbtn" onClick={() => { onDelete(m.id); setConfirmId(null); }}>Xóa</button>
                      <button className="btn2 chat-smbtn" onClick={() => setConfirmId(null)}>Hủy</button>
                    </>
                  ) : (
                    <>
                      <button className="xbtn" title="Trả lời" aria-label="Trả lời" onClick={() => { setReplyTo(m); input.current?.focus(); }}>
                        <IconReply size={14} />
                      </button>
                      {onPin && (
                        <button
                          className={`xbtn ${m.pinnedAt ? "pin-on" : ""}`}
                          title={m.pinnedAt ? "Bỏ ghim" : "Ghim tin"}
                          aria-label={m.pinnedAt ? "Bỏ ghim" : "Ghim tin"}
                          onClick={() => void handlePinToggle(m)}
                        >
                          <IconPin size={13} />
                        </button>
                      )}
                      {mine && onEdit && (
                        <button
                          className="xbtn"
                          title="Sửa tin"
                          aria-label="Sửa tin"
                          onClick={() => { setEditingId(m.id); setEditDraft(m.body); }}
                        >
                          <IconEdit size={13} />
                        </button>
                      )}
                      {mine && (
                        <button className="xbtn" title="Xóa tin" aria-label="Xóa tin" onClick={() => setConfirmId(m.id)}>
                          <IconTrash size={14} />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </Fragment>
          );
        })}
      </div>

      <div className="chat-compose">
        {pop && (
          <div className="chat-pop" role="listbox" aria-label="Gợi ý nhắc tên và liên kết">
            <div className="chat-pop-tabs">
              {POP_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`chat-pop-tab ${popCat === t.id ? "on" : ""}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setPopCat(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div className="chat-pop-list">
              {!popOptions.length ? (
                <div className="chat-pop-empty">Không khớp mục nào</div>
              ) : (
                popOptions.map((opt, idx) => (
                  <button
                    key={opt.uid}
                    type="button"
                    role="option"
                    aria-selected={idx === popIdx}
                    className={`chat-pop-item ${idx === popIdx ? "on" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setPopIdx(idx)}
                    onClick={() => applyMention(opt)}
                  >
                    <span className={`chat-pop-ico cat-${opt.cat}`}>{opt.icon}</span>
                    <span className="chat-pop-txt">
                      <span className="ell chat-pop-lbl">{opt.label}</span>
                      {opt.sub && <span className="ell chat-pop-sub">{opt.sub}</span>}
                    </span>
                    {opt.badge && <span className="chat-pop-badge">{opt.badge}</span>}
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {replyTo && (
          <div className="chat-replybar">
            <IconReply size={13} />
            <span className="grow ell">Đang trả lời <b>{replyTo.sender}</b>: {chatSnippet(replyTo.body, replyTo.attachments)}</span>
            <button className="xbtn" style={{ width: 24, height: 24 }} aria-label="Bỏ trả lời" onClick={() => setReplyTo(null)}>
              <IconClose size={13} />
            </button>
          </div>
        )}

        {staged.length > 0 && (
          <div className="chat-staged">
            {staged.map((s) => (
              <div key={s.localId} className={`chat-st-item ${s.isImage ? "img" : "file"} ${s.uploading ? "busy" : ""}`}>
                {s.isImage && (s.previewUrl || s.att) ? (
                  <img src={s.previewUrl ?? chatFileUrl(base, s.att!.id, false, me)} alt={s.name} />
                ) : (
                  <span className="chat-st-ico"><IconFileText size={15} /></span>
                )}
                <div className="chat-st-info">
                  <div className="ell chat-st-name" title={s.name}>{s.name}</div>
                  <div className="muted sm num">{s.uploading ? "Đang tải lên…" : fmtBytes(s.size)}</div>
                </div>
                <button type="button" className="xbtn chat-st-rm" aria-label={`Bỏ ${s.name}`} onClick={() => removeStaged(s.localId)}>
                  <IconClose size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className={`chat-inputbox ${tooLong ? "err" : ""}`}>
          <div className="chat-tools">
            <button
              type="button"
              className="xbtn chat-tbtn"
              title="Đính kèm tệp"
              aria-label="Đính kèm tệp"
              onClick={() => fileInput.current?.click()}
            >
              <IconPaperclip size={15} />
            </button>
            <button
              type="button"
              className="xbtn chat-tbtn"
              title="Gửi ảnh (hoặc Ctrl+V để dán ảnh)"
              aria-label="Gửi ảnh"
              onClick={() => imgInput.current?.click()}
            >
              <IconImage size={15} />
            </button>
            <button
              type="button"
              className={`xbtn chat-tbtn ${pop ? "on" : ""}`}
              title="Nhắc người, lịch họp, việc, tài liệu, tab (@)"
              aria-label="Nhắc bằng @"
              onClick={triggerAtButton}
            >
              <IconAt size={15} />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (list.length) void addFiles(list);
              }}
            />
            <input
              ref={imgInput}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              multiple
              hidden
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (list.length) void addFiles(list);
              }}
            />
          </div>
          <textarea
            ref={input}
            rows={1}
            value={text}
            placeholder={placeholder}
            onPaste={handlePaste}
            onChange={(e) => {
              setText(e.target.value);
              updateMentionTrigger(e.target.value, e.target.selectionStart ?? e.target.value.length);
            }}
            onClick={(e) => updateMentionTrigger(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
            onKeyDown={(e) => {
              if (pop && popOptions.length > 0) {
                if (e.key === "ArrowDown") { e.preventDefault(); setPopIdx((i) => (i + 1) % popOptions.length); return; }
                if (e.key === "ArrowUp") { e.preventDefault(); setPopIdx((i) => (i - 1 + popOptions.length) % popOptions.length); return; }
                if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  applyMention(popOptions[popIdx] ?? popOptions[0]);
                  return;
                }
              }
              if (e.key === "Escape") {
                if (pop) { e.preventDefault(); setPop(null); return; }
                setReplyTo(null);
                return;
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
          <button className="btnp chat-send" disabled={!canSend} onClick={() => void send()}>
            <IconSend size={14} />Gửi
          </button>
        </div>
        {tooLong && <div className="chat-err num">Quá {CHAT_MAX_LEN} ký tự ({text.trim().length})</div>}
      </div>

      {lightbox && (
        <div className="modal chat-lightbox" onMouseDown={(e) => e.target === e.currentTarget && setLightbox(null)}>
          <div className="chat-lb-box" role="dialog" aria-modal="true" aria-label={lightbox.name}>
            <div className="chat-lb-bar">
              <span className="ell grow"><b>{lightbox.name}</b> <span className="muted sm num">· {fmtBytes(lightbox.size)}</span></span>
              <button
                type="button"
                className="btn2"
                onClick={() => void downloadFromUrl(chatFileUrl(base, lightbox.id, true, me), lightbox.name, lightbox.size)}
              >
                <IconDownload size={14} />Tải về
              </button>
              <button type="button" className="xbtn" aria-label="Đóng xem ảnh" onClick={() => setLightbox(null)}>
                <IconClose size={16} />
              </button>
            </div>
            <div className="chat-lb-imgwrap">
              <img src={chatFileUrl(base, lightbox.id, false, me)} alt={lightbox.name} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ChatView({
  project, messages, hasMore, me, isHost = false, base, issues, meetings, docs, errors, boards, files, allMembers, onlineUsers,
  onLoadMore, onSend, onDelete, onEdit, onPin, onSearch, onRef, onAddMember, onRemoveMember, onCreateGroup, onStartDirect, onFlash,
}: {
  project: Project; messages: ChatMessage[]; hasMore: boolean; me: string; isHost?: boolean; base: string;
  issues: Issue[]; meetings: Meeting[]; docs: Doc[]; errors: ErrorLog[]; boards: BoardInfo[]; files: FileInfo[];
  allMembers: Member[]; onlineUsers: Set<string>;
  onLoadMore: () => Promise<void>;
  onSend: (body: string, replyToId: number | null, attachments: ChatAttachment[]) => Promise<boolean>;
  onDelete: (id: number) => void;
  onEdit?: (id: number, body: string) => Promise<boolean>;
  onPin?: (id: number, pinned: boolean) => Promise<void>;
  onSearch?: (opts: { q?: string; pinned?: boolean }) => Promise<ThreadMessage[]>;
  onRef: (action: ChatRefAction) => void;
  onAddMember?: (name: string) => Promise<string | null>;
  onRemoveMember?: (name: string) => Promise<string | null>;
  onCreateGroup: () => void;
  onStartDirect: (person: string) => Promise<void>;
  onFlash?: (msg: string, ok?: boolean) => void;
}) {
  const canViewChannel = !project.members?.length || project.members.some((n) => n.toLowerCase() === me.toLowerCase());
  const canManageMembers = canViewChannel || isHost;
  const [adding, setAdding] = useState(false);
  const [memberDraft, setMemberDraft] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [rmBusy, setRmBusy] = useState(false);
  const addInputRef = useRef<HTMLInputElement>(null);

  // Thành viên trong kênh: ưu tiên danh sách thành viên riêng của dự án (nếu có); dự án cũ thì dùng toàn bộ thành viên trạm chủ.
  const members = useMemo(() => {
    const seen = new Set<string>();
    if (project.members?.length) {
      for (const n of project.members) if (n) seen.add(n);
    } else {
      if (me) seen.add(me);
      for (const m of allMembers) if (m.name) seen.add(m.name);
    }
    return Array.from(seen).filter(Boolean).sort((a, b) => {
      if (a === me) return -1;
      if (b === me) return 1;
      const ao = onlineUsers.has(a) ? 1 : 0;
      const bo = onlineUsers.has(b) ? 1 : 0;
      return bo - ao || a.toLowerCase().localeCompare(b.toLowerCase());
    });
  }, [project.members, allMembers, me, onlineUsers]);

  const mentionSources = useMemo<ChatMentionSources>(() => ({
    projectKey: project.key,
    members,
    onlineUsers,
    issues,
    meetings,
    docs,
    errors,
    boards,
    files,
  }), [project.key, members, onlineUsers, issues, meetings, docs, errors, boards, files]);

  const onlineCount = useMemo(
    () => members.filter((n) => n === me || onlineUsers.has(n)).length,
    [members, me, onlineUsers],
  );

  const openAdd = () => {
    setAddErr(null);
    setAdding(true);
    window.setTimeout(() => addInputRef.current?.focus(), 20);
  };

  const submitAdd = async () => {
    if (!onAddMember) return;
    const name = memberDraft.trim().replace(/\s+/g, " ");
    if (!name || addBusy) return;
    setAddBusy(true);
    setAddErr(null);
    const e = await onAddMember(name);
    setAddBusy(false);
    if (e) {
      setAddErr(e);
    } else {
      setMemberDraft("");
      setAdding(false);
    }
  };

  const mentionedIssues = useMemo(() => {
    const re = new RegExp(`\\b(${escRe(project.key)}-\\d+)\\b`, "g");
    const keys = new Set<string>();
    for (let i = messages.length - 1; i >= 0 && keys.size < 6; i--) {
      for (const m of messages[i].body.matchAll(re)) keys.add(m[1]);
    }
    return Array.from(keys).map((k) => issues.find((i) => i.key === k)).filter((x): x is Issue => !!x);
  }, [messages, issues, project.key]);

  const mentionedMeetings = useMemo(() => {
    const re = /@\[[^\]\r\n]+\]\(meet:(\d+)\)/g;
    const ids = new Set<number>();
    for (let i = messages.length - 1; i >= 0 && ids.size < 4; i--) {
      for (const m of messages[i].body.matchAll(re)) ids.add(Number(m[1]));
    }
    return Array.from(ids).map((id) => meetings.find((x) => x.id === id)).filter((x): x is Meeting => !!x);
  }, [messages, meetings]);

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Chat</b></div>
      <div className="ph">
        <div>
          <h2>Chat</h2>
          <div className="muted num">
            {messages.length}{hasMore ? "+" : ""} tin nhắn · {members.length} thành viên ({onlineCount} đang online)
          </div>
        </div>
        <div className="grow" />
        {canManageMembers && (
          <button className="btn2" onClick={openAdd}>
            <IconUserPlus size={14} />Thêm thành viên
          </button>
        )}
        <button className="btnp" disabled={!can("chat.group")} onClick={onCreateGroup}>
          <IconUsers size={14} />Tạo nhóm mới
        </button>
      </div>
      <div className="chat-grid">
        <div className="chat">
          <div className="chat-top">
            <IconChat size={16} />
            <b># Nhóm dự án {project.key}</b>
            <div className="grow" />
            <span className="muted sm num">{members.length} thành viên</span>
          </div>
          {canViewChannel ? (
            <ChatThread
              messages={messages}
              hasMore={hasMore}
              me={me}
              base={base}
              placeholder={`Nhắn nhóm ${project.key}… (gõ @ nhắc người/lịch họp/tab, Ctrl+V dán ảnh)`}
              sources={mentionSources}
              onRef={onRef}
              onLoadMore={onLoadMore}
              onSend={onSend}
              onDelete={onDelete}
              onEdit={onEdit}
              onPin={onPin}
              onSearch={onSearch}
              onFlash={onFlash}
            />
          ) : (
            <div className="chat-locked" role="status">
              <b>Bạn chưa thuộc danh sách thành viên của dự án {project.key}</b>
              <p className="muted sm">Chỉ thành viên được thêm vào dự án mới xem và nhắn trong kênh này. Chat cá nhân và nhóm riêng của bạn vẫn hoạt động bình thường.</p>
            </div>
          )}
        </div>

        <aside className="chat-aside">
          <div className="dcard">
            <div className="row">
              <h4 className="grow">Thành viên nhóm ({members.length})</h4>
              {canManageMembers && onAddMember && (
                <button className="link sm" onClick={() => (adding ? setAdding(false) : openAdd())}>
                  <IconUserPlus size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                  {adding ? "Đóng" : "Thêm"}
                </button>
              )}
            </div>

            {adding && (
              <div className="grp-picker">
                <input
                  ref={addInputRef}
                  className="inp"
                  value={memberDraft}
                  maxLength={60}
                  placeholder="Nhập tên thành viên…"
                  onChange={(e) => { setMemberDraft(e.target.value); setAddErr(null); }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submitAdd();
                    if (e.key === "Escape") { setAdding(false); setAddErr(null); }
                  }}
                />
                {addErr && <div className="gerr">{addErr}</div>}
                <div className="row" style={{ gap: 6 }}>
                  <button className="btnp chat-smbtn grow" disabled={addBusy || !memberDraft.trim()} onClick={() => void submitAdd()}>
                    {addBusy ? "Đang thêm…" : "Thêm thành viên"}
                  </button>
                  <button className="btn2 chat-smbtn" disabled={addBusy} onClick={() => { setAdding(false); setAddErr(null); }}>Hủy</button>
                </div>
              </div>
            )}

            <div className="chat-members">
              {members.map((name) => {
                const isMe = name === me;
                const isOn = isMe || onlineUsers.has(name);
                const confirming = confirmRemove === name;
                return (
                  <div key={name} className="chat-mem">
                    <span className="chat-avwrap">
                      <span className="av sm" style={avatarStyle(name)}>{initials(name)}</span>
                      <i className={`chat-presence ${isOn ? "on" : ""}`} />
                    </span>
                    <span className="ell grow">{name}{isMe ? " (bạn)" : ""}</span>
                    {!isMe && (confirming ? (
                      <span className="row" style={{ gap: 4 }}>
                        <button
                          type="button"
                          className="btnbad chat-xsbtn"
                          disabled={rmBusy}
                          onClick={async () => {
                            if (!onRemoveMember) return;
                            setRmBusy(true);
                            const err = await onRemoveMember(name);
                            setRmBusy(false);
                            if (err) setAddErr(err);
                            else setConfirmRemove(null);
                          }}
                        >
                          Xóa
                        </button>
                        <button type="button" className="btn2 chat-xsbtn" disabled={rmBusy} onClick={() => setConfirmRemove(null)}>
                          Hủy
                        </button>
                      </span>
                    ) : (
                      <span className="row" style={{ gap: 4 }}>
                        <button
                          type="button"
                          className="link sm chat-dm-btn"
                          title={`Nhắn riêng với ${name}`}
                          onClick={() => void onStartDirect(name)}
                        >
                          Nhắn
                        </button>
                        {onRemoveMember && (
                          <button
                            type="button"
                            className="xbtn chat-mem-rm"
                            title={`Xóa ${name} khỏi nhóm`}
                            aria-label={`Xóa thành viên ${name}`}
                            onClick={() => { setConfirmRemove(name); setAddErr(null); }}
                          >
                            <IconClose size={12} />
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
          {mentionedMeetings.length > 0 && (
            <div className="dcard">
              <h4>Lịch họp được nhắc</h4>
              <div className="chat-refs">
                {mentionedMeetings.map((mt) => (
                  <div key={mt.id} className="chat-refrow">
                    <div className="row" style={{ gap: 6 }}>
                      {mt.mode === "meet" ? <IconVideo size={13} /> : <IconMeetings size={13} />}
                      <button type="button" className="ell grow chat-refbtn" onClick={() => onRef({ kind: "meeting", id: mt.id })}>
                        {mt.title}
                      </button>
                    </div>
                    <div className="row" style={{ marginTop: 4, gap: 6 }}>
                      <span className="muted sm num grow">{fmtDateTime(mt.startsAt)}</span>
                      {mt.meetUrl && (
                        <button type="button" className="link sm" onClick={() => onRef({ kind: "url", url: mt.meetUrl })}>
                          Vào Meet
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
          {mentionedIssues.length > 0 && (
            <div className="dcard">
              <h4>Việc được nhắc</h4>
              <div className="chat-refs">
                {mentionedIssues.map((it) => (
                  <button key={it.id} className="chat-refrow" onClick={() => onRef({ kind: "issue", id: it.id })}>
                    <div className="row">
                      <span className="key">{it.key}</span>
                      <div className="grow" />
                      <span className="pill" style={STATUS_PILL[it.status]}>{STATUS_LABEL[it.status]}</span>
                    </div>
                    <div className="ell chat-reftitle">{it.title}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
