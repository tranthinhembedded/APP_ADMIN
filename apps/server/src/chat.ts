// Chat: kênh chung của từng dự án.
import { CHAT_PAGE, type ChatMessage } from "@app/shared";
import type { Db } from "./db.js";

interface Row {
  id: number; project_id: number; sender: string; body: string; reply_to_id: number | null; created_at: Date;
  r_sender: string | null; r_body: string | null;
}
const SELECT = `
  SELECT m.*, r.sender AS r_sender, left(r.body, 140) AS r_body
  FROM chat_messages m LEFT JOIN chat_messages r ON r.id = m.reply_to_id`;
const toMsg = (r: Row): ChatMessage => ({
  id: r.id, projectId: r.project_id, sender: r.sender, body: r.body, replyToId: r.reply_to_id,
  reply: r.r_sender == null ? null : { sender: r.r_sender, body: r.r_body ?? "" },
  createdAt: new Date(r.created_at).toISOString(),
});

/** Các tin mới nhất trước tin `before` (bỏ trống = mới nhất), trả về theo thứ tự cũ → mới. */
export async function listMessages(db: Db, key: string, before: number | null, limit = CHAT_PAGE): Promise<ChatMessage[]> {
  const rows = (await db.query<Row>(
    `${SELECT} JOIN projects p ON p.id = m.project_id
     WHERE p.key = $1 AND ($2::int IS NULL OR m.id < $2) ORDER BY m.id DESC LIMIT $3`,
    [key, before, Math.min(Math.max(limit, 1), 200)])).rows;
  return rows.reverse().map(toMsg);
}
/** Chỉ tin của chat dự án; tin trong cuộc trò chuyện xem conversations.ts. */
export async function getMessage(db: Db, id: number): Promise<ChatMessage | null> {
  const r = (await db.query<Row>(`${SELECT} WHERE m.id = $1 AND m.project_id IS NOT NULL`, [id])).rows[0];
  return r ? toMsg(r) : null;
}
export async function addMessage(db: Db, pid: number, sender: string, body: string, replyToId: number | null): Promise<ChatMessage> {
  const id = (await db.query<{ id: number }>(
    `INSERT INTO chat_messages (project_id, sender, body, reply_to_id) VALUES ($1,$2,$3,$4) RETURNING id`,
    [pid, sender, body, replyToId])).rows[0].id;
  return (await getMessage(db, id))!;
}
export async function deleteMessage(db: Db, id: number): Promise<void> {
  await db.query(`DELETE FROM chat_messages WHERE id = $1`, [id]);
}
