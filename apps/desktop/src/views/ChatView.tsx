// Chat kênh chung của dự án — bố cục kiểu Zalo (người khác trái, mình phải) trong hệ màu Obsidian Violet Neon.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CHAT_MAX_LEN, STATUS_LABEL, type ChatMessage, type Issue, type Project } from "@app/shared";
import { IconChat, IconClose, IconReply, IconSend, IconTrash } from "../icons";
import { STATUS_PILL, avatarStyle, dayLabel, fmtTime, initials } from "../ui";

/** Kiểu tin tối thiểu dùng chung giữa chat dự án và trò chuyện nhóm/cá nhân. */
export type ThreadMessage = Omit<ChatMessage, "projectId">;

/** Gom tin liên tiếp của cùng một người trong 5 phút để bớt lặp tên và avatar. */
const sameGroup = (a: ThreadMessage | undefined, b: ThreadMessage | undefined) =>
  !!a && !!b && a.sender === b.sender && dayLabel(a.createdAt) === dayLabel(b.createdAt)
  && new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() < 5 * 60_000;

/** Tô nổi @tên trong tin nhắn (dùng cho trò chuyện nhóm/cá nhân). */
export function renderMentions(body: string, me: string): ReactNode[] {
  const re = /@([\p{L}\d_]+)/gu;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of body.matchAll(re)) {
    if (m.index > last) out.push(body.slice(last, m.index));
    const isMe = me.toLowerCase().split(/\s+/).includes(m[1].toLowerCase());
    out.push(<span key={m.index} className={`chat-mention ${isMe ? "chat-mention-me" : ""}`}>{m[0]}</span>);
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push(body.slice(last));
  return out;
}

/** Mã việc (VD: DSP-4) thành liên kết, @tên được tô nổi. */
function renderBody(body: string, projectKey: string, issues: Issue[], me: string, onOpenIssue: (id: number) => void): ReactNode[] {
  const re = new RegExp(`\\b(${projectKey}-\\d+)\\b|@([\\p{L}\\d_]+)`, "gu");
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of body.matchAll(re)) {
    if (m.index > last) out.push(body.slice(last, m.index));
    const issue = m[1] ? issues.find((i) => i.key === m[1]) : undefined;
    if (issue) {
      out.push(<button key={m.index} className="chat-issue" title={issue.title} onClick={() => onOpenIssue(issue.id)}>{m[0]}</button>);
    } else if (m[2]) {
      const isMe = me.toLowerCase().split(/\s+/).includes(m[2].toLowerCase());
      out.push(<span key={m.index} className={`chat-mention ${isMe ? "chat-mention-me" : ""}`}>{m[0]}</span>);
    } else out.push(m[0]);
    last = m.index + m[0].length;
  }
  if (last < body.length) out.push(body.slice(last));
  return out;
}

/** Khung luồng tin nhắn + ô soạn tin dùng lại cho cả kênh dự án và trò chuyện nhóm/cá nhân. */
export function ChatThread({ messages, hasMore, me, placeholder, showSender = true, renderText, onLoadMore, onSend, onDelete }: {
  messages: ThreadMessage[]; hasMore: boolean; me: string; placeholder: string; showSender?: boolean;
  renderText: (body: string) => ReactNode[];
  onLoadMore: () => Promise<void>; onSend: (body: string, replyToId: number | null) => Promise<boolean>;
  onDelete: (id: number) => void;
}) {
  const [text, setText] = useState("");
  const [replyTo, setReplyTo] = useState<ThreadMessage | null>(null);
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
      <div ref={box} className="chat-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          if (el.scrollTop < 40 && hasMore) void loadOld();
        }}>
        {hasMore && (
          <div className="chat-more">
            <button className="btn2" disabled={loadingOld} onClick={() => void loadOld()}>{loadingOld ? "Đang tải…" : "Tải tin cũ hơn"}</button>
          </div>
        )}
        {!messages.length && <div className="empty-row">Chưa có tin nhắn</div>}
        {messages.map((m, i) => {
          const prev = messages[i - 1];
          const next = messages[i + 1];
          const newDay = !prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt);
          const grouped = !newDay && sameGroup(prev, m);
          const lastInGroup = !next || !sameGroup(m, next);
          const mine = m.sender === me;
          const confirming = confirmId === m.id;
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
                      <span className="ell">{m.reply.body}</span>
                    </div>
                  )}
                  <div className="chat-body">
                    {renderText(m.body)}
                  </div>
                  {lastInGroup && <div className="chat-time num">{fmtTime(m.createdAt)}</div>}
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
        {replyTo && (
          <div className="chat-replybar">
            <IconReply size={13} />
            <span className="grow ell">Đang trả lời <b>{replyTo.sender}</b>: {replyTo.body}</span>
            <button className="xbtn" style={{ width: 24, height: 24 }} aria-label="Bỏ trả lời" onClick={() => setReplyTo(null)}>
              <IconClose size={13} />
            </button>
          </div>
        )}
        <div className={`chat-inputbox ${tooLong ? "err" : ""}`}>
          <textarea ref={input} rows={1} value={text}
            placeholder={placeholder}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
              if (e.key === "Escape") setReplyTo(null);
            }} />
          <button className="btnp chat-send" disabled={!text.trim() || sending || tooLong} onClick={() => void send()}>
            <IconSend size={14} />Gửi
          </button>
        </div>
        {tooLong && <div className="chat-err num">Quá {CHAT_MAX_LEN} ký tự ({text.trim().length})</div>}
      </div>
    </>
  );
}

export function ChatView({ project, messages, hasMore, me, issues, onLoadMore, onSend, onDelete, onOpenIssue }: {
  project: Project; messages: ChatMessage[]; hasMore: boolean; me: string; issues: Issue[];
  onLoadMore: () => Promise<void>; onSend: (body: string, replyToId: number | null) => Promise<boolean>;
  onDelete: (id: number) => void; onOpenIssue: (id: number) => void;
}) {
  // Thành viên trong kênh và các việc được nhắc gần đây (từ dữ liệu đang có).
  const members = useMemo(() => {
    const seen = new Set<string>([me]);
    for (let i = messages.length - 1; i >= 0; i--) seen.add(messages[i].sender);
    return Array.from(seen).filter(Boolean);
  }, [messages, me]);

  const mentionedIssues = useMemo(() => {
    const re = new RegExp(`\\b(${project.key}-\\d+)\\b`, "g");
    const keys = new Set<string>();
    for (let i = messages.length - 1; i >= 0 && keys.size < 6; i--) {
      for (const m of messages[i].body.matchAll(re)) keys.add(m[1]);
    }
    return Array.from(keys).map((k) => issues.find((i) => i.key === k)).filter((x): x is Issue => !!x);
  }, [messages, issues, project.key]);

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Chat</b></div>
      <div className="ph">
        <div><h2>Chat</h2><div className="muted num">{messages.length}{hasMore ? "+" : ""} tin nhắn</div></div>
      </div>
      <div className="chat-grid">
        <div className="chat">
          <div className="chat-top">
            <IconChat size={16} />
            <b># Nhóm dự án {project.key}</b>
            <div className="grow" />
            <span className="muted sm num">{members.length} thành viên</span>
          </div>
          <ChatThread
            messages={messages} hasMore={hasMore} me={me}
            placeholder={`Nhập tin nhắn tới nhóm ${project.key}…`}
            renderText={(body) => renderBody(body, project.key, issues, me, onOpenIssue)}
            onLoadMore={onLoadMore} onSend={onSend} onDelete={onDelete}
          />
        </div>

        <aside className="chat-aside">
          <div className="dcard">
            <h4>Thành viên nhóm</h4>
            <div className="chat-members">
              {members.map((name) => (
                <div key={name} className="chat-mem">
                  <span className="av sm" style={avatarStyle(name)}>{initials(name)}</span>
                  <span className="ell grow">{name}{name === me ? " (bạn)" : ""}</span>
                </div>
              ))}
            </div>
          </div>
          {mentionedIssues.length > 0 && (
            <div className="dcard">
              <h4>Việc được nhắc</h4>
              <div className="chat-refs">
                {mentionedIssues.map((it) => (
                  <button key={it.id} className="chat-refrow" onClick={() => onOpenIssue(it.id)}>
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
