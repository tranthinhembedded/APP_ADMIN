// Mã nguồn: thông tin repo trong DB, ghép với trạng thái lấy từ git.
import type { Repo } from "@app/shared";
import type { Db } from "./db.js";
import type { GitStore } from "./git.js";

export interface RepoRow {
  id: number; project_id: number; project_key: string; name: string; description: string;
  created_by: string; created_at: Date; pushed_at: Date | null;
}
const SELECT = `SELECT r.*, p.key AS project_key FROM repos r JOIN projects p ON p.id = r.project_id`;

export async function listRepoRows(db: Db, key: string): Promise<RepoRow[]> {
  return (await db.query<RepoRow>(`${SELECT} WHERE p.key = $1 ORDER BY lower(r.name)`, [key])).rows;
}
export async function getRepoRow(db: Db, id: number): Promise<RepoRow | null> {
  if (!Number.isInteger(id)) return null;
  return (await db.query<RepoRow>(`${SELECT} WHERE r.id = $1`, [id])).rows[0] ?? null;
}
/** Tìm theo đường dẫn clone (không phân biệt hoa thường, vì Windows cũng vậy). */
export async function findRepoRow(db: Db, key: string, name: string): Promise<RepoRow | null> {
  return (await db.query<RepoRow>(`${SELECT} WHERE p.key = $1 AND lower(r.name) = lower($2)`, [key, name])).rows[0] ?? null;
}
export async function insertRepo(db: Db, projectId: number, name: string, description: string, by: string): Promise<number | null> {
  const r = await db.query<{ id: number }>(
    `INSERT INTO repos (project_id, name, description, created_by) VALUES ($1,$2,$3,$4)
     ON CONFLICT DO NOTHING RETURNING id`, [projectId, name, description, by]);
  return r.rows[0]?.id ?? null;
}
export async function setRepoDescription(db: Db, id: number, description: string) {
  await db.query(`UPDATE repos SET description = $2 WHERE id = $1`, [id, description]);
}
export async function touchPushed(db: Db, id: number) {
  await db.query(`UPDATE repos SET pushed_at = now() WHERE id = $1`, [id]);
}

/** Thông tin đầy đủ của repo: phần DB + nhánh mặc định, số nhánh, commit mới nhất. */
export async function toRepo(store: GitStore, r: RepoRow): Promise<Repo> {
  const dir = store.dir(r.project_key, r.name);
  const [defaultBranch, branchCount, last] = await Promise.all([
    store.defaultBranch(dir),
    store.branchCount(dir).catch(() => 0),
    store.log(dir, { limit: 1 }).catch(() => []),
  ]);
  return {
    id: r.id, projectId: r.project_id, projectKey: r.project_key, name: r.name, description: r.description,
    defaultBranch, clonePath: `/git/${r.project_key}/${r.name}.git`, createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(), empty: last.length === 0, branchCount,
    lastCommit: last[0] ?? null, pushedAt: r.pushed_at ? new Date(r.pushed_at).toISOString() : null,
  };
}
