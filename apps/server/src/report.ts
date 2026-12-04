// Báo cáo dự án: phân loại việc và lỗi theo kỳ. Chỉ phân loại, không viết lời.
import { ERROR_SEVERITIES, type ErrorLog, type Issue, type ProjectReport, type ReportError, type ReportIssue } from "@app/shared";
import type { Db } from "./db.js";
import { listIssues } from "./db.js";
import { listErrors } from "./logs.js";

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Đầu và cuối ngày theo giờ trạm chủ. */
const dayStart = (d: string) => { const [y, m, dd] = d.split("-").map(Number); return new Date(y, m - 1, dd).getTime(); };
const dayEnd = (d: string) => dayStart(d) + 86_400_000 - 1;
export const validDate = (d: unknown): d is string =>
  typeof d === "string" && DATE_RE.test(d) && !Number.isNaN(dayStart(d)) && new Date(dayStart(d)).getDate() === Number(d.slice(8));
const today = () => { const n = new Date(), z = (v: number) => String(v).padStart(2, "0"); return `${n.getFullYear()}-${z(n.getMonth() + 1)}-${z(n.getDate())}`; };

const toItem = (i: Issue, doneAt: string | null, now: string): ReportIssue => ({
  key: i.key, title: i.title, status: i.status, assignee: i.assignee, dueDate: i.dueDate, doneAt,
  overdue: i.status !== "done" && !!i.dueDate && i.dueDate < now, checkDone: i.checkDone, checkTotal: i.checkTotal,
});
const toErr = (e: ErrorLog): ReportError => ({
  key: e.key, title: e.title, severity: e.severity, status: e.status, issueKey: e.issueKey, reporter: e.reporter,
  createdAt: e.createdAt, fixedAt: e.fixedAt,
});
const sev = (e: ReportError) => ERROR_SEVERITIES.indexOf(e.severity);
const num = (key: string) => Number(key.replace(/^.*-E?/, "")) || 0;

/** null = không có dự án. from/to: YYYY-MM-DD, tính cả hai ngày. */
export async function buildReport(db: Db, key: string, from: string, to: string): Promise<ProjectReport | null> {
  const p = (await db.query<{ id: number; name: string }>(`SELECT id, name FROM projects WHERE key = $1`, [key])).rows[0];
  if (!p) return null;
  const t0 = dayStart(from), t1 = dayEnd(to), now = today();
  const [issues, errors] = await Promise.all([listIssues(db, key), listErrors(db, key)]);

  // Lúc chuyển sang XONG gần nhất của từng việc, lấy từ nhật ký hoạt động.
  const moved = new Map((await db.query<{ k: string; at: Date }>(
    `SELECT target_key AS k, max(created_at) AS at FROM activity
     WHERE project_id = $1 AND action = 'issue.moved' AND detail->>'to' = 'done' GROUP BY target_key`, [p.id])).rows
    .map((r) => [r.k, new Date(r.at).toISOString()]));

  const done: ReportIssue[] = [], doing: ReportIssue[] = [], todo: ReportIssue[] = [];
  for (const i of issues) {
    if (i.status === "done") {
      // Việc tạo thẳng ở cột XONG (không có dòng chuyển) thì lấy lúc sửa cuối.
      const at = moved.get(i.key) ?? i.updatedAt;
      const t = new Date(at).getTime();
      if (t >= t0 && t <= t1) done.push(toItem(i, at, now));
    } else if (i.status === "todo") todo.push(toItem(i, null, now));
    else doing.push(toItem(i, null, now));
  }
  done.sort((a, b) => a.doneAt!.localeCompare(b.doneAt!) || num(a.key) - num(b.key));
  // Đang làm: CHỜ DUYỆT trước, rồi theo hạn (không hạn để cuối).
  const byDue = (a: ReportIssue, b: ReportIssue) =>
    (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999") || num(a.key) - num(b.key);
  doing.sort((a, b) => (a.status === b.status ? 0 : a.status === "review" ? -1 : 1) || byDue(a, b));
  todo.sort((a, b) => Number(b.overdue) - Number(a.overdue) || byDue(a, b));

  const errorsOpen = errors.filter((e) => e.status === "open").map(toErr)
    .sort((a, b) => sev(a) - sev(b) || a.createdAt.localeCompare(b.createdAt));
  const errorsFixed = errors.filter((e) => {
    if (e.status !== "fixed" || !e.fixedAt) return false;
    const t = new Date(e.fixedAt).getTime();
    return t >= t0 && t <= t1;
  }).map(toErr).sort((a, b) => a.fixedAt!.localeCompare(b.fixedAt!));

  return {
    projectKey: key, projectName: p.name, from, to, generatedAt: new Date().toISOString(),
    done, doing, todo, errorsOpen, errorsFixed,
  };
}
