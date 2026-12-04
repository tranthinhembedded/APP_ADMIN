// Đọc file Excel (.xlsx/.xls) hoặc CSV (.csv) thành danh sách việc cho Kanban, và xuất form mẫu chuẩn.
import type { IssueStatus, NewIssue } from "@app/shared";

export interface ParsedKanbanRow {
  rowNum: number; // số dòng trong file gốc (1-based)
  issue: NewIssue;
  subtasks: string[];
  error: string | null;
  warn: string | null;
  duplicate: boolean;
}

export interface ParseKanbanResult {
  fileName: string;
  sheetName: string | null;
  rows: ParsedKanbanRow[];
  validCount: number;
  errorCount: number;
}

export const TEMPLATE_HEADERS = [
  "Tên việc",
  "Trạng thái",
  "Người làm",
  "Nhãn",
  "Ngày bắt đầu",
  "Hạn chót",
  "Việc con",
] as const;

export const TEMPLATE_SAMPLES: string[][] = [
  [
    "Lắp camera Hikrobot trục 1",
    "CẦN LÀM",
    "Thịnh",
    "Vision",
    "05/12/2026",
    "10/12/2026",
    "Gá cơ khí; Cấp nguồn 24V; Chỉnh nét ống kính",
  ],
  [
    "Viết firmware CAN STM32 đọc encoder",
    "ĐANG LÀM",
    "Đạt",
    "Firmware",
    "04/12/2026",
    "09/12/2026",
    "Cấu hình baud 500kbps; Test lọc nhiễu xung",
  ],
  [
    "Kiểm tra bản vẽ PCB nguồn 24V → 5V",
    "CHỜ DUYỆT",
    "An",
    "PCB",
    "02/12/2026",
    "06/12/2026",
    "Đo ripple nguồn; Soát BOM linh kiện",
  ],
  [
    "Chốt tài liệu quy trình vận hành v1",
    "XONG",
    "Thịnh",
    "Tài liệu",
    "01/12/2026",
    "04/12/2026",
    "",
  ],
];

const GUIDE_ROWS: string[][] = [
  ["Cột", "Bắt buộc", "Định dạng / Giá trị hợp lệ", "Ví dụ"],
  ["Tên việc", "Có", "Tên công việc hiển thị trên thẻ Kanban", "Lắp camera Hikrobot trục 1"],
  ["Trạng thái", "Không", "CẦN LÀM | ĐANG LÀM | CHỜ DUYỆT | XONG (mặc định: CẦN LÀM; hỗ trợ todo/doing/review/done)", "ĐANG LÀM"],
  ["Người làm", "Không", "Tên thành viên phụ trách", "Thịnh"],
  ["Nhãn", "Không", "Nhãn phân loại hiển thị trên thẻ", "Firmware"],
  ["Ngày bắt đầu", "Không", "dd/mm/yyyy hoặc yyyy-mm-dd (hoặc ô Date của Excel)", "05/12/2026"],
  ["Hạn chót", "Không", "dd/mm/yyyy hoặc yyyy-mm-dd (hoặc ô Date của Excel)", "12/12/2026"],
  ["Việc con", "Không", "Nhiều việc con ngăn cách bằng dấu chấm phẩy (;) hoặc xuống dòng trong ô", "Bước 1; Bước 2; Bước 3"],
];

/** Bỏ dấu tiếng Việt + chữ thường để so khớp linh hoạt tiêu đề cột và trạng thái. */
function norm(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

type FieldKey = "title" | "status" | "assignee" | "tag" | "startDate" | "dueDate" | "subtasks";

const HEADER_ALIASES: Record<FieldKey, string[]> = {
  title: ["ten viec", "tieu de", "cong viec", "hang muc", "viec", "title", "task", "name", "ten cong viec"],
  status: ["trang thai", "cot", "tinh trang", "status", "stage", "column", "state"],
  assignee: ["nguoi lam", "phu trach", "nguoi phu trach", "thanh vien", "assignee", "owner", "pic"],
  tag: ["nhan", "nhom", "loai", "tag", "label", "category", "bo phan"],
  startDate: ["ngay bat dau", "bat dau", "tu ngay", "start", "start date", "startdate"],
  dueDate: ["han chot", "ngay ket thuc", "ket thuc", "den ngay", "han", "deadline", "due", "due date", "duedate"],
  subtasks: ["viec con", "checklist", "dau viec con", "subtask", "subtasks", "buoc", "chi tiet"],
};

function detectColumns(headerRow: unknown[]): Partial<Record<FieldKey, number>> | null {
  const map: Partial<Record<FieldKey, number>> = {};
  let hits = 0;
  headerRow.forEach((cell, idx) => {
    const n = norm(String(cell ?? ""));
    if (!n) return;
    for (const key of Object.keys(HEADER_ALIASES) as FieldKey[]) {
      if (map[key] !== undefined) continue;
      if (HEADER_ALIASES[key].includes(n)) {
        map[key] = idx;
        hits++;
        break;
      }
    }
  });
  return hits > 0 ? map : null;
}

function parseStatus(raw: string): { status: IssueStatus; warn: string | null } {
  const n = norm(raw);
  if (!n) return { status: "todo", warn: null };
  if (["todo", "to do", "can lam", "chua lam", "moi", "open", "backlog", "1"].includes(n)) return { status: "todo", warn: null };
  if (["doing", "dang lam", "in progress", "dang thuc hien", "thuc hien", "wip", "2"].includes(n)) return { status: "doing", warn: null };
  if (["review", "cho duyet", "in review", "kiem tra", "test", "duyet", "3"].includes(n)) return { status: "review", warn: null };
  if (["done", "xong", "hoan thanh", "da xong", "completed", "closed", "4"].includes(n)) return { status: "done", warn: null };
  return { status: "todo", warn: `Trạng thái "${raw.trim()}" không khớp → chuyển về CẦN LÀM` };
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1970 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function parseDateCell(raw: unknown): { value: string | null; error: string | null } {
  if (raw == null || raw === "") return { value: null, error: null };
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const v = validYmd(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
    return v ? { value: v, error: null } : { value: null, error: "Ngày không hợp lệ" };
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    // Excel serial date (epoch 1899-12-30 UTC)
    if (raw > 20000 && raw < 80000) {
      const ms = Date.UTC(1899, 11, 30) + Math.round(raw) * 86_400_000;
      const dt = new Date(ms);
      const v = validYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
      if (v) return { value: v, error: null };
    }
    return { value: null, error: `Ngày không hợp lệ (${raw})` };
  }
  const s = String(raw).trim();
  if (!s) return { value: null, error: null };
  // YYYY-MM-DD hoặc YYYY/MM/DD
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (iso) {
    const v = validYmd(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    return v ? { value: v, error: null } : { value: null, error: `Ngày không hợp lệ (${s})` };
  }
  // DD/MM/YYYY hoặc DD-MM-YYYY (chuẩn Việt Nam)
  const vn = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (vn) {
    const v = validYmd(Number(vn[3]), Number(vn[2]), Number(vn[1]));
    return v ? { value: v, error: null } : { value: null, error: `Ngày không hợp lệ (${s})` };
  }
  return { value: null, error: `Sai định dạng ngày "${s}" (dùng dd/mm/yyyy hoặc yyyy-mm-dd)` };
}

function parseSubtasks(raw: unknown): string[] {
  const s = String(raw ?? "").trim();
  if (!s) return [];
  return s
    .split(/[;\n|]+/)
    .map((x) => x.replace(/^\s*(?:[-*•]|\[\s*[xX ]?\s*\])\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 30);
}

/** Đọc CSV theo chuẩn RFC-4180, tự nhận dấu phẩy (,) hoặc dấu chấm phẩy (;), hỗ trợ UTF-8 có BOM và ô xuống dòng. */
export function parseCsvText(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const semiCount = (firstLine.match(/;/g) ?? []).length;
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const delim = semiCount > commaCount ? ";" : ",";

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === "\"") {
        if (text[i + 1] === "\"") { cell += "\""; i++; }
        else inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === "\"") {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export async function parseKanbanFile(file: File, existingTitles: Set<string>): Promise<ParseKanbanResult> {
  const lower = file.name.toLowerCase();
  let matrix: unknown[][] = [];
  let sheetName: string | null = null;

  if (lower.endsWith(".csv") || lower.endsWith(".txt")) {
    const buf = await file.arrayBuffer();
    const text = new TextDecoder("utf-8").decode(buf);
    matrix = parseCsvText(text);
  } else {
    const XLSX = await import("xlsx");
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: "array", cellDates: true });
    sheetName = wb.SheetNames[0] ?? null;
    if (!sheetName) throw new Error("File Excel không có trang tính (sheet) nào");
    const ws = wb.Sheets[sheetName];
    matrix = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true }) as unknown[][];
  }

  // Bỏ các dòng hoàn toàn trống ở đầu file
  let startIdx = 0;
  while (startIdx < matrix.length && matrix[startIdx].every((c) => String(c ?? "").trim() === "")) startIdx++;
  if (startIdx >= matrix.length) {
    return { fileName: file.name, sheetName, rows: [], validCount: 0, errorCount: 0 };
  }

  const detected = detectColumns(matrix[startIdx]);
  const cols: Partial<Record<FieldKey, number>> = detected ?? {
    title: 0, status: 1, assignee: 2, tag: 3, startDate: 4, dueDate: 5, subtasks: 6,
  };
  const dataStart = detected ? startIdx + 1 : startIdx;

  const existingNorm = new Set([...existingTitles].map((t) => norm(t)));
  const rows: ParsedKanbanRow[] = [];

  for (let i = dataStart; i < matrix.length; i++) {
    const rawRow = matrix[i] ?? [];
    if (rawRow.every((c) => String(c ?? "").trim() === "")) continue;

    const cell = (k: FieldKey) => (cols[k] !== undefined ? rawRow[cols[k]!] : "");
    const title = String(cell("title") ?? "").trim().replace(/\s+/g, " ");
    const rawStatus = String(cell("status") ?? "").trim();
    const assignee = String(cell("assignee") ?? "").trim().slice(0, 60) || null;
    const tag = String(cell("tag") ?? "").trim().slice(0, 40) || null;
    const startParsed = parseDateCell(cell("startDate"));
    const dueParsed = parseDateCell(cell("dueDate"));
    const subtasks = parseSubtasks(cell("subtasks"));
    const { status, warn: statusWarn } = parseStatus(rawStatus);

    const errors: string[] = [];
    if (!title) errors.push("Thiếu tên việc");
    if (startParsed.error) errors.push(`Ngày bắt đầu: ${startParsed.error}`);
    if (dueParsed.error) errors.push(`Hạn chót: ${dueParsed.error}`);
    if (startParsed.value && dueParsed.value && startParsed.value > dueParsed.value) {
      errors.push("Ngày bắt đầu sau hạn chót");
    }

    rows.push({
      rowNum: i + 1,
      issue: {
        title,
        status,
        assignee,
        tag,
        startDate: startParsed.value,
        dueDate: dueParsed.value,
      },
      subtasks,
      error: errors.length ? errors.join(" · ") : null,
      warn: statusWarn,
      duplicate: !!title && existingNorm.has(norm(title)),
    });
  }

  const validCount = rows.filter((r) => !r.error).length;
  return { fileName: file.name, sheetName, rows, validCount, errorCount: rows.length - validCount };
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Tải form mẫu Excel (.xlsx) gồm 2 sheet: Danh sách việc + Hướng dẫn. */
export async function downloadExcelTemplate(projectKey: string): Promise<string> {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  const wsData = XLSX.utils.aoa_to_sheet([[...TEMPLATE_HEADERS], ...TEMPLATE_SAMPLES]);
  wsData["!cols"] = [
    { wch: 38 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 44 },
  ];
  XLSX.utils.book_append_sheet(wb, wsData, "Danh sách việc");

  const wsGuide = XLSX.utils.aoa_to_sheet(GUIDE_ROWS);
  wsGuide["!cols"] = [{ wch: 16 }, { wch: 10 }, { wch: 56 }, { wch: 30 }];
  XLSX.utils.book_append_sheet(wb, wsGuide, "Hướng dẫn");

  const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
  const filename = `Mau-Kanban-${projectKey}.xlsx`;
  triggerDownload(
    new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
    filename,
  );
  return filename;
}

/** Tải form mẫu CSV (.csv) mã hóa UTF-8 có BOM để mở thẳng bằng Excel không lỗi tiếng Việt. */
export function downloadCsvTemplate(projectKey: string): string {
  const esc = (v: string) => (/[",\r\n;]/.test(v) ? `"${v.replace(/"/g, "\"\"")}"` : v);
  const lines = [
    TEMPLATE_HEADERS.map(esc).join(","),
    ...TEMPLATE_SAMPLES.map((r) => r.map(esc).join(",")),
  ];
  const filename = `Mau-Kanban-${projectKey}.csv`;
  triggerDownload(
    new Blob(["\uFEFF" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" }),
    filename,
  );
  return filename;
}
