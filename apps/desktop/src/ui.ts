// Hàm tiện ích hiển thị dùng chung cho các màn.
import type { CSSProperties } from "react";
import type { ConversationInfo, ErrorSeverity, Issue, IssueStatus } from "@app/shared";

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

// Bảng màu avatar hài hòa nền tối tím công nghệ, tương phản cao.
const AV = [
  ["#38bdf8", "#071b27"],
  ["#c4b5fd", "#180d33"],
  ["#6ee7b7", "#062116"],
  ["#a78bfa", "#150e2b"],
  ["#fda4af", "#2d0911"],
  ["#fcd34d", "#241902"],
];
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
export const STATUS_COLOR: Record<IssueStatus, string> = {
  todo: "var(--grey)", doing: "var(--warn)", review: "var(--rev)", done: "var(--good)",
};
export const STATUS_INK: Record<IssueStatus, string> = {
  todo: "#f1effb", doing: "#1e1402", review: "#160d2d", done: "#052014",
};

/** Kiểu pill mềm (nền tint dịu + viền mảnh + chữ tương phản cao). */
export const STATUS_PILL: Record<IssueStatus, CSSProperties> = {
  todo: { background: "rgba(142, 139, 168, 0.16)", color: "#d5d1ea", borderColor: "rgba(142, 139, 168, 0.34)" },
  doing: { background: "rgba(251, 191, 36, 0.14)", color: "#fcd34d", borderColor: "rgba(251, 191, 36, 0.36)" },
  review: { background: "rgba(192, 132, 252, 0.16)", color: "#d8b4fe", borderColor: "rgba(192, 132, 252, 0.4)" },
  done: { background: "rgba(52, 211, 153, 0.15)", color: "#6ee7b7", borderColor: "rgba(52, 211, 153, 0.36)" },
};

export const TONE_PILL = {
  good: { background: "rgba(52, 211, 153, 0.15)", color: "#6ee7b7", borderColor: "rgba(52, 211, 153, 0.38)" },
  warn: { background: "rgba(251, 191, 36, 0.14)", color: "#fcd34d", borderColor: "rgba(251, 191, 36, 0.38)" },
  bad: { background: "rgba(248, 113, 113, 0.16)", color: "#fca5a5", borderColor: "rgba(248, 113, 113, 0.42)" },
  grey: { background: "rgba(142, 139, 168, 0.15)", color: "#cbc6e2", borderColor: "rgba(142, 139, 168, 0.32)" },
} satisfies Record<string, CSSProperties>;

/** Tên người kia trong chat cá nhân 1-1. */
export const otherMember = (c: Pick<ConversationInfo, "members">, me: string): string =>
  c.members.find((m) => m !== me) ?? c.members[0] ?? "";

/** Tên hiển thị của cuộc trò chuyện (nhóm = tên đặt, cá nhân = tên người kia). */
export const convTitle = (c: Pick<ConversationInfo, "kind" | "name" | "members">, me: string): string =>
  c.kind === "group" ? c.name : otherMember(c, me);

/** Xếp cuộc trò chuyện mới hoạt động nhất lên đầu (khớp thứ tự server). */
export const sortConversations = <T extends ConversationInfo>(list: T[]): T[] =>
  [...list].sort((a, b) => {
    const ta = a.lastMessage?.createdAt ?? a.createdAt;
    const tb = b.lastMessage?.createdAt ?? b.createdAt;
    return tb.localeCompare(ta) || b.id - a.id;
  });
