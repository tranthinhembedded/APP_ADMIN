import { useState } from "react";
import { PROJECT_KEY_RE, type NewProject } from "@app/shared";

/** Mã gợi ý từ tên: chữ đầu mỗi từ, bỏ dấu. VD: "Kiểm vải tự động" -> KVTD */
const suggestKey = (name: string) =>
  name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "D")
    .split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]).join("").toUpperCase().replace(/^[0-9]+/, "").slice(0, 6);

export function NewProjectDialog({ taken, onSubmit, onCancel }: {
  taken: string[]; onSubmit: (p: NewProject) => Promise<boolean>; onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const k = (keyTouched ? key : suggestKey(name)).toUpperCase();
  const err = !k ? "" : !PROJECT_KEY_RE.test(k) ? "Mã 2–6 ký tự, chữ in hoa hoặc số, bắt đầu bằng chữ" : taken.includes(k) ? `Mã ${k} đã có` : "";
  const ok = name.trim() && k && !err && !busy;
  const submit = async () => { if (!ok) return; setBusy(true); if (!(await onSubmit({ key: k, name: name.trim() }))) setBusy(false); };
  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="mbox2" onKeyDown={(e) => { if (e.key === "Escape") onCancel(); if (e.key === "Enter") void submit(); }}>
        <h3>Thêm dự án mới</h3>
        <label>Tên dự án<input className="inp" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="VD: Kiểm vải tự động" /></label>
        <label>Mã dự án (đứng đầu mã việc, VD: {k || "KVTD"}-1)
          <input className="inp" value={k} maxLength={6} onChange={(e) => { setKeyTouched(true); setKey(e.target.value.toUpperCase()); }} placeholder="VD: KVTD" />
        </label>
        {err && <div style={{ color: "var(--bad)", fontWeight: 700, fontSize: 13 }}>{err}</div>}
        <div className="row" style={{ gap: 10, marginTop: 4 }}>
          <button className="btnp big grow" disabled={!ok} onClick={() => void submit()}>Tạo dự án</button>
          <button className="btn2" onClick={onCancel}>Hủy</button>
        </div>
      </div>
    </div>
  );
}
