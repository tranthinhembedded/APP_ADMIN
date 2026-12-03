// Hàm tiện ích hiển thị dùng chung cho các màn.
import type { CSSProperties } from "react";
import type { AppNotification, ConversationInfo, ErrorSeverity, Issue, IssueStatus } from "@app/shared";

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

// Bảng màu avatar hài hòa nền tối xanh navy → teal, tương phản cao.
const AV = [
  ["#38bdf8", "#071b27"],
  ["#8ea1f8", "#0d1333"],
  ["#34d399", "#052014"],
  ["#2dd4bf", "#042320"],
  ["#fb7185", "#2d0911"],
  ["#f0b232", "#241902"],
];
export function avatarStyle(n: string) {
  let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const [bg, fg] = AV[h % AV.length];
  return { background: bg, color: fg };
}

/** Thời gian tương đối gọn bằng tiếng Việt (VD: "vừa xong", "5 phút trước", "2 giờ trước"). */
export function fmtRelativeTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const sec = Math.floor((Date.now() - t) / 1000);
  if (sec < 45) return "vừa xong";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} phút trước`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} giờ trước`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} ngày trước`;
  const mon = Math.floor(day / 30);
  if (mon < 12) return `${mon} tháng trước`;
  return `${Math.floor(day / 365)} năm trước`;
}

export const fmtBytes = (b: number) =>
  b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1).replace(/\.0$/, "")} KB` : `${(b / 1048576).toFixed(2)} MB`;

/** Màu mức độ lỗi: đỏ = nghiêm trọng, vàng = cao, blurple = trung bình, xám = thấp. Luôn đi kèm chữ. */
export const SEVERITY_COLOR: Record<ErrorSeverity, string> = {
  critical: "var(--bad)", high: "var(--warn)", medium: "var(--rev)", low: "var(--grey)",
};

/** Màu trạng thái việc: xám = cần làm, vàng = đang làm, blurple = chờ duyệt, xanh = xong. */
export const STATUS_COLOR: Record<IssueStatus, string> = {
  todo: "var(--grey)", doing: "var(--warn)", review: "var(--rev)", done: "var(--good)",
};
export const STATUS_INK: Record<IssueStatus, string> = {
  todo: "#F2F3F5", doing: "#1e1402", review: "#ffffff", done: "#052014",
};

/** Kiểu pill mềm (nền tint dịu + viền mảnh + chữ tương phản cao). */
export const STATUS_PILL: Record<IssueStatus, CSSProperties> = {
  todo: { background: "rgba(148, 163, 184, 0.16)", color: "#D6DCE5", borderColor: "rgba(148, 163, 184, 0.3)" },
  doing: { background: "rgba(240, 178, 50, 0.16)", color: "#F7C96B", borderColor: "rgba(240, 178, 50, 0.36)" },
  review: { background: "rgba(88, 101, 242, 0.2)", color: "#B8C0FF", borderColor: "rgba(88, 101, 242, 0.44)" },
  done: { background: "rgba(35, 165, 90, 0.18)", color: "#6CE09C", borderColor: "rgba(35, 165, 90, 0.38)" },
};

export const TONE_PILL = {
  good: { background: "rgba(35, 165, 90, 0.18)", color: "#6CE09C", borderColor: "rgba(35, 165, 90, 0.38)" },
  warn: { background: "rgba(240, 178, 50, 0.16)", color: "#F7C96B", borderColor: "rgba(240, 178, 50, 0.36)" },
  bad: { background: "rgba(242, 63, 67, 0.18)", color: "#FF9B9D", borderColor: "rgba(242, 63, 67, 0.42)" },
  grey: { background: "rgba(148, 163, 184, 0.15)", color: "#CBD5E1", borderColor: "rgba(148, 163, 184, 0.3)" },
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

/** Xếp thông báo mới nhất lên đầu theo updatedAt (lần gộp gần nhất). */
export const sortNotifications = (list: AppNotification[]): AppNotification[] =>
  [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id);

// ---- âm thanh thông báo (Web Audio, 2 nốt ngắn đi lên) ----
export const NOTIFY_MUTED_KEY = "app-admin.notify-muted";

export function loadNotifyMuted(): boolean {
  try {
    const v = localStorage.getItem(NOTIFY_MUTED_KEY);
    return v === "1" || v === "true";
  } catch {
    return false;
  }
}

export function saveNotifyMuted(muted: boolean): void {
  try {
    localStorage.setItem(NOTIFY_MUTED_KEY, muted ? "1" : "0");
  } catch { /* bỏ qua khi trình duyệt chặn storage */ }
}

let notifyAudioCtx: AudioContext | null = null;

/** Phát 2 nốt ngắn đi lên (880 Hz -> 1320 Hz, mỗi nốt ~90 ms, có fade vào/ra, âm lượng ~0.15). */
export function playNotifySound(): void {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    if (!notifyAudioCtx || notifyAudioCtx.state === "closed") notifyAudioCtx = new Ctor();
    const ctx = notifyAudioCtx;
    if (ctx.state === "suspended") void ctx.resume().catch(() => {});

    const now = ctx.currentTime + 0.01;
    const notes: Array<{ freq: number; start: number; dur: number }> = [
      { freq: 880, start: now, dur: 0.09 },
      { freq: 1320, start: now + 0.095, dur: 0.095 },
    ];
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(n.freq, n.start);
      gain.gain.setValueAtTime(0.0001, n.start);
      gain.gain.linearRampToValueAtTime(0.15, n.start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(n.start);
      osc.stop(n.start + n.dur + 0.015);
    }
  } catch { /* môi trường không hỗ trợ Web Audio */ }
}
