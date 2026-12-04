// Tài liệu, file và lịch họp của dự án.
import type { Doc, DocPatch, FileInfo, Meeting, MeetingMode, MeetingPatch, NewMeeting } from "@app/shared";
import type { Db } from "./db.js";

const iso = (d: Date | string) => new Date(d).toISOString();
const projectId = async (db: Db, key: string) =>
  (await db.query<{ id: number }>(`SELECT id FROM projects WHERE key = $1`, [key])).rows[0]?.id ?? null;

// ---------------- tài liệu ----------------
interface DocRow { id: number; project_id: number; parent_id: number | null; title: string; body: string; updated_by: string; updated_at: Date; created_at: Date }
const toDoc = (r: DocRow): Doc => ({
  id: r.id, projectId: r.project_id, parentId: r.parent_id ?? null, title: r.title, body: r.body, updatedBy: r.updated_by,
  updatedAt: iso(r.updated_at), createdAt: iso(r.created_at),
});

export async function listDocs(db: Db, key: string): Promise<Doc[]> {
  return (await db.query<DocRow>(
    `SELECT d.* FROM docs d JOIN projects p ON p.id = d.project_id WHERE p.key = $1 ORDER BY d.title, d.id`, [key])).rows.map(toDoc);
}
export async function listProjectDocsById(db: Db, projectIdNum: number): Promise<Doc[]> {
  return (await db.query<DocRow>(`SELECT * FROM docs WHERE project_id = $1`, [projectIdNum])).rows.map(toDoc);
}
export async function getDoc(db: Db, id: number): Promise<Doc | null> {
  const r = (await db.query<DocRow>(`SELECT * FROM docs WHERE id = $1`, [id])).rows[0];
  return r ? toDoc(r) : null;
}
export async function createDoc(db: Db, key: string, title: string, body: string, actor: string, parentId: number | null = null): Promise<Doc | null> {
  const pid = await projectId(db, key);
  if (pid == null) return null;
  const r = await db.query<DocRow>(
    `INSERT INTO docs (project_id, parent_id, title, body, updated_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [pid, parentId, title, body, actor]);
  return toDoc(r.rows[0]);
}
export async function updateDoc(db: Db, id: number, p: DocPatch, actor: string): Promise<Doc | null> {
  const hasParent = p.parentId !== undefined;
  await db.query(
    `UPDATE docs
       SET title = COALESCE($2, title),
           body = COALESCE($3, body),
           parent_id = CASE WHEN $4::boolean THEN $5::int ELSE parent_id END,
           updated_by = $6,
           updated_at = now()
     WHERE id = $1`,
    [id, p.title ?? null, p.body ?? null, hasParent, p.parentId ?? null, actor]);
  return getDoc(db, id);
}
export async function deleteDoc(db: Db, id: number): Promise<{ doc: Doc; deletedIds: number[] } | null> {
  const target = await getDoc(db, id);
  if (!target) return null;
  const all = await listProjectDocsById(db, target.projectId);
  const deleted = new Set<number>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of all) {
      if (d.parentId != null && deleted.has(d.parentId) && !deleted.has(d.id)) {
        deleted.add(d.id);
        grew = true;
      }
    }
  }
  await db.query(`DELETE FROM docs WHERE id = $1`, [id]);
  return { doc: target, deletedIds: [...deleted] };
}

// ---------------- file ----------------
interface FileRow { id: number; project_id: number; name: string; stored: string; size: string | number; uploaded_by: string; created_at: Date }
const toFile = (r: FileRow): FileInfo => ({
  id: r.id, projectId: r.project_id, name: r.name, size: Number(r.size), uploadedBy: r.uploaded_by, createdAt: iso(r.created_at),
});

export async function listFiles(db: Db, key: string): Promise<FileInfo[]> {
  return (await db.query<FileRow>(
    `SELECT f.* FROM files f JOIN projects p ON p.id = f.project_id WHERE p.key = $1 ORDER BY f.created_at DESC`, [key])).rows.map(toFile);
}
/** Kèm đường dẫn lưu trên đĩa (tương đối với thư mục file). */
export async function getFile(db: Db, id: number): Promise<(FileInfo & { stored: string }) | null> {
  const r = (await db.query<FileRow>(`SELECT * FROM files WHERE id = $1`, [id])).rows[0];
  return r ? { ...toFile(r), stored: r.stored } : null;
}
export async function addFile(db: Db, pid: number, name: string, stored: string, size: number, actor: string): Promise<FileInfo> {
  const r = await db.query<FileRow>(
    `INSERT INTO files (project_id, name, stored, size, uploaded_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [pid, name, stored, size, actor]);
  return toFile(r.rows[0]);
}
export async function deleteFileRow(db: Db, id: number): Promise<void> {
  await db.query(`DELETE FROM files WHERE id = $1`, [id]);
}
export { projectId };

// ---------------- lịch họp ----------------
interface MeetRow {
  id: number; project_id: number; title: string; starts_at: Date; minutes: number;
  attendees: string; mode: MeetingMode; meet_url: string; location: string; notes: string; created_by: string;
}
const toMeeting = (r: MeetRow): Meeting => ({
  id: r.id, projectId: r.project_id, title: r.title, startsAt: iso(r.starts_at), minutes: r.minutes,
  attendees: r.attendees, mode: r.mode, meetUrl: r.meet_url, location: r.location, notes: r.notes, createdBy: r.created_by,
});

export async function listMeetings(db: Db, key: string): Promise<Meeting[]> {
  return (await db.query<MeetRow>(
    `SELECT m.* FROM meetings m JOIN projects p ON p.id = m.project_id WHERE p.key = $1 ORDER BY m.starts_at`, [key])).rows.map(toMeeting);
}
export async function getMeeting(db: Db, id: number): Promise<Meeting | null> {
  const r = (await db.query<MeetRow>(`SELECT * FROM meetings WHERE id = $1`, [id])).rows[0];
  return r ? toMeeting(r) : null;
}
export async function createMeeting(db: Db, key: string, m: NewMeeting, actor: string): Promise<Meeting | null> {
  const pid = await projectId(db, key);
  if (pid == null) return null;
  const r = await db.query<MeetRow>(
    `INSERT INTO meetings (project_id, title, starts_at, minutes, attendees, mode, meet_url, location, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [pid, m.title, m.startsAt, m.minutes, m.attendees ?? "", m.mode ?? "meet", m.meetUrl ?? "", m.location ?? "", m.notes ?? "", actor]);
  return toMeeting(r.rows[0]);
}
const MEET_COLS: Record<keyof MeetingPatch, string> = {
  title: "title", startsAt: "starts_at", minutes: "minutes", attendees: "attendees", mode: "mode", meetUrl: "meet_url",
  location: "location", notes: "notes",
};
export async function updateMeeting(db: Db, id: number, p: MeetingPatch): Promise<Meeting | null> {
  const sets: string[] = []; const vals: unknown[] = [];
  for (const [k, col] of Object.entries(MEET_COLS) as [keyof MeetingPatch, string][]) {
    if (p[k] !== undefined) { vals.push(p[k]); sets.push(`${col} = $${vals.length}`); }
  }
  if (sets.length) { vals.push(id); await db.query(`UPDATE meetings SET ${sets.join(", ")} WHERE id = $${vals.length}`, vals); }
  return getMeeting(db, id);
}
/** Lưu link phòng Meet do server tạo. */
export async function setMeetingUrl(db: Db, id: number, meetUrl: string): Promise<Meeting | null> {
  await db.query(`UPDATE meetings SET meet_url = $2 WHERE id = $1`, [id, meetUrl]);
  return getMeeting(db, id);
}
export async function deleteMeeting(db: Db, id: number): Promise<Meeting | null> {
  const r = (await db.query<MeetRow>(`DELETE FROM meetings WHERE id = $1 RETURNING *`, [id])).rows[0];
  return r ? toMeeting(r) : null;
}
