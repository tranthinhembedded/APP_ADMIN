import { useMemo, useState, type ReactNode } from "react";
import { STATUS_LABEL, type Issue, type Project } from "@app/shared";
import { IconArrowLeft, IconArrowRight, IconPlus } from "../icons";
import { can } from "../api";
import { lateDays } from "../ui";

type Scale = "week" | "twoweeks" | "month";
const SCALE_LABEL: Record<Scale, string> = { week: "Tuần", twoweeks: "2 tuần", month: "Tháng" };
const WD = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const DAY = 86_400_000;

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const parse = (s: string) => new Date(s + "T00:00:00");
const dm = (d: Date) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
const monday = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; };

/** Khoảng ngày đang xem theo thang và độ lệch (bấm ← →). */
function range(scale: Scale, shift: number): Date[] {
  const today = new Date();
  let start: Date, n: number;
  if (scale === "month") {
    start = new Date(today.getFullYear(), today.getMonth() + shift, 1);
    n = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate();
  } else {
    n = scale === "week" ? 7 : 14;
    start = monday(today); start.setDate(start.getDate() + shift * n);
  }
  return Array.from({ length: n }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

// Màu thanh dịu mắt, có viền mảnh ánh sắc theo trạng thái: xám = cần làm, vàng = đang làm, blurple = chờ duyệt, xanh = xong, đỏ = trễ.
const BAR: Record<string, [string, string, string]> = {
  todo: ["rgba(148, 163, 184, 0.22)", "#E2E8F0", "rgba(148, 163, 184, 0.38)"],
  doing: ["rgba(240, 178, 50, 0.22)", "#FDE68A", "rgba(240, 178, 50, 0.45)"],
  review: ["rgba(88, 101, 242, 0.28)", "#DCE1FF", "rgba(88, 101, 242, 0.52)"],
  done: ["rgba(35, 165, 90, 0.24)", "#8CE8B2", "rgba(35, 165, 90, 0.46)"],
  late: ["rgba(242, 63, 67, 0.26)", "#FFC2C4", "rgba(242, 63, 67, 0.52)"],
};

export function TimelineView({ project, issues, selected, onSelect, onCreate, detail, viewSwitch, filterChip }: {
  project: Project; issues: Issue[]; selected: number | null; onSelect: (id: number | null) => void;
  onCreate: () => void; detail: ReactNode; viewSwitch: ReactNode; filterChip?: ReactNode;
}) {
  const [scale, setScale] = useState<Scale>("twoweeks");
  const [shift, setShift] = useState(0);
  const days = useMemo(() => range(scale, shift), [scale, shift]);
  const first = days[0], last = days[days.length - 1];
  const todayIdx = days.findIndex((d) => ymd(d) === ymd(new Date()));

  const dated = issues.filter((i) => i.startDate || i.dueDate)
    .sort((a, b) => (a.startDate ?? a.dueDate!).localeCompare(b.startDate ?? b.dueDate!) || a.id - b.id);
  const undated = issues.filter((i) => !i.startDate && !i.dueDate);
  const late = issues.filter((i) => lateDays(i) > 0).length;

  const bar = (i: Issue) => {
    const s = parse(i.startDate ?? i.dueDate!), e = parse(i.dueDate ?? i.startDate!);
    if (e < first || s > last) return null; // ngoài khoảng đang xem
    const a = Math.max(0, Math.round((s.getTime() - first.getTime()) / DAY));
    const b = Math.min(days.length - 1, Math.round((e.getTime() - first.getTime()) / DAY));
    const lt = lateDays(i);
    const [bg, fg, bd] = BAR[lt ? "late" : i.status];
    const pct = i.checkTotal ? ` ${Math.round((i.checkDone / i.checkTotal) * 100)} %` : "";
    const text = lt ? `Trễ ${lt} ngày` : `${STATUS_LABEL[i.status]}${i.status === "doing" ? pct : ""}`;
    return (
      <div className={`gbar ${i.id === selected ? "sel" : ""}`}
        style={{ left: `${(a / days.length) * 100}%`, width: `${((b - a + 1) / days.length) * 100}%`, background: bg, color: fg, borderColor: bd }}
        title={`${i.key} · ${i.title}`}>{text}</div>
    );
  };

  const row = (i: Issue, withBar: boolean) => (
    <div key={i.id} className={`grow2 click ${i.id === selected ? "on" : ""}`} onClick={() => onSelect(i.id === selected ? null : i.id)}>
      <div className="gname"><span className="key">{i.key}</span><span className="ell grow">{i.title}</span><span className="muted sm">{i.assignee ?? ""}</span></div>
      <div className="gcell">
        <div className="gdays" style={{ gridTemplateColumns: `repeat(${days.length}, 1fr)` }}>
          {days.map((d, k) => <div key={k} className={d.getDay() % 6 === 0 ? "we" : ""} />)}
        </div>
        {todayIdx >= 0 && <div className="tline" style={{ left: `${((todayIdx + 0.5) / days.length) * 100}%` }} />}
        {withBar && bar(i)}
      </div>
    </div>
  );

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>Timeline</b></div>
      <div className="ph">
        <div>
          <div className="row" style={{ gap: 10 }}><h2>Timeline</h2>{filterChip}</div>
          <div className="muted num">{dm(first)} – {dm(last)}/{last.getFullYear()} · {dated.length} việc có ngày{late ? ` · ${late} việc trễ` : ""}</div>
        </div>
        <div className="grow" />
        <div className="seg">
          <div className="click" onClick={() => setShift((x) => x - 1)} aria-label="Trước"><IconArrowLeft size={14} /></div>
          <div className={`click ${shift === 0 ? "on" : ""}`} onClick={() => setShift(0)}>Hôm nay</div>
          <div className="click" onClick={() => setShift((x) => x + 1)} aria-label="Sau"><IconArrowRight size={14} /></div>
        </div>
        <div className="seg">
          {(Object.keys(SCALE_LABEL) as Scale[]).map((s) => (
            <div key={s} className={`click ${scale === s ? "on" : ""}`} onClick={() => { setScale(s); setShift(0); }}>{SCALE_LABEL[s]}</div>
          ))}
        </div>
        {viewSwitch}
        <button className="btnp" disabled={!can("issue.edit")} onClick={onCreate}><IconPlus size={15} />Tạo việc</button>
      </div>
      <div className="split">
        <div className="gantt">
          <div className="grow2 ghead">
            <div className="gname muted">MÃ · VIỆC<span className="grow" />NGƯỜI</div>
            <div className="gdays" style={{ gridTemplateColumns: `repeat(${days.length}, 1fr)` }}>
              {days.map((d, k) => (
                <div key={k} className={`${d.getDay() % 6 === 0 ? "we" : ""} ${k === todayIdx ? "td" : ""}`}>
                  {days.length <= 14 && <>{WD[d.getDay()]}<br /></>}{d.getDate()}
                </div>
              ))}
            </div>
          </div>
          <div className="gbody">
            {dated.map((i) => row(i, true))}
            {undated.length > 0 && <div className="ggrp">CHƯA CÓ NGÀY</div>}
            {undated.map((i) => row(i, false))}
            {!issues.length && <div className="empty-row">Chưa có việc nào</div>}
          </div>
        </div>
        {detail}
      </div>
    </>
  );
}
