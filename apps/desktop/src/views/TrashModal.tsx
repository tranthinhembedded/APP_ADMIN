import { useState } from "react";
import type { Project, TrashItem } from "@app/shared";
import { IconClose, IconDocs, IconBoard, IconTrash } from "../icons";
import { fmtDateTime } from "../ui";

function daysLeft(expiresAt: string): string {
  const diff = new Date(expiresAt).getTime() - Date.now();
  const days = Math.max(0, Math.ceil(diff / 86_400_000));
  if (days <= 0) return "Sắp tự xóa";
  return `Còn ${days} ngày`;
}

export function TrashModal({
  project,
  items,
  onRestore,
  onDelete,
  onClose,
}: {
  project: Project;
  items: TrashItem[];
  onRestore: (id: number) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onClose: () => void;
}) {
  const [busyId, setBusyId] = useState<number | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);

  return (
    <div className="modal" onClick={onClose}>
      <div className="mbox2 trash-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Thùng rác dự án">
        <div className="row" style={{ gap: 8, marginBottom: 4 }}>
          <IconTrash size={17} />
          <h3 style={{ margin: 0 }}>Thùng rác · {project.name}</h3>
          <div className="grow" />
          <button type="button" className="xbtn" onClick={onClose} aria-label="Đóng thùng rác">
            <IconClose size={15} />
          </button>
        </div>
        <div className="muted sm" style={{ marginBottom: 12 }}>
          Thẻ việc và tài liệu đã xóa được giữ tạm 7 ngày trước khi tự động xóa hẳn.
        </div>

        <div className="trash-list">
          {items.length === 0 ? (
            <div className="empty-row">Thùng rác trống</div>
          ) : (
            items.map((it) => {
              const busy = busyId === it.id;
              return (
                <div key={it.id} className="trash-row">
                  <div className="trash-ico">
                    {it.kind === "issue" ? <IconBoard size={15} /> : <IconDocs size={15} />}
                  </div>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                      <span className={`trash-kind ${it.kind}`}>
                        {it.kind === "issue" ? "Thẻ việc" : "Tài liệu"}
                      </span>
                      <b className="ell" title={it.title}>{it.title}</b>
                    </div>
                    <div className="muted sm num" style={{ marginTop: 3 }}>
                      {it.deletedBy} xóa lúc {fmtDateTime(it.deletedAt)} · {daysLeft(it.expiresAt)}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                    {confirmId === it.id ? (
                      <>
                        <button
                          type="button"
                          className="btnbad"
                          disabled={busy}
                          onClick={async () => {
                            setBusyId(it.id);
                            try { await onDelete(it.id); } finally { setBusyId(null); setConfirmId(null); }
                          }}
                        >
                          Xóa hẳn
                        </button>
                        <button type="button" className="btn2" disabled={busy} onClick={() => setConfirmId(null)}>Hủy</button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btnp"
                          disabled={busy}
                          onClick={async () => {
                            setBusyId(it.id);
                            try { await onRestore(it.id); } finally { setBusyId(null); }
                          }}
                        >
                          {busy ? "Đang khôi phục…" : "Khôi phục"}
                        </button>
                        <button
                          type="button"
                          className="btn2"
                          disabled={busy}
                          onClick={() => setConfirmId(it.id)}
                          title="Xóa hẳn khỏi thùng rác"
                        >
                          Xóa hẳn
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
