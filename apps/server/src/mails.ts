// Thư báo cáo: nháp và đã gửi. Mỗi người chỉ đọc, sửa, xóa thư của chính mình.
import type { Mail, MailPatch, MailSummary } from "@app/shared";
import type { Db } from "./db.js";

interface Row {
  id: number; project_id: number; key: string; author: string; status: "draft" | "sent";
  to_list: string[]; cc_list: string[]; subject: string; body_html: string;
  period_from: string | null; period_to: string | null; from_email: string | null; gmail_id: string | null;
  sent_at: Date | null; created_at: Date; updated_at: Date;
}
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const toMail = (r: Row): Mail => ({
  id: r.id, projectId: r.project_id, projectKey: r.key, author: r.author, status: r.status,
  to: r.to_list ?? [], cc: r.cc_list ?? [], subject: r.subject, bodyHtml: r.body_html,
  periodFrom: r.period_from, periodTo: r.period_to, fromEmail: r.from_email,
  sentAt: iso(r.sent_at), createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!,
});
export const summary = (m: Mail): MailSummary => { const { bodyHtml: _b, ...s } = m; return s; };

const SELECT = `SELECT m.id, m.project_id, p.key, m.author, m.status, m.to_list, m.cc_list, m.subject, m.body_html,
  to_char(m.period_from, 'YYYY-MM-DD') AS period_from, to_char(m.period_to, 'YYYY-MM-DD') AS period_to,
  m.from_email, m.gmail_id, m.sent_at, m.created_at, m.updated_at
  FROM mails m JOIN projects p ON p.id = m.project_id`;

export async function listMails(db: Db, key: string, author: string): Promise<MailSummary[]> {
  return (await db.query<Row>(`${SELECT} WHERE p.key = $1 AND m.author = $2 ORDER BY m.updated_at DESC, m.id DESC`, [key, author]))
    .rows.map((r) => summary(toMail(r)));
}
export async function getMail(db: Db, id: number): Promise<Mail | null> {
  const r = (await db.query<Row>(`${SELECT} WHERE m.id = $1`, [id])).rows[0];
  return r ? toMail(r) : null;
}
export async function createMail(db: Db, projectId: number, author: string, p: MailPatch): Promise<Mail> {
  const r = await db.query<{ id: number }>(
    `INSERT INTO mails (project_id, author, to_list, cc_list, subject, body_html, period_from, period_to)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [projectId, author, JSON.stringify(p.to ?? []), JSON.stringify(p.cc ?? []), p.subject ?? "", p.bodyHtml ?? "",
      p.periodFrom ?? null, p.periodTo ?? null]);
  return (await getMail(db, r.rows[0].id))!;
}
export async function updateMail(db: Db, id: number, p: MailPatch): Promise<Mail | null> {
  // period: undefined = giữ nguyên, null = xóa. Dùng cờ riêng vì COALESCE không phân biệt được hai trường hợp.
  await db.query(
    `UPDATE mails SET
       to_list = COALESCE($2, to_list), cc_list = COALESCE($3, cc_list), subject = COALESCE($4, subject),
       body_html = COALESCE($5, body_html),
       period_from = CASE WHEN $6 THEN $7::date ELSE period_from END,
       period_to = CASE WHEN $8 THEN $9::date ELSE period_to END,
       updated_at = now()
     WHERE id = $1`,
    [id, p.to ? JSON.stringify(p.to) : null, p.cc ? JSON.stringify(p.cc) : null, p.subject ?? null, p.bodyHtml ?? null,
      p.periodFrom !== undefined, p.periodFrom ?? null, p.periodTo !== undefined, p.periodTo ?? null]);
  return getMail(db, id);
}
export async function markSent(db: Db, id: number, fromEmail: string | null, gmailId: string): Promise<Mail | null> {
  await db.query(`UPDATE mails SET status = 'sent', from_email = $2, gmail_id = $3, sent_at = now(), updated_at = now() WHERE id = $1`,
    [id, fromEmail, gmailId]);
  return getMail(db, id);
}
export async function deleteMail(db: Db, id: number): Promise<Mail | null> {
  const m = await getMail(db, id);
  if (m) await db.query(`DELETE FROM mails WHERE id = $1`, [id]);
  return m;
}
