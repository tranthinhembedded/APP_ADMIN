// Hộp thoại nhập hàng loạt việc vào Kanban từ file Excel (.xlsx/.xls) hoặc CSV (.csv), kèm tải form mẫu chuẩn.
import { useMemo, useRef, useState } from "react";
import { ISSUE_STATUSES, STATUS_LABEL, type Issue, type Project } from "@app/shared";
import { IconCheck, IconClose, IconDownload, IconUpload } from "../icons";
import {
  TEMPLATE_HEADERS,
  downloadCsvTemplate,
  downloadExcelTemplate,
  parseKanbanFile,
  type ParseKanbanResult,
  type ParsedKanbanRow,
} from "../kanbanImport";
import { STATUS_PILL, fmtDate } from "../ui";

export function ImportKanbanModal({
  project,
  existingIssues,
  onImportRows,
  onFlash,
  onClose,
}: {
  project: Project;
  existingIssues: Issue[];
  onImportRows: (
    rows: ParsedKanbanRow[],
    onProgress: (done: number, total: number) => void,
  ) => Promise<{ created: number; subtasks: number; failed: number }>;
  onFlash: (msg: string, ok?: boolean) => void;
  onClose: () => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<ParseKanbanResult | null>(null);
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [dragOver, setDragOver] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });

  const existingTitles = useMemo(() => new Set(existingIssues.map((i) => i.title)), [existingIssues]);

  const handleFile = async (file: File | undefined | null) => {
    if (!file) return;
    setParsing(true);
    setErr(null);
    try {
      const res = await parseKanbanFile(file, existingTitles);
      setParsed(res);
      const nextSel = new Set<number>();
      for (const r of res.rows) {
        if (!r.error && !r.duplicate) nextSel.add(r.rowNum);
      }
      setSelected(nextSel);
      if (!res.rows.length) setErr("File không có dòng công việc nào để nhập.");
    } catch (e) {
      setParsed(null);
      setSelected(new Set());
      setErr((e as Error).message || "Không đọc được file");
    } finally {
      setParsing(false);
    }
  };

  const validRows = useMemo(() => parsed?.rows.filter((r) => !r.error) ?? [], [parsed]);
  const pickedRows = useMemo(
    () => parsed?.rows.filter((r) => !r.error && selected.has(r.rowNum)) ?? [],
    [parsed, selected],
  );
  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { todo: 0, doing: 0, review: 0, done: 0 };
    for (const r of pickedRows) counts[r.issue.status ?? "todo"]++;
    return counts;
  }, [pickedRows]);

  const allValidChecked = validRows.length > 0 && validRows.every((r) => selected.has(r.rowNum));
  const toggleAll = () => {
    if (allValidChecked) setSelected(new Set());
    else setSelected(new Set(validRows.map((r) => r.rowNum)));
  };
  const toggleOne = (rowNum: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(rowNum)) next.delete(rowNum);
      else next.add(rowNum);
      return next;
    });
  };

  const runImport = async () => {
    if (!pickedRows.length || importing) return;
    setImporting(true);
    setErr(null);
    setProgress({ done: 0, total: pickedRows.length });
    try {
      const res = await onImportRows(pickedRows, (done, total) => setProgress({ done, total }));
      if (res.failed > 0 && res.created === 0) {
        setErr(`Không nhập được việc nào (${res.failed} lỗi). Kiểm tra kết nối trạm chủ.`);
        setImporting(false);
        return;
      }
      const subText = res.subtasks > 0 ? ` và ${res.subtasks} việc con` : "";
      const failText = res.failed > 0 ? ` (${res.failed} lỗi)` : "";
      onFlash(`Đã nhập ${res.created} việc${subText} vào ${project.key}${failText}`, res.failed === 0);
      onClose();
    } catch (e) {
      setErr((e as Error).message || "Lỗi khi nhập dữ liệu");
      setImporting(false);
    }
  };

  return (
    <div className="modal" onMouseDown={(e) => !importing && e.target === e.currentTarget && onClose()}>
      <div
        className="mbox2 imp-modal"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !importing) onClose();
        }}
      >
        <div className="row">
          <h3 className="grow">Nhập Excel / CSV ra Kanban ({project.key})</h3>
          <button className="xbtn" disabled={importing} onClick={onClose} aria-label="Đóng">
            <IconClose size={15} />
          </button>
        </div>

        <div className="imp-tpl">
          <div className="imp-tpl-info">
            <div className="imp-tpl-title">1. Tải form mẫu chuẩn rồi điền danh sách việc</div>
            <div className="muted sm">Cột hỗ trợ: {TEMPLATE_HEADERS.join(" · ")}</div>
          </div>
          <div className="row" style={{ gap: 8, flex: "none" }}>
            <button
              type="button"
              className="btn2"
              disabled={importing}
              onClick={async () => {
                try {
                  const f = await downloadExcelTemplate(project.key);
                  onFlash(`Đã tải mẫu ${f}`, true);
                } catch (e) {
                  setErr(`Không tạo được mẫu Excel: ${(e as Error).message}`);
                }
              }}
            >
              <IconDownload size={14} />Tải mẫu Excel (.xlsx)
            </button>
            <button
              type="button"
              className="btn2"
              disabled={importing}
              onClick={() => {
                const f = downloadCsvTemplate(project.key);
                onFlash(`Đã tải mẫu ${f}`, true);
              }}
            >
              <IconDownload size={14} />Tải mẫu CSV
            </button>
          </div>
        </div>

        <input
          ref={fileInput}
          type="file"
          accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
          style={{ display: "none" }}
          onChange={(e) => {
            void handleFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />

        {!parsed ? (
          <div
            className={`imp-drop ${dragOver ? "over" : ""}`}
            onClick={() => !parsing && fileInput.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              void handleFile(e.dataTransfer.files?.[0]);
            }}
          >
            <IconUpload size={22} />
            <b>{parsing ? "Đang đọc file…" : "2. Chọn hoặc kéo thả file .xlsx / .xls / .csv vào đây"}</b>
            <span className="muted sm">Hỗ trợ ngày dd/mm/yyyy hoặc yyyy-mm-dd · Việc con ngăn cách bằng dấu chấm phẩy (;)</span>
          </div>
        ) : (
          <div className="imp-preview">
            <div className="row imp-bar">
              <span className="ell">
                <b>{parsed.fileName}</b>
                {parsed.sheetName ? <span className="muted sm"> · Sheet: {parsed.sheetName}</span> : null}
              </span>
              <div className="grow" />
              <div className="imp-counts">
                {ISSUE_STATUSES.map((s) => (
                  <span key={s} className="pill" style={STATUS_PILL[s]}>
                    {STATUS_LABEL[s]}: {statusCounts[s]}
                  </span>
                ))}
                {parsed.errorCount > 0 && <span className="pill imp-err-pill">{parsed.errorCount} lỗi</span>}
              </div>
              <button type="button" className="btn2 chat-smbtn" disabled={importing} onClick={() => fileInput.current?.click()}>
                Chọn file khác
              </button>
            </div>

            <div className="imp-tbl-wrap">
              <table className="imp-tbl">
                <thead>
                  <tr>
                    <th style={{ width: 34 }}>
                      <button
                        type="button"
                        className={`mem-chk sm ${allValidChecked ? "on" : ""}`}
                        aria-label="Chọn tất cả"
                        onClick={toggleAll}
                      >
                        {allValidChecked && <IconCheck size={10} />}
                      </button>
                    </th>
                    <th style={{ width: 42 }}>#</th>
                    <th>Tên việc</th>
                    <th style={{ width: 108 }}>Trạng thái</th>
                    <th style={{ width: 92 }}>Người làm</th>
                    <th style={{ width: 86 }}>Nhãn</th>
                    <th style={{ width: 112 }}>Ngày</th>
                    <th style={{ width: 72 }}>Việc con</th>
                  </tr>
                </thead>
                <tbody>
                  {parsed.rows.map((r) => {
                    const checked = !r.error && selected.has(r.rowNum);
                    const dateStr = [r.issue.startDate ? fmtDate(r.issue.startDate) : "", r.issue.dueDate ? fmtDate(r.issue.dueDate) : ""]
                      .filter(Boolean)
                      .join(" → ");
                    return (
                      <tr key={r.rowNum} className={r.error ? "imp-row-err" : checked ? "imp-row-on" : ""}>
                        <td>
                          <button
                            type="button"
                            disabled={!!r.error || importing}
                            className={`mem-chk sm ${checked ? "on" : ""}`}
                            aria-label={`Chọn dòng ${r.rowNum}`}
                            onClick={() => toggleOne(r.rowNum)}
                          >
                            {checked && <IconCheck size={10} />}
                          </button>
                        </td>
                        <td className="num muted">{r.rowNum}</td>
                        <td>
                          <div className="imp-title">{r.issue.title || <span className="muted">(trống)</span>}</div>
                          {r.error && <div className="imp-msg err">{r.error}</div>}
                          {!r.error && r.duplicate && <div className="imp-msg warn">Đã có việc cùng tên trên Board (tự bỏ chọn, tick lại nếu vẫn muốn nhập)</div>}
                          {!r.error && r.warn && <div className="imp-msg warn">{r.warn}</div>}
                        </td>
                        <td>
                          <span className="pill" style={STATUS_PILL[r.issue.status ?? "todo"]}>
                            {STATUS_LABEL[r.issue.status ?? "todo"]}
                          </span>
                        </td>
                        <td className="ell">{r.issue.assignee || <span className="muted">–</span>}</td>
                        <td className="ell">{r.issue.tag ? <span className="tag">{r.issue.tag}</span> : <span className="muted">–</span>}</td>
                        <td className="num sm">{dateStr || <span className="muted">–</span>}</td>
                        <td className="num sm">
                          {r.subtasks.length > 0 ? (
                            <span title={r.subtasks.join("\n")}>{r.subtasks.length} mục</span>
                          ) : (
                            <span className="muted">–</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {err && <div className="gerr">{err}</div>}

        <div className="row" style={{ gap: 10 }}>
          <button
            type="button"
            className="btnp big grow"
            disabled={importing || pickedRows.length === 0}
            onClick={() => void runImport()}
          >
            {importing
              ? `Đang nhập ${progress.done}/${progress.total}…`
              : pickedRows.length > 0
                ? `Nhập ${pickedRows.length} việc vào Kanban`
                : "Chọn file để nhập vào Kanban"}
          </button>
          <button type="button" className="btn2" disabled={importing} onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
