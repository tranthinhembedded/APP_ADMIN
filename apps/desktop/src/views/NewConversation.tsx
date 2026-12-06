// Hộp thoại tạo cuộc trò chuyện mới (cá nhân 1-1 hoặc nhóm từ 2 người trở lên).
import { useEffect, useMemo, useRef, useState } from "react";
import { can } from "../api";
import { CONVERSATION_NAME_MAX, GROUP_MAX_MEMBERS, type Member, type NewConversation } from "@app/shared";
import { IconCheck, IconClose, IconSearch, IconUserPlus, IconUsers } from "../icons";
import { avatarStyle, initials } from "../ui";

export function NewConversationDialog({
  members, onlineUsers, me, initialMode = "direct", onRefreshMembers, onAddMember, onSubmit, onCancel,
}: {
  members: Member[]; onlineUsers: Set<string>; me: string;
  initialMode?: "direct" | "group";
  onRefreshMembers: () => Promise<void>;
  onAddMember?: (name: string) => Promise<string | null>;
  onSubmit: (input: NewConversation) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [mode, setMode] = useState<"direct" | "group">(initialMode);
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [addingMember, setAddingMember] = useState(false);
  const [newMemberName, setNewMemberName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => { void onRefreshMembers(); }, [onRefreshMembers]);
  useEffect(() => {
    if (mode === "group") nameInput.current?.focus();
  }, [mode]);

  const others = useMemo(() => {
    const q = query.trim().toLowerCase();
    return members
      .filter((m) => m.name !== me && (!q || m.name.toLowerCase().includes(q)))
      .sort((a, b) => {
        const ao = onlineUsers.has(a.name) || a.online ? 1 : 0;
        const bo = onlineUsers.has(b.name) || b.online ? 1 : 0;
        return bo - ao || a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      });
  }, [members, onlineUsers, me, query]);

  const isGroup = mode === "group" || selected.length >= 2;
  const maxOthers = GROUP_MAX_MEMBERS - 1;
  const trimmedName = name.trim();
  const nameErr = isGroup && trimmedName.length > CONVERSATION_NAME_MAX
    ? `Tên nhóm tối đa ${CONVERSATION_NAME_MAX} ký tự`
    : selected.length > maxOthers
      ? `Nhóm tối đa ${GROUP_MAX_MEMBERS} người (gồm cả bạn)`
      : null;

  const canSubmit = !busy && !nameErr && selected.length >= 1 && (!isGroup || trimmedName.length > 0);

  const toggle = (person: string) => {
    setErr(null);
    setSelected((prev) => {
      if (prev.includes(person)) return prev.filter((x) => x !== person);
      const next = [...prev, person];
      if (next.length >= 2 && mode === "direct") setMode("group");
      return next;
    });
  };

  const handleQuickAddMember = async () => {
    if (!onAddMember) return;
    const clean = newMemberName.trim().replace(/\s+/g, " ");
    if (!clean || busy) return;
    setBusy(true);
    setErr(null);
    const e = await onAddMember(clean);
    setBusy(false);
    if (e) {
      setErr(e);
    } else {
      setNewMemberName("");
      setAddingMember(false);
      if (clean !== me) setSelected((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    }
  };

  const submit = async () => {
    if (!canSubmit) {
      if (selected.length === 0) setErr("Vui lòng chọn ít nhất 1 thành viên");
      else if (isGroup && !trimmedName) setErr("Vui lòng nhập tên nhóm");
      return;
    }
    setBusy(true);
    setErr(null);
    const payload: NewConversation = isGroup
      ? { kind: "group", name: trimmedName, members: selected }
      : { kind: "direct", members: selected };
    const e = await onSubmit(payload);
    if (e) {
      setErr(e);
      setBusy(false);
    }
  };

  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="mbox2 conv-modal" onKeyDown={(e) => {
        if (e.key === "Escape") onCancel();
      }}>
        <div className="row">
          <h3 className="grow">{isGroup ? "Tạo nhóm chat mới" : "Cuộc trò chuyện mới"}</h3>
          <button className="xbtn" onClick={onCancel} aria-label="Đóng"><IconClose size={15} /></button>
        </div>

        <div className="conv-mode-tabs">
          <button
            type="button"
            className={`conv-mode-tab ${!isGroup ? "on" : ""}`}
            onClick={() => {
              setMode("direct");
              setSelected((prev) => prev.slice(0, 1));
              setErr(null);
            }}
          >
            Nhắn riêng 1-1
          </button>
          <button
            type="button"
            className={`conv-mode-tab ${isGroup ? "on" : ""}`}
            disabled={!can("chat.group")}
            onClick={() => { setMode("group"); setErr(null); }}
          >
            <IconUsers size={13} />Tạo nhóm mới
          </button>
        </div>

        {isGroup && (
          <label>
            Tên nhóm ({selected.length + 1} thành viên)
            <input ref={nameInput} className="inp" value={name} maxLength={CONVERSATION_NAME_MAX}
              onChange={(e) => { setName(e.target.value); setErr(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
              placeholder="VD: Nhóm phần cứng, Tổ kiểm vải…" />
          </label>
        )}

        <div className="row" style={{ gap: 6 }}>
          <div className="conv-search grow">
            <IconSearch size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Tìm thành viên…" autoFocus={!isGroup} />
          </div>
          {onAddMember && (
            <button type="button" className="btn2 chat-smbtn" onClick={() => setAddingMember((v) => !v)}>
              <IconUserPlus size={13} />Thêm tên
            </button>
          )}
        </div>

        {addingMember && onAddMember && (
          <div className="row" style={{ gap: 6 }}>
            <input
              className="inp grow"
              value={newMemberName}
              maxLength={60}
              placeholder="Nhập tên thành viên mới…"
              onChange={(e) => { setNewMemberName(e.target.value); setErr(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") void handleQuickAddMember(); }}
              autoFocus
            />
            <button type="button" className="btnp chat-smbtn" disabled={busy || !newMemberName.trim()} onClick={() => void handleQuickAddMember()}>
              Thêm
            </button>
          </div>
        )}

        {selected.length > 0 && (
          <div className="mem-chips">
            {selected.map((person) => (
              <span key={person} className="mem-chip">
                <span className="ell">{person}</span>
                <button type="button" onClick={() => toggle(person)} aria-label={`Bỏ ${person}`}>
                  <IconClose size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="mem-list">
          {!others.length ? (
            <div className="empty-row" style={{ padding: "20px 12px" }}>
              {members.filter((m) => m.name !== me).length === 0
                ? "Chưa có thành viên khác — bấm \"Thêm tên\" ở trên để thêm"
                : "Không thấy thành viên phù hợp"}
            </div>
          ) : others.map((m) => {
            const picked = selected.includes(m.name);
            const isOn = onlineUsers.has(m.name) || m.online;
            return (
              <button
                key={m.name}
                type="button"
                className={`mem-row ${picked ? "on" : ""}`}
                aria-label={`${m.name}, ${isOn ? "Online" : "Ngoại tuyến"}`}
                aria-pressed={picked}
                onClick={() => toggle(m.name)}
              >
                <span className={`mem-chk ${picked ? "on" : ""}`} aria-hidden="true">{picked && <IconCheck size={12} />}</span>
                <span className="chat-avwrap" aria-hidden="true">
                  <span className="av sm" style={avatarStyle(m.name)}>{initials(m.name)}</span>
                  <i className={`chat-presence ${isOn ? "on" : ""}`} />
                </span>
                <span className="ell grow">{m.name}</span>
                <span className={`mem-status ${isOn ? "on" : ""}`}>{isOn ? "Online" : "Ngoại tuyến"}</span>
              </button>
            );
          })}
        </div>

        {(err || nameErr) && <div className="gerr">{err || nameErr}</div>}

        <div className="row" style={{ gap: 10, marginTop: 2 }}>
          <button className="btnp big grow" disabled={!canSubmit} onClick={() => void submit()}>
            {isGroup ? <><IconUsers size={16} />Tạo nhóm</> : "Bắt đầu trò chuyện"}
          </button>
          <button className="btn2" onClick={onCancel}>Hủy</button>
        </div>
      </div>
    </div>
  );
}
