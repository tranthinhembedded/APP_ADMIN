import type { ChecklistItem, ChecklistPatch } from "@app/shared";
import type { Db } from "./db.js";

interface Row { id: number; issue_id: number; text: string; done: boolean; position: number; done_by: string | null; done_at: Date | null }

const toItem = (r: Row): ChecklistItem => ({
  id: r.id, issueId: r.issue_id, text: r.text, done: r.done, position: r.position,
  doneBy: r.done_by, doneAt: r.done_at ? new Date(r.done_at).toISOString() : null,
});

export async function listChecklist(db: Db, issueId: number): Promise<ChecklistItem[]> {
  return (await db.query<Row>(`SELECT * FROM checklist_items WHERE issue_id = $1 ORDER BY position, id`, [issueId])).rows.map(toItem);
}

export async function getCheck(db: Db, id: number): Promise<ChecklistItem | null> {
  const r = (await db.query<Row>(`SELECT * FROM checklist_items WHERE id = $1`, [id])).rows[0];
  return r ? toItem(r) : null;
}

export async function addCheck(db: Db, issueId: number, text: string): Promise<ChecklistItem> {
  const r = await db.query<Row>(
    `INSERT INTO checklist_items (issue_id, text, position)
     VALUES ($1, $2, COALESCE((SELECT max(position) FROM checklist_items WHERE issue_id = $1), 0) + 1) RETURNING *`,
    [issueId, text]);
  return toItem(r.rows[0]);
}

/** Đánh dấu xong thì ghi ai làm, lúc nào; bỏ đánh dấu thì xóa hai cột đó. */
export async function updateCheck(db: Db, id: number, p: ChecklistPatch, actor: string): Promise<ChecklistItem | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const add = (sql: string, v: unknown) => { vals.push(v); sets.push(sql.replace("?", `$${vals.length}`)); };
  if (p.text !== undefined) add("text = ?", p.text);
  if (p.position !== undefined) add("position = ?", p.position);
  if (p.done !== undefined) {
    add("done = ?", p.done);
    if (p.done) { add("done_by = ?", actor); sets.push("done_at = now()"); }
    else sets.push("done_by = NULL", "done_at = NULL");
  }
  if (sets.length) { vals.push(id); await db.query(`UPDATE checklist_items SET ${sets.join(", ")} WHERE id = $${vals.length}`, vals); }
  return getCheck(db, id);
}

export async function deleteCheck(db: Db, id: number): Promise<ChecklistItem | null> {
  const r = (await db.query<Row>(`DELETE FROM checklist_items WHERE id = $1 RETURNING *`, [id])).rows[0];
  return r ? toItem(r) : null;
}
