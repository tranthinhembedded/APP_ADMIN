// Thùng rác 7 ngày: lưu bản chụp thẻ Kanban & Tài liệu trước khi xóa để có thể khôi phục.
import type { Doc, Issue, TrashItem, TrashKind } from "@app/shared";
import { createDoc } from "./content.js";
import { createIssue, getIssue, type Db } from "./db.js";

const iso = (d: Date | string) => new Date(d).toISOString();

interface TrashRow {
  id: number;
  project_id: number;
  kind: TrashKind;
  title: string;
  payload: unknown;
  deleted_by: string;
  deleted_at: Date;
  expires_at: Date;
}

const toTrash = (r: TrashRow): TrashItem => ({
  id: r.id,
  projectId: r.project_id,
  kind: r.kind,
  title: r.title,
  deletedBy: r.deleted_by,
  deletedAt: iso(r.deleted_at),
  expiresAt: iso(r.expires_at),
});

export async function purgeExpiredTrash(db: Db): Promise<void> {
  await db.query(`DELETE FROM trash_items WHERE expires_at <= now()`);
}

export async function saveIssueToTrash(db: Db, issueId: number, deletedBy: string): Promise<TrashItem | null> {
  const issue = await getIssue(db, issueId);
  if (!issue) return null;
  const checks = (await db.query<{ text: string; done: boolean; position: number }>(
    `SELECT text, done, position FROM checklist_items WHERE issue_id = $1 ORDER BY position, id`, [issueId],
  )).rows;
  const payload = { issue, checks };
  const r = (await db.query<TrashRow>(
    `INSERT INTO trash_items (project_id, kind, title, payload, deleted_by)
     VALUES ($1, 'issue', $2, $3, $4) RETURNING *`,
    [issue.projectId, `${issue.key} · ${issue.title}`, JSON.stringify(payload), deletedBy],
  )).rows[0];
  return toTrash(r);
}

export async function saveDocToTrash(db: Db, doc: Doc, deletedBy: string): Promise<TrashItem> {
  const r = (await db.query<TrashRow>(
    `INSERT INTO trash_items (project_id, kind, title, payload, deleted_by)
     VALUES ($1, 'doc', $2, $3, $4) RETURNING *`,
    [doc.projectId, doc.title, JSON.stringify({ doc }), deletedBy],
  )).rows[0];
  return toTrash(r);
}

export async function listTrash(db: Db, projectKey: string): Promise<TrashItem[]> {
  await purgeExpiredTrash(db);
  return (await db.query<TrashRow>(
    `SELECT t.* FROM trash_items t JOIN projects p ON p.id = t.project_id
     WHERE p.key = $1 ORDER BY t.deleted_at DESC, t.id DESC`,
    [projectKey],
  )).rows.map(toTrash);
}

export async function restoreTrashItem(
  db: Db, id: number, actor: string,
): Promise<{ kind: TrashKind; projectId: number; issue?: Issue; doc?: Doc; fromDocId?: number } | null> {
  const r = (await db.query<TrashRow>(`SELECT * FROM trash_items WHERE id = $1`, [id])).rows[0];
  if (!r) return null;
  const pRow = (await db.query<{ key: string }>(`SELECT key FROM projects WHERE id = $1`, [r.project_id])).rows[0];
  if (!pRow) return null;
  const data = (typeof r.payload === "string" ? JSON.parse(r.payload) : r.payload) as Record<string, unknown>;

  if (r.kind === "issue") {
    const src = data.issue as Issue;
    const checks = (data.checks as Array<{ text: string; done: boolean; position: number }> | undefined) ?? [];
    const created = await createIssue(db, pRow.key, {
      title: src.title,
      description: src.description ?? "",
      status: src.status,
      assignee: src.assignee,
      tag: src.tag,
      startDate: src.startDate,
      dueDate: src.dueDate,
    }, src.createdBy || actor);
    if (!created) return null;
    for (const c of checks) {
      await db.query(
        `INSERT INTO checklist_items (issue_id, text, done, position, done_by, done_at)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $3 THEN now() ELSE NULL END)`,
        [created.id, c.text, c.done, c.position, c.done ? actor : null],
      );
    }
    const fresh = (await getIssue(db, created.id)) ?? created;
    await db.query(`DELETE FROM trash_items WHERE id = $1`, [id]);
    return { kind: "issue", projectId: r.project_id, issue: fresh };
  }

  const srcDoc = data.doc as Doc;
  const doc = await createDoc(db, pRow.key, srcDoc.title, srcDoc.body ?? "", actor, null);
  if (!doc) return null;
  await db.query(`DELETE FROM trash_items WHERE id = $1`, [id]);
  return { kind: "doc", projectId: r.project_id, doc, fromDocId: srcDoc.id };
}

export async function deleteTrashItem(db: Db, id: number): Promise<TrashItem | null> {
  const r = (await db.query<TrashRow>(`DELETE FROM trash_items WHERE id = $1 RETURNING *`, [id])).rows[0];
  return r ? toTrash(r) : null;
}
