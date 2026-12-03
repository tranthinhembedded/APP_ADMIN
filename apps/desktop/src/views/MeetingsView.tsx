import { useEffect, useMemo, useState } from "react";
import {
  MEETING_LOCATION_MAX, MEETING_MODES, MEETING_MODE_LABEL,
  type Meeting, type MeetingMode, type MeetingPatch, type NewMeeting, type Project,
} from "@app/shared";
import { IconArrowLeft, IconArrowRight, IconExternal, IconMapPin, IconPlus, IconTrash, IconVideo } from "../icons";
import { STATUS_PILL, TONE_PILL, fmtTime } from "../ui";

const H0 = 7, H1 = 20; // khung giờ hiển thị
const WD = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const DUR = [15, 30, 45, 60, 90, 120];
const z = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
const monday = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };
const NEW_MEET = "https://meet.google.com/new";

export function MeetingsView({ project, meetings, me, focusId, onCreate, onPatch, onDelete, onOpen }: {
  project: Project; meetings: Meeting[]; me: string; focusId?: number | null;
  onCreate: (m: NewMeeting) => Promise<Meeting | null>;
  onPatch: (id: number, p: MeetingPatch) => void;
  onDelete: (id: number) => void;
  onOpen: (url: string) => void;
}) {
  const [shift, setShift] = useState(0);
  const [selId, setSelId] = useState<number | null>(focusId ?? null);
  const [draft, setDraft] = useState<{ date: string; time: string } | null>(null);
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

  const openNew = (d?: Date, hour?: number) => {
    const base = d ?? new Date();
    const h = hour ?? Math.min(H1 - 1, Math.max(H0, new Date().getHours() + 1));
    setSelId(null);
    setDraft({ date: ymd(base), time: `${z(h)}:00` });
  };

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
        <div className="seg">
          <div className="click" onClick={() => setShift((x) => x - 1)} aria-label="Tuần trước"><IconArrowLeft size={14} /></div>
          <div className={`click ${shift === 0 ? "on" : ""}`} onClick={() => setShift(0)}>Tuần này</div>
          <div className="click" onClick={() => setShift((x) => x + 1)} aria-label="Tuần sau"><IconArrowRight size={14} /></div>
        </div>
        <button className="btnp" onClick={() => openNew()}><IconPlus size={15} />Lên lịch họp</button>
      </div>
      <div className="split">
        <div className="cal">
          <div className="calhead">
            <div />
            {days.map((d, i) => (
              <div key={i} className={ymd(d) === ymd(now) ? "td" : ""}>{WD[i]} {d.getDate()}/{d.getMonth() + 1}</div>
            ))}
          </div>
          <div className="calbody">
            <div className="hours">{Array.from({ length: H1 - H0 }, (_, i) => <div key={i}>{z(H0 + i)}:00</div>)}</div>
            {days.map((d, di) => (
              <div key={di} className={`calday ${di >= 5 ? "we" : ""}`}>
                {Array.from({ length: H1 - H0 }, (_, i) => <div key={i} className="slot click" onClick={() => openNew(d, H0 + i)} />)}
                {inWeek.filter((m) => ymd(new Date(m.startsAt)) === ymd(d)).map((m) => {
                  const t = new Date(m.startsAt);
                  const top = ((t.getHours() + t.getMinutes() / 60 - H0) / (H1 - H0)) * 100;
                  const past = t.getTime() + m.minutes * 60_000 < Date.now();
                  const inPerson = m.mode === "in_person";
                  return (
                    <div key={m.id}
                      className={`mblock click ${inPerson ? "inperson" : ""} ${m.id === selId ? "on" : ""} ${past ? "past" : ""}`}
                      style={{ top: `${Math.max(0, top)}%`, height: `${Math.max(3.6, (m.minutes / 60 / (H1 - H0)) * 100)}%` }}
                      title={`${fmtTime(m.startsAt)} · ${MEETING_MODE_LABEL[m.mode]}${inPerson && m.location ? ` · ${m.location}` : ""} · ${m.title}`}
                      onClick={(e) => { e.stopPropagation(); setDraft(null); setSelId(m.id); }}>
                      <div className="row" style={{ gap: 4 }}>
                        {inPerson ? <IconMapPin size={11} /> : <IconVideo size={11} />}
                        <b className="num">{fmtTime(m.startsAt)}</b>
                      </div>
                      <div className="wrap" style={{ fontSize: 11.5, lineHeight: 1.28 }}>{m.title}</div>
                    </div>
                  );
                })}
                {ymd(d) === ymd(now) && nowTop >= 0 && nowTop <= 100 && <div className="nowline" style={{ top: `${nowTop}%` }} />}
              </div>
            ))}
          </div>
        </div>
        <aside className="detail idetail">
          {draft ? <NewMeetingForm draft={draft} onOpen={onOpen} onCancel={() => setDraft(null)}
            onSubmit={async (m) => { const r = await onCreate(m); if (r) { setDraft(null); setSelId(r.id); } }} />
            : sel ? <MeetingDetail key={sel.id} m={sel} me={me} onPatch={(p) => onPatch(sel.id, p)} onDelete={() => { onDelete(sel.id); setSelId(null); }} onOpen={onOpen} />
            : <UpcomingList list={upcoming} onPick={(id) => { setSelId(id); const m = meetings.find((x) => x.id === id); if (m) setShift(Math.floor((monday(new Date(m.startsAt)).getTime() - monday(new Date()).getTime()) / (7 * 86_400_000))); }} />}
        </aside>
      </div>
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

function UpcomingList({ list, onPick }: { list: Meeting[]; onPick: (id: number) => void }) {
  return (
    <div className="dcard">
      <b>Sắp tới</b>
      {list.slice(0, 8).map((m) => {
        const t = new Date(m.startsAt);
        return (
          <div key={m.id} className="upc click" onClick={() => onPick(m.id)}>
            <div className="row" style={{ gap: 6, marginBottom: 3 }}>
              <span className="muted sm num">{WD[(t.getDay() + 6) % 7]} {t.getDate()}/{t.getMonth() + 1} · {fmtTime(m.startsAt)} · {m.minutes} phút</span>
              <div className="grow" />
              <ModePill mode={m.mode} />
            </div>
            <div className="wrap" style={{ fontWeight: 500 }}>{m.title}</div>
            {m.mode === "in_person" && m.location && <div className="muted sm ell" style={{ marginTop: 2 }}>{m.location}</div>}
          </div>
        );
      })}
      {!list.length && <div className="muted">Chưa có cuộc họp sắp tới</div>}
    </div>
  );
}

function MeetLink({ value, onChange, onOpen }: { value: string; onChange: (v: string) => void; onOpen: (u: string) => void }) {
  return (
    <div className="row" style={{ gap: 8 }}>
      <input className="inp grow" value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://meet.google.com/abc-defg-hij" />
      <button className="btn2" type="button" onClick={() => onOpen(NEW_MEET)} title="Mở Google Meet tạo phòng mới, copy link dán vào ô bên trái">
        <IconExternal size={14} />Tạo link
      </button>
    </div>
  );
}

function NewMeetingForm({ draft, onSubmit, onCancel, onOpen }: {
  draft: { date: string; time: string }; onSubmit: (m: NewMeeting) => void; onCancel: () => void; onOpen: (u: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [date, setDate] = useState(draft.date);
  const [time, setTime] = useState(draft.time);
  const [minutes, setMinutes] = useState(30);
  const [attendees, setAttendees] = useState("");
  const [mode, setMode] = useState<MeetingMode>("in_person");
  const [meetUrl, setMeetUrl] = useState("");
  const [location, setLocation] = useState("");
  useEffect(() => { setDate(draft.date); setTime(draft.time); }, [draft]);
  const urlOk = mode === "in_person" || !meetUrl || meetUrl.startsWith("https://");
  const ok = title.trim() && date && time && urlOk;
  return (
    <div className="dcard dform0">
      <b>Lên lịch họp</b>
      <label>Tên cuộc họp<input className="inp" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="VD: Họp tiến độ tuần 49" /></label>
      <div className="row" style={{ gap: 8 }}>
        <label className="grow">Ngày<input type="date" className="inp" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label>Giờ<input type="time" className="inp" value={time} onChange={(e) => setTime(e.target.value)} /></label>
      </div>
      <label>Hình thức họp<ModePicker value={mode} onChange={setMode} /></label>
      {mode === "in_person" ? (
        <label>Địa điểm<input className="inp" value={location} maxLength={MEETING_LOCATION_MAX} onChange={(e) => setLocation(e.target.value)} placeholder="VD: Phòng họp tầng 2, Xưởng lắp ráp" /></label>
      ) : (
        <label>Link Google Meet<MeetLink value={meetUrl} onChange={setMeetUrl} onOpen={onOpen} /></label>
      )}
      <label>Thời lượng<div className="sevpick durpick">{DUR.map((d) => (
        <button key={d} type="button" className={minutes === d ? "on" : ""} onClick={() => setMinutes(d)}>{d} phút</button>
      ))}</div></label>
      <label>Người tham gia<input className="inp" value={attendees} onChange={(e) => setAttendees(e.target.value)} placeholder="VD: Thịnh, An, Châu" /></label>
      <div className="row" style={{ gap: 10 }}>
        <button className="btnp big grow" disabled={!ok}
          onClick={() => onSubmit({
            title: title.trim(),
            startsAt: new Date(`${date}T${time}:00`).toISOString(),
            minutes,
            attendees: attendees.trim(),
            mode,
            meetUrl: mode === "meet" ? meetUrl.trim() : "",
            location: mode === "in_person" ? location.trim() : "",
          })}>Lên lịch</button>
        <button className="btn2" type="button" onClick={onCancel}>Hủy</button>
      </div>
    </div>
  );
}

function MeetingDetail({ m, me, onPatch, onDelete, onOpen }: {
  m: Meeting; me: string; onPatch: (p: MeetingPatch) => void; onDelete: () => void; onOpen: (u: string) => void;
}) {
  const [notes, setNotes] = useState(m.notes);
  const [url, setUrl] = useState(m.meetUrl);
  const [loc, setLoc] = useState(m.location);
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
  return (
    <div className="dcard dform0">
      <div className="row" style={{ gap: 6 }}>
        <span className="pill" style={status.style}>{status.label}</span>
        <ModePill mode={m.mode} />
        <div className="grow" />
        <span className="muted sm">{m.createdBy === me ? "Bạn" : m.createdBy} tạo</span>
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
      ) : (
        m.meetUrl
          ? <button className="btng big" onClick={() => onOpen(m.meetUrl)}><IconVideo size={17} />Vào Google Meet</button>
          : <label>Link Google Meet<MeetLink value={url} onChange={setUrl} onOpen={onOpen} />
              {url.startsWith("https://") && <button className="btn2" onClick={() => onPatch({ meetUrl: url.trim() })}>Lưu link</button>}</label>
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
