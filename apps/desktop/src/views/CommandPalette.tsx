import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  STATUS_LABEL, foldVi,
  type Doc, type ErrorLog, type FileInfo, type GlobalSearchHit, type Issue, type Meeting, type Project, type ProjectLink,
} from "@app/shared";
import { globalSearch } from "../api";
import { IconBoard, IconChat, IconDocs, IconErrors, IconExternal, IconFiles, IconMeetings, IconSearch, IconUsers } from "../icons";
import { fmtDateTime } from "../ui";

export interface SearchHit {
  id: string;
  group: string;
  title: string;
  snippet?: string;
  meta?: string;
  key?: string;
  projKey?: string;
  icon: ReactNode;
  run: () => void;
}

const GROUP_LABEL: Record<GlobalSearchHit["kind"], string> = {
  issue: "Việc trên Board",
  doc: "Tài liệu",
  error: "Error log",
  file: "File Drive",
  link: "Liên kết",
  meeting: "Lịch họp",
  chat: "Chat nhóm dự án",
  dm: "Chat cá nhân / nhóm riêng",
};

const KIND_ICON: Record<GlobalSearchHit["kind"], ReactNode> = {
  issue: <IconBoard size={15} />,
  doc: <IconDocs size={15} />,
  error: <IconErrors size={15} />,
  file: <IconFiles size={15} />,
  link: <IconExternal size={15} />,
  meeting: <IconMeetings size={15} />,
  chat: <IconChat size={15} />,
  dm: <IconUsers size={15} />,
};

export function CommandPalette({
  base, projects, activeKey, issues, docs, files, links, errors, meetings,
  onSelectProject, onJumpIssue, onJumpDoc, onJumpFiles, onJumpLink, onJumpError, onJumpMeeting, onJumpChat, onJumpConv, onClose,
}: {
  base: string;
  projects: Project[]; activeKey: string | null;
  issues: Issue[]; docs: Doc[]; files: FileInfo[]; links: ProjectLink[]; errors: ErrorLog[]; meetings: Meeting[];
  onSelectProject: (key: string) => void;
  onJumpIssue: (id: number, projectKey?: string) => void;
  onJumpDoc: (id: number, projectKey?: string) => void;
  onJumpFiles: (projectKey?: string) => void;
  onJumpLink: (id: number, projectKey?: string) => void;
  onJumpError: (id: number, projectKey?: string) => void;
  onJumpMeeting: (id: number, projectKey?: string) => void;
  onJumpChat: (projectKey: string) => void;
  onJumpConv: (conversationId: number) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const [remote, setRemote] = useState<GlobalSearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);

  // Khi có từ khóa -> gọi GET /api/search tìm không dấu xuyên mọi dự án & cả Chat/DM.
  useEffect(() => {
    const clean = q.trim();
    if (!clean) { setRemote(null); setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    const t = window.setTimeout(() => {
      globalSearch(base, clean, 48)
        .then((res) => { if (!cancelled) setRemote(res.hits); })
        .catch(() => { if (!cancelled) setRemote(null); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 150);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, [base, q]);

  const localHits = useMemo<SearchHit[]>(() => {
    const s = foldVi(q.trim());
    const match = (...parts: (string | null | undefined)[]) => !s || parts.some((p) => p && foldVi(p).includes(s));
    const out: SearchHit[] = [];

    for (const i of issues) {
      if (match(i.key, i.title, i.description, i.assignee, i.tag)) {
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
    for (const l of links) {
      if (match(l.title, l.url, l.group, l.note)) {
        out.push({
          id: `l-${l.id}`, group: "Liên kết", title: l.title,
          meta: l.group || l.url,
          icon: <IconExternal size={15} />,
          run: () => { onJumpLink(l.id); onClose(); },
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
  }, [q, issues, docs, errors, files, links, meetings, projects, activeKey, onJumpIssue, onJumpDoc, onJumpError, onJumpFiles, onJumpLink, onJumpMeeting, onSelectProject, onClose]);

  const hits = useMemo<SearchHit[]>(() => {
    if (!q.trim() || remote === null) return localHits;
    const out: SearchHit[] = [];
    const f = foldVi(q.trim());
    for (const p of projects) {
      if (foldVi(`${p.key} ${p.name}`).includes(f)) {
        out.push({
          id: `p-${p.id}`, group: "Dự án", key: p.key, title: p.name,
          icon: <IconBoard size={15} />,
          run: () => { onSelectProject(p.key); onClose(); },
        });
      }
    }
    for (const h of remote) {
      const id = `r-${h.kind}-${h.id}`;
      const projKey = h.projectKey;
      const run = () => {
        if (h.kind === "issue") onJumpIssue(h.id, projKey);
        else if (h.kind === "doc") onJumpDoc(h.id, projKey);
        else if (h.kind === "error") onJumpError(h.id, projKey);
        else if (h.kind === "file") onJumpFiles(projKey);
        else if (h.kind === "link") onJumpLink(h.id, projKey);
        else if (h.kind === "meeting") onJumpMeeting(h.id, projKey);
        else if (h.kind === "chat" && projKey) onJumpChat(projKey);
        else if (h.kind === "dm" && h.conversationId != null) onJumpConv(h.conversationId);
        onClose();
      };
      const metaParts = [
        h.kind === "dm" ? h.conversationTitle : (h.projectKey && !h.key ? h.projectKey : undefined),
        h.meta,
        h.createdAt && (h.kind === "chat" || h.kind === "dm") ? fmtDateTime(h.createdAt) : undefined,
      ].filter(Boolean);
      out.push({
        id,
        group: GROUP_LABEL[h.kind],
        key: h.key,
        projKey: h.projectKey,
        title: h.kind === "chat" || h.kind === "dm" ? `${h.title}: ${h.snippet ?? ""}` : h.title,
        snippet: h.kind !== "chat" && h.kind !== "dm" ? h.snippet : undefined,
        meta: metaParts.join(" · "),
        icon: KIND_ICON[h.kind],
        run,
      });
    }
    return out;
  }, [q, remote, localHits, projects, onSelectProject, onJumpIssue, onJumpDoc, onJumpError, onJumpFiles, onJumpLink, onJumpMeeting, onJumpChat, onJumpConv, onClose]);

  useEffect(() => { setIdx(0); }, [q, remote]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); onClose(); }
    if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(Math.max(0, hits.length - 1), i + 1)); }
    if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
    if (e.key === "Enter" && hits[idx]) { e.preventDefault(); hits[idx].run(); }
  };

  let lastGroup = "";
  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmdbox" role="dialog" aria-label="Tìm kiếm nhanh toàn cục" onKeyDown={onKeyDown}>
        <div className="cmdin">
          <IconSearch size={17} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm xuyên mọi dự án & Chat (hỗ trợ gõ không dấu)…" />
          {loading && <span className="muted sm">Đang tìm…</span>}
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
                  {h.key ? <span className="key">{h.key}</span> : h.projKey ? <span className="my-proj sm">{h.projKey}</span> : null}
                  <div className="cmd-main ell grow">
                    <span className="ell">{h.title}</span>
                    {h.snippet && <span className="cmd-snip ell">{h.snippet}</span>}
                  </div>
                  {h.meta && <span className="muted sm cmd-meta">{h.meta}</span>}
                </button>
              </div>
            );
          })}
          {!hits.length && !loading && <div className="empty-row">Không tìm thấy kết quả phù hợp cho “{q}”</div>}
        </div>
        <div className="cmdfoot">
          <span>↑↓ di chuyển</span>
          <span>Enter mở nhanh</span>
          <span>Tìm xuyên mọi dự án + Chat</span>
          <span>Esc đóng</span>
        </div>
      </div>
    </div>
  );
}
