import type { Activity, ActivityAction, ErrorLog, ErrorPatch, ErrorSeverity, ErrorStatus, NewErrorLog } from "@app/shared";
import type { Db } from "./db.js";

// ================= nhật ký hoạt động =================
interface ActivityRow {
  id: number; project_id: number; actor: string; action: ActivityAction;
  target_key: string | null; detail: Activity["detail"]; created_at: Date;
}
const toActivity = (r: ActivityRow): Activity => ({
  id: r.id, projectId: r.project_id, actor: r.actor, action: r.action, targetKey: r.target_key,
  detail: r.detail ?? {}, createdAt: new Date(r.created_at).toISOString(),
});

export async function addActivity(
  db: Db, projectId: number, actor: string, action: ActivityAction, targetKey: string | null, detail: Activity["detail"] = {},
): Promise<Activity> {
  const r = await db.query<ActivityRow>(
    `INSERT INTO activity (project_id, actor, action, target_key, detail) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [projectId, actor, action, targetKey, JSON.stringify(detail)]);
  return toActivity(r.rows[0]);
}

export async function listActivity(db: Db, projectKey: string, limit = 200): Promise<Activity[]> {
  const r = await db.query<ActivityRow>(
    `SELECT a.* FROM activity a JOIN projects p ON p.id = a.project_id
     WHERE p.key = $1 ORDER BY a.created_at DESC, a.id DESC LIMIT $2`, [projectKey, Math.min(limit, 1000)]);
  return r.rows.map(toActivity);
}

// ================= error log =================
const ERROR_SELECT = `
  SELECT e.id, e.project_id, p.key || '-E' || e.num AS key, e.title, e.symptom, e.cause, e.fix,
         e.severity, e.status, CASE WHEN i.id IS NULL THEN NULL ELSE p.key || '-' || i.num END AS issue_key,
         e.assignee, e.reporter, e.created_at, e.fixed_at, e.updated_at
  FROM error_logs e JOIN projects p ON p.id = e.project_id LEFT JOIN issues i ON i.id = e.issue_id`;

interface ErrorRow {
  id: number; project_id: number; key: string; title: string; symptom: string; cause: string; fix: string;
  severity: ErrorSeverity; status: ErrorStatus; issue_key: string | null; assignee: string | null; reporter: string;
  created_at: Date; fixed_at: Date | null; updated_at: Date;
}
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const toError = (r: ErrorRow): ErrorLog => ({
  id: r.id, projectId: r.project_id, key: r.key, title: r.title, symptom: r.symptom, cause: r.cause, fix: r.fix,
  severity: r.severity, status: r.status, issueKey: r.issue_key, assignee: r.assignee ?? null, reporter: r.reporter,
  createdAt: iso(r.created_at)!, fixedAt: iso(r.fixed_at), updatedAt: iso(r.updated_at)!,
});

export async function getError(db: Db, id: number): Promise<ErrorLog | null> {
  const r = (await db.query<ErrorRow>(`${ERROR_SELECT} WHERE e.id = $1`, [id])).rows[0];
  return r ? toError(r) : null;
}

export async function listErrors(db: Db, projectKey: string): Promise<ErrorLog[]> {
  const r = await db.query<ErrorRow>(`${ERROR_SELECT} WHERE p.key = $1 ORDER BY e.created_at DESC, e.id DESC`, [projectKey]);
  return r.rows.map(toError);
}

/** "DSP-14" -> id của việc trong dự án; không có thì null. */
async function issueIdByKey(db: Db, projectId: number, issueKey: string | null | undefined): Promise<number | null> {
  const m = issueKey?.trim().match(/-(\d+)$/);
  if (!m) return null;
  const r = await db.query<{ id: number }>(`SELECT id FROM issues WHERE project_id = $1 AND num = $2`, [projectId, Number(m[1])]);
  return r.rows[0]?.id ?? null;
}

export async function createError(db: Db, projectKey: string, input: NewErrorLog, reporter: string): Promise<ErrorLog | null> {
  const id = await db.transaction(async (tx) => {
    const p = (await tx.query<{ id: number; num: number }>(
      `UPDATE projects SET next_err = next_err + 1 WHERE key = $1 RETURNING id, next_err - 1 AS num`, [projectKey])).rows[0];
    if (!p) return null;
    const issueId = await issueIdByKey(tx as unknown as Db, p.id, input.issueKey);
    const r = await tx.query<{ id: number }>(
      `INSERT INTO error_logs (project_id, num, title, symptom, severity, issue_id, assignee, reporter)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [p.id, p.num, input.title, input.symptom ?? "", input.severity ?? "medium", issueId, input.assignee ?? null, reporter]);
    return r.rows[0].id;
  });
  return id == null ? null : getError(db, id);
}

const TEXT_COLS = { title: "title", symptom: "symptom", cause: "cause", fix: "fix", severity: "severity", assignee: "assignee" } as const;

export async function updateError(db: Db, id: number, patch: ErrorPatch): Promise<ErrorLog | null> {
  const cur = await getError(db, id);
  if (!cur) return null;
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  for (const [k, col] of Object.entries(TEXT_COLS) as [keyof typeof TEXT_COLS, string][]) {
    if (patch[k] !== undefined) set(col, patch[k]);
  }
  if (patch.status !== undefined && patch.status !== cur.status) {
    set("status", patch.status);
    sets.push(patch.status === "fixed" ? "fixed_at = now()" : "fixed_at = NULL");
  }
  if (patch.issueKey !== undefined) set("issue_id", await issueIdByKey(db, cur.projectId, patch.issueKey));
  if (sets.length) {
    vals.push(id);
    await db.query(`UPDATE error_logs SET ${sets.join(", ")}, updated_at = now() WHERE id = $${vals.length}`, vals);
  }
  return getError(db, id);
}

export async function deleteError(db: Db, id: number): Promise<ErrorLog | null> {
  const cur = await getError(db, id);
  if (!cur) return null;
  await db.query(`DELETE FROM error_logs WHERE id = $1`, [id]);
  return cur;
}
