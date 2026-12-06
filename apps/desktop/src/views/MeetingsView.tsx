import { useEffect, useMemo, useRef, useState } from "react";
import {
  MEETING_LOCATION_MAX, MEETING_MODES, MEETING_MODE_LABEL,
  type GoogleClientConfig, type GoogleStatus, type Meeting, type MeetingMode, type MeetingPatch, type NewMeeting, type Project,
} from "@app/shared";
import {
  IconArrowLeft, IconArrowRight, IconCheck, IconClose, IconCopy, IconExternal, IconMapPin, IconPlus, IconTrash, IconVideo,
} from "../icons";
import { can } from "../api";
import { STATUS_PILL, TONE_PILL, fmtTime } from "../ui";

const H0 = 0, H1 = 24; // đủ 24 giờ trong ngày (00:00 → 24:00), có cuộn dọc
const HOUR_PX = 46; // chiều cao mỗi khung giờ (24 × 46 = 1104px)
const WD = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const DUR = [15, 30, 45, 60, 90, 120];
const z = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
const monday = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const NEW_MEET = "https://meet.google.com/new";

/** Trích mã phòng Meet từ URL (https://meet.google.com/abc-defg-hij -> abc-defg-hij). */
export function meetCode(url: string): string | null {
  try {
    const u = new URL(url);
    if (!/(^|\.)meet\.google\.com$/i.test(u.hostname)) return null;
    const seg = u.pathname.replace(/^\/+|\/+$/g, "").split("/").pop() ?? "";
    return /^[a-z0-9-]+$/i.test(seg) && seg.length >= 6 ? seg : null;
  } catch { return null; }
}

export function MeetingsView({
  project, meetings, me, focusId, google, isHost,
  onCreate, onPatch, onDelete, onCreateMeetRoom, onGoogleConfig, onGoogleConnect, onGoogleDisconnect, onOpen,
}: {
  project: Project; meetings: Meeting[]; me: string; focusId?: number | null;
  google: GoogleStatus | null; isHost: boolean;
  onCreate: (m: NewMeeting) => Promise<Meeting | null>;
  onPatch: (id: number, p: MeetingPatch) => void;
  onDelete: (id: number) => void;
  onCreateMeetRoom: (id: number) => Promise<Meeting | null>;
  onGoogleConfig: (cfg: GoogleClientConfig) => Promise<boolean>;
  onGoogleConnect: () => Promise<void>;
  onGoogleDisconnect: () => Promise<boolean>;
  onOpen: (url: string) => void;
}) {
  const [shift, setShift] = useState(0);
  const [selId, setSelId] = useState<number | null>(focusId ?? null);
  const [draft, setDraft] = useState<{ date: string; time: string } | null>(null);
  const [googleModal, setGoogleModal] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const calScrollRef = useRef<HTMLDivElement>(null);
  const newBtnRef = useRef<HTMLButtonElement>(null);
  const justClosed = useRef(false);

  // Bấm ra ngoài khung Lên lịch họp hoặc nhấn Esc thì tự ẩn.
  useEffect(() => {
    if ((!draft && selId == null) || googleModal) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || newBtnRef.current?.contains(target)) return;
      if (target.closest(".modal") || target.closest(".mblock")) return;
      if (draft) {
        justClosed.current = true;
        setDraft(null);
        window.setTimeout(() => { justClosed.current = false; }, 250);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (draft) setDraft(null);
      else if (selId != null) setSelId(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [draft, selId, googleModal]);

  useEffect(() => {
    if (focusId == null) return;
    setSelId(focusId);
    setDraft(null);
    const m = meetings.find((x) => x.id === focusId);
    if (m) setShift(Math.floor((monday(new Date(m.startsAt)).getTime() - monday(new Date()).getTime()) / (7 * 86_400_000)));
  }, [focusId, meetings]);
  const start = useMemo(() => { const m = monday(new Date()); m.setDate(m.getDate() + shift * 7); return m; }, [shift]);
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const end = new Date(start.getTime() + 7 * 86_400_000);
  const inWeek = meetings.filter((m) => { const t = new Date(m.startsAt); return t >= start && t < end; });
  const upcoming = meetings.filter((m) => new Date(m.startsAt).getTime() + m.minutes * 60_000 > Date.now());
  const sel = meetings.find((m) => m.id === selId) ?? null;
  const now = new Date();
  const nowTop = ((now.getHours() + now.getMinutes() / 60 - H0) / (H1 - H0)) * 100;

  // Tự cuộn tới giờ cuộc họp đang chọn, hoặc giờ hiện tại (nếu buổi tối), mặc định 07:00.
  useEffect(() => {
    const el = calScrollRef.current;
    if (!el) return;
    let targetHour = 7;
    if (sel) {
      const t = new Date(sel.startsAt);
      if (t >= start && t < end) targetHour = Math.max(0, t.getHours() - 2);
    } else if (shift === 0) {
      const curH = new Date().getHours();
      if (curH >= 17) targetHour = Math.max(0, curH - 5);
    }
    el.scrollTop = targetHour * HOUR_PX;
  }, [project.key, shift, selId]); // eslint-disable-line react-hooks/exhaustive-deps

  const openNew = (d?: Date, hour?: number) => {
    const base = d ?? new Date();
    const h = hour ?? Math.min(H1 - 1, Math.max(H0, new Date().getHours() + 1));
    setSelId(null);
    setDraft({ date: ymd(base), time: `${z(h)}:00` });
  };

  const gDot = google?.connected ? "var(--good)" : google?.error ? "var(--bad)" : google?.configured ? "var(--warn)" : "var(--grey)";
  const gCls = google?.connected ? "ok" : google?.error ? "err" : "";
  const gText = google?.connected
    ? (google.email ? `Meet · ${google.email}` : "Meet · Đã kết nối")
    : google?.configured ? "Meet · Chưa đăng nhập" : "Meet · Chưa kết nối";

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Lịch họp</b></div>
      <div className="ph">
        <div><h2>Lịch họp</h2><div className="muted num">
          {days[0].getDate()}/{days[0].getMonth() + 1} – {days[6].getDate()}/{days[6].getMonth() + 1}/{days[6].getFullYear()} · {inWeek.length} trong tuần · {upcoming.length} sắp tới</div></div>
        <div className="grow" />
        <div className="cal-legend">
          <span><i className="dot" style={{ background: "var(--acc)" }} />{MEETING_MODE_LABEL.meet}</span>
          <span><i className="dot" style={{ background: "var(--tech)" }} />{MEETING_MODE_LABEL.in_person}</span>
        </div>
        {google && (isHost ? (
          <button className={`gstat ${gCls}`} onClick={() => setGoogleModal(true)} title={google.error ?? gText}>
            <i className="dot" style={{ background: gDot }} />
            <span className="ell">{gText}</span>
          </button>
        ) : (
          <span className={`gstat ${gCls}`} title={google.error ?? gText}>
            <i className="dot" style={{ background: gDot }} />
            <span className="ell">{gText}</span>
          </span>
        ))}
        <div className="seg">
          <div className="click" onClick={() => setShift((x) => x - 1)} aria-label="Tuần trước"><IconArrowLeft size={14} /></div>
          <div className={`click ${shift === 0 ? "on" : ""}`} onClick={() => setShift(0)}>Tuần này</div>
          <div className="click" onClick={() => setShift((x) => x + 1)} aria-label="Tuần sau"><IconArrowRight size={14} /></div>
        </div>
        <button ref={newBtnRef} className="btnp" disabled={!can("meeting.edit")} onClick={() => (draft ? setDraft(null) : openNew())}><IconPlus size={15} />Lên lịch họp</button>
      </div>
      <div className="split">
        <div className="cal">
          <div className="calhead">
            <div />
            {days.map((d, i) => (
              <div key={i} className={ymd(d) === ymd(now) ? "td" : ""}>{WD[i]} {d.getDate()}/{d.getMonth() + 1}</div>
            ))}
          </div>
          <div ref={calScrollRef} className="calscroll">
          <div className="calbody" style={{ height: (H1 - H0) * HOUR_PX }}>
            <div className="hours">{Array.from({ length: H1 - H0 }, (_, i) => <div key={i}>{z(H0 + i)}:00</div>)}</div>
            {days.map((d, di) => (
              <div key={di} className={`calday ${di >= 5 ? "we" : ""}`}>
                {Array.from({ length: H1 - H0 }, (_, i) => <div key={i} className="slot click" onClick={() => {
                  if (justClosed.current) { justClosed.current = false; return; }
                  if (!draft) openNew(d, H0 + i);
                }} />)}
                {(() => {
                  const dayMs = inWeek
                    .filter((m) => ymd(new Date(m.startsAt)) === ymd(d))
                    .map((m) => {
                      const t = new Date(m.startsAt);
                      const startMs = t.getTime();
                      return { m, t, startMs, endMs: startMs + m.minutes * 60_000, col: 0, cols: 1 };
                    })
                    .sort((a, b) => a.startMs - b.startMs || b.endMs - a.endMs);
                  // Chia cột ngang khi có nhiều cuộc họp trùng khung giờ để chữ không đè nhau.
                  const colEnds: number[] = [];
                  for (const item of dayMs) {
                    let c = colEnds.findIndex((e) => e <= item.startMs);
                    if (c < 0) { c = colEnds.length; colEnds.push(item.endMs); }
                    else colEnds[c] = item.endMs;
                    item.col = c;
                  }
                  for (const item of dayMs) {
                    let maxCol = item.col;
                    for (const other of dayMs) {
                      if (other.startMs < item.endMs && other.endMs > item.startMs) maxCol = Math.max(maxCol, other.col);
                    }
                    item.cols = maxCol + 1;
                  }
                  const nowMs = Date.now();
                  return dayMs.map(({ m, t, startMs, endMs, col, cols }) => {
                    const startH = t.getHours() + t.getMinutes() / 60;
                    const top = ((startH - H0) / (H1 - H0)) * 100;
                    const durH = Math.min(m.minutes / 60, Math.max(0.5, H1 - startH));
                    const past = endMs < nowMs;
                    const live = startMs <= nowMs && nowMs <= endMs;
                    const inPerson = m.mode === "in_person";
                    const code = !inPerson && m.meetUrl ? meetCode(m.meetUrl) : null;
                    const wPct = 100 / cols;
                    return (
                      <div key={m.id}
                        className={`mblock click ${inPerson ? "inperson" : ""} ${m.id === selId ? "on" : ""} ${past ? "past" : ""} ${live ? "live" : ""}`}
                        style={{
                          top: `${Math.max(0, top)}%`,
                          height: `${Math.max(2.6, (durH / (H1 - H0)) * 100)}%`,
                          left: `calc(${col * wPct}% + 3px)`,
                          width: `calc(${wPct}% - 6px)`,
                          right: "auto",
                        }}
                        title={`${fmtTime(m.startsAt)} · ${MEETING_MODE_LABEL[m.mode]}${inPerson && m.location ? ` · ${m.location}` : code ? ` · ${code}` : ""} · ${m.title}`}
                        onClick={(e) => { e.stopPropagation(); setDraft(null); setSelId(m.id); }}>
                        <div className="row" style={{ gap: 4 }}>
                          {live && <i className="dot live" style={{ background: "var(--good)", width: 6, height: 6 }} />}
                          {inPerson ? <IconMapPin size={11} /> : <IconVideo size={11} />}
                          <b className="num">{fmtTime(m.startsAt)}</b>
                        </div>
                        <div className="wrap" style={{ fontSize: 11.5, lineHeight: 1.28 }}>{m.title}</div>
                      </div>
                    );
                  });
                })()}
                {ymd(d) === ymd(now) && nowTop >= 0 && nowTop <= 100 && <div className="nowline" style={{ top: `${nowTop}%` }} />}
              </div>
            ))}
          </div>
          </div>
        </div>
        <aside ref={panelRef} className="detail idetail">
          {draft ? (
            <NewMeetingForm draft={draft} google={google} isHost={isHost} onOpen={onOpen}
              onOpenGoogle={() => setGoogleModal(true)} onCancel={() => setDraft(null)}
              onSubmit={async (m) => { const r = await onCreate(m); if (r) { setDraft(null); setSelId(r.id); } return !!r; }} />
          ) : sel ? (
            <MeetingDetail key={sel.id} m={sel} me={me} google={google} isHost={isHost}
              onClose={() => setSelId(null)} onPatch={(p) => onPatch(sel.id, p)} onDelete={() => { onDelete(sel.id); setSelId(null); }}
              onCreateMeetRoom={() => onCreateMeetRoom(sel.id)} onOpenGoogle={() => setGoogleModal(true)} onOpen={onOpen} />
          ) : (
            <UpcomingList list={upcoming} onPick={(id) => { setSelId(id); const m = meetings.find((x) => x.id === id); if (m) setShift(Math.floor((monday(new Date(m.startsAt)).getTime() - monday(new Date()).getTime()) / (7 * 86_400_000))); }} />
          )}
        </aside>
      </div>
      {googleModal && google && isHost && (
        <GoogleModal google={google} onConfig={onGoogleConfig} onConnect={onGoogleConnect}
          onDisconnect={onGoogleDisconnect} onClose={() => setGoogleModal(false)} />
      )}
    </>
  );
}

const ModePill = ({ mode }: { mode: MeetingMode }) =>
  mode === "in_person"
    ? <span className="pill pill-cyan"><IconMapPin size={11} />{MEETING_MODE_LABEL.in_person}</span>
    : <span className="pill" style={STATUS_PILL.review}><IconVideo size={11} />{MEETING_MODE_LABEL.meet}</span>;

function ModePicker({ value, onChange }: { value: MeetingMode; onChange: (m: MeetingMode) => void }) {
  return (
    <div className="modepick" role="group" aria-label="Hình thức họp">
      {MEETING_MODES.map((m) => {
        const active = value === m;
        const cls = active ? (m === "in_person" ? "on-inperson" : "on-meet") : "";
        return (
          <button key={m} type="button" className={`modebtn ${cls}`} onClick={() => onChange(m)}>
            {m === "in_person" ? <IconMapPin size={14} /> : <IconVideo size={14} />}
            {MEETING_MODE_LABEL[m]}
          </button>
        );
      })}
    </div>
  );
}

function CopyButton({ value, label = "Chép mã" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };
  return (
    <button type="button" className="btn2" style={{ padding: "5px 10px", fontSize: 12 }} onClick={copy}>
      {copied ? <><IconCheck size={13} />Đã chép</> : <><IconCopy size={13} />{label}</>}
    </button>
  );
}

function UpcomingList({ list, onPick }: { list: Meeting[]; onPick: (id: number) => void }) {
  return (
    <div className="dcard">
      <b>Sắp tới</b>
      {list.slice(0, 8).map((m) => {
        const t = new Date(m.startsAt);
        const code = m.mode === "meet" && m.meetUrl ? meetCode(m.meetUrl) : null;
        return (
          <div key={m.id} className="upc click" onClick={() => onPick(m.id)}>
            <div className="row" style={{ gap: 6, marginBottom: 3 }}>
              <span className="muted sm num">{WD[(t.getDay() + 6) % 7]} {t.getDate()}/{t.getMonth() + 1} · {fmtTime(m.startsAt)} · {m.minutes} phút</span>
              <div className="grow" />
              <ModePill mode={m.mode} />
            </div>
            <div className="wrap" style={{ fontWeight: 500 }}>{m.title}</div>
            {m.mode === "in_person" && m.location && <div className="muted sm ell" style={{ marginTop: 2 }}>{m.location}</div>}
            {code && <div className="key" style={{ marginTop: 2 }}>{code}</div>}
          </div>
        );
      })}
      {!list.length && <div className="muted">Chưa có cuộc họp sắp tới</div>}
    </div>
  );
}

function MeetLink({ value, onChange, onOpen, placeholder = "https://meet.google.com/abc-defg-hij", showManual = true }: {
  value: string; onChange: (v: string) => void; onOpen: (u: string) => void; placeholder?: string; showManual?: boolean;
}) {
  return (
    <div className="row" style={{ gap: 8 }}>
      <input className="inp grow" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      {showManual && (
        <button className="btn2" type="button" onClick={() => onOpen(NEW_MEET)} title="Mở Google Meet tạo phòng thủ công">
          <IconExternal size={14} />Tạo tay
        </button>
      )}
    </div>
  );
}

function NewMeetingForm({ draft, google, isHost, onSubmit, onCancel, onOpen, onOpenGoogle }: {
  draft: { date: string; time: string }; google: GoogleStatus | null; isHost: boolean;
  onSubmit: (m: NewMeeting) => Promise<boolean>; onCancel: () => void; onOpen: (u: string) => void; onOpenGoogle: () => void;
}) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(draft.date);
  const [time, setTime] = useState(draft.time);
  const [minutes, setMinutes] = useState(30);
  const [attendees, setAttendees] = useState("");
  const [mode, setMode] = useState<MeetingMode>("meet");
  const [meetUrl, setMeetUrl] = useState("");
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDate(draft.date); setTime(draft.time); }, [draft]);
  const urlOk = mode === "in_person" || !meetUrl || meetUrl.startsWith("https://");
  const ok = !!title.trim() && !!date && !!time && urlOk && !busy;
  const willAutoCreate = mode === "meet" && !meetUrl.trim() && !!google?.connected;

  const submit = async () => {
    if (!ok) return;
    setBusy(true);
    const done = await onSubmit({
      title: title.trim(),
      startsAt: new Date(`${date}T${time}:00`).toISOString(),
      minutes,
      attendees: attendees.trim(),
      mode,
      meetUrl: mode === "meet" ? meetUrl.trim() : "",
      location: mode === "in_person" ? location.trim() : "",
    });
    if (!done) setBusy(false);
  };

  return (
    <div className="dcard dform0">
      <div className="row">
        <b>Lên lịch họp</b>
        <div className="grow" />
        <button className="xbtn" type="button" disabled={busy} onClick={onCancel} aria-label="Đóng lên lịch họp"><IconClose size={15} /></button>
      </div>
      <label>Tên cuộc họp<input className="inp" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="VD: Họp tiến độ tuần 49" /></label>
      <div className="row" style={{ gap: 8 }}>
        <label className="grow">Ngày<input type="date" className="inp" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>Giờ<input type="time" className="inp" value={time} onChange={(e) => setTime(e.target.value)} /></label>
      </div>
      <label>Hình thức họp<ModePicker value={mode} onChange={setMode} /></label>
      {mode === "in_person" ? (
        <label>Địa điểm<input className="inp" value={location} maxLength={MEETING_LOCATION_MAX} onChange={(e) => setLocation(e.target.value)} placeholder="VD: Phòng họp tầng 2, Xưởng lắp ráp" /></label>
      ) : (
        <label>
          <div className="row">
            <span>Link Google Meet</span>
            <div className="grow" />
            {google?.connected
              ? <span className="gauto"><i className="dot" style={{ background: "var(--good)" }} />Tự tạo mã phòng</span>
              : isHost && <button type="button" className="link" style={{ padding: 0 }} onClick={onOpenGoogle}>Kết nối Google</button>}
          </div>
          <MeetLink value={meetUrl} onChange={setMeetUrl} onOpen={onOpen} showManual={!google?.connected}
            placeholder={google?.connected ? "Để trống để tự tạo phòng, hoặc dán link…" : "https://meet.google.com/abc-defg-hij"} />
        </label>
      )}
      <label>Thời lượng<div className="sevpick durpick">{DUR.map((d) => (
        <button key={d} type="button" className={minutes === d ? "on" : ""} onClick={() => setMinutes(d)}>{d} phút</button>
      ))}</div></label>
      <label>Người tham gia<input className="inp" value={attendees} onChange={(e) => setAttendees(e.target.value)} placeholder="VD: Thịnh, An, Châu" /></label>
      <div className="row" style={{ gap: 10 }}>
        <button className="btnp big grow" disabled={!ok} onClick={() => void submit()}>
          {busy ? (willAutoCreate ? "Đang tạo phòng Meet…" : "Đang lưu…") : "Lên lịch"}
        </button>
        <button className="btn2" type="button" disabled={busy} onClick={onCancel}>Hủy</button>
      </div>
    </div>
  );
}

function MeetingDetail({ m, me, google, isHost, onClose, onPatch, onDelete, onCreateMeetRoom, onOpenGoogle, onOpen }: {
  m: Meeting; me: string; google: GoogleStatus | null; isHost: boolean;
  onClose: () => void; onPatch: (p: MeetingPatch) => void; onDelete: () => void;
  onCreateMeetRoom: () => Promise<Meeting | null>; onOpenGoogle: () => void; onOpen: (u: string) => void;
}) {
  const [notes, setNotes] = useState(m.notes);
  const [url, setUrl] = useState(m.meetUrl);
  const [loc, setLoc] = useState(m.location);
  const [makingMeet, setMakingMeet] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  useEffect(() => setNotes(m.notes), [m.notes]);
  useEffect(() => setUrl(m.meetUrl), [m.meetUrl]);
  useEffect(() => setLoc(m.location), [m.location]);
  const t = new Date(m.startsAt);
  const startMs = t.getTime(), endMs = startMs + m.minutes * 60_000, nowMs = Date.now();
  const status = nowMs > endMs
    ? { label: "Đã họp", style: TONE_PILL.grey }
    : nowMs >= startMs - 10 * 60_000
      ? { label: "Đang họp", style: TONE_PILL.good }
      : { label: "Sắp tới", style: TONE_PILL.warn };
  const saveLoc = () => { if (loc.trim() !== m.location) onPatch({ location: loc.trim() }); };
  const code = m.meetUrl ? meetCode(m.meetUrl) : null;

  const makeRoom = async () => {
    setMakingMeet(true);
    await onCreateMeetRoom();
    setMakingMeet(false);
  };

  return (
    <div className="dcard dform0">
      <div className="row" style={{ gap: 6 }}>
        <span className="pill" style={status.style}>{status.label}</span>
        <ModePill mode={m.mode} />
        <div className="grow" />
        <span className="muted sm">{m.createdBy === me ? "Bạn" : m.createdBy} tạo</span>
        <button className="xbtn" type="button" onClick={onClose} aria-label="Đóng chi tiết cuộc họp"><IconClose size={15} /></button>
      </div>
      <h3>{m.title}</h3>
      <div className="kv">
        <div>Thời gian</div><div className="num">{WD[(t.getDay() + 6) % 7]} {t.getDate()}/{t.getMonth() + 1}/{t.getFullYear()} · {fmtTime(m.startsAt)} · {m.minutes} phút</div>
        <div>Tham gia</div><div>{m.attendees || "—"}</div>
      </div>
      <label>Hình thức họp<ModePicker value={m.mode} onChange={(mode) => mode !== m.mode && onPatch({ mode })} /></label>
      {m.mode === "in_person" ? (
        <>
          {m.location && <div className="locbox"><IconMapPin size={16} /><span className="wrap">{m.location}</span></div>}
          <label>Địa điểm<input className="inp" value={loc} maxLength={MEETING_LOCATION_MAX} onChange={(e) => setLoc(e.target.value)}
            onBlur={saveLoc} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            placeholder="VD: Phòng họp tầng 2, Xưởng lắp ráp" /></label>
        </>
      ) : m.meetUrl ? (
        <>
          <div className="meetbox">
            <IconVideo size={18} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="meetcode">{code ?? "Google Meet"}</div>
              <div className="meeturl ell" title={m.meetUrl}>{m.meetUrl}</div>
            </div>
            <CopyButton value={code ?? m.meetUrl} label={code ? "Chép mã" : "Chép link"} />
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btng big grow" onClick={() => onOpen(m.meetUrl)}><IconVideo size={17} />Vào Google Meet</button>
            {code && <CopyButton value={m.meetUrl} label="Chép link" />}
          </div>
        </>
      ) : (
        <>
          {google?.connected ? (
            <button className="btnp big" disabled={makingMeet} onClick={() => void makeRoom()}>
              <IconVideo size={16} />{makingMeet ? "Đang tạo phòng Meet…" : "Tự tạo phòng Google Meet"}
            </button>
          ) : isHost && (
            <button className="btn2" onClick={onOpenGoogle}><IconVideo size={15} />Kết nối Google để tự tạo phòng</button>
          )}
          <label>Hoặc dán link Google Meet
            <MeetLink value={url} onChange={setUrl} onOpen={onOpen} showManual={!google?.connected} />
            {url.startsWith("https://") && <button className="btn2" onClick={() => onPatch({ meetUrl: url.trim() })}>Lưu link</button>}
          </label>
        </>
      )}
      <label>Biên bản họp<textarea className="inp" rows={6} value={notes} onChange={(e) => setNotes(e.target.value)}
        onBlur={() => notes !== m.notes && onPatch({ notes })} placeholder={"VD:\n- Chốt ngưỡng 0,47\n- An viết tài liệu lắp đặt trước 07/12"} /></label>
      <div className="row" style={{ gap: 8 }}>
        <div className="grow" />
        {confirmDel
          ? <><button className="btnbad" onClick={onDelete}>Xác nhận hủy họp</button><button className="btn2" onClick={() => setConfirmDel(false)}>Không</button></>
          : <button className="btn2" onClick={() => setConfirmDel(true)}><IconTrash size={14} />Hủy cuộc họp</button>}
      </div>
    </div>
  );
}

/** Hộp thoại cấu hình & kết nối Google OAuth trên máy trạm chủ. */
function GoogleModal({ google, onConfig, onConnect, onDisconnect, onClose }: {
  google: GoogleStatus;
  onConfig: (cfg: GoogleClientConfig) => Promise<boolean>;
  onConnect: () => Promise<void>;
  onDisconnect: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [editCfg, setEditCfg] = useState(!google.configured);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);

  const saveCfg = async () => {
    if (!clientId.trim() || !clientSecret.trim() || busy) return;
    setBusy(true);
    if (await onConfig({ clientId: clientId.trim(), clientSecret: clientSecret.trim() })) {
      setEditCfg(false);
      setClientSecret("");
    }
    setBusy(false);
  };
  const connect = async () => {
    setBusy(true);
    await onConnect();
    setBusy(false);
  };
  const disconnect = async () => {
    setBusy(true);
    if (await onDisconnect()) setConfirmOut(false);
    setBusy(false);
  };

  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="mbox2" role="dialog" aria-label="Kết nối Google Meet" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="row">
          <h3>Kết nối Google Meet</h3>
          <div className="grow" />
          <button className="xbtn" onClick={onClose} aria-label="Đóng"><IconClose size={15} /></button>
        </div>

        <div className="row" style={{ gap: 8 }}>
          <i className="dot" style={{ background: google.connected ? "var(--good)" : google.configured ? "var(--warn)" : "var(--grey)" }} />
          <span>{google.connected ? `Đã kết nối · ${google.email ?? "Google"}` : google.configured ? "Đã có OAuth client · chưa đăng nhập" : "Chưa cấu hình OAuth client"}</span>
        </div>

        {google.error && <div className="gerr">{google.error}</div>}

        {editCfg ? (
          <>
            <label>Client ID<input className="inp" autoFocus value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="xxxx.apps.googleusercontent.com" /></label>
            <label>Client secret<input className="inp" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="GOCSPX-..." /></label>
            <div className="row" style={{ gap: 10, marginTop: 4 }}>
              <button className="btnp big grow" disabled={!clientId.trim() || !clientSecret.trim() || busy} onClick={() => void saveCfg()}>
                {busy ? "Đang lưu…" : "Lưu cấu hình"}
              </button>
              {google.configured && <button className="btn2" onClick={() => setEditCfg(false)}>Hủy</button>}
            </div>
          </>
        ) : google.connected ? (
          <div className="row" style={{ gap: 10, marginTop: 4 }}>
            {confirmOut ? (
              <>
                <button className="btnbad grow" disabled={busy} onClick={() => void disconnect()}>Xác nhận ngắt kết nối</button>
                <button className="btn2" onClick={() => setConfirmOut(false)}>Hủy</button>
              </>
            ) : (
              <>
                <button className="btn2" onClick={() => setEditCfg(true)}>Đổi OAuth client</button>
                <div className="grow" />
                <button className="btnbad" onClick={() => setConfirmOut(true)}>Ngắt kết nối</button>
              </>
            )}
          </div>
        ) : (
          <div className="row" style={{ gap: 10, marginTop: 4 }}>
            <button className="btnp big grow" disabled={busy} onClick={() => void connect()}>
              <IconExternal size={15} />{busy ? "Đang mở trình duyệt…" : "Đăng nhập Google"}
            </button>
            <button className="btn2" onClick={() => setEditCfg(true)}>Sửa cấu hình</button>
          </div>
        )}
      </div>
    </div>
  );
}
