// Chat kênh chung của dự án.
// Khung dữ liệu và thao tác do Claude dựng, dùng class có sẵn + vài style tối thiểu (style inline).
// Giao diện hoàn chỉnh do agy làm: các class chat-* để sẵn cho agy viết CSS.
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CHAT_MAX_LEN, type ChatMessage, type Issue, type Project } from "@app/shared";
import { avatarStyle, dayLabel, fmtTime, initials } from "../ui";

type P = { size?: number };
/** Icon tạm, agy chuyển vào icons.tsx. */
export const IconChat = ({ size = 16 }: P) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" /><path d="M8.5 10.5h7" /><path d="M8.5 14h4.5" />
  </svg>
);

/** Gom tin liên tiếp của cùng một người trong 5 phút để bớt lặp tên. */
const sameGroup = (a: ChatMessage | undefined, b: ChatMessage) =>
  !!a && a.sender === b.sender && dayLabel(a.createdAt) === dayLabel(b.createdAt)
  && new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() < 5 * 60_000;

/** Mã việc (VD: DSP-4) thành liên kết, @tên được tô nổi. */
function renderBody(body: string, projectKey: string, issues: Issue[], me: string, onOpenIssue: (id: number) => void): ReactNode[] {
  const re = new RegExp(`\\b(${projectKey}-\\d+)\\b|@([\\p{L}\\d_]+)`, "gu");
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of body.matchAll(re)) {
    if (m.index > last) out.push(body.slice(last, m.index));
    const issue = m[1] ? issues.find((i) => i.key === m[1]) : undefined;
    if (issue) {
      out.push(<button key={m.index} className="key chat-issue" title={issue.title} onClick={() => onOpenIssue(issue.id)}
        style={{ textDecoration: "underline", cursor: "pointer" }}>{m[0]}</button>);
    } else if (m[2]) {
      const isMe = me.toLowerCase().split(/\s+/).includes(m[2].toLowerCase());
      out.push(<b key={m.index} className={`chat-mention ${isMe ? "chat-mention-me" : ""}`} style={{ color: isMe ? "var(--warn)" : "var(--lav)" }}>{m[0]}</b>);
    } else out.push(m[0]);
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push(body.slice(last));
  return out;
}

export function ChatView({ project, messages, hasMore, me, issues, onLoadMore, onSend, onDelete, onOpenIssue }: {
  project: Project; messages: ChatMessage[]; hasMore: boolean; me: string; issues: Issue[];
  onLoadMore: () => Promise<void>; onSend: (body: string, replyToId: number | null) => Promise<boolean>;
  onDelete: (id: number) => void; onOpenIssue: (id: number) => void;
}) {
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [loadingOld, setLoadingOld] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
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
  // Tin của chính mình thì luôn cuộn xuống.
  useEffect(() => {
    const m = messages.at(-1);
    if (m?.sender === me && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lastId]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadOld = async () => {
    if (loadingOld || !box.current) return;
    setLoadingOld(true);
    oldHeight.current = box.current.scrollHeight;
    try { await onLoadMore(); } finally { setLoadingOld(false); }
  };
  const send = async () => {
    const body = text.trim();
    if (!body || sending || body.length > CHAT_MAX_LEN) return;
    setSending(true);
    atBottom.current = true;
    if (await onSend(body, replyTo?.id ?? null)) { setText(""); setReplyTo(null); }
    setSending(false);
    input.current?.focus();
  };
  const tooLong = text.trim().length > CHAT_MAX_LEN;

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Chat</b></div>
      <div className="ph">
        <div><h2>Chat</h2><div className="muted num">{messages.length}{hasMore ? "+" : ""} tin</div></div>
      </div>
      <div className="tbl chat">
        <div ref={box} className="chat-list" style={{ flex: 1, overflowY: "auto", overflowX: "hidden", padding: "10px 14px" }}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
            if (el.scrollTop < 40 && hasMore) void loadOld();
          }}>
          {hasMore && (
            <div style={{ textAlign: "center", padding: 6 }}>
              <button className="btn2" disabled={loadingOld} onClick={() => void loadOld()}>{loadingOld ? "Đang tải…" : "Tải tin cũ hơn"}</button>
            </div>
          )}
          {!messages.length && <div className="empty-row">Chưa có tin nhắn.</div>}
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay = !prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt);
            const grouped = !newDay && sameGroup(prev, m);
            const mine = m.sender === me;
            return (
              <Fragment key={m.id}>
                {newDay && <div className="chat-day muted" style={{ textAlign: "center", margin: "10px 0 6px", fontWeight: 600 }}>{dayLabel(m.createdAt)}</div>}
                <div className={`chat-msg ${mine ? "mine" : ""} ${grouped ? "grouped" : ""}`}
                  style={{ display: "flex", gap: 10, padding: grouped ? "1px 0" : "8px 0 1px", alignItems: "flex-start" }}>
                  <div style={{ width: 24, flex: "none" }}>
                    {!grouped && <span className="av" style={avatarStyle(m.sender)}>{initials(m.sender)}</span>}
                  </div>
                  <div className="grow" style={{ minWidth: 0 }}>
                    {!grouped && (
                      <div className="row" style={{ gap: 8 }}>
                        <b>{m.sender}</b><span className="muted num">{fmtTime(m.createdAt)}</span>
                      </div>
                    )}
                    {m.reply && (
                      <div className="chat-quote muted wrap" style={{ borderLeft: "2px solid var(--line-glow)", paddingLeft: 8, margin: "2px 0" }}>
                        <b>{m.reply.sender}</b>: {m.reply.body}
                      </div>
                    )}
                    <div className="chat-body wrap" style={{ whiteSpace: "pre-wrap" }} title={grouped ? fmtTime(m.createdAt) : undefined}>
                      {renderBody(m.body, project.key, issues, me, onOpenIssue)}
                    </div>
                  </div>
                  <div className="row chat-act" style={{ gap: 4, flex: "none" }}>
                    {confirmId === m.id ? (
                      <><button className="btnbad" onClick={() => { onDelete(m.id); setConfirmId(null); }}>XÓA</button>
                        <button className="btn2" onClick={() => setConfirmId(null)}>HỦY</button></>
                    ) : (
                      <><button className="link" onClick={() => { setReplyTo(m); input.current?.focus(); }}>Trả lời</button>
                        {mine && <button className="link" onClick={() => setConfirmId(m.id)}>Xóa</button>}</>
                    )}
                  </div>
                </div>
              </Fragment>
            );
          })}
        </div>
        <div className="chat-compose" style={{ borderTop: "1px solid var(--line)", padding: 10, display: "flex", flexDirection: "column", gap: 6 }}>
          {replyTo && (
            <div className="row muted" style={{ gap: 8 }}>
              <span className="grow ell">Trả lời <b>{replyTo.sender}</b>: {replyTo.body}</span>
              <button className="link" onClick={() => setReplyTo(null)}>Bỏ</button>
            </div>
          )}
          <div className="row" style={{ gap: 8, alignItems: "flex-end" }}>
            <textarea ref={input} className="inp grow" rows={2} value={text} style={{ resize: "none" }}
              placeholder={`Nhắn cho nhóm ${project.key}. VD: ${project.key}-4 xong phần test, @An xem giúp`}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
                if (e.key === "Escape") setReplyTo(null);
              }} />
            <button className="btnp" disabled={!text.trim() || sending || tooLong} onClick={() => void send()}>GỬI</button>
          </div>
          {tooLong && <b style={{ color: "var(--bad)", fontSize: 12.5 }}>Quá {CHAT_MAX_LEN} ký tự ({text.trim().length})</b>}
        </div>
      </div>
    </>
  );
}
