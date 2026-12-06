import type { DailyDateSummary, DailyTask, DailyTaskPatch, NewDailyTask } from "@app/shared";
import type { Db } from "./db.js";

export const DAILY_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface DailyRow {
  id: number;
  owner: string;
  task_date: string;
  title: string;
  note: string;
  done: boolean;
  done_at: Date | null;
  position: number;
  issue_id: number | null;
  issue_key: string | null;
  project_key: string | null;
  created_at: Date;
}

const DAILY_SELECT = `
  SELECT d.id, d.owner, d.task_date, d.title, d.note, d.done, d.done_at, d.position, d.issue_id, d.created_at,
         CASE WHEN i.id IS NULL THEN NULL ELSE p.key || '-' || i.num END AS issue_key,
         p.key AS project_key
  FROM daily_tasks d
  LEFT JOIN issues i ON i.id = d.issue_id
  LEFT JOIN projects p ON p.id = i.project_id`;

const toDaily = (r: DailyRow): DailyTask => ({
  id: r.id,
  owner: r.owner,
  taskDate: r.task_date,
  title: r.title,
  note: r.note,
  done: r.done,
  doneAt: r.done_at ? new Date(r.done_at).toISOString() : null,
  position: r.position,
  issueId: r.issue_id ?? null,
  issueKey: r.issue_key ?? null,
  projectKey: r.project_key ?? null,
  createdAt: new Date(r.created_at).toISOString(),
});

async function getDailyById(db: Db, id: number): Promise<DailyTask | null> {
  const r = (await db.query<DailyRow>(`${DAILY_SELECT} WHERE d.id = $1`, [id])).rows[0];
  return r ? toDaily(r) : null;
}

export async function listDailyTasks(db: Db, owner: string, date: string): Promise<DailyTask[]> {
  const rows = (await db.query<DailyRow>(
    `${DAILY_SELECT}
     WHERE lower(d.owner) = lower($1) AND d.task_date = $2
     ORDER BY d.position ASC, d.id ASC`,
    [owner, date],
  )).rows;
  return rows.map(toDaily);
}

export async function listDailyDates(db: Db, owner: string, limit = 90): Promise<DailyDateSummary[]> {
  return (await db.query<DailyDateSummary>(
    `SELECT task_date AS date,
            count(*)::int AS total,
            count(*) FILTER (WHERE done)::int AS done
     FROM daily_tasks
     WHERE lower(owner) = lower($1)
     GROUP BY task_date
     ORDER BY task_date DESC
     LIMIT $2`,
    [owner, Math.max(1, Math.min(limit, 365))],
  )).rows;
}

export async function createDailyTask(db: Db, owner: string, input: NewDailyTask): Promise<DailyTask> {
  const posRow = (await db.query<{ m: number | null }>(
    `SELECT max(position) AS m FROM daily_tasks WHERE lower(owner) = lower($1) AND task_date = $2`,
    [owner, input.taskDate],
  )).rows[0];
  const position = (posRow?.m ?? 0) + 1000;
  const done = Boolean(input.done);
  const issueId = input.issueId && Number.isInteger(input.issueId) && input.issueId > 0 ? input.issueId : null;
  const r = (await db.query<{ id: number }>(
    `INSERT INTO daily_tasks (owner, task_date, title, note, done, done_at, position, issue_id)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 THEN now() ELSE NULL END, $6, $7)
     RETURNING id`,
    [owner, input.taskDate, input.title, input.note ?? "", done, position, issueId],
  )).rows[0];
  return (await getDailyById(db, r.id))!;
}

export async function updateDailyTask(db: Db, id: number, owner: string, patch: DailyTaskPatch): Promise<DailyTask | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  const add = (col: string, val: unknown) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
  if (patch.title !== undefined) add("title", patch.title);
  if (patch.note !== undefined) add("note", patch.note);
  if (patch.position !== undefined) add("position", patch.position);
  if (patch.done !== undefined) {
    vals.push(patch.done);
    const idx = vals.length;
    sets.push(`done = $${idx}`);
    sets.push(`done_at = CASE WHEN $${idx} THEN COALESCE(done_at, now()) ELSE NULL END`);
  }
  if (!sets.length) {
    const cur = (await db.query<DailyRow>(
      `${DAILY_SELECT} WHERE d.id = $1 AND lower(d.owner) = lower($2)`,
      [id, owner],
    )).rows[0];
    return cur ? toDaily(cur) : null;
  }
  vals.push(id, owner);
  const r = (await db.query<{ id: number }>(
    `UPDATE daily_tasks SET ${sets.join(", ")}
     WHERE id = $${vals.length - 1} AND lower(owner) = lower($${vals.length})
     RETURNING id`,
    vals,
  )).rows[0];
  return r ? getDailyById(db, r.id) : null;
}

export async function deleteDailyTask(db: Db, id: number, owner: string): Promise<DailyTask | null> {
  const cur = (await db.query<DailyRow>(
    `${DAILY_SELECT} WHERE d.id = $1 AND lower(d.owner) = lower($2)`,
    [id, owner],
  )).rows[0];
  if (!cur) return null;
  await db.query(`DELETE FROM daily_tasks WHERE id = $1`, [cur.id]);
  return toDaily(cur);
}

/** Chuyển các việc chưa xong từ một ngày cũ sang ngày mới (giữ nguyên liên kết issueId). */
export async function carryOverDailyTasks(db: Db, owner: string, fromDate: string, toDate: string): Promise<DailyTask[]> {
  if (fromDate === toDate) return [];
  const src = (await db.query<DailyRow>(
    `${DAILY_SELECT}
     WHERE lower(d.owner) = lower($1) AND d.task_date = $2 AND NOT d.done
     ORDER BY d.position ASC, d.id ASC`,
    [owner, fromDate],
  )).rows;
  if (!src.length) return [];
  const existing = await listDailyTasks(db, owner, toDate);
  const have = new Set(existing.map((x) => x.title.trim().toLowerCase()));
  const created: DailyTask[] = [];
  for (const row of src) {
    const key = row.title.trim().toLowerCase();
    if (have.has(key)) continue;
    have.add(key);
    created.push(await createDailyTask(db, owner, { taskDate: toDate, title: row.title, note: row.note, done: false, issueId: row.issue_id }));
  }
  return created;
}
