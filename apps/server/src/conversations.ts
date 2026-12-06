// Trò chuyện kiểu Teams: nhóm hoặc cá nhân, dùng chung mọi dự án. Tin nhắn nằm chung bảng chat_messages
// (conversation_id thay cho project_id). Thành viên nhận biết qua tên; chưa có đăng nhập.
import {
  CHAT_PAGE, CHAT_SEARCH_LIMIT, chatSnippet, cleanPerms, type ChatAttachment, type ConversationInfo, type Conversation, type ConversationKind, type ConversationMessage, type Member,
} from "@app/shared";
import { matchingMessageIds, msgMeta, type MsgMetaRow } from "./chat.js";
import type { Db } from "./db.js";

// ---------------- thành viên ----------------
export async function touchMember(db: Db, name: string): Promise<boolean> {
  const r = await db.query<{ added: boolean }>(
    `INSERT INTO members (name) VALUES ($1)
     ON CONFLICT (name) DO UPDATE SET last_seen = now()
     RETURNING (xmax = 0) AS added`, [name]);
  return r.rows[0]?.added ?? false;
}
/** Chỉ cập nhật giờ thấy gần nhất, không tạo thành viên mới. */
export async function seenMember(db: Db, name: string): Promise<void> {
  await db.query(`UPDATE members SET last_seen = now() WHERE name = $1`, [name]);
}
interface MemberRow { name: string; last_seen: Date; has_pin: boolean; perms: string[] | null }
const MEMBER_SELECT = `SELECT name, last_seen, pin_hash IS NOT NULL AS has_pin, perms FROM members`;
const toMember = (r: MemberRow, online: Set<string>): Member =>
  ({ name: r.name, online: online.has(r.name), lastSeen: new Date(r.last_seen).toISOString(), hasPin: r.has_pin, perms: cleanPerms(r.perms) });
export async function getMember(db: Db, name: string, online: Set<string>): Promise<Member | null> {
  const r = (await db.query<MemberRow>(`${MEMBER_SELECT} WHERE name = $1`, [name])).rows[0];
  return r ? toMember(r, online) : null;
}
export async function listMembers(db: Db, online: Set<string>): Promise<Member[]> {
  const rows = (await db.query<MemberRow>(`${MEMBER_SELECT} ORDER BY lower(name)`)).rows;
  return rows.map((r) => toMember(r, online));
}
/** Những tên trong danh sách chưa có trong bảng members. */
export async function unknownMembers(db: Db, names: string[]): Promise<string[]> {
  if (!names.length) return [];
  const known = new Set((await db.query<{ name: string }>(`SELECT name FROM members WHERE name = ANY($1::text[])`, [names])).rows.map((r) => r.name));
  return names.filter((n) => !known.has(n));
}

/** Xóa thành viên khỏi bảng members và mọi cuộc trò chuyện đang tham gia. */
export async function deleteMember(db: Db, name: string): Promise<{ deleted: string | null; affectedConversationIds: number[] }> {
  return db.transaction(async (tx) => {
    const convs = await tx.query<{ conversation_id: number }>(
      `DELETE FROM conversation_members WHERE member = $1 RETURNING conversation_id`,
      [name],
    );
    await tx.query(`DELETE FROM project_members WHERE member = $1`, [name]);
    const del = await tx.query<{ name: string }>(`DELETE FROM members WHERE name = $1 RETURNING name`, [name]);
    return {
      deleted: del.rows[0]?.name ?? null,
      affectedConversationIds: convs.rows.map((r) => r.conversation_id),
    };
  });
}

// ---------------- cuộc trò chuyện ----------------
const parseAtts = (v: unknown): ChatAttachment[] => (Array.isArray(v) ? (v as ChatAttachment[]) : []);

interface ConvRow {
  id: number; kind: ConversationKind; name: string; created_by: string; created_at: Date;
  members: string[]; last_id: number | null; last_sender: string | null; last_body: string | null; last_attachments: unknown; last_at: Date | null;
}
const convSelect = (extra = "") => `
  SELECT c.id, c.kind, c.name, c.created_by, c.created_at,${extra}
         (SELECT array_agg(cm.member ORDER BY lower(cm.member)) FROM conversation_members cm WHERE cm.conversation_id = c.id) AS members,
         l.id AS last_id, l.sender AS last_sender, left(l.body, 200) AS last_body, l.attachments AS last_attachments, l.created_at AS last_at
  FROM conversations c
  LEFT JOIN LATERAL (SELECT id, sender, body, attachments, created_at FROM chat_messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) l ON true`;
const toInfo = (r: ConvRow): ConversationInfo => ({
  id: r.id, kind: r.kind, name: r.name, members: r.members ?? [], createdBy: r.created_by,
  createdAt: new Date(r.created_at).toISOString(),
  lastMessage: r.last_id == null ? null
    : { id: r.last_id, sender: r.last_sender ?? "", body: chatSnippet(r.last_body ?? "", parseAtts(r.last_attachments)), createdAt: new Date(r.last_at!).toISOString() },
});

export async function getConversation(db: Db, id: number): Promise<ConversationInfo | null> {
  const r = (await db.query<ConvRow>(`${convSelect()} WHERE c.id = $1`, [id])).rows[0];
  return r ? toInfo(r) : null;
}

/** Các cuộc trò chuyện có mình, mới hoạt động nhất lên đầu. */
export async function listConversations(db: Db, me: string): Promise<Conversation[]> {
  const rows = (await db.query<ConvRow & { last_read_id: number; unread: number }>(
    `${convSelect(`
         me.last_read_id,
         (SELECT count(*)::int FROM chat_messages u
          WHERE u.conversation_id = c.id AND u.id > me.last_read_id AND u.sender <> $1) AS unread,`)}
     JOIN conversation_members me ON me.conversation_id = c.id AND me.member = $1
     ORDER BY coalesce(l.created_at, c.created_at) DESC, c.id DESC`, [me])).rows;
  return rows.map((r) => ({ ...toInfo(r), lastReadId: r.last_read_id, unread: r.unread }));
}

export async function isMember(db: Db, id: number, name: string): Promise<boolean> {
  return (await db.query(`SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND member = $2`, [id, name])).rows.length > 0;
}

/** Khóa duy nhất của chat cá nhân giữa hai người (không phân biệt thứ tự). */
const directKey = (a: string, b: string) => [a, b].sort().join("\n");

/** Chat cá nhân: có rồi thì trả về cái cũ (created=false). */
export async function openDirect(db: Db, me: string, other: string): Promise<{ conversation: ConversationInfo; created: boolean }> {
  const key = directKey(me, other);
  const old = (await db.query<{ id: number }>(`SELECT id FROM conversations WHERE direct_key = $1`, [key])).rows[0];
  if (old) {
    // người trong chat cá nhân không rời được, nhưng phòng dữ liệu cũ thiếu dòng thành viên
    await db.query(`INSERT INTO conversation_members (conversation_id, member) VALUES ($1,$2),($1,$3) ON CONFLICT DO NOTHING`, [old.id, me, other]);
    return { conversation: (await getConversation(db, old.id))!, created: false };
  }
  const id = await db.transaction(async (tx) => {
    const cid = (await tx.query<{ id: number }>(
      `INSERT INTO conversations (kind, direct_key, created_by) VALUES ('direct', $1, $2) RETURNING id`, [key, me])).rows[0].id;
    await tx.query(`INSERT INTO conversation_members (conversation_id, member) VALUES ($1,$2),($1,$3)`, [cid, me, other]);
    return cid;
  });
  return { conversation: (await getConversation(db, id))!, created: true };
}

export async function createGroup(db: Db, me: string, name: string, members: string[]): Promise<ConversationInfo> {
  const id = await db.transaction(async (tx) => {
    const cid = (await tx.query<{ id: number }>(
      `INSERT INTO conversations (kind, name, created_by) VALUES ('group', $1, $2) RETURNING id`, [name, me])).rows[0].id;
    for (const m of new Set([me, ...members])) {
      await tx.query(`INSERT INTO conversation_members (conversation_id, member) VALUES ($1,$2)`, [cid, m]);
    }
    return cid;
  });
  return (await getConversation(db, id))!;
}

export async function renameGroup(db: Db, id: number, name: string) {
  await db.query(`UPDATE conversations SET name = $2 WHERE id = $1`, [id, name]);
}
export async function addMembers(db: Db, id: number, names: string[]) {
  for (const n of names) await db.query(`INSERT INTO conversation_members (conversation_id, member) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [id, n]);
}
export async function removeMembers(db: Db, id: number, names: string[]) {
  await db.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND member = ANY($2::text[])`, [id, names]);
}
/** Nhóm không còn ai hoặc chat 1-1 mất một phía (< 2 người) thì xóa hẳn (kèm tin nhắn). */
export async function dropIfEmpty(db: Db, id: number): Promise<boolean> {
  const row = (await db.query<{ kind: ConversationKind; n: number }>(
    `SELECT c.kind, (SELECT count(*)::int FROM conversation_members cm WHERE cm.conversation_id = c.id) AS n
     FROM conversations c WHERE c.id = $1`,
    [id],
  )).rows[0];
  if (!row) return true;
  if (row.n > 0 && !(row.kind === "direct" && row.n < 2)) return false;
  await db.query(`DELETE FROM conversations WHERE id = $1`, [id]);
  return true;
}

/** Đánh dấu đã đọc tới tin lastId (chỉ tăng, không lùi). Trả về giá trị sau khi cập nhật. */
export async function markRead(db: Db, id: number, me: string, lastId: number): Promise<number> {
  const r = await db.query<{ last_read_id: number }>(
    `UPDATE conversation_members SET last_read_id = greatest(last_read_id, $3)
     WHERE conversation_id = $1 AND member = $2 RETURNING last_read_id`, [id, me, lastId]);
  return r.rows[0]?.last_read_id ?? 0;
}

// ---------------- tin nhắn ----------------
interface MsgRow extends MsgMetaRow {
  id: number; conversation_id: number; sender: string; body: string; attachments: unknown; reply_to_id: number | null; created_at: Date;
  r_sender: string | null; r_body: string | null; r_attachments: unknown;
}
const MSG_SELECT = `
  SELECT m.id, m.conversation_id, m.sender, m.body, m.attachments, m.reply_to_id, m.created_at, m.edited_at, m.pinned_at, m.pinned_by,
         r.sender AS r_sender, left(r.body, 200) AS r_body, r.attachments AS r_attachments
  FROM chat_messages m LEFT JOIN chat_messages r ON r.id = m.reply_to_id`;
const toMsg = (r: MsgRow): ConversationMessage => ({
  id: r.id, conversationId: r.conversation_id, sender: r.sender, body: r.body,
  attachments: parseAtts(r.attachments),
  replyToId: r.reply_to_id,
  reply: r.r_sender == null ? null : { sender: r.r_sender, body: chatSnippet(r.r_body ?? "", parseAtts(r.r_attachments)) },
  createdAt: new Date(r.created_at).toISOString(),
  ...msgMeta(r),
});

/** Các tin mới nhất trước tin `before` (bỏ trống = mới nhất), trả về theo thứ tự cũ → mới. */
export async function listConversationMessages(db: Db, id: number, before: number | null, limit = CHAT_PAGE): Promise<ConversationMessage[]> {
  const rows = (await db.query<MsgRow>(
    `${MSG_SELECT} WHERE m.conversation_id = $1 AND ($2::int IS NULL OR m.id < $2) ORDER BY m.id DESC LIMIT $3`,
    [id, before, Math.min(Math.max(limit, 1), 200)])).rows;
  return rows.reverse().map(toMsg);
}
/** Mọi tin đã ghim trong cuộc trò chuyện, mới ghim trước. */
export async function listPinnedConversationMessages(db: Db, id: number): Promise<ConversationMessage[]> {
  const rows = (await db.query<MsgRow>(
    `${MSG_SELECT} WHERE m.conversation_id = $1 AND m.pinned_at IS NOT NULL ORDER BY m.pinned_at DESC, m.id DESC`, [id])).rows;
  return rows.map(toMsg);
}
/** Tối đa CHAT_SEARCH_LIMIT tin mới nhất khớp chữ (không dấu), trả theo thứ tự cũ → mới. */
export async function searchConversationMessages(db: Db, id: number, q: string): Promise<ConversationMessage[]> {
  const ids = await matchingMessageIds(db, `conversation_id = $1`, [id], q, CHAT_SEARCH_LIMIT);
  if (!ids.length) return [];
  return (await db.query<MsgRow>(`${MSG_SELECT} WHERE m.id = ANY($1::int[]) ORDER BY m.id`, [ids])).rows.map(toMsg);
}
export async function getConversationMessage(db: Db, id: number): Promise<ConversationMessage | null> {
  const r = (await db.query<MsgRow>(`${MSG_SELECT} WHERE m.id = $1 AND m.conversation_id IS NOT NULL`, [id])).rows[0];
  return r ? toMsg(r) : null;
}
export async function addConversationMessage(
  db: Db, cid: number, sender: string, body: string, replyToId: number | null, attachments: ChatAttachment[] = [],
): Promise<ConversationMessage> {
  const id = (await db.query<{ id: number }>(
    `INSERT INTO chat_messages (conversation_id, sender, body, reply_to_id, attachments) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id`,
    [cid, sender, body, replyToId, JSON.stringify(attachments)])).rows[0].id;
  return (await getConversationMessage(db, id))!;
}
