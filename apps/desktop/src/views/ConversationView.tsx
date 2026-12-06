// Khung trò chuyện nhóm và cá nhân (kiểu Teams), dùng lại bong bóng của ChatView.
import { useMemo, useState } from "react";
import {
  CONVERSATION_NAME_MAX, type BoardInfo, type ChatAttachment, type Conversation, type ConversationMessage,
  type ConversationPatch, type Doc, type ErrorLog, type FileInfo, type Issue, type Meeting, type Member,
} from "@app/shared";
import { IconCheck, IconClose, IconEdit, IconLogout, IconUserPlus, IconUsers } from "../icons";
import { avatarStyle, convTitle, fmtDateTime, initials, otherMember } from "../ui";
import { ChatThread, type ChatMentionSources, type ChatRefAction, type ThreadMessage } from "./ChatView";

export function ConversationView({
  conversation, messages, hasMore, me, base, projectKey, issues, meetings, docs, errors, boards, files,
  allMembers, onlineUsers, onLoadMore, onSend, onDelete, onEdit, onPin, onSearch, onPatch, onRefreshMembers, onRef, onFlash,
}: {
  conversation: Conversation;
  messages: ConversationMessage[];
  hasMore: boolean;
  me: string;
  base: string;
  projectKey?: string;
  issues: Issue[];
  meetings: Meeting[];
  docs: Doc[];
  errors: ErrorLog[];
  boards: BoardInfo[];
  files: FileInfo[];
  allMembers: Member[];
  onlineUsers: Set<string>;
  onLoadMore: () => Promise<void>;
  onSend: (body: string, replyToId: number | null, attachments: ChatAttachment[]) => Promise<boolean>;
  onDelete: (id: number) => void;
  onEdit?: (id: number, body: string) => Promise<boolean>;
  onPin?: (id: number, pinned: boolean) => Promise<void>;
  onSearch?: (opts: { q?: string; pinned?: boolean }) => Promise<ThreadMessage[]>;
  onPatch: (patch: ConversationPatch) => Promise<string | null>;
  onRefreshMembers: () => Promise<void>;
  onRef: (action: ChatRefAction) => void;
  onFlash?: (msg: string, ok?: boolean) => void;
}) {
  const isGroup = conversation.kind === "group";
  const other = otherMember(conversation, me);
  const title = convTitle(conversation, me);
  const otherOnline = !isGroup && onlineUsers.has(other);
  const otherInfo = !isGroup ? allMembers.find((m) => m.name === other) : undefined;
  const onlineCount = useMemo(
    () => conversation.members.filter((m) => onlineUsers.has(m)).length,
    [conversation.members, onlineUsers],
  );

  // Quản lý nhóm (chỉ dùng khi kind === "group")
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(conversation.name);
  const [adding, setAdding] = useState(false);
  const [pickedAdd, setPickedAdd] = useState<string[]>([]);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const availableToAdd = useMemo(
    () => allMembers.filter((m) => !conversation.members.includes(m.name)),
    [allMembers, conversation.members],
  );

  const mentionSources = useMemo<ChatMentionSources>(() => ({
    projectKey,
    members: conversation.members,
    onlineUsers,
    issues,
    meetings,
    docs,
    errors,
    boards,
    files,
  }), [projectKey, conversation.members, onlineUsers, issues, meetings, docs, errors, boards, files]);

  const saveRename = async () => {
    const next = nameDraft.trim();
    if (!next || next === conversation.name) { setRenaming(false); setErr(null); return; }
    setBusy(true);
    setErr(null);
    const e = await onPatch({ name: next });
    setBusy(false);
    if (e) setErr(e);
    else setRenaming(false);
  };

  const openAdd = () => {
    setErr(null);
    setPickedAdd([]);
    setAdding((v) => !v);
    void onRefreshMembers();
  };

  const submitAdd = async () => {
    if (!pickedAdd.length) return;
    setBusy(true);
    setErr(null);
    const e = await onPatch({ addMembers: pickedAdd });
    setBusy(false);
    if (e) setErr(e);
    else { setPickedAdd([]); setAdding(false); }
  };

  const removeMember = async (person: string) => {
    setBusy(true);
    setErr(null);
    const e = await onPatch({ removeMembers: [person] });
    setBusy(false);
    if (e) setErr(e);
    else setConfirmRemove(null);
  };

  const leaveGroup = async () => {
    setBusy(true);
    setErr(null);
    const e = await onPatch({ removeMembers: [me] });
    setBusy(false);
    if (e) setErr(e);
  };

  return (
    <>
      <div className="crumb">
        <span>Chat</span>
        <span>/</span>
        <span>{isGroup ? "Nhóm" : "Cá nhân"}</span>
        <span>/</span>
        <b>{title}</b>
      </div>
      <div className="ph">
        <div>
          <h2>{title}</h2>
          <div className="muted num">
            {isGroup
              ? `${conversation.members.length} thành viên · ${onlineCount} đang online`
              : otherOnline
                ? "Đang online"
                : otherInfo?.lastSeen ? `Hoạt động gần nhất ${fmtDateTime(otherInfo.lastSeen)}` : "Ngoại tuyến"}
          </div>
        </div>
        <div className="grow" />
        <button className="btn2 chat-drawer-btn" onClick={() => setDrawerOpen((v) => !v)}>
          <IconUsers size={14} />
          {isGroup ? `Thành viên (${conversation.members.length})` : "Thông tin"}
        </button>
      </div>

      <div className="chat-grid">
        <div className="chat">
          <div className="chat-top">
            {isGroup ? (
              <IconUsers size={16} />
            ) : (
              <span className="chat-avwrap">
                <span className="av sm" style={avatarStyle(other)}>{initials(other)}</span>
                <i className={`chat-presence ${otherOnline ? "on" : ""}`} />
              </span>
            )}
            <b className="ell">{title}</b>
            <div className="grow" />
            {isGroup ? (
              <span className="muted sm num">{conversation.members.length} thành viên</span>
            ) : (
              <span className={`mem-status ${otherOnline ? "on" : ""}`}>
                {otherOnline ? "Đang online" : "Ngoại tuyến"}
              </span>
            )}
          </div>
          <ChatThread
            messages={messages}
            hasMore={hasMore}
            me={me}
            base={base}
            showSender={isGroup}
            placeholder={isGroup ? `Nhắn nhóm ${title}… (gõ @ nhắc người/lịch họp/tab, Ctrl+V dán ảnh)` : `Nhắn ${other}… (gõ @ nhắc lịch họp/việc, Ctrl+V dán ảnh)`}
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
        </div>

        <aside className={`chat-aside ${drawerOpen ? "open" : ""}`}>
          {isGroup ? (
            <>
              <div className="dcard">
                <div className="row">
                  <h4 className="grow">Thông tin nhóm</h4>
                  {!renaming && (
                    <button className="link sm" onClick={() => { setNameDraft(conversation.name); setRenaming(true); setErr(null); }}>
                      <IconEdit size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />Đổi tên
                    </button>
                  )}
                </div>
                {renaming ? (
                  <div className="grp-edit">
                    <input className="inp" value={nameDraft} maxLength={CONVERSATION_NAME_MAX} autoFocus
                      onChange={(e) => setNameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void saveRename();
                        if (e.key === "Escape") { setRenaming(false); setErr(null); }
                      }} />
                    <div className="row" style={{ gap: 6 }}>
                      <button className="btnp chat-smbtn grow" disabled={busy || !nameDraft.trim()} onClick={() => void saveRename()}>Lưu</button>
                      <button className="btn2 chat-smbtn" disabled={busy} onClick={() => { setRenaming(false); setErr(null); }}>Hủy</button>
                    </div>
                  </div>
                ) : (
                  <div className="grp-name wrap">{conversation.name}</div>
                )}
                {err && <div className="gerr">{err}</div>}
              </div>

              <div className="dcard">
                <div className="row">
                  <h4 className="grow">Thành viên ({conversation.members.length})</h4>
                  <button className="link sm" onClick={openAdd}>
                    <IconUserPlus size={12} style={{ verticalAlign: "-2px", marginRight: 4 }} />
                    {adding ? "Đóng" : "Thêm"}
                  </button>
                </div>

                {adding && (
                  <div className="grp-picker">
                    {!availableToAdd.length ? (
                      <div className="muted sm">Tất cả thành viên đã ở trong nhóm.</div>
                    ) : (
                      <>
                        <div className="grp-picklist">
                          {availableToAdd.map((m) => {
                            const on = pickedAdd.includes(m.name);
                            const isOn = onlineUsers.has(m.name) || m.online;
                            return (
                              <button key={m.name} type="button" className={`mem-row sm ${on ? "on" : ""}`}
                                onClick={() => setPickedAdd((p) => (p.includes(m.name) ? p.filter((x) => x !== m.name) : [...p, m.name]))}>
                                <span className={`mem-chk sm ${on ? "on" : ""}`}>{on && <IconCheck size={10} />}</span>
                                <span className="chat-avwrap">
                                  <span className="av xs" style={avatarStyle(m.name)}>{initials(m.name)}</span>
                                  <i className={`chat-presence ${isOn ? "on" : ""}`} />
                                </span>
                                <span className="ell grow">{m.name}</span>
                              </button>
                            );
                          })}
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          <button className="btnp chat-smbtn grow" disabled={busy || !pickedAdd.length} onClick={() => void submitAdd()}>
                            Thêm ({pickedAdd.length})
                          </button>
                          <button className="btn2 chat-smbtn" disabled={busy} onClick={() => setAdding(false)}>Hủy</button>
                        </div>
                      </>
                    )}
                  </div>
                )}

                <div className="chat-members">
                  {conversation.members.map((person) => {
                    const isOn = onlineUsers.has(person);
                    const isMe = person === me;
                    const confirming = confirmRemove === person;
                    return (
                      <div key={person} className="chat-mem">
                        <span className="chat-avwrap">
                          <span className="av sm" style={avatarStyle(person)}>{initials(person)}</span>
                          <i className={`chat-presence ${isOn ? "on" : ""}`} />
                        </span>
                        <span className="ell grow">{person}{isMe ? " (bạn)" : ""}</span>
                        {!isMe && (confirming ? (
                          <span className="row" style={{ gap: 4 }}>
                            <button className="btnbad chat-xsbtn" disabled={busy} onClick={() => void removeMember(person)}>Bỏ</button>
                            <button className="btn2 chat-xsbtn" disabled={busy} onClick={() => setConfirmRemove(null)}>Hủy</button>
                          </span>
                        ) : (
                          <button className="xbtn chat-mem-rm" title={`Bỏ ${person} khỏi nhóm`} aria-label={`Bỏ ${person}`}
                            onClick={() => { setConfirmRemove(person); setErr(null); }}>
                            <IconClose size={12} />
                          </button>
                        ))}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="dcard">
                {confirmLeave ? (
                  <>
                    <div className="sm">Rời khỏi nhóm <b>{conversation.name}</b>?</div>
                    <div className="row" style={{ gap: 6 }}>
                      <button className="btnbad chat-smbtn grow" disabled={busy} onClick={() => void leaveGroup()}>Xác nhận rời</button>
                      <button className="btn2 chat-smbtn" disabled={busy} onClick={() => setConfirmLeave(false)}>Hủy</button>
                    </div>
                  </>
                ) : (
                  <button className="btnbad" style={{ justifyContent: "center" }} onClick={() => { setConfirmLeave(true); setErr(null); }}>
                    <IconLogout size={14} />Rời nhóm
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="dcard">
              <h4>Trò chuyện cá nhân</h4>
              <div className="row" style={{ gap: 10 }}>
                <span className="chat-avwrap">
                  <span className="av chat-av" style={avatarStyle(other)}>{initials(other)}</span>
                  <i className={`chat-presence ${otherOnline ? "on" : ""}`} />
                </span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="ell" style={{ fontWeight: 700 }}>{other}</div>
                  <div className={`mem-status ${otherOnline ? "on" : ""}`}>
                    {otherOnline ? "Đang online" : "Ngoại tuyến"}
                  </div>
                </div>
              </div>
              {otherInfo?.lastSeen && !otherOnline && (
                <div className="muted sm num">Lần cuối: {fmtDateTime(otherInfo.lastSeen)}</div>
              )}
            </div>
          )}
        </aside>
      </div>
    </>
  );
}
