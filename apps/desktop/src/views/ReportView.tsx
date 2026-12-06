import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import {
  MAIL_BODY_MAX_KB, MAIL_RECIPIENTS_MAX, MAIL_SUBJECT_MAX, SEVERITY_LABEL, STATUS_LABEL,
  type GmailAccount, type Mail, type MailPatch, type MailSummary, type Project, type ProjectReport, type ReportError, type ReportIssue,
} from "@app/shared";
import { ApiError, can, createMail, deleteMail, getMail, getReport, saveMail } from "../api";
import { connectGmail, loadGmail, sendWithGmail } from "../gmail";
import {
  IconBold, IconCheck, IconChevronDown, IconChevronUp, IconClose, IconItalic, IconList, IconMail, IconPlus, IconSend, IconTable, IconTrash,
} from "../icons";
import { REPORT_SECTIONS, monthRange, periodOf, reportHtml, reportSectionsFor, vnDate, type ReportKind, type ReportSection } from "../report-html";
import { fmtDateTime } from "../ui";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ALL_SECTIONS: ReportSection[] = REPORT_SECTIONS.map((s) => s.key);

type PeriodPreset = "today" | "yesterday" | "thisWeek" | "lastWeek" | "thisMonth" | "lastMonth" | "custom";

const REPORT_KINDS: { key: ReportKind; label: string }[] = [
  { key: "day", label: "Báo cáo ngày" },
  { key: "week", label: "Báo cáo tuần" },
  { key: "month", label: "Báo cáo tháng" },
];

const KIND_PRESETS: Record<ReportKind, { key: Exclude<PeriodPreset, "custom">; label: string }[]> = {
  day: [
    { key: "today", label: "Hôm nay" },
    { key: "yesterday", label: "Hôm qua" },
  ],
  week: [
    { key: "thisWeek", label: "Tuần này" },
    { key: "lastWeek", label: "Tuần trước" },
  ],
  month: [
    { key: "thisMonth", label: "Tháng này" },
    { key: "lastMonth", label: "Tháng trước" },
  ],
};

function isoWeek(d = new Date()): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil((((t.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
}

function detectPeriod(from: string | null, to: string | null): { kind: ReportKind; preset: PeriodPreset; from: string; to: string } {
  if (!from || !to) {
    const def = periodOf("thisWeek");
    return { kind: "week", preset: "thisWeek", from: def.from, to: def.to };
  }
  for (const kind of ["day", "week", "month"] as const) {
    for (const p of KIND_PRESETS[kind]) {
      const r = periodOf(p.key);
      if (r.from === from && r.to === to) return { kind, preset: p.key, from, to };
    }
  }
  if (from === to) return { kind: "day", preset: "custom", from, to };
  const mr = monthRange(from.slice(0, 7));
  if (mr && mr.from === from && mr.to === to) return { kind: "month", preset: "custom", from, to };
  return { kind: "week", preset: "custom", from, to };
}

function toSummary(m: Mail): MailSummary {
  const { bodyHtml: _b, ...s } = m;
  return s;
}

export function sortMails(list: MailSummary[]): MailSummary[] {
  return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id);
}

function stripUnsafeHtml(html: string): string {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
}

function applyReportBlock(editor: HTMLDivElement, html: string): void {
  const existing = editor.querySelector<HTMLElement>("[data-app-report='1']");
  if (existing) {
    existing.innerHTML = html;
    existing.setAttribute("contenteditable", "false");
    return;
  }
  const block = document.createElement("div");
  block.setAttribute("data-app-report", "1");
  block.setAttribute("contenteditable", "false");
  block.style.margin = "12px 0";
  block.innerHTML = html;

  const hasContent = (editor.textContent ?? "").trim().length > 0 || editor.querySelector("table, ul, li") !== null;
  if (!hasContent) {
    editor.innerHTML = "";
    const before = document.createElement("p");
    before.innerHTML = "<br>";
    const after = document.createElement("p");
    after.innerHTML = "<br>";
    editor.append(before, block, after);
  } else {
    editor.append(block);
    const after = document.createElement("p");
    after.innerHTML = "<br>";
    editor.append(after);
  }
}

function loadBodyIntoEditor(editor: HTMLDivElement, html: string): void {
  editor.innerHTML = stripUnsafeHtml(html);
  const block = editor.querySelector<HTMLElement>("[data-app-report='1']");
  if (block) {
    block.setAttribute("contenteditable", "false");
    if (!block.previousSibling) {
      const before = document.createElement("p");
      before.innerHTML = "<br>";
      editor.insertBefore(before, block);
    }
    if (!block.nextSibling) {
      const after = document.createElement("p");
      after.innerHTML = "<br>";
      editor.appendChild(after);
    }
  }
}

function serializeEditorBody(editor: HTMLDivElement | null): string {
  if (!editor) return "";
  const clone = editor.cloneNode(true) as HTMLDivElement;
  clone.querySelectorAll("[contenteditable]").forEach((el) => el.removeAttribute("contenteditable"));
  const html = clone.innerHTML.trim();
  if (html === "<br>" || html === "<p><br></p>" || html === "<div><br></div>") return "";
  return html;
}

function EmailChips({
  id, values, totalCount, readOnly, placeholder, onChange,
}: {
  id: string;
  values: string[];
  totalCount: number;
  readOnly: boolean;
  placeholder: string;
  onChange: (next: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft("");
    setErr(null);
  }, [id, readOnly]);

  const commitText = useCallback((raw: string) => {
    const tokens = raw.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (!tokens.length) {
      setDraft("");
      setErr(null);
      return;
    }
    const next = [...values];
    let curTotal = totalCount;
    const invalid: string[] = [];
    let hitMax = false;

    for (const t of tokens) {
      if (!EMAIL_RE.test(t) || t.length > 254) {
        invalid.push(t);
        continue;
      }
      if (next.some((x) => x.toLowerCase() === t.toLowerCase())) continue;
      if (curTotal >= MAIL_RECIPIENTS_MAX) {
        hitMax = true;
        break;
      }
      next.push(t);
      curTotal += 1;
    }

    if (next.length !== values.length) onChange(next);
    if (invalid.length) {
      setErr(`Email không hợp lệ: ${invalid[0].slice(0, 48)}`);
      setDraft(invalid.join(", "));
    } else if (hitMax) {
      setErr(`Tối đa ${MAIL_RECIPIENTS_MAX} người nhận`);
      setDraft("");
    } else {
      setErr(null);
      setDraft("");
    }
  }, [values, totalCount, onChange]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === "," || e.key === ";") {
      e.preventDefault();
      commitText(draft);
    } else if (e.key === "Tab" && draft.trim()) {
      e.preventDefault();
      commitText(draft);
    } else if (e.key === "Backspace" && !draft && values.length > 0) {
      onChange(values.slice(0, -1));
      setErr(null);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text/plain");
    if (/[\s,;\n]/.test(text)) {
      e.preventDefault();
      commitText(draft ? `${draft} ${text}` : text);
    }
  };

  if (readOnly) {
    return (
      <div className="rpt-chips ro">
        {values.length ? values.map((em) => (
          <span key={em} className="rpt-chip">{em}</span>
        )) : <span className="rpt-ro-empty">—</span>}
      </div>
    );
  }

  return (
    <div className="rpt-chips-wrap">
      <div className={`rpt-chips ${err ? "err" : ""}`} onClick={() => inputRef.current?.focus()}>
        {values.map((em) => (
          <span key={em} className="rpt-chip">
            <span className="ell">{em}</span>
            <button
              type="button"
              className="rpt-chip-x"
              aria-label={`Bỏ ${em}`}
              onClick={(e) => {
                e.stopPropagation();
                onChange(values.filter((x) => x !== em));
                setErr(null);
              }}
            >
              <IconClose size={11} />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          id={id}
          type="text"
          className="rpt-chip-inp"
          value={draft}
          placeholder={values.length ? "" : placeholder}
          onChange={(e) => {
            const v = e.target.value;
            if (v.includes(",") || v.includes(";")) {
              commitText(v);
            } else {
              setDraft(v);
              if (err) setErr(null);
            }
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => { if (draft.trim()) commitText(draft); }}
        />
      </div>
      {err && <div className="rpt-field-err">{err}</div>}
    </div>
  );
}

export function ReportView({
  project, mails, base, gmail, canEditNow, onGmailChange, onMailsChange, onFlash,
}: {
  project: Project;
  mails: MailSummary[];
  base: string;
  gmail: GmailAccount | null;
  canEditNow: boolean;
  onGmailChange: (acc: GmailAccount | null) => void;
  onMailsChange: (updater: (list: MailSummary[]) => MailSummary[]) => void;
  onFlash: (msg: string, ok?: boolean) => void;
}) {
  const [selId, setSelId] = useState<number | null>(null);
  const [loadedMail, setLoadedMail] = useState<Mail | null>(null);
  const [loadingMail, setLoadingMail] = useState(false);

  // Composer form state
  const [to, setTo] = useState<string[]>([]);
  const [cc, setCc] = useState<string[]>([]);
  const [subject, setSubject] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [dirty, setDirty] = useState(false);

  // Period state
  const initPeriod = useMemo(() => periodOf("thisWeek"), []);
  const [reportKind, setReportKind] = useState<ReportKind>("week");
  const [preset, setPreset] = useState<PeriodPreset>("thisWeek");
  const [periodFrom, setPeriodFrom] = useState(initPeriod.from);
  const [periodTo, setPeriodTo] = useState(initPeriod.to);

  // Report aggregation & picker state
  const [report, setReport] = useState<ProjectReport | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sections, setSections] = useState<Set<ReportSection>>(() => new Set(ALL_SECTIONS));
  const [skipKeys, setSkipKeys] = useState<Set<string>>(() => new Set());

  // Action states
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [gmailBusy, setGmailBusy] = useState(false);
  const [confirmSend, setConfirmSend] = useState(false);
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);
  const [confirmDelTop, setConfirmDelTop] = useState(false);
  const [notice, setNotice] = useState<{ msg: string; reconnect?: boolean } | null>(null);
  const [fmtState, setFmtState] = useState({ bold: false, italic: false, list: false });

  const editorRef = useRef<HTMLDivElement>(null);
  const reqIdRef = useRef(0);
  const noticeTimerRef = useRef<number | undefined>(undefined);

  const isSent = loadedMail?.status === "sent";
  const drafts = useMemo(() => mails.filter((m) => m.status === "draft"), [mails]);
  const sentList = useMemo(() => mails.filter((m) => m.status === "sent"), [mails]);
  const sectionDefs = useMemo(() => reportSectionsFor(reportKind), [reportKind]);
  const subjectPlaceholder = useMemo(() => {
    if (reportKind === "day") return `VD: Báo cáo ngày ${vnDate(periodFrom)} – ${project.name}`;
    if (reportKind === "month") return `VD: Báo cáo tháng ${periodFrom.slice(5, 7)}/${periodFrom.slice(0, 4)} – ${project.name}`;
    const baseDate = /^\d{4}-\d{2}-\d{2}$/.test(periodFrom) ? new Date(`${periodFrom}T00:00:00`) : new Date();
    return `VD: Báo cáo tuần ${isoWeek(baseDate)} – ${project.name}`;
  }, [reportKind, periodFrom, project.name]);

  const showError = useCallback((msg: string, reconnect = false) => {
    window.clearTimeout(noticeTimerRef.current);
    setNotice({ msg, reconnect });
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), reconnect ? 12_000 : 5_000);
  }, []);

  useEffect(() => () => window.clearTimeout(noticeTimerRef.current), []);

  // Sync realtime mail changes into current open mail
  useEffect(() => {
    if (selId == null) return;
    const summary = mails.find((m) => m.id === selId);
    if (!summary) {
      // Deleted remotely or locally
      setSelId(null);
      setLoadedMail(null);
      setTo([]);
      setCc([]);
      setSubject("");
      setBodyHtml("");
      setDirty(false);
      if (editorRef.current) editorRef.current.innerHTML = "";
      return;
    }
    if (loadedMail && loadedMail.id === selId && summary.status === "sent" && loadedMail.status !== "sent") {
      setLoadedMail((prev) => (prev ? { ...prev, ...summary } : prev));
    }
  }, [mails, selId, loadedMail]);

  // Track rich text active states
  useEffect(() => {
    const updateFmt = () => {
      const ed = editorRef.current;
      const sel = document.getSelection();
      if (!ed || !sel || !sel.anchorNode || !ed.contains(sel.anchorNode)) return;
      try {
        setFmtState({
          bold: document.queryCommandState("bold"),
          italic: document.queryCommandState("italic"),
          list: document.queryCommandState("insertUnorderedList"),
        });
      } catch { /* bỏ qua nếu trình duyệt không hỗ trợ */ }
    };
    document.addEventListener("selectionchange", updateFmt);
    return () => document.removeEventListener("selectionchange", updateFmt);
  }, []);

  const startNewMail = useCallback(() => {
    reqIdRef.current += 1;
    const def = periodOf("thisWeek");
    setSelId(null);
    setLoadedMail(null);
    setLoadingMail(false);
    setTo([]);
    setCc([]);
    setSubject("");
    setBodyHtml("");
    setDirty(false);
    setReportKind("week");
    setPreset("thisWeek");
    setPeriodFrom(def.from);
    setPeriodTo(def.to);
    setReport(null);
    setPickerOpen(false);
    setSections(new Set(ALL_SECTIONS));
    setSkipKeys(new Set());
    setConfirmSend(false);
    setConfirmDelTop(false);
    setNotice(null);
    if (editorRef.current) editorRef.current.innerHTML = "";
  }, []);

  const openMail = useCallback(async (id: number) => {
    const req = ++reqIdRef.current;
    setSelId(id);
    setLoadingMail(true);
    setConfirmSend(false);
    setConfirmDelTop(false);
    setNotice(null);
    setReport(null);
    setPickerOpen(false);
    try {
      const m = await getMail(base, id);
      if (reqIdRef.current !== req) return;
      setLoadedMail(m);
      setTo(m.to);
      setCc(m.cc);
      setSubject(m.subject);
      setBodyHtml(m.bodyHtml);
      setDirty(false);
      const det = detectPeriod(m.periodFrom, m.periodTo);
      setReportKind(det.kind);
      setPreset(det.preset);
      setPeriodFrom(det.from);
      setPeriodTo(det.to);
      if (m.status === "draft") {
        window.requestAnimationFrame(() => {
          if (editorRef.current) loadBodyIntoEditor(editorRef.current, m.bodyHtml);
        });
      }
    } catch (e) {
      if (reqIdRef.current !== req) return;
      showError(`Không mở được thư: ${(e as Error).message}`);
      setSelId(null);
      setLoadedMail(null);
    } finally {
      if (reqIdRef.current === req) setLoadingMail(false);
    }
  }, [base, showError]);

  // Populate editor after switching from sent view back to draft view
  useEffect(() => {
    if (!isSent && editorRef.current && loadedMail && loadedMail.id === selId) {
      loadBodyIntoEditor(editorRef.current, loadedMail.bodyHtml);
    }
  }, [isSent, loadedMail?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSelectKind = (kind: ReportKind) => {
    setReportKind(kind);
    const defKey = kind === "day" ? "today" : kind === "month" ? "thisMonth" : "thisWeek";
    const r = periodOf(defKey);
    setPreset(defKey);
    setPeriodFrom(r.from);
    setPeriodTo(r.to);
    setReport(null);
    setPickerOpen(false);
  };

  const handleSelectPreset = (p: PeriodPreset) => {
    setPreset(p);
    if (p !== "custom") {
      const r = periodOf(p);
      setPeriodFrom(r.from);
      setPeriodTo(r.to);
    }
  };

  const syncTableIntoEditor = useCallback((r: ProjectReport, nextSections: Set<ReportSection>, nextSkip: Set<string>, kind: ReportKind) => {
    const ed = editorRef.current;
    if (!ed) return;
    const enabled = ALL_SECTIONS.filter((k) => nextSections.has(k));
    const html = reportHtml(r, enabled, nextSkip, kind);
    applyReportBlock(ed, html);
    setBodyHtml(serializeEditorBody(ed));
    setDirty(true);
  }, []);

  const handleAggregate = async () => {
    if (isSent || reportBusy) return;
    if (!canEditNow) { showError("Đang mất kết nối trạm chủ"); return; }
    if (!periodFrom || !periodTo) { showError("Chưa chọn đủ ngày bắt đầu và kết thúc"); return; }
    if (periodFrom > periodTo) { showError("Ngày bắt đầu phải trước hoặc bằng ngày kết thúc"); return; }
    setReportBusy(true);
    setNotice(null);
    try {
      const r = await getReport(base, project.key, periodFrom, periodTo);
      const nextSections = new Set(ALL_SECTIONS);
      const nextSkip = new Set<string>();
      setReport(r);
      setSections(nextSections);
      setSkipKeys(nextSkip);
      setPickerOpen(true);
      syncTableIntoEditor(r, nextSections, nextSkip, reportKind);
    } catch (e) {
      showError(`Không tổng hợp được: ${(e as Error).message}`);
    } finally {
      setReportBusy(false);
    }
  };

  const toggleSection = (key: ReportSection) => {
    if (!report || isSent) return;
    const next = new Set(sections);
    if (next.has(key)) next.delete(key); else next.add(key);
    setSections(next);
    syncTableIntoEditor(report, next, skipKeys, reportKind);
  };

  const toggleItem = (itemKey: string) => {
    if (!report || isSent) return;
    const next = new Set(skipKeys);
    if (next.has(itemKey)) next.delete(itemKey); else next.add(itemKey);
    setSkipKeys(next);
    syncTableIntoEditor(report, sections, next, reportKind);
  };

  const handleInsertAgain = () => {
    if (!report || isSent) return;
    syncTableIntoEditor(report, sections, skipKeys, reportKind);
    onFlash("Đã cập nhật bảng báo cáo trong thư", true);
  };

  const handleConnectGmail = async () => {
    if (gmailBusy) return;
    setGmailBusy(true);
    setNotice(null);
    try {
      const acc = await connectGmail(base);
      onGmailChange(acc);
      onFlash(`Đã kết nối Gmail ${acc.email}`, true);
    } catch (e) {
      showError((e as Error).message);
    } finally {
      setGmailBusy(false);
    }
  };

  const execFmt = (cmd: "bold" | "italic" | "insertUnorderedList") => {
    if (isSent || !editorRef.current) return;
    editorRef.current.focus();
    document.execCommand(cmd, false);
    setBodyHtml(serializeEditorBody(editorRef.current));
    setDirty(true);
    try {
      setFmtState({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        list: document.queryCommandState("insertUnorderedList"),
      });
    } catch { /* bỏ qua */ }
  };

  const handleEditorPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    if (!document.execCommand("insertText", false, text)) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(document.createTextNode(text));
        range.collapse(false);
      }
    }
    if (editorRef.current) {
      setBodyHtml(serializeEditorBody(editorRef.current));
      setDirty(true);
    }
  };

  const saveDraftInternal = async (): Promise<Mail | null> => {
    if (isSent) return loadedMail;
    if (!canEditNow) { showError("Đang mất kết nối trạm chủ"); return null; }
    const html = serializeEditorBody(editorRef.current);
    const bytes = new TextEncoder().encode(html).length;
    if (bytes > MAIL_BODY_MAX_KB * 1024) {
      showError(`Nội dung thư vượt quá ${MAIL_BODY_MAX_KB} KB`);
      return null;
    }
    const patch: MailPatch = {
      to,
      cc,
      subject: subject.trim(),
      bodyHtml: html,
      periodFrom: periodFrom || null,
      periodTo: periodTo || null,
    };
    const saved = selId == null
      ? await createMail(base, project.key, patch)
      : await saveMail(base, selId, patch);
    setSelId(saved.id);
    setLoadedMail(saved);
    setBodyHtml(saved.bodyHtml);
    setDirty(false);
    const sum = toSummary(saved);
    onMailsChange((list) => sortMails(list.some((x) => x.id === sum.id) ? list.map((x) => (x.id === sum.id ? sum : x)) : [sum, ...list]));
    return saved;
  };

  const handleSaveDraft = async () => {
    if (saving || sending || isSent) return;
    setSaving(true);
    setNotice(null);
    try {
      const saved = await saveDraftInternal();
      if (saved) onFlash("Đã lưu nháp", true);
    } catch (e) {
      showError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmSend = async () => {
    if (sending || isSent) return;
    setConfirmSend(false);
    setSending(true);
    setNotice(null);
    try {
      const saved = await saveDraftInternal();
      if (!saved) return;
      const sent = await sendWithGmail(base, saved.id);
      setLoadedMail(sent);
      setBodyHtml(sent.bodyHtml);
      setDirty(false);
      setReport(null);
      setPickerOpen(false);
      const sum = toSummary(sent);
      onMailsChange((list) => sortMails(list.some((x) => x.id === sum.id) ? list.map((x) => (x.id === sum.id ? sum : x)) : [sum, ...list]));
      onFlash(`Đã gửi tới ${sent.to.length + sent.cc.length} người`, true);
    } catch (e) {
      if (e instanceof ApiError && e.reconnect) {
        onGmailChange(loadGmail());
        showError(e.message, true);
      } else {
        showError((e as Error).message);
      }
    } finally {
      setSending(false);
    }
  };

  const handleDeleteMail = async (id: number) => {
    if (!canEditNow) { showError("Đang mất kết nối trạm chủ"); return; }
    try {
      await deleteMail(base, id);
      onMailsChange((list) => list.filter((x) => x.id !== id));
      setConfirmDelId(null);
      setConfirmDelTop(false);
      if (selId === id) startNewMail();
      onFlash("Đã xóa nháp", true);
    } catch (e) {
      showError(`Không xóa được nháp: ${(e as Error).message}`);
    }
  };

  const sendBlockReason = !can("report.send")
    ? "Chưa có quyền gửi mail báo cáo"
    : !canEditNow
    ? "Đang mất kết nối"
    : !gmail
      ? "Chưa kết nối Gmail"
      : to.length === 0
        ? "Thiếu người nhận"
        : !subject.trim()
          ? "Thiếu tiêu đề"
          : sending
            ? "Đang gửi…"
            : null;

  const totalRecipients = to.length + cc.length;

  const reportSummaryCount = useMemo(() => {
    if (!report) return { selected: 0, total: 0 };
    let selected = 0;
    let total = 0;
    for (const s of REPORT_SECTIONS) {
      const items = report[s.key] as (ReportIssue | ReportError)[];
      total += items.length;
      if (sections.has(s.key)) {
        selected += items.filter((x) => !skipKeys.has(x.key)).length;
      }
    }
    return { selected, total };
  }, [report, sections, skipKeys]);

  const mailItemMeta = (m: MailSummary) => {
    const recips = m.to.length ? m.to.join(", ") : "Chưa có người nhận";
    return recips;
  };

  return (
    <div className="rpt-root">
      {/* Cột trái: Danh sách thư của mình (Nháp / Đã gửi) */}
      <aside className="rpt-list">
        <div className="rpt-list-hd">
          <div className="row" style={{ gap: 6, minWidth: 0 }}>
            <IconMail size={15} className="rpt-hd-ico" />
            <b className="ell">Báo cáo</b>
          </div>
          <button type="button" className="wb-addbtn" onClick={startNewMail}>
            <IconPlus size={13} />Thư mới
          </button>
        </div>

        <div className="rpt-list-body">
          <div className="rpt-sec">
            <span>NHÁP</span>
            <span className="rpt-cnt num">{drafts.length}</span>
          </div>
          {drafts.length === 0 ? (
            <div className="rpt-empty-sec">Chưa có thư nháp</div>
          ) : (
            drafts.map((m) => (
              <div
                key={m.id}
                className={`rpt-item click ${selId === m.id ? "on" : ""}`}
                onClick={() => void openMail(m.id)}
              >
                <div className="rpt-item-top">
                  <span className={`rpt-item-subj ell ${m.subject ? "" : "untitled"}`}>
                    {m.subject || "(Chưa có tiêu đề)"}
                  </span>
                  <button
                    type="button"
                    className="wb-ico-btn bad rpt-item-del"
                    aria-label="Xóa nháp"
                    title="Xóa nháp"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDelId(confirmDelId === m.id ? null : m.id);
                    }}
                  >
                    <IconTrash size={12} />
                  </button>
                </div>
                <div className="rpt-item-rec ell">{mailItemMeta(m)}</div>
                <div className="rpt-item-time num">{fmtDateTime(m.updatedAt)}</div>
                {confirmDelId === m.id && (
                  <div className="wb-delbar" onClick={(e) => e.stopPropagation()}>
                    <span>Xóa nháp này?</span>
                    <button type="button" className="btnbad wb-xsbtn" onClick={() => void handleDeleteMail(m.id)}>Xóa</button>
                    <button type="button" className="btn2 wb-xsbtn" onClick={() => setConfirmDelId(null)}>Hủy</button>
                  </div>
                )}
              </div>
            ))
          )}

          <div className="rpt-sec" style={{ marginTop: 8 }}>
            <span>ĐÃ GỬI</span>
            <span className="rpt-cnt num">{sentList.length}</span>
          </div>
          {sentList.length === 0 ? (
            <div className="rpt-empty-sec">Chưa gửi báo cáo nào</div>
          ) : (
            sentList.map((m) => (
              <div
                key={m.id}
                className={`rpt-item click ${selId === m.id ? "on" : ""}`}
                onClick={() => void openMail(m.id)}
              >
                <div className="rpt-item-top">
                  <i className="dot" style={{ background: "var(--good)" }} />
                  <span className="rpt-item-subj ell">{m.subject || "(Không tiêu đề)"}</span>
                </div>
                <div className="rpt-item-rec ell">{mailItemMeta(m)}</div>
                <div className="rpt-item-time num">{fmtDateTime(m.sentAt ?? m.updatedAt)}</div>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* Cột phải: Khung soạn / Xem thư đã gửi */}
      <section className="rpt-pane">
        <div className="rpt-topbar">
          <div className="rpt-top-left">
            <span className="wb-crumb-proj">{project.key}</span>
            <span className="wb-crumb-sep">/</span>
            <b className="rpt-top-title">
              {isSent ? "Thư đã gửi" : selId != null ? "Thư nháp" : "Thư báo cáo mới"}
            </b>
            {!isSent && (
              <span className="rpt-state num">
                {saving ? "Đang lưu…" : dirty ? "Chưa lưu" : loadedMail ? `Đã lưu ${fmtDateTime(loadedMail.updatedAt)}` : "Mới"}
              </span>
            )}
          </div>

          <div className="rpt-top-acts">
            {isSent ? (
              <div className="rpt-sent-badge">
                <IconCheck size={13} />
                <span>
                  Đã gửi từ <b>{loadedMail.fromEmail ?? "Gmail"}</b> lúc <span className="num">{fmtDateTime(loadedMail.sentAt ?? loadedMail.updatedAt)}</span>
                </span>
              </div>
            ) : (
              <>
                {selId != null && (
                  confirmDelTop ? (
                    <div className="row" style={{ gap: 6 }}>
                      <span className="rpt-del-ask">Xóa nháp này?</span>
                      <button type="button" className="btnbad rpt-smbtn" onClick={() => void handleDeleteMail(selId)}>Xóa</button>
                      <button type="button" className="btn2 rpt-smbtn" onClick={() => setConfirmDelTop(false)}>Hủy</button>
                    </div>
                  ) : (
                    <button type="button" className="btn2 rpt-smbtn" onClick={() => setConfirmDelTop(true)}>
                      <IconTrash size={13} />Xóa nháp
                    </button>
                  )
                )}
                <button
                  type="button"
                  className="btn2 rpt-smbtn"
                  disabled={saving || sending || !canEditNow}
                  onClick={() => void handleSaveDraft()}
                >
                  {saving ? "Đang lưu…" : "LƯU NHÁP"}
                </button>
                {sendBlockReason && !sending && (
                  <span className="rpt-reason">{sendBlockReason}</span>
                )}
                <button
                  type="button"
                  className="btnp rpt-smbtn"
                  disabled={!!sendBlockReason}
                  title={sendBlockReason ?? "Gửi báo cáo bằng Gmail"}
                  onClick={() => setConfirmSend(true)}
                >
                  <IconSend size={13} />
                  {sending ? "Đang gửi…" : "GỬI MAIL"}
                </button>
              </>
            )}
          </div>
        </div>

        {notice && (
          <div className={`rpt-notice ${notice.reconnect ? "warn" : ""}`} role="alert">
            <span className="grow">{notice.msg}</span>
            {notice.reconnect && (
              <button
                type="button"
                className="btnp rpt-xsbtn"
                disabled={gmailBusy}
                onClick={() => void handleConnectGmail()}
              >
                {gmailBusy ? "Đang chờ Google…" : "Kết nối Gmail lại"}
              </button>
            )}
            <button type="button" className="xbtn sm" aria-label="Đóng thông báo" onClick={() => setNotice(null)}>
              <IconClose size={13} />
            </button>
          </div>
        )}

        {loadingMail ? (
          <div className="empty">Đang tải thư…</div>
        ) : (
          <div className="rpt-scroll">
            {/* Đầu thư: Người gửi, Người nhận, CC, Tiêu đề */}
            <div className="rpt-fields">
              <div className="rpt-flbl">Người gửi</div>
              <div className="rpt-fval">
                {isSent ? (
                  <span className="rpt-sender-ro">
                    <i className="dot" style={{ background: "var(--good)" }} />
                    {loadedMail.fromEmail ?? "—"}
                  </span>
                ) : gmail ? (
                  <span className="rpt-sender-ro">
                    <i className="dot" style={{ background: "var(--good)" }} />
                    {gmail.email}
                  </span>
                ) : (
                  <div className="row" style={{ gap: 10 }}>
                    <span className="muted">Chưa kết nối Gmail trên máy này</span>
                    <button
                      type="button"
                      className="btnp rpt-xsbtn"
                      disabled={gmailBusy}
                      onClick={() => void handleConnectGmail()}
                    >
                      <IconMail size={13} />
                      {gmailBusy ? "Đang chờ Google…" : "KẾT NỐI GMAIL"}
                    </button>
                  </div>
                )}
              </div>

              <label className="rpt-flbl" htmlFor="rpt-to">Người nhận</label>
              <div className="rpt-fval">
                <EmailChips
                  id="rpt-to"
                  values={to}
                  totalCount={totalRecipients}
                  readOnly={isSent}
                  placeholder="Nhập email rồi nhấn Enter hoặc dấu phẩy…"
                  onChange={(next) => { setTo(next); setDirty(true); }}
                />
              </div>

              <label className="rpt-flbl" htmlFor="rpt-cc">CC</label>
              <div className="rpt-fval">
                <EmailChips
                  id="rpt-cc"
                  values={cc}
                  totalCount={totalRecipients}
                  readOnly={isSent}
                  placeholder="Thêm email CC (tùy chọn)…"
                  onChange={(next) => { setCc(next); setDirty(true); }}
                />
              </div>

              <label className="rpt-flbl" htmlFor="rpt-subj">Tiêu đề</label>
              <div className="rpt-fval">
                {isSent ? (
                  <div className="rpt-subj-ro">{subject || "(Không tiêu đề)"}</div>
                ) : (
                  <input
                    id="rpt-subj"
                    type="text"
                    className="inp rpt-subj-inp"
                    maxLength={MAIL_SUBJECT_MAX}
                    value={subject}
                    placeholder={subjectPlaceholder}
                    onChange={(e) => { setSubject(e.target.value); setDirty(true); }}
                  />
                )}
              </div>
            </div>

            {/* Thanh chọn loại báo cáo (ngày / tuần / tháng) + kỳ + nút TỔNG HỢP */}
            {!isSent ? (
              <div className="rpt-period">
                <div className="seg rpt-seg" role="tablist" aria-label="Loại báo cáo">
                  {REPORT_KINDS.map((k) => (
                    <div
                      key={k.key}
                      role="tab"
                      aria-selected={reportKind === k.key}
                      className={`click ${reportKind === k.key ? "on" : ""}`}
                      onClick={() => handleSelectKind(k.key)}
                    >
                      {k.label}
                    </div>
                  ))}
                </div>

                <div className="seg rpt-seg">
                  {KIND_PRESETS[reportKind].map((p) => (
                    <div
                      key={p.key}
                      className={`click ${preset === p.key ? "on" : ""}`}
                      onClick={() => handleSelectPreset(p.key)}
                    >
                      {p.label}
                    </div>
                  ))}
                  {reportKind === "week" && (
                    <div
                      className={`click ${preset === "custom" ? "on" : ""}`}
                      onClick={() => handleSelectPreset("custom")}
                    >
                      Tự chọn
                    </div>
                  )}
                </div>

                {reportKind === "day" ? (
                  <input
                    type="date"
                    className="inp rpt-date"
                    aria-label="Chọn ngày báo cáo"
                    value={periodFrom}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const v = e.target.value;
                      setPeriodFrom(v);
                      setPeriodTo(v);
                      const t = periodOf("today").from;
                      const y = periodOf("yesterday").from;
                      setPreset(v === t ? "today" : v === y ? "yesterday" : "custom");
                    }}
                  />
                ) : reportKind === "month" ? (
                  <input
                    type="month"
                    className="inp rpt-date"
                    aria-label="Chọn tháng báo cáo"
                    value={periodFrom.slice(0, 7)}
                    onChange={(e) => {
                      const mr = monthRange(e.target.value);
                      if (!mr) return;
                      setPeriodFrom(mr.from);
                      setPeriodTo(mr.to);
                      const tm = periodOf("thisMonth");
                      const lm = periodOf("lastMonth");
                      setPreset(
                        mr.from === tm.from && mr.to === tm.to ? "thisMonth"
                        : mr.from === lm.from && mr.to === lm.to ? "lastMonth"
                        : "custom",
                      );
                    }}
                  />
                ) : preset === "custom" ? (
                  <div className="rpt-dates">
                    <input
                      type="date"
                      className="inp rpt-date"
                      aria-label="Từ ngày"
                      value={periodFrom}
                      onChange={(e) => setPeriodFrom(e.target.value)}
                    />
                    <span className="muted">–</span>
                    <input
                      type="date"
                      className="inp rpt-date"
                      aria-label="Đến ngày"
                      value={periodTo}
                      onChange={(e) => setPeriodTo(e.target.value)}
                    />
                  </div>
                ) : (
                  <span className="rpt-range num" title="Bấm Tự chọn để đổi ngày">
                    {vnDate(periodFrom)} – {vnDate(periodTo)}
                  </span>
                )}

                <div className="grow" />
                <button
                  type="button"
                  className="btnp rpt-smbtn"
                  disabled={reportBusy || !canEditNow}
                  onClick={() => void handleAggregate()}
                >
                  <IconTable size={14} />
                  {reportBusy ? "Đang tổng hợp…" : "TỔNG HỢP"}
                </button>
              </div>
            ) : (
              loadedMail.periodFrom && loadedMail.periodTo && (
                <div className="rpt-period ro">
                  <span className="rpt-period-lbl">
                    {loadedMail.periodFrom === loadedMail.periodTo ? "Báo cáo ngày" : "Kỳ báo cáo"}
                  </span>
                  <span className="rpt-range num">
                    {loadedMail.periodFrom === loadedMail.periodTo
                      ? vnDate(loadedMail.periodFrom)
                      : `${vnDate(loadedMail.periodFrom)} – ${vnDate(loadedMail.periodTo)}`}
                  </span>
                </div>
              )
            )}

            {/* Bảng phân loại ngay trên trang (bỏ tick việc/lỗi hoặc cả nhóm) */}
            {!isSent && report && (
              <div className="rpt-picker">
                <div className="rpt-picker-hd">
                  <button
                    type="button"
                    className="rpt-picker-toggle"
                    onClick={() => setPickerOpen((v) => !v)}
                  >
                    {pickerOpen ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
                    <b>Bảng phân loại</b>
                    <span className="rpt-range num">
                      {report.from === report.to ? vnDate(report.from) : `${vnDate(report.from)} – ${vnDate(report.to)}`}
                    </span>
                    <span className="rpt-cnt num">{reportSummaryCount.selected}/{reportSummaryCount.total} mục</span>
                  </button>
                  <div className="row" style={{ gap: 6 }}>
                    <button type="button" className="btn2 rpt-xsbtn" onClick={handleInsertAgain}>
                      Cập nhật vào thư
                    </button>
                    <button
                      type="button"
                      className="btn2 rpt-xsbtn"
                      onClick={() => setPickerOpen((v) => !v)}
                    >
                      {pickerOpen ? "Thu gọn" : "Chọn mục"}
                    </button>
                  </div>
                </div>

                {pickerOpen && (
                  <div className="rpt-picker-body">
                    {sectionDefs.map((sec) => {
                      const items = report[sec.key] as (ReportIssue | ReportError)[];
                      const secOn = sections.has(sec.key);
                      const checkedCount = secOn ? items.filter((x) => !skipKeys.has(x.key)).length : 0;
                      const isErr = sec.key.startsWith("errors");

                      return (
                        <div key={sec.key} className={`rpt-psec ${secOn ? "" : "off"}`}>
                          <label className="rpt-psec-hd">
                            <input
                              type="checkbox"
                              checked={secOn}
                              onChange={() => toggleSection(sec.key)}
                            />
                            <span className="rpt-psec-title">{sec.label}</span>
                            <span className="rpt-cnt num">{checkedCount}/{items.length}</span>
                          </label>
                          {secOn && (
                            items.length === 0 ? (
                              <div className="rpt-psec-empty">Không có</div>
                            ) : (
                              <div className="rpt-psec-items">
                                {items.map((item) => {
                                  const on = !skipKeys.has(item.key);
                                  if (isErr) {
                                    const err = item as ReportError;
                                    return (
                                      <label key={err.key} className={`rpt-pitem ${on ? "" : "skip"}`}>
                                        <input type="checkbox" checked={on} onChange={() => toggleItem(err.key)} />
                                        <span className="key">{err.key}</span>
                                        <span className="rpt-pitem-t ell">{err.title}</span>
                                        <span className={`rpt-ptag ${err.severity === "critical" || err.severity === "high" ? "bad" : ""}`}>
                                          {SEVERITY_LABEL[err.severity]}
                                        </span>
                                        {err.issueKey && <span className="rpt-pmeta key">{err.issueKey}</span>}
                                      </label>
                                    );
                                  }
                                  const iss = item as ReportIssue;
                                  return (
                                    <label key={iss.key} className={`rpt-pitem ${on ? "" : "skip"}`}>
                                      <input type="checkbox" checked={on} onChange={() => toggleItem(iss.key)} />
                                      <span className="key">{iss.key}</span>
                                      <span className="rpt-pitem-t ell">{iss.title}</span>
                                      {iss.assignee && <span className="rpt-pmeta">{iss.assignee}</span>}
                                      {sec.key === "doing" && <span className="rpt-ptag">{STATUS_LABEL[iss.status]}</span>}
                                      {iss.overdue && <span className="rpt-ptag bad">Trễ hạn</span>}
                                    </label>
                                  );
                                })}
                              </div>
                            )
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Nội dung thư: thanh công cụ + vùng soạn contentEditable (hoặc chỉ xem khi đã gửi) */}
            <div className="rpt-compose">
              {!isSent && (
                <div className="rpt-toolbar">
                  <button
                    type="button"
                    className={`rpt-tbtn ${fmtState.bold ? "on" : ""}`}
                    title="Chữ đậm (Ctrl+B)"
                    aria-label="Chữ đậm"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => execFmt("bold")}
                  >
                    <IconBold size={14} />
                  </button>
                  <button
                    type="button"
                    className={`rpt-tbtn ${fmtState.italic ? "on" : ""}`}
                    title="Chữ nghiêng (Ctrl+I)"
                    aria-label="Chữ nghiêng"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => execFmt("italic")}
                  >
                    <IconItalic size={14} />
                  </button>
                  <button
                    type="button"
                    className={`rpt-tbtn ${fmtState.list ? "on" : ""}`}
                    title="Gạch đầu dòng"
                    aria-label="Gạch đầu dòng"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => execFmt("insertUnorderedList")}
                  >
                    <IconList size={14} />
                  </button>
                </div>
              )}

              {isSent ? (
                <div
                  className="rpt-paper ro"
                  dangerouslySetInnerHTML={{ __html: stripUnsafeHtml(bodyHtml) || "<p style='color:#64748b'>(Không có nội dung)</p>" }}
                />
              ) : (
                <div
                  ref={editorRef}
                  className="rpt-paper"
                  contentEditable
                  suppressContentEditableWarning
                  role="textbox"
                  aria-multiline="true"
                  aria-label="Nội dung thư báo cáo"
                  data-placeholder="Viết lời mở đầu, bấm TỔNG HỢP để chèn bảng báo cáo…"
                  onInput={() => {
                    if (!editorRef.current) return;
                    setBodyHtml(serializeEditorBody(editorRef.current));
                    setDirty(true);
                  }}
                  onPaste={handleEditorPaste}
                />
              )}
            </div>
          </div>
        )}
      </section>

      {/* Hộp thoại hỏi lại trước khi gửi */}
      {confirmSend && (
        <div className="modal" onClick={() => setConfirmSend(false)}>
          <div className="mbox2 rpt-confirm" role="dialog" aria-label="Xác nhận gửi báo cáo" onClick={(e) => e.stopPropagation()}>
            <h3>Gửi thư báo cáo?</h3>
            <div className="rpt-confirm-body">
              <p>
                Gửi tới <b>{to.join(", ")}</b>
                {cc.length > 0 && <> (CC: <b>{cc.join(", ")}</b>)</>}?
              </p>
              <div className="rpt-confirm-meta">
                <div><span className="muted">Từ:</span> {gmail?.email}</div>
                <div><span className="muted">Tiêu đề:</span> {subject.trim()}</div>
              </div>
            </div>
            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <button type="button" className="btn2" onClick={() => setConfirmSend(false)}>Hủy</button>
              <button type="button" className="btnp" onClick={() => void handleConfirmSend()}>
                <IconSend size={14} />Gửi ngay
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
