// Dựng bảng báo cáo (HTML) để chèn vào thư khi bấm TỔNG HỢP. Chỉ có bảng phân loại, không có lời văn.
// CSS viết thẳng vào thẻ (inline) vì Gmail, Outlook bỏ thẻ <style>. Bảng nền trắng, chữ đen để in và đọc trên mọi máy.
import { SEVERITY_LABEL, STATUS_LABEL, type ProjectReport, type ReportError, type ReportIssue } from "@app/shared";

export type ReportKind = "day" | "week" | "month";
export type ReportSection = "done" | "doing" | "todo" | "errorsOpen" | "errorsFixed";
export const REPORT_SECTIONS: { key: ReportSection; label: string }[] = [
  { key: "done", label: "Đã xong trong kỳ" },
  { key: "doing", label: "Đang làm" },
  { key: "todo", label: "Chưa làm" },
  { key: "errorsOpen", label: "Lỗi chưa xử lý" },
  { key: "errorsFixed", label: "Lỗi đã xử lý trong kỳ" },
];

export function reportSectionsFor(kind?: ReportKind): { key: ReportSection; label: string }[] {
  const unit = kind === "day" ? "ngày" : kind === "week" ? "tuần" : kind === "month" ? "tháng" : "kỳ";
  return [
    { key: "done", label: `Đã xong trong ${unit}` },
    { key: "doing", label: `Đang làm trong ${unit}` },
    { key: "todo", label: `Chưa làm trong ${unit}` },
    { key: "errorsOpen", label: `Lỗi chưa xử lý trong ${unit}` },
    { key: "errorsFixed", label: `Lỗi đã xử lý trong ${unit}` },
  ];
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c]!);
/** YYYY-MM-DD hoặc ISO -> dd/mm/yyyy theo giờ máy. */
export const vnDate = (d: string | null) => {
  if (!d) return "";
  const t = /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00`) : new Date(d);
  const z = (n: number) => String(n).padStart(2, "0");
  return `${z(t.getDate())}/${z(t.getMonth() + 1)}/${t.getFullYear()}`;
};

const TABLE = "border-collapse:collapse;width:100%;font-family:Arial,sans-serif;font-size:13px;margin:4px 0 16px";
const TH = "border:1px solid #9aa4ad;background:#e8ecef;padding:5px 8px;text-align:left;font-weight:bold";
const TD = "border:1px solid #9aa4ad;padding:5px 8px;vertical-align:top";
const H = "font-family:Arial,sans-serif;font-size:14px;margin:14px 0 4px";
const RED = "color:#c62828;font-weight:bold";

const table = (head: string[], rows: string[][]) =>
  `<table style="${TABLE}"><thead><tr>${head.map((h) => `<th style="${TH}">${h}</th>`).join("")}</tr></thead>` +
  `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td style="${TD}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

const progress = (i: ReportIssue) => (i.checkTotal ? `${i.checkDone}/${i.checkTotal}` : "");
const due = (i: ReportIssue) => (i.overdue ? `<span style="${RED}">${vnDate(i.dueDate)} (trễ hạn)</span>` : vnDate(i.dueDate));

function issueRows(key: ReportSection, list: ReportIssue[]): string {
  if (key === "done") {
    return table(["Mã", "Việc", "Người làm", "Ngày xong"],
      list.map((i) => [esc(i.key), esc(i.title), esc(i.assignee ?? ""), vnDate(i.doneAt)]));
  }
  if (key === "doing") {
    return table(["Mã", "Việc", "Người làm", "Trạng thái", "Việc con", "Hạn"],
      list.map((i) => [esc(i.key), esc(i.title), esc(i.assignee ?? ""), STATUS_LABEL[i.status], progress(i), due(i)]));
  }
  return table(["Mã", "Việc", "Người làm", "Hạn"], list.map((i) => [esc(i.key), esc(i.title), esc(i.assignee ?? ""), due(i)]));
}
function errorRows(key: ReportSection, list: ReportError[]): string {
  const sev = (e: ReportError) => (e.severity === "critical" || e.severity === "high"
    ? `<span style="${RED}">${SEVERITY_LABEL[e.severity]}</span>` : SEVERITY_LABEL[e.severity]);
  return key === "errorsOpen"
    ? table(["Mã", "Lỗi", "Mức", "Việc liên quan", "Ngày ghi"], list.map((e) => [esc(e.key), esc(e.title), sev(e), esc(e.issueKey ?? ""), vnDate(e.createdAt)]))
    : table(["Mã", "Lỗi", "Mức", "Việc liên quan", "Ngày xử lý"], list.map((e) => [esc(e.key), esc(e.title), sev(e), esc(e.issueKey ?? ""), vnDate(e.fixedAt)]));
}

/**
 * Bảng phân loại để chèn vào thư.
 * sections: nhóm muốn đưa vào (mặc định tất cả); skip: mã việc/lỗi người soạn bỏ tick. Nhóm trống ghi "Không có".
 */
export function reportHtml(
  r: ProjectReport,
  sections: ReportSection[] = REPORT_SECTIONS.map((s) => s.key),
  skip: Set<string> = new Set(),
  kind?: ReportKind,
): string {
  const heading = kind === "day" || r.from === r.to
    ? `Báo cáo ngày ${vnDate(r.from)} – Dự án ${esc(r.projectName)} (${esc(r.projectKey)})`
    : kind === "month"
      ? `Báo cáo tháng ${r.from.slice(5, 7)}/${r.from.slice(0, 4)} (${vnDate(r.from)} – ${vnDate(r.to)}) – Dự án ${esc(r.projectName)} (${esc(r.projectKey)})`
      : kind === "week"
        ? `Báo cáo tuần (${vnDate(r.from)} – ${vnDate(r.to)}) – Dự án ${esc(r.projectName)} (${esc(r.projectKey)})`
        : `Dự án ${esc(r.projectName)} (${esc(r.projectKey)}) – kỳ ${vnDate(r.from)} đến ${vnDate(r.to)}`;
  const defs = reportSectionsFor(kind);
  const out = [`<p style="${H}"><b>${heading}</b></p>`];
  for (const s of defs) {
    if (!sections.includes(s.key)) continue;
    const list = (r[s.key] as (ReportIssue | ReportError)[]).filter((x) => !skip.has(x.key));
    out.push(`<p style="${H}"><b>${s.label} (${list.length})</b></p>`);
    if (!list.length) { out.push(`<p style="font-family:Arial,sans-serif;font-size:13px;margin:0 0 12px;color:#555">Không có</p>`); continue; }
    out.push(s.key.startsWith("errors") ? errorRows(s.key, list as ReportError[]) : issueRows(s.key, list as ReportIssue[]));
  }
  return out.join("");
}

/** Kỳ hay dùng, tính theo giờ máy. Tuần bắt đầu thứ Hai. */
export function periodOf(
  kind: "today" | "yesterday" | "thisWeek" | "lastWeek" | "thisMonth" | "lastMonth",
  now = new Date(),
): { from: string; to: string } {
  const f = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const mon = d - ((now.getDay() + 6) % 7);
  switch (kind) {
    case "today": { const s = f(new Date(y, m, d)); return { from: s, to: s }; }
    case "yesterday": { const s = f(new Date(y, m, d - 1)); return { from: s, to: s }; }
    case "thisWeek": return { from: f(new Date(y, m, mon)), to: f(new Date(y, m, mon + 6)) };
    case "lastWeek": return { from: f(new Date(y, m, mon - 7)), to: f(new Date(y, m, mon - 1)) };
    case "thisMonth": return { from: f(new Date(y, m, 1)), to: f(new Date(y, m + 1, 0)) };
    case "lastMonth": return { from: f(new Date(y, m - 1, 1)), to: f(new Date(y, m, 0)) };
  }
}

/** Khoảng ngày từ đầu tháng đến cuối tháng cho chuỗi YYYY-MM. */
export function monthRange(ym: string): { from: string; to: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const last = new Date(y, mo, 0).getDate();
  return {
    from: `${y}-${String(mo).padStart(2, "0")}-01`,
    to: `${y}-${String(mo).padStart(2, "0")}-${String(last).padStart(2, "0")}`,
  };
}
