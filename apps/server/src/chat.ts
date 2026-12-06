// Chat: kênh chung của từng dự án và kho tệp/ảnh đính kèm chat.
import {
  CHAT_MAX_ATTACHMENTS, CHAT_PAGE, CHAT_SEARCH_LIMIT, chatSnippet, foldVi, stripChatTokens, type ChatAttachment, type ChatMessage,
} from "@app/shared";
import type { Db } from "./db.js";

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"]);
export const isChatImageMime = (mime: string) => IMAGE_MIMES.has(mime.toLowerCase().split(";")[0].trim());

export interface ChatUploadRow {
  id: string; name: string; mime: string; size: number; stored: string; uploader: string; created_at: Date;
}
const toAttachment = (r: Pick<ChatUploadRow, "id" | "name" | "mime" | "size">): ChatAttachment => ({
  id: r.id, name: r.name, mime: r.mime, size: r.size, isImage: isChatImageMime(r.mime),
});

export async function addChatUpload(
  db: Db, id: string, name: string, mime: string, size: number, stored: string, uploader: string,
): Promise<ChatAttachment> {
  const r = (await db.query<ChatUploadRow>(
    `INSERT INTO chat_uploads (id, name, mime, size, stored, uploader) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [id, name, mime, size, stored, uploader],
  )).rows[0];
  return toAttachment(r);
}

export async function getChatUpload(db: Db, id: string): Promise<ChatUploadRow | null> {
  return (await db.query<ChatUploadRow>(`SELECT * FROM chat_uploads WHERE id = $1`, [id])).rows[0] ?? null;
}

/** Tìm tin nhắn gắn với tệp chat để kiểm tra quyền truy cập theo cuộc trò chuyện hoặc dự án. */
export async function findChatUploadScope(db: Db, id: string): Promise<{ projectId: number | null; conversationId: number | null } | null> {
  const r = (await db.query<{ project_id: number | null; conversation_id: number | null }>(
    `SELECT project_id, conversation_id FROM chat_messages
     WHERE attachments @> jsonb_build_array(jsonb_build_object('id', $1::text))
     ORDER BY id DESC LIMIT 1`,
    [id],
  )).rows[0];
  return r ? { projectId: r.project_id, conversationId: r.conversation_id } : null;
}

/** Chuẩn hóa danh sách đính kèm gửi kèm tin nhắn theo dữ liệu thật trong DB (chỉ nhận tệp do chính người gửi tải lên). */
export async function resolveChatAttachments(db: Db, input?: ChatAttachment[] | null, uploader?: string): Promise<ChatAttachment[]> {
  if (!Array.isArray(input) || !input.length) return [];
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const a of input) {
    if (a && typeof a.id === "string" && a.id && !seen.has(a.id)) {
      seen.add(a.id);
      ids.push(a.id);
      if (ids.length >= CHAT_MAX_ATTACHMENTS) break;
    }
  }
  if (!ids.length) return [];
  const rows = (await db.query<ChatUploadRow>(`SELECT * FROM chat_uploads WHERE id = ANY($1::text[])`, [ids])).rows;
  const owner = uploader?.trim().toLowerCase() ?? "";
  const byId = new Map(
    rows
      .filter((r) => !owner || r.uploader.trim().toLowerCase() === owner)
      .map((r) => [r.id, toAttachment(r)]),
  );
  return ids.map((id) => byId.get(id)).filter((x): x is ChatAttachment => !!x);
}

const parseAtts = (v: unknown): ChatAttachment[] => (Array.isArray(v) ? (v as ChatAttachment[]) : []);

/** Cột sửa/ghim dùng chung cho tin kênh dự án và tin cuộc trò chuyện. */
export interface MsgMetaRow { edited_at: Date | null; pinned_at: Date | null; pinned_by: string | null }
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
export const msgMeta = (r: MsgMetaRow) => ({ editedAt: iso(r.edited_at), pinnedAt: iso(r.pinned_at), pinnedBy: r.pinned_by });

/** Phạm vi của một tin bất kỳ (kênh dự án hoặc cuộc trò chuyện), dùng để kiểm quyền trước khi sửa/ghim/xóa. */
export async function findMessageScope(db: Db, id: number): Promise<
  { projectId: number | null; conversationId: number | null; sender: string; body: string; attachments: ChatAttachment[] } | null
> {
  const r = (await db.query<{ project_id: number | null; conversation_id: number | null; sender: string; body: string; attachments: unknown }>(
    `SELECT project_id, conversation_id, sender, body, attachments FROM chat_messages WHERE id = $1`, [id])).rows[0];
  return r ? { projectId: r.project_id, conversationId: r.conversation_id, sender: r.sender, body: r.body, attachments: parseAtts(r.attachments) } : null;
}
export async function editMessageBody(db: Db, id: number, body: string): Promise<void> {
  await db.query(`UPDATE chat_messages SET body = $2, edited_at = now() WHERE id = $1`, [id, body]);
}
export async function setMessagePinned(db: Db, id: number, by: string | null): Promise<void> {
  await db.query(
    `UPDATE chat_messages SET pinned_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END, pinned_by = $2 WHERE id = $1`,
    [id, by]);
}

/** So khớp không dấu: mọi từ trong `query` đều có trong chữ. PGlite không có unaccent nên lọc trong JS. */
export function matchFolded(query: string): (text: string) => boolean {
  const words = foldVi(query).split(/\s+/).filter(Boolean);
  return (text) => {
    const t = foldVi(text);
    return words.every((w) => t.includes(w));
  };
}

interface Row extends MsgMetaRow {
  id: number; project_id: number; sender: string; body: string; attachments: unknown; reply_to_id: number | null; created_at: Date;
  r_sender: string | null; r_body: string | null; r_attachments: unknown;
}
const SELECT = `
  SELECT m.*, r.sender AS r_sender, left(r.body, 200) AS r_body, r.attachments AS r_attachments
  FROM chat_messages m LEFT JOIN chat_messages r ON r.id = m.reply_to_id`;
const toMsg = (r: Row): ChatMessage => ({
  id: r.id, projectId: r.project_id, sender: r.sender, body: r.body,
  attachments: parseAtts(r.attachments),
  replyToId: r.reply_to_id,
  reply: r.r_sender == null ? null : { sender: r.r_sender, body: chatSnippet(r.r_body ?? "", parseAtts(r.r_attachments)) },
  createdAt: new Date(r.created_at).toISOString(),
  ...msgMeta(r),
});

/** Các tin mới nhất trước tin `before` (bỏ trống = mới nhất), trả về theo thứ tự cũ → mới. */
export async function listMessages(db: Db, key: string, before: number | null, limit = CHAT_PAGE): Promise<ChatMessage[]> {
  const rows = (await db.query<Row>(
    `${SELECT} JOIN projects p ON p.id = m.project_id
     WHERE p.key = $1 AND ($2::int IS NULL OR m.id < $2) ORDER BY m.id DESC LIMIT $3`,
    [key, before, Math.min(Math.max(limit, 1), 200)])).rows;
  return rows.reverse().map(toMsg);
}
/** Mọi tin đã ghim trong kênh dự án, mới ghim trước. */
export async function listPinnedMessages(db: Db, key: string): Promise<ChatMessage[]> {
  const rows = (await db.query<Row>(
    `${SELECT} JOIN projects p ON p.id = m.project_id
     WHERE p.key = $1 AND m.pinned_at IS NOT NULL ORDER BY m.pinned_at DESC, m.id DESC`, [key])).rows;
  return rows.map(toMsg);
}
/** Tối đa CHAT_SEARCH_LIMIT tin mới nhất khớp chữ (không dấu), trả theo thứ tự cũ → mới. */
export async function searchMessages(db: Db, key: string, q: string): Promise<ChatMessage[]> {
  const ids = await matchingMessageIds(db, `project_id = (SELECT id FROM projects WHERE key = $1)`, [key], q, CHAT_SEARCH_LIMIT);
  if (!ids.length) return [];
  const rows = (await db.query<Row>(`${SELECT} WHERE m.id = ANY($1::int[]) ORDER BY m.id`, [ids])).rows;
  return rows.map(toMsg);
}

/** Chữ dùng để tìm một tin: người gửi, nội dung (bỏ mã @[..](..)) và tên tệp đính kèm. */
export const messageSearchText = (r: { sender: string; body: string; attachments: unknown }) =>
  `${r.sender} ${stripChatTokens(r.body)} ${parseAtts(r.attachments).map((a) => a.name).join(" ")}`;

/** Id các tin mới nhất khớp `q` (không dấu) trong phạm vi `where`, tối đa `limit`. */
export async function matchingMessageIds(db: Db, where: string, params: unknown[], q: string, limit: number): Promise<number[]> {
  const rows = (await db.query<{ id: number; sender: string; body: string; attachments: unknown }>(
    `SELECT id, sender, body, attachments FROM chat_messages WHERE ${where} ORDER BY id DESC`, params)).rows;
  const hit = matchFolded(q);
  const out: number[] = [];
  for (const r of rows) {
    if (hit(messageSearchText(r))) out.push(r.id);
    if (out.length >= limit) break;
  }
  return out;
}
/** Chỉ tin của chat dự án; tin trong cuộc trò chuyện xem conversations.ts. */
export async function getMessage(db: Db, id: number): Promise<ChatMessage | null> {
  const r = (await db.query<Row>(`${SELECT} WHERE m.id = $1 AND m.project_id IS NOT NULL`, [id])).rows[0];
  return r ? toMsg(r) : null;
}
export async function addMessage(
  db: Db, pid: number, sender: string, body: string, replyToId: number | null, attachments: ChatAttachment[] = [],
): Promise<ChatMessage> {
  const id = (await db.query<{ id: number }>(
    `INSERT INTO chat_messages (project_id, sender, body, reply_to_id, attachments) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id`,
    [pid, sender, body, replyToId, JSON.stringify(attachments)])).rows[0].id;
  return (await getMessage(db, id))!;
}
export async function deleteMessage(db: Db, id: number): Promise<void> {
  await db.query(`DELETE FROM chat_messages WHERE id = $1`, [id]);
}
