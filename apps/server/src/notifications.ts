// Thông báo riêng từng người. Server tự tạo khi có tin nhắn, @tên, giao việc, sắp họp, lỗi nghiêm trọng.
// Cùng group_key mà chưa đọc thì gộp lại (VD: nhiều tin trong một cuộc trò chuyện chỉ là 1 thông báo, đếm số tin).
import { MEETING_REMIND_MIN, NOTIFICATION_PAGE, type AppNotification, type NotificationKind, type NotificationLink } from "@app/shared";
import type { Db } from "./db.js";

interface Row {
  id: number; kind: NotificationKind; title: string; body: string; actor: string; count: number;
  link: NotificationLink; read_at: Date | null; created_at: Date; updated_at: Date;
}
const toN = (r: Row): AppNotification => ({
  id: r.id, kind: r.kind, title: r.title, body: r.body, actor: r.actor, count: r.count, link: r.link ?? {},
  read: r.read_at != null, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
});

export interface NotifyInput {
  kind: NotificationKind;
  title: string;
  body: string;
  actor: string; // người gây ra, không tự báo cho chính mình; "" = hệ thống
  link: NotificationLink;
  groupKey?: string | null;
  projectId?: number | null;
}

/** Tạo thông báo, hoặc gộp vào thông báo chưa đọc cùng group_key (tin nhắn thì cộng số tin). */
export async function upsertNotification(db: Db, recipient: string, n: NotifyInput): Promise<AppNotification> {
  const body = n.body.replace(/\s+/g, " ").trim().slice(0, 200);
  const args = [recipient, n.kind, n.projectId ?? null, n.title.slice(0, 120), body, n.actor, JSON.stringify(n.link)];
  const r = n.groupKey
    ? await db.query<Row>(
      `INSERT INTO notifications (recipient, kind, project_id, title, body, actor, link, group_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (recipient, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL DO UPDATE SET
         kind = EXCLUDED.kind, title = EXCLUDED.title, body = EXCLUDED.body, actor = EXCLUDED.actor, link = EXCLUDED.link,
         count = CASE WHEN EXCLUDED.kind = 'chat' THEN notifications.count + 1 ELSE 1 END, updated_at = now()
       RETURNING *`, [...args, n.groupKey])
    : await db.query<Row>(
      `INSERT INTO notifications (recipient, kind, project_id, title, body, actor, link)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, args);
  return toN(r.rows[0]);
}

export async function unreadCount(db: Db, me: string): Promise<number> {
  return (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM notifications WHERE recipient = $1 AND read_at IS NULL`, [me])).rows[0].n;
}

export async function listNotifications(db: Db, me: string, limit = NOTIFICATION_PAGE): Promise<AppNotification[]> {
  const rows = (await db.query<Row>(
    `SELECT * FROM notifications WHERE recipient = $1 ORDER BY updated_at DESC, id DESC LIMIT $2`,
    [me, Math.min(Math.max(limit, 1), 200)])).rows;
  return rows.map(toN);
}

/** Đánh dấu đã đọc: theo danh sách id, hoặc tất cả (ids = null). Trả về id vừa đổi. */
export async function markNotificationsRead(db: Db, me: string, ids: number[] | null): Promise<number[]> {
  const r = ids
    ? await db.query<{ id: number }>(
      `UPDATE notifications SET read_at = now() WHERE recipient = $1 AND read_at IS NULL AND id = ANY($2::int[]) RETURNING id`, [me, ids])
    : await db.query<{ id: number }>(`UPDATE notifications SET read_at = now() WHERE recipient = $1 AND read_at IS NULL RETURNING id`, [me]);
  return r.rows.map((x) => x.id);
}

/** Đọc xong một nhóm (VD: đã mở cuộc trò chuyện conv:12). */
export async function markGroupRead(db: Db, me: string, groupKey: string): Promise<number[]> {
  const r = await db.query<{ id: number }>(
    `UPDATE notifications SET read_at = now() WHERE recipient = $1 AND group_key = $2 AND read_at IS NULL RETURNING id`, [me, groupKey]);
  return r.rows.map((x) => x.id);
}

// ---------------- @tên ----------------
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Những người được nhắc bằng @tên trong tin. So với danh sách thành viên, không phân biệt hoa thường,
 * sau tên không được là chữ hoặc số. Tên dài khớp trước, để "@Minh Anh" không tính thêm "Minh".
 */
export function findMentions(text: string, members: string[]): string[] {
  let rest = text;
  const found: string[] = [];
  for (const name of [...members].sort((a, b) => b.length - a.length)) {
    const re = new RegExp(`@${esc(name)}(?![\\p{L}\\p{N}])`, "giu");
    if (re.test(rest)) { found.push(name); rest = rest.replace(re, " "); }
  }
  return found;
}

// ---------------- họp sắp bắt đầu ----------------
export interface DueMeeting {
  id: number; project_id: number; project_key: string; title: string; starts_at: Date;
  attendees: string; created_by: string; mode: string; location: string; meet_url: string;
}
/** Họp bắt đầu trong MEETING_REMIND_MIN phút tới mà chưa nhắc (theo đúng giờ hiện tại của cuộc họp). Ghi luôn là đã nhắc. */
export async function takeDueMeetings(db: Db): Promise<DueMeeting[]> {
  return db.transaction(async (tx) => {
    const rows = (await tx.query<DueMeeting>(
      `SELECT m.id, m.project_id, p.key AS project_key, m.title, m.starts_at, m.attendees, m.created_by, m.mode, m.location, m.meet_url
       FROM meetings m JOIN projects p ON p.id = m.project_id
       WHERE m.starts_at > now() - interval '2 minutes' AND m.starts_at <= now() + make_interval(mins => $1)
         AND NOT EXISTS (SELECT 1 FROM meeting_reminders r WHERE r.meeting_id = m.id AND r.starts_at = m.starts_at)`,
      [MEETING_REMIND_MIN])).rows;
    for (const m of rows) {
      await tx.query(`INSERT INTO meeting_reminders (meeting_id, starts_at) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [m.id, m.starts_at]);
    }
    return rows;
  });
}
/** Người dự họp: danh sách attendees (dấu phẩy hoặc chấm phẩy) + người tạo. */
export const meetingPeople = (m: { attendees: string; created_by: string }) =>
  [...new Set([...m.attendees.split(/[,;]/).map((s) => s.trim()).filter(Boolean), m.created_by])];
