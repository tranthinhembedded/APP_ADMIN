import { useMemo, useState } from "react";
import type { DailyDateSummary, DailyTask, DailyTaskPatch, Issue } from "@app/shared";
import { IconArrowLeft, IconArrowRight, IconCheck, IconMeetings, IconPlus, IconTrash } from "../icons";

const WEEKDAYS = ["Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const WEEKDAYS_SHORT = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

export function localTodayYmd(): string {
  try {
    const mock = localStorage.getItem("app-admin.testToday");
    if (mock && /^\d{4}-\d{2}-\d{2}$/.test(mock)) return mock;
  } catch {}
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}

function fmtLongDate(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return `${WEEKDAYS[dt.getDay()]}, ${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;
}

function fmtShortDate(ymd: string): { dow: string; dm: string } {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return { dow: WEEKDAYS_SHORT[dt.getDay()], dm: `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}` };
}

function fmtTimeHm(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

type FilterMode = "all" | "done" | "pending";

export function DailyTasksView({
  owner,
  today,
  selectedDate,
  items,
  dates,
  loading,
  myIssues,
  onSelectDate,
  onAdd,
  onPatch,
  onDelete,
  onCarryOver,
}: {
  owner: string;
  today: string;
  selectedDate: string;
  items: DailyTask[];
  dates: DailyDateSummary[];
  loading: boolean;
  myIssues: Issue[];
  onSelectDate: (date: string) => void;
  onAdd: (title: string, note: string, done: boolean) => Promise<void>;
  onPatch: (id: number, patch: DailyTaskPatch) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onCarryOver: (fromDate: string) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [addAsDone, setAddAsDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [filter, setFilter] = useState<FilterMode>("all");
  const [editId, setEditId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editNote, setEditNote] = useState("");
  const [pickOpen, setPickOpen] = useState(false);
  const [carrying, setCarrying] = useState(false);

  const isToday = selectedDate === today;
  const doneCount = useMemo(() => items.filter((i) => i.done).length, [items]);
  const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0;

  const visible = useMemo(() => {
    if (filter === "done") return items.filter((i) => i.done);
    if (filter === "pending") return items.filter((i) => !i.done);
    return items;
  }, [items, filter]);

  const todaySummary = useMemo(() => {
    const found = dates.find((d) => d.date === today);
    if (isToday) return { date: today, total: items.length, done: doneCount };
    return found ?? { date: today, total: 0, done: 0 };
  }, [dates, today, isToday, items.length, doneCount]);

  const pastDates = useMemo(() => dates.filter((d) => d.date !== today), [dates, today]);

  // Ngày gần nhất trước hôm nay còn việc chưa xong để gợi ý chuyển sang hôm nay
  const carryCandidate = useMemo(() => {
    if (!isToday) return null;
    const prev = pastDates.find((d) => d.date < today && d.total > d.done);
    return prev ? { date: prev.date, pending: prev.total - prev.done } : null;
  }, [isToday, pastDates, today]);

  const pickableIssues = useMemo(() => {
    const existing = new Set(items.map((x) => x.title.trim().toLowerCase()));
    return myIssues.filter((i) => i.status !== "done" && !existing.has(`${i.key}: ${i.title}`.toLowerCase()));
  }, [myIssues, items]);

  const submitNew = async () => {
    const t = title.trim();
    if (!t || submitting) return;
    setSubmitting(true);
    try {
      await onAdd(t, note.trim(), addAsDone);
      setTitle("");
      setNote("");
      setAddAsDone(false);
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (it: DailyTask) => {
    setEditId(it.id);
    setEditTitle(it.title);
    setEditNote(it.note);
  };

  const saveEdit = async () => {
    if (editId === null) return;
    const t = editTitle.trim();
    if (!t) return;
    await onPatch(editId, { title: t, note: editNote.trim() });
    setEditId(null);
  };

  return (
    <div className="dt-wrap">
      <aside className="dt-side" aria-label="Lịch sử công việc theo ngày">
        <div className="dt-side-hd">
          <span className="dt-side-title">THEO NGÀY</span>
          <span className="dt-side-owner ell" title={owner}>{owner}</span>
        </div>

        <label className="dt-date-pick">
          <span>Chọn ngày bất kỳ</span>
          <input
            type="date"
            className="inp dt-date-inp"
            value={selectedDate}
            max={today}
            aria-label="Chọn ngày xem công việc"
            onChange={(e) => { if (e.target.value) onSelectDate(e.target.value); }}
          />
        </label>

        <div className="dt-hist-list">
          <button
            type="button"
            className={`dt-day-btn ${isToday ? "on" : ""}`}
            onClick={() => onSelectDate(today)}
          >
            <div className="dt-day-top">
              <span className="dt-day-name">Hôm nay</span>
              <span className={`dt-day-cnt ${todaySummary.total > 0 && todaySummary.done === todaySummary.total ? "all" : ""}`}>
                {todaySummary.done}/{todaySummary.total}
              </span>
            </div>
            <div className="dt-day-sub">{fmtShortDate(today).dow} · {fmtShortDate(today).dm}</div>
          </button>

          {pastDates.length > 0 && <div className="dt-hist-sec">NGÀY CŨ ĐÃ GHI</div>}
          {pastDates.map((d) => {
            const f = fmtShortDate(d.date);
            const allDone = d.total > 0 && d.done === d.total;
            return (
              <button
                key={d.date}
                type="button"
                className={`dt-day-btn ${selectedDate === d.date ? "on" : ""}`}
                onClick={() => onSelectDate(d.date)}
              >
                <div className="dt-day-top">
                  <span className="dt-day-name">{f.dow} · {f.dm}</span>
                  <span className={`dt-day-cnt ${allDone ? "all" : ""}`}>{d.done}/{d.total}</span>
                </div>
                <div className="dt-day-bar">
                  <i style={{ width: `${d.total ? Math.round((d.done / d.total) * 100) : 0}%` }} />
                </div>
              </button>
            );
          })}
          {pastDates.length === 0 && (
            <div className="dt-hist-empty">Các ngày cũ sẽ tự lưu lại tại đây khi sang ngày mới.</div>
          )}
        </div>
      </aside>

      <section className="dt-main">
        <div className="crumb">
          <span>Cá nhân ({owner})</span>
          <span>/</span>
          <b>{isToday ? "Việc hôm nay" : `Lịch sử · ${fmtShortDate(selectedDate).dm}`}</b>
        </div>

        <div className="ph dt-ph">
          <div>
            <div className="row" style={{ gap: 10 }}>
              <h2>{isToday ? "Việc hôm nay" : "Nhật ký công việc"}</h2>
              <span className={`dt-pill ${isToday ? "today" : "past"}`}>
                {isToday ? "Hôm nay · tự làm mới 00:00" : "Đang xem ngày cũ"}
              </span>
            </div>
            <div className="muted dt-date-label">
              <IconMeetings size={13} />
              <span>{fmtLongDate(selectedDate)}</span>
            </div>
          </div>
          <div className="grow" />
          <div className="dt-nav">
            <button
              type="button"
              className="btn2 dt-nav-btn"
              title="Xem ngày hôm trước"
              onClick={() => onSelectDate(shiftYmd(selectedDate, -1))}
            >
              <IconArrowLeft size={14} />Ngày trước
            </button>
            {!isToday && (
              <button type="button" className="btnp dt-nav-btn" onClick={() => onSelectDate(today)}>
                Về hôm nay
              </button>
            )}
            <button
              type="button"
              className="btn2 dt-nav-btn"
              disabled={selectedDate >= today}
              title="Xem ngày sau"
              onClick={() => onSelectDate(shiftYmd(selectedDate, 1))}
            >
              Ngày sau<IconArrowRight size={14} />
            </button>
          </div>
        </div>

        <div className="dt-stat">
          <div className="dt-stat-top">
            <div className="dt-stat-txt">
              <b className="num">{doneCount}/{items.length}</b>
              <span>công việc đã hoàn thành</span>
              {items.length > 0 && <span className="dt-pct num">{pct}%</span>}
            </div>
            <div className="dt-filters" role="tablist" aria-label="Lọc công việc">
              {([
                ["all", `Tất cả (${items.length})`],
                ["done", `Đã làm (${doneCount})`],
                ["pending", `Chưa xong (${items.length - doneCount})`],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={filter === k}
                  className={`dt-ftab ${filter === k ? "on" : ""}`}
                  onClick={() => setFilter(k)}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>
          <div className="dt-pbar">
            <i style={{ width: `${pct}%` }} className={pct === 100 && items.length > 0 ? "full" : ""} />
          </div>
          {carryCandidate && (
            <div className="dt-carry">
              <span>Ngày {fmtShortDate(carryCandidate.date).dm} còn <b>{carryCandidate.pending}</b> việc chưa xong.</span>
              <button
                type="button"
                className="btn2 dt-carry-btn"
                disabled={carrying}
                onClick={async () => {
                  setCarrying(true);
                  try { await onCarryOver(carryCandidate.date); } finally { setCarrying(false); }
                }}
              >
                {carrying ? "Đang chuyển…" : `Chuyển ${carryCandidate.pending} việc sang hôm nay`}
              </button>
            </div>
          )}
        </div>

        <div className="dt-add">
          <div className="dt-add-row">
            <input
              className="inp grow"
              value={title}
              disabled={submitting}
              placeholder={isToday ? "Ghi công việc hôm nay (Enter để thêm nhanh)…" : `Ghi bổ sung việc cho ngày ${fmtShortDate(selectedDate).dm}…`}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submitNew(); } }}
            />
            <button
              type="button"
              className="btnp"
              disabled={!title.trim() || submitting}
              onClick={() => void submitNew()}
            >
              <IconPlus size={14} />Thêm việc
            </button>
          </div>
          <div className="dt-add-sub">
            <input
              className="inp dt-note-inp"
              value={note}
              disabled={submitting}
              placeholder="Ghi chú kết quả / chi tiết (tùy chọn)…"
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void submitNew(); } }}
            />
            <label className="dt-done-chk">
              <input type="checkbox" checked={addAsDone} onChange={(e) => setAddAsDone(e.target.checked)} />
              <span>Đánh dấu đã làm xong luôn</span>
            </label>
            {isToday && pickableIssues.length > 0 && (
              <div className="dt-pick-wrap">
                <button type="button" className="btn2 dt-pick-btn" onClick={() => setPickOpen((v) => !v)}>
                  + Lấy từ Việc của tôi ({pickableIssues.length})
                </button>
                {pickOpen && (
                  <div className="dt-pick-menu">
                    {pickableIssues.slice(0, 8).map((iss) => (
                      <button
                        key={iss.id}
                        type="button"
                        className="dt-pick-it"
                        onClick={async () => {
                          setPickOpen(false);
                          await onAdd(`${iss.key}: ${iss.title}`, iss.tag ? `Nhãn: ${iss.tag}` : "", false);
                        }}
                      >
                        <span className="key">{iss.key}</span>
                        <span className="ell">{iss.title}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="dt-list">
          {loading && items.length === 0 ? (
            <div className="dt-empty">Đang tải danh sách công việc…</div>
          ) : visible.length === 0 ? (
            <div className="dt-empty">
              {items.length === 0
                ? (isToday
                  ? "Chưa có việc nào cho hôm nay. Nhập việc bên trên để ghi nhận — danh sách tự làm mới khi qua ngày mới."
                  : `Ngày ${fmtShortDate(selectedDate).dm} không có công việc nào được ghi.`)
                : "Không có việc nào khớp bộ lọc đang chọn."}
            </div>
          ) : (
            visible.map((it) => {
              const editing = editId === it.id;
              return (
                <div key={it.id} className={`dt-item ${it.done ? "done" : ""}`}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={it.done}
                    aria-label={it.done ? `Bỏ đánh dấu xong: ${it.title}` : `Đánh dấu đã xong: ${it.title}`}
                    className={`dt-chk ${it.done ? "on" : ""}`}
                    onClick={() => void onPatch(it.id, { done: !it.done })}
                  >
                    {it.done && <IconCheck size={13} />}
                  </button>

                  {editing ? (
                    <div className="dt-edit grow">
                      <input
                        className="inp"
                        autoFocus
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void saveEdit();
                          if (e.key === "Escape") setEditId(null);
                        }}
                      />
                      <input
                        className="inp dt-edit-note"
                        value={editNote}
                        placeholder="Ghi chú (tùy chọn)…"
                        onChange={(e) => setEditNote(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") void saveEdit();
                          if (e.key === "Escape") setEditId(null);
                        }}
                      />
                      <div className="row" style={{ gap: 6 }}>
                        <button type="button" className="btnp dt-sm" onClick={() => void saveEdit()}>Lưu</button>
                        <button type="button" className="btn2 dt-sm" onClick={() => setEditId(null)}>Hủy</button>
                      </div>
                    </div>
                  ) : (
                    <div className="dt-body grow" onDoubleClick={() => startEdit(it)}>
                      <div className="dt-title">{it.title}</div>
                      {it.note && <div className="dt-note">{it.note}</div>}
                    </div>
                  )}

                  {!editing && (
                    <div className="dt-right">
                      <span className={`dt-st ${it.done ? "done" : "pending"}`}>
                        {it.done ? `Đã xong${it.doneAt ? ` · ${fmtTimeHm(it.doneAt)}` : ""}` : "Chưa xong"}
                      </span>
                      <button type="button" className="btn2 dt-act" onClick={() => startEdit(it)}>Sửa</button>
                      <button
                        type="button"
                        className="xbtn dt-del"
                        aria-label={`Xóa việc ${it.title}`}
                        title="Xóa việc"
                        onClick={() => void onDelete(it.id)}
                      >
                        <IconTrash size={14} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
