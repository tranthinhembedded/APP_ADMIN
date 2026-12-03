// Hàm tiện ích hiển thị dùng chung cho các màn.
import type { ErrorSeverity, Issue, IssueStatus } from "@app/shared";

export function lateDays(i: Issue): number {
  if (!i.dueDate || i.status === "done") return 0;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const d = Math.round((today.getTime() - new Date(i.dueDate + "T00:00:00").getTime()) / 86_400_000);
  return d > 0 ? d : 0;
}

export const fmtDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const pad = (n: number) => String(n).padStart(2, "0");
// Tự ghép ngày tháng: WebView2 định dạng vi-VN thành "03-12", không phải "03/12".
export const fmtTime = (iso: string) => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fmtDateTime = (iso: string) => { const d = new Date(iso); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${fmtTime(iso)}`; };

/** "Hôm nay", "Hôm qua" hoặc "Thứ Hai 01/12/2026". */
export function dayLabel(iso: string): string {
  const d = new Date(iso); d.setHours(0, 0, 0, 0);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const diff = Math.round((t.getTime() - d.getTime()) / 86_400_000);
  if (diff === 0) return "Hôm nay";
  if (diff === 1) return "Hôm qua";
  const wd = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"][d.getDay()];
  return `${wd} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export const initials = (n: string) => n.trim().split(/\s+/).slice(-1)[0].slice(0, 2).toUpperCase();

const AV = [["#4fc3dc", "#06222a"], ["#c4b5fd", "#1b1030"], ["#86efac", "#08210d"], ["#8b7cf6", "#15132a"], ["#fca5a5", "#2a0808"], ["#fcd34d", "#221a02"]];
export function avatarStyle(n: string) {
  let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [bg, fg] = AV[h % AV.length];
  return { background: bg, color: fg };
}

/** Màu mức độ lỗi: đỏ = nghiêm trọng, vàng = cao, tím = trung bình, xám = thấp. Luôn đi kèm chữ. */
export const SEVERITY_COLOR: Record<ErrorSeverity, string> = {
  critical: "var(--bad)", high: "var(--warn)", medium: "var(--rev)", low: "var(--grey)",
};

/** Màu trạng thái việc: xám = cần làm, vàng = đang làm, tím = chờ duyệt, xanh = xong. */
export const STATUS_COLOR: Record<IssueStatus, string> = { todo: "var(--grey)", doing: "var(--warn)", review: "var(--rev)", done: "var(--good)" };
export const STATUS_INK: Record<IssueStatus, string> = { todo: "#fff", doing: "#1d1403", review: "#15132a", done: "#062012" };
