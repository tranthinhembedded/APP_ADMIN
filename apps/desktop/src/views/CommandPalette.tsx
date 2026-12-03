import { useEffect, useMemo, useState, type ReactNode } from "react";
import { STATUS_LABEL, type Doc, type ErrorLog, type FileInfo, type Issue, type Meeting, type Project } from "@app/shared";
import { IconBoard, IconDocs, IconErrors, IconFiles, IconMeetings, IconSearch } from "../icons";
import { fmtDateTime } from "../ui";

export interface SearchHit {
  id: string;
  group: string;
  title: string;
  meta?: string;
  key?: string;
  icon: ReactNode;
  run: () => void;
}

export function CommandPalette({
  projects, activeKey, issues, docs, files, errors, meetings,
  onSelectProject, onJumpIssue, onJumpDoc, onJumpFiles, onJumpError, onJumpMeeting, onClose,
}: {
  projects: Project[]; activeKey: string | null;
  issues: Issue[]; docs: Doc[]; files: FileInfo[]; errors: ErrorLog[]; meetings: Meeting[];
  onSelectProject: (key: string) => void;
  onJumpIssue: (id: number) => void;
  onJumpDoc: (id: number) => void;
  onJumpFiles: () => void;
  onJumpError: (id: number) => void;
  onJumpMeeting: (id: number) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);

  const hits = useMemo<SearchHit[]>(() => {
    const s = q.trim().toLowerCase();
    const match = (...parts: (string | null | undefined)[]) => !s || parts.some((p) => p && p.toLowerCase().includes(s));
    const out: SearchHit[] = [];

    for (const i of issues) {
      if (match(i.key, i.title, i.assignee, i.tag)) {
        out.push({
          id: `i-${i.id}`, group: "Việc trên Board", key: i.key, title: i.title,
          meta: [STATUS_LABEL[i.status], i.assignee].filter(Boolean).join(" · "),
          icon: <IconBoard size={15} />,
          run: () => { onJumpIssue(i.id); onClose(); },
        });
      }
    }
    for (const d of docs) {
      if (match(d.title, d.body)) {
        out.push({
          id: `d-${d.id}`, group: "Tài liệu", title: d.title,
          meta: `${d.updatedBy} · ${fmtDateTime(d.updatedAt)}`,
          icon: <IconDocs size={15} />,
          run: () => { onJumpDoc(d.id); onClose(); },
        });
      }
    }
    for (const e of errors) {
      if (match(e.key, e.title, e.symptom, e.cause)) {
        out.push({
          id: `e-${e.id}`, group: "Error log", key: e.key, title: e.title,
          meta: e.status === "open" ? "Đang mở" : "Đã xử lý",
          icon: <IconErrors size={15} />,
          run: () => { onJumpError(e.id); onClose(); },
        });
      }
    }
    for (const f of files) {
      if (match(f.name, f.uploadedBy)) {
        out.push({
          id: `f-${f.id}`, group: "File Drive", title: f.name,
          meta: `${f.uploadedBy} · ${fmtDateTime(f.createdAt)}`,
          icon: <IconFiles size={15} />,
          run: () => { onJumpFiles(); onClose(); },
        });
      }
    }
    for (const m of meetings) {
      if (match(m.title, m.attendees, m.notes)) {
        out.push({
          id: `m-${m.id}`, group: "Lịch họp", title: m.title,
          meta: fmtDateTime(m.startsAt),
          icon: <IconMeetings size={15} />,
          run: () => { onJumpMeeting(m.id); onClose(); },
        });
      }
    }
    if (projects.length > 1) {
      for (const p of projects) {
        if (p.key !== activeKey && match(p.key, p.name)) {
          out.push({
            id: `p-${p.id}`, group: "Chuyển dự án", key: p.key, title: p.name,
            icon: <IconBoard size={15} />,
            run: () => { onSelectProject(p.key); onClose(); },
          });
        }
      }
    }
    return out.slice(0, 30);
  }, [q, issues, docs, errors, files, meetings, projects, activeKey, onJumpIssue, onJumpDoc, onJumpError, onJumpFiles, onJumpMeeting, onSelectProject, onClose]);

  useEffect(() => { setIdx(0); }, [q]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); }
    if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(Math.max(0, hits.length - 1), i + 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
    if (e.key === "Enter" && hits[idx]) { e.preventDefault(); hits[idx].run(); }
  };

  let lastGroup = "";
  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmdbox" role="dialog" aria-label="Tìm kiếm nhanh" onKeyDown={onKeyDown}>
        <div className="cmdin">
          <IconSearch size={17} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm việc, tài liệu, lỗi, file, cuộc họp…" />
          <span className="kbd">Esc</span>
        </div>
        <div className="cmdlist">
          {hits.map((h, i) => {
            const showGroup = h.group !== lastGroup;
            lastGroup = h.group;
            return (
              <div key={h.id}>
                {showGroup && <div className="cmdgrp">{h.group}</div>}
                <button className={`cmdrow ${i === idx ? "on" : ""}`} style={{ width: "100%" }}
                  onMouseEnter={() => setIdx(i)} onClick={h.run}>
                  {h.icon}
                  {h.key && <span className="key">{h.key}</span>}
                  <span className="ell grow">{h.title}</span>
                  {h.meta && <span className="muted sm">{h.meta}</span>}
                </button>
              </div>
            );
          })}
          {!hits.length && <div className="empty-row">Không tìm thấy kết quả phù hợp cho “{q}”</div>}
        </div>
        <div className="cmdfoot">
          <span>↑↓ di chuyển</span>
          <span>Enter mở nhanh</span>
          <span>Esc đóng</span>
        </div>
      </div>
    </div>
  );
}
