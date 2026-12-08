import { useMemo, useState } from "react";
import { foldVi, type Member, type Project } from "@app/shared";
import { can } from "../api";
import { IconClose, IconPlus, IconSearch, IconTrash, IconUserPlus, IconUsers } from "../icons";
import { avatarStyle, initials } from "../ui";

interface Props {
  project: Project;
  allMembers: Member[];
  onlineUsers: Iterable<string>;
  me: string;
  isHost: boolean;
  onPatchMembers: (add: string[], remove: string[]) => Promise<boolean>;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function ProjectMembersView({ project, allMembers, onlineUsers, me, isHost, onPatchMembers }: Props) {
  const [q, setQ] = useState("");
  const [newName, setNewName] = useState("");
  const [busyName, setBusyName] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const canManage = isHost || can("project.manage");
  const onlineList = useMemo(() => [...onlineUsers], [onlineUsers]);
  const isOnline = (name: string) => onlineList.some((u) => sameName(u, name));

  const currentMembers = useMemo(
    () => [...project.members].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
    [project.members],
  );

  const availableMembers = useMemo(() => {
    const f = foldVi(q.trim());
    return allMembers
      .filter((m) => !project.members.some((pm) => sameName(pm, m.name)))
      .filter((m) => !f || foldVi(m.name).includes(f))
      .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
  }, [allMembers, project.members, q]);

  const handleAdd = async (name: string) => {
    const clean = name.trim().replace(/\s+/g, " ");
    if (!clean || busyName) return;
    setBusyName(clean);
    try {
      const ok = await onPatchMembers([clean], []);
      if (ok && sameName(clean, newName)) setNewName("");
    } finally {
      setBusyName(null);
    }
  };

  const handleRemove = async (name: string) => {
    if (busyName) return;
    setBusyName(name);
    try {
      await onPatchMembers([], [name]);
      setConfirmLeave(false);
    } finally {
      setBusyName(null);
    }
  };

  return (
    <div className="pm-wrap">
      <div className="crumb">
        <span>{project.name}</span>
        <span>/</span>
        <b>Thành viên</b>
      </div>

      <div className="ph">
        <div>
          <h2>Thành viên dự án</h2>
          <div className="muted num">
            {currentMembers.length} người đang tham gia · Chỉ thành viên trong danh sách mới thấy và truy cập dự án này
          </div>
        </div>
      </div>

      {currentMembers.length === 0 && (
        <div className="pm-warn">
          Dự án này chưa có danh sách thành viên (hiện chỉ quản trị viên thấy). Hãy thêm ít nhất 1 thành viên ở cột bên phải để phân quyền truy cập.
        </div>
      )}

      <div className="pm-grid">
        {/* Cột trái: Đang tham gia */}
        <section className="pm-card">
          <div className="pm-card-hd">
            <IconUsers size={15} />
            <b>Đang tham gia</b>
            <span className="ch-cnt">{currentMembers.length}</span>
          </div>

          <div className="pm-list">
            {currentMembers.map((name) => {
              const online = isOnline(name);
              const isMe = sameName(name, me);
              const isLastNonHost = !isHost && currentMembers.length <= 1;
              const busy = busyName === name;

              return (
                <div key={name} className="pm-row">
                  <span className="av" style={avatarStyle(name)}>{initials(name)}</span>
                  <div className="pm-info">
                    <div className="pm-name">
                      <b>{name}</b>
                      {isMe && <span className="pm-tag">Bạn</span>}
                    </div>
                    <div className="pm-sub">
                      <span className={`pm-dot ${online ? "on" : "off"}`} />
                      <span>{online ? "Đang trực tuyến" : "Ngoại tuyến"}</span>
                    </div>
                  </div>

                  {canManage && (
                    isMe && confirmLeave ? (
                      <div className="row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="btnbad chat-xsbtn"
                          disabled={busy}
                          onClick={() => void handleRemove(name)}
                        >
                          {busy ? "…" : "Xác nhận rời"}
                        </button>
                        <button
                          type="button"
                          className="btn2 chat-xsbtn"
                          disabled={busy}
                          onClick={() => setConfirmLeave(false)}
                        >
                          Hủy
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn2 chat-xsbtn pm-rm"
                        disabled={!!busyName || isLastNonHost}
                        title={
                          isLastNonHost
                            ? "Dự án cần có ít nhất 1 thành viên"
                            : isMe
                              ? "Rời dự án (dự án sẽ ẩn khỏi thanh bên của bạn)"
                              : `Gỡ ${name} khỏi dự án ${project.key}`
                        }
                        onClick={() => {
                          if (isMe) setConfirmLeave(true);
                          else void handleRemove(name);
                        }}
                      >
                        <IconTrash size={12} />
                        {busy ? "…" : isMe ? "Rời dự án" : "Gỡ"}
                      </button>
                    )
                  )}
                </div>
              );
            })}

            {currentMembers.length === 0 && (
              <div className="pm-empty">Chưa có thành viên nào trong dự án này.</div>
            )}
          </div>
        </section>

        {/* Cột phải: Thêm thành viên */}
        <section className="pm-card">
          <div className="pm-card-hd">
            <IconUserPlus size={15} />
            <b>Thêm vào dự án</b>
            <span className="ch-cnt">{availableMembers.length}</span>
          </div>

          {!canManage ? (
            <div className="pm-empty">Bạn không có quyền quản lý thành viên dự án. Nhờ quản trị viên thêm giúp.</div>
          ) : (
            <>
              <div className="pm-search">
                <IconSearch size={14} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Tìm thành viên trong nhóm…"
                  aria-label="Tìm thành viên"
                />
                {q && (
                  <button type="button" className="xbtn" onClick={() => setQ("")} aria-label="Xóa tìm kiếm">
                    <IconClose size={12} />
                  </button>
                )}
              </div>

              <div className="pm-list">
                {availableMembers.map((m) => {
                  const online = isOnline(m.name);
                  const busy = busyName === m.name;
                  return (
                    <div key={m.name} className="pm-row">
                      <span className="av" style={avatarStyle(m.name)}>{initials(m.name)}</span>
                      <div className="pm-info">
                        <div className="pm-name"><b>{m.name}</b></div>
                        <div className="pm-sub">
                          <span className={`pm-dot ${online ? "on" : "off"}`} />
                          <span>{online ? "Đang trực tuyến" : "Ngoại tuyến"}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btnp chat-xsbtn"
                        disabled={!!busyName}
                        onClick={() => void handleAdd(m.name)}
                      >
                        <IconPlus size={12} />
                        {busy ? "…" : "Thêm"}
                      </button>
                    </div>
                  );
                })}

                {availableMembers.length === 0 && (
                  <div className="pm-empty">
                    {q.trim() ? "Không tìm thấy thành viên phù hợp." : "Tất cả thành viên hiện có đều đã tham gia dự án này."}
                  </div>
                )}
              </div>

              {isHost && (
                <form
                  className="pm-new-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAdd(newName);
                  }}
                >
                  <input
                    className="inp grow"
                    value={newName}
                    maxLength={60}
                    disabled={!!busyName}
                    placeholder="Tên thành viên mới (tự thêm vào hệ thống)…"
                    onChange={(e) => setNewName(e.target.value)}
                  />
                  <button type="submit" className="btn2" disabled={!newName.trim() || !!busyName}>
                    <IconPlus size={13} /> Tạo & thêm
                  </button>
                </form>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
