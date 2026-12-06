// Bình luận trong việc. Đính kèm dùng chung kho chat_uploads (POST /api/chat/files).
import type { ChatAttachment, IssueComment } from "@app/shared";
import type { Db } from "./db.js";

interface Row {
  id: number; issue_id: number; author: string; body: string; attachments: unknown; created_at: Date; updated_at: Date | null;
}
const toComment = (r: Row): IssueComment => ({
  id: r.id, issueId: r.issue_id, author: r.author, body: r.body,
  attachments: Array.isArray(r.attachments) ? (r.attachments as ChatAttachment[]) : [],
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
});

/** Bình luận của một việc, cũ → mới. */
export async function listIssueComments(db: Db, issueId: number): Promise<IssueComment[]> {
  return (await db.query<Row>(`SELECT * FROM issue_comments WHERE issue_id = $1 ORDER BY id`, [issueId])).rows.map(toComment);
}

export async function getIssueComment(db: Db, id: number): Promise<IssueComment | null> {
  const r = (await db.query<Row>(`SELECT * FROM issue_comments WHERE id = $1`, [id])).rows[0];
  return r ? toComment(r) : null;
}

export async function countIssueComments(db: Db, issueId: number): Promise<number> {
  return (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM issue_comments WHERE issue_id = $1`, [issueId])).rows[0].n;
}

export async function addIssueComment(
  db: Db, issueId: number, author: string, body: string, attachments: ChatAttachment[],
): Promise<IssueComment> {
  const r = (await db.query<Row>(
    `INSERT INTO issue_comments (issue_id, author, body, attachments) VALUES ($1,$2,$3,$4::jsonb) RETURNING *`,
    [issueId, author, body, JSON.stringify(attachments)])).rows[0];
  return toComment(r);
}

export async function deleteIssueComment(db: Db, id: number): Promise<void> {
  await db.query(`DELETE FROM issue_comments WHERE id = $1`, [id]);
}

/**
 * Các dự án chứa tệp chat này qua bình luận việc, hoặc qua mô tả việc (ảnh chèn bằng đường dẫn /api/chat/files/<id>).
 * fileId đã qua kiểm [a-zA-Z0-9_-] nên ghép vào regex an toàn.
 * Mô tả chỉ tính dự án mà người tải tệp lên vào được, để không ai mượn mô tả việc mở tệp của người khác.
 */
export async function findIssueUploadProjects(
  db: Db, fileId: string, uploaderCanSee: (projectId: number) => boolean,
): Promise<number[]> {
  const fromComments = (await db.query<{ project_id: number }>(
    `SELECT DISTINCT i.project_id FROM issue_comments ic JOIN issues i ON i.id = ic.issue_id
     WHERE ic.attachments @> jsonb_build_array(jsonb_build_object('id', $1::text))`,
    [fileId])).rows.map((r) => r.project_id);
  const fromDesc = (await db.query<{ project_id: number }>(
    `SELECT DISTINCT project_id FROM issues WHERE description ~ ('/api/chat/files/' || $1::text || '([^a-zA-Z0-9_-]|$)')`,
    [fileId])).rows.map((r) => r.project_id).filter(uploaderCanSee);
  return [...new Set([...fromComments, ...fromDesc])];
}
