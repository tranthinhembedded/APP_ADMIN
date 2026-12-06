import { useEffect, useRef, useState, type ReactNode } from "react";
import { NOTIFICATION_KIND_LABEL, type AppNotification, type NotificationKind } from "@app/shared";
import {
  IconAt, IconBell, IconBoard, IconChat, IconErrors, IconMeetings, IconUserCheck, IconVolume, IconVolumeOff,
} from "../icons";
import { fmtRelativeTime } from "../ui";

const KIND_ICON: Record<NotificationKind, ReactNode> = {
  chat: <IconChat size={14} />,
  mention: <IconAt size={14} />,
  "issue.assigned": <IconUserCheck size={14} />,
  "issue.moved": <IconBoard size={14} />,
  "issue.due": <IconErrors size={14} />,
  "meeting.soon": <IconMeetings size={14} />,
  "error.critical": <IconErrors size={14} />,
};

export function NotificationBell({
  items, unread, ringSeq, muted, onToggleMuted, onSelect, onReadAll, onOpen,
}: {
  items: AppNotification[];
  unread: number;
  ringSeq: number;
  muted: boolean;
  onToggleMuted: (muted: boolean) => void;
  onSelect: (n: AppNotification) => void;
  onReadAll: () => void;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  useEffect(() => {
    if (!open) return;
    onOpenRef.current?.();
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setOpen(false); }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const badgeText = unread > 99 ? "99+" : String(unread);

  return (
    <div className="nbell-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`nbell-btn ${open ? "on" : ""} ${unread > 0 ? "has" : ""}`}
        aria-label={`Thông báo, ${unread} chưa đọc`}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={unread > 0 ? `Thông báo (${unread} chưa đọc)` : "Thông báo"}
        onClick={() => setOpen((v) => !v)}
      >
        <span key={ringSeq} className={ringSeq > 0 ? "nbell-ico ring" : "nbell-ico"}>
          <IconBell size={16} />
        </span>
        {unread > 0 && <span className="nbell-badge num" aria-hidden="true">{badgeText}</span>}
      </button>

      {open && (
        <div className="nbell-pop" role="dialog" aria-label="Danh sách thông báo">
          <div className="nbell-hd">
            <span className="nbell-hd-title">Thông báo</span>
            {unread > 0 && <span className="nbell-hd-cnt num">{unread}</span>}
            <div className="grow" />
            <button
              type="button"
              className={`nbell-mute ${muted ? "muted" : ""}`}
              aria-label={muted ? "Bật âm thanh thông báo" : "Tắt âm thanh thông báo"}
              aria-pressed={muted}
              title={muted ? "Đang tắt tiếng – bấm để bật âm thanh" : "Tắt tiếng thông báo"}
              onClick={() => onToggleMuted(!muted)}
            >
              {muted ? <IconVolumeOff size={14} /> : <IconVolume size={14} />}
            </button>
            <button
              type="button"
              className="link nbell-readall"
              disabled={unread === 0}
              onClick={onReadAll}
            >
              Đọc hết
            </button>
          </div>

          <div className="nbell-list">
            {items.length === 0 ? (
              <div className="nbell-empty">
                <IconBell size={20} />
                <span>Chưa có thông báo</span>
              </div>
            ) : (
              items.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className={`nbell-row ${n.read ? "" : "unread"}`}
                  onClick={() => { setOpen(false); onSelect(n); }}
                >
                  <span className={`nbell-kind k-${n.kind.replace(".", "-")}`} title={NOTIFICATION_KIND_LABEL[n.kind]}>
                    {KIND_ICON[n.kind]}
                  </span>
                  <span className="nbell-main">
                    <span className="nbell-top">
                      <span className="nbell-title ell">{n.title}</span>
                      {n.count > 1 && <span className="nbell-cnt num">{n.count} tin</span>}
                    </span>
                    <span className="nbell-body">{n.body}</span>
                    <span className="nbell-meta">
                      <span>{NOTIFICATION_KIND_LABEL[n.kind]}</span>
                      <span>·</span>
                      <span className="num">{fmtRelativeTime(n.updatedAt || n.createdAt)}</span>
                    </span>
                  </span>
                  {!n.read && <span className="nbell-dot" aria-label="Chưa đọc" />}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
