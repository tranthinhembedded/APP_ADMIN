// Chat kênh chung của dự án — bố cục kiểu Zalo (người khác trái, mình phải) trong hệ màu Obsidian Violet Neon.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CHAT_MAX_LEN, STATUS_LABEL, type ChatMessage, type Issue, type Member, type Project } from "@app/shared";
import { IconChat, IconClose, IconReply, IconSend, IconTrash, IconUserPlus, IconUsers } from "../icons";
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

export function ChatView({
  project, messages, hasMore, me, issues, allMembers, onlineUsers,
  onLoadMore, onSend, onDelete, onOpenIssue, onAddMember, onRemoveMember, onCreateGroup, onStartDirect,
}: {
  project: Project; messages: ChatMessage[]; hasMore: boolean; me: string; issues: Issue[];
  allMembers: Member[]; onlineUsers: Set<string>;
  onLoadMore: () => Promise<void>; onSend: (body: string, replyToId: number | null) => Promise<boolean>;
  onDelete: (id: number) => void; onOpenIssue: (id: number) => void;
  onAddMember: (name: string) => Promise<string | null>;
  onRemoveMember: (name: string) => Promise<string | null>;
  onCreateGroup: () => void;
  onStartDirect: (person: string) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const [memberDraft, setMemberDraft] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [rmBusy, setRmBusy] = useState(false);
  const addInputRef = useRef<HTMLInputElement>(null);

  // Thành viên trong kênh: lấy từ danh sách thành viên trạm chủ + chính mình, ưu tiên người đang online.
  const members = useMemo(() => {
    const seen = new Set<string>([me]);
    for (const m of allMembers) if (m.name) seen.add(m.name);
    return Array.from(seen).filter(Boolean).sort((a, b) => {
      if (a === me) return -1;
      if (b === me) return 1;
      const ao = onlineUsers.has(a) ? 1 : 0;
      const bo = onlineUsers.has(b) ? 1 : 0;
      return bo - ao || a.toLowerCase().localeCompare(b.toLowerCase());
    });
  }, [allMembers, me, onlineUsers]);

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
        <div>
          <h2>Chat</h2>
          <div className="muted num">
            {messages.length}{hasMore ? "+" : ""} tin nhắn · {members.length} thành viên ({onlineCount} đang online)
          </div>
        </div>
        <div className="grow" />
        <button className="btn2" onClick={openAdd}>
          <IconUserPlus size={14} />Thêm thành viên
        </button>
        <button className="btnp" onClick={onCreateGroup}>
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
          <ChatThread
            messages={messages} hasMore={hasMore} me={me}
            placeholder={`Nhập tin nhắn tới nhóm ${project.key}…`}
            renderText={(body) => renderBody(body, project.key, issues, me, onOpenIssue)}
            onLoadMore={onLoadMore} onSend={onSend} onDelete={onDelete}
          />
        </div>

        <aside className="chat-aside">
          <div className="dcard">
            <div className="row">
              <h4 className="grow">Thành viên nhóm ({members.length})</h4>
              <button className="link sm" onClick={() => (adding ? setAdding(false) : openAdd())}>
                <IconUserPlus size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                {adding ? "Đóng" : "Thêm"}
              </button>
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
                        <button
                          type="button"
                          className="xbtn chat-mem-rm"
                          title={`Xóa ${name} khỏi nhóm`}
                          aria-label={`Xóa thành viên ${name}`}
                          onClick={() => { setConfirmRemove(name); setAddErr(null); }}
                        >
                          <IconClose size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                );
              })}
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
