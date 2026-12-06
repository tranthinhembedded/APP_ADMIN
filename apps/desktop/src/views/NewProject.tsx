import { useMemo, useState } from "react";
import { PROJECT_KEY_RE, type Member, type NewProject, type Project } from "@app/shared";
import { IconCheck, IconPlus } from "../icons";
import { avatarStyle, initials } from "../ui";

/** Mã gợi ý từ tên: chữ đầu mỗi từ, bỏ dấu. VD: "Kiểm vải tự động" -> KVTD */
const suggestKey = (name: string) =>
  name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "D")
    .split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]).join("").toUpperCase().replace(/^[0-9]+/, "").slice(0, 6);

export function NewProjectDialog({ taken, parents, defaultParentId = null, members = [], onlineUsers, me = "", isHost = true, onSubmit, onCancel }: {
  taken: string[]; parents: Project[]; defaultParentId?: number | null;
  members?: Member[]; onlineUsers?: Set<string>; me?: string; isHost?: boolean;
  onSubmit: (p: NewProject) => Promise<boolean>; onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [parentId, setParentId] = useState<number | null>(defaultParentId);
  const [busy, setBusy] = useState(false);

  // Danh sách thành viên ban đầu: nếu là dự án con của dự án cha có sẵn danh sách thì kế thừa; mặc định chọn sẵn mình.
  const initSelected = () => {
    const parent = defaultParentId ? parents.find((p) => p.id === defaultParentId) : undefined;
    if (parent?.members?.length) return [...parent.members];
    return me ? [me] : [];
  };
  const [selected, setSelected] = useState<string[]>(initSelected);
  const [extraMembers, setExtraMembers] = useState<string[]>([]);
  const [draftMember, setDraftMember] = useState("");

  const allPeople = useMemo(() => {
    const map = new Map<string, string>();
    const add = (n: string) => {
      const clean = n.trim();
      if (clean && !map.has(clean.toLowerCase())) map.set(clean.toLowerCase(), clean);
    };
    if (me) add(me);
    for (const m of members) if (m.name) add(m.name);
    for (const n of extraMembers) add(n);
    for (const n of selected) add(n);
    return Array.from(map.values()).sort((a, b) => {
      if (a === me) return -1;
      if (b === me) return 1;
      const ao = onlineUsers?.has(a) ? 1 : 0;
      const bo = onlineUsers?.has(b) ? 1 : 0;
      return bo - ao || a.toLowerCase().localeCompare(b.toLowerCase());
    });
  }, [members, extraMembers, selected, me, onlineUsers]);

  const togglePerson = (person: string) => {
    setSelected((prev) => (prev.includes(person) ? prev.filter((x) => x !== person) : [...prev, person]));
  };

  const addCustomMember = () => {
    const clean = draftMember.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!clean) return;
    const existing = allPeople.find((p) => p.toLowerCase() === clean.toLowerCase());
    const target = existing ?? clean;
    if (!existing) setExtraMembers((l) => [...l, clean]);
    setSelected((prev) => (prev.includes(target) ? prev : [...prev, target]));
    setDraftMember("");
  };

  const k = (keyTouched ? key : suggestKey(name)).toUpperCase();
  const err = !k ? "" : !PROJECT_KEY_RE.test(k) ? "Mã 2–6 ký tự, chữ in hoa hoặc số, bắt đầu bằng chữ" : taken.includes(k) ? `Mã ${k} đã có` : "";
  const ok = Boolean(name.trim() && k && !err && !busy);
  const submit = async () => {
    if (!ok) return;
    setBusy(true);
    if (!(await onSubmit({ key: k, name: name.trim(), parentId, members: selected }))) setBusy(false);
  };

  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="mbox2 newp-modal" onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}>
        <h3>{parentId ? "Thêm dự án con" : "Thêm dự án mới"}</h3>
        <div className="newp-grid">
          <div className="newp-col">
            <div className="newp-sec">THÔNG TIN DỰ ÁN</div>
            {parents.length > 0 && (
              <label>Dự án cha
                <select
                  className="inp"
                  value={parentId == null ? "" : String(parentId)}
                  onChange={(e) => {
                    const nextId = e.target.value ? Number(e.target.value) : null;
                    setParentId(nextId);
                    const par = nextId ? parents.find((p) => p.id === nextId) : undefined;
                    if (par?.members?.length) setSelected([...par.members]);
                  }}
                >
                  <option value="">Không (dự án chính)</option>
                  {parents.map((p) => (
                    <option key={p.id} value={String(p.id)}>{p.name} ({p.key})</option>
                  ))}
                </select>
              </label>
            )}
            <label>{parentId ? "Tên dự án con" : "Tên dự án"}
              <input
                className="inp"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
                placeholder={parentId ? "VD: Firmware STM32" : "VD: Kiểm vải tự động"}
              />
            </label>
            <label>Mã dự án
              <input
                className="inp"
                value={k}
                maxLength={6}
                onChange={(e) => { setKeyTouched(true); setKey(e.target.value.toUpperCase()); }}
                onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
                placeholder={parentId ? "VD: FW32" : "VD: KVTD"}
              />
            </label>
            {err && <div style={{ color: "var(--bad)", fontWeight: 700, fontSize: 13 }}>{err}</div>}
          </div>

          <div className="newp-col newp-mcol">
            <div className="newp-mhead">
              <span className="newp-sec">THÀNH VIÊN DỰ ÁN</span>
              <span className="muted sm num">{selected.length} đã chọn</span>
            </div>
            {isHost && (
              <div className="newp-madd">
                <input
                  className="inp"
                  value={draftMember}
                  maxLength={60}
                  placeholder="Nhập tên thành viên mới…"
                  aria-label="Nhập tên thành viên mới"
                  onChange={(e) => setDraftMember(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.stopPropagation();
                      addCustomMember();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn2 newp-addbtn"
                  disabled={!draftMember.trim()}
                  onClick={addCustomMember}
                >
                  <IconPlus size={13} />Thêm
                </button>
              </div>
            )}
            <div className="newp-mlist" role="group" aria-label="Chọn thành viên dự án">
              {allPeople.length === 0 ? (
                <div className="muted sm" style={{ padding: "10px 6px" }}>Chưa có thành viên. Nhập tên ở trên để thêm.</div>
              ) : (
                allPeople.map((person) => {
                  const on = selected.includes(person);
                  const isOn = person === me || Boolean(onlineUsers?.has(person));
                  return (
                    <button
                      key={person}
                      type="button"
                      className={`mem-row sm ${on ? "on" : ""}`}
                      onClick={() => togglePerson(person)}
                    >
                      <span className={`mem-chk sm ${on ? "on" : ""}`}>{on && <IconCheck size={10} />}</span>
                      <span className="chat-avwrap">
                        <span className="av xs" style={avatarStyle(person)}>{initials(person)}</span>
                        <i className={`chat-presence ${isOn ? "on" : ""}`} />
                      </span>
                      <span className="ell grow">{person}{person === me ? " (bạn)" : ""}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <div className="row newp-foot">
          <div className="grow" />
          <button type="button" className="btn2" onClick={onCancel}>Hủy</button>
          <button type="button" className="btnp" disabled={!ok} onClick={() => void submit()}>
            {parentId ? "Tạo dự án con" : "Tạo dự án"}
          </button>
        </div>
      </div>
    </div>
  );
}
