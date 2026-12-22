// Tìm toàn cục (Ctrl+K): việc, tài liệu, lỗi, file, liên kết, lịch họp, chat dự án, chat cá nhân/nhóm.
// Phạm vi do index.ts truyền vào (chỉ dự án mình vào được, cuộc trò chuyện mình là thành viên).
// PGlite không có unaccent nên đọc các cột chữ rồi so khớp không dấu trong JS; quy mô 2–3 người nên đủ nhanh.
import {
  chatSnippet, foldVi, SEARCH_PER_KIND, SEVERITY_LABEL, stripChatTokens, STATUS_LABEL,
  type ChatAttachment, type ErrorSeverity, type GlobalSearchHit, type IssueStatus,
} from "@app/shared";
import { matchFolded, messageSearchText } from "./chat.js";
import type { Db } from "./db.js";

export interface SearchScope {
  projects: { id: number; key: string; name: string }[];
  conversations: { id: number; title: string }[];
}

const iso = (d: Date | null) => (d ? new Date(d).toISOString() : undefined);
const oneLine = (s: string) => stripChatTokens(s).replace(/\s+/g, " ").trim();

/** Đoạn trích quanh chỗ khớp đầu tiên (không dấu), tối đa ~140 ký tự. */
function snippetAround(text: string, q: string): string {
  const flat = oneLine(text);
  if (flat.length <= 140) return flat;
  const first = foldVi(q).split(/\s+/).find(Boolean) ?? "";
  // foldVi giữ nguyên độ dài từng ký tự với tiếng Việt đã NFC nên vị trí khớp gần đúng với chữ gốc
  const at = first ? foldVi(flat).indexOf(first) : -1;
  const start = Math.max(0, at - 40);
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + 140)}${start + 140 < flat.length ? "…" : ""}`;
}

export async function globalSearch(db: Db, scope: SearchScope, q: string, limit: number): Promise<GlobalSearchHit[]> {
  const pids = scope.projects.map((p) => p.id);
  const proj = new Map(scope.projects.map((p) => [p.id, p]));
  const at = (pid: number) => ({ projectKey: proj.get(pid)?.key, projectName: proj.get(pid)?.name });
  const hit = matchFolded(q);
  const groups: GlobalSearchHit[][] = [];

  /** Lấy tối đa SEARCH_PER_KIND dòng khớp đầu tiên (rows đã sắp mới nhất trước). */
  const take = <R>(rows: R[], text: (r: R) => string, map: (r: R) => GlobalSearchHit) => {
    const out: GlobalSearchHit[] = [];
    for (const r of rows) {
      if (out.length >= SEARCH_PER_KIND) break;
      if (hit(text(r))) out.push(map(r));
    }
    groups.push(out);
  };

  if (pids.length) {
    const issues = (await db.query<{
      id: number; project_id: number; key: string; title: string; description: string; tag: string | null; assignee: string | null;
      status: IssueStatus; updated_at: Date;
    }>(
      `SELECT i.id, i.project_id, p.key || '-' || i.num AS key, i.title, i.description, i.tag, i.assignee, i.status, i.updated_at
       FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.project_id = ANY($1::int[]) ORDER BY i.updated_at DESC`, [pids])).rows;
    take(issues, (r) => `${r.key} ${r.title} ${r.description} ${r.tag ?? ""} ${r.assignee ?? ""}`, (r) => ({
      kind: "issue", id: r.id, ...at(r.project_id), key: r.key, title: r.title,
      snippet: r.description ? snippetAround(r.description, q) : undefined,
      meta: [STATUS_LABEL[r.status], r.assignee].filter(Boolean).join(" · "), createdAt: iso(r.updated_at),
    }));

    const docs = (await db.query<{ id: number; project_id: number; title: string; body: string; updated_at: Date }>(
      `SELECT id, project_id, title, body, updated_at FROM docs WHERE project_id = ANY($1::int[]) ORDER BY updated_at DESC`, [pids])).rows;
    take(docs, (r) => `${r.title} ${r.body}`, (r) => ({
      kind: "doc", id: r.id, ...at(r.project_id), title: r.title, snippet: r.body ? snippetAround(r.body, q) : undefined, createdAt: iso(r.updated_at),
    }));

    const errors = (await db.query<{
      id: number; project_id: number; key: string; title: string; symptom: string; cause: string; severity: ErrorSeverity; status: string; updated_at: Date;
    }>(
      `SELECT e.id, e.project_id, p.key || '-E' || e.num AS key, e.title, e.symptom, e.cause, e.severity, e.status, e.updated_at
       FROM error_logs e JOIN projects p ON p.id = e.project_id WHERE e.project_id = ANY($1::int[]) ORDER BY e.updated_at DESC`, [pids])).rows;
    take(errors, (r) => `${r.key} ${r.title} ${r.symptom} ${r.cause}`, (r) => ({
      kind: "error", id: r.id, ...at(r.project_id), key: r.key, title: r.title,
      snippet: r.symptom ? snippetAround(r.symptom, q) : r.cause ? snippetAround(r.cause, q) : undefined,
      meta: `${SEVERITY_LABEL[r.severity]} · ${r.status === "fixed" ? "Đã sửa" : "Chưa sửa"}`, createdAt: iso(r.updated_at),
    }));

    const files = (await db.query<{ id: number; project_id: number; name: string; uploaded_by: string; created_at: Date }>(
      `SELECT id, project_id, name, uploaded_by, created_at FROM files WHERE project_id = ANY($1::int[]) ORDER BY created_at DESC`, [pids])).rows;
    take(files, (r) => `${r.name} ${r.uploaded_by}`, (r) => ({
      kind: "file", id: r.id, ...at(r.project_id), title: r.name, meta: r.uploaded_by || undefined, createdAt: iso(r.created_at),
    }));

    const links = (await db.query<{ id: number; project_id: number; url: string; title: string; group_name: string; note: string; created_at: Date }>(
      `SELECT id, project_id, url, title, group_name, note, created_at FROM project_links WHERE project_id = ANY($1::int[]) ORDER BY pinned DESC, created_at DESC`, [pids])).rows;
    take(links, (r) => `${r.title} ${r.url} ${r.group_name} ${r.note}`, (r) => ({
      kind: "link", id: r.id, ...at(r.project_id), title: r.title, url: r.url,
      snippet: r.note ? snippetAround(r.note, q) : undefined, meta: r.group_name || new URL(r.url).hostname, createdAt: iso(r.created_at),
    }));

    const meetings = (await db.query<{
      id: number; project_id: number; title: string; location: string; attendees: string; notes: string; starts_at: Date;
    }>(
      `SELECT id, project_id, title, location, attendees, notes, starts_at FROM meetings WHERE project_id = ANY($1::int[]) ORDER BY starts_at DESC`, [pids])).rows;
    take(meetings, (r) => `${r.title} ${r.location} ${r.attendees} ${r.notes}`, (r) => ({
      kind: "meeting", id: r.id, ...at(r.project_id), title: r.title,
      snippet: r.notes ? snippetAround(r.notes, q) : undefined, meta: r.location || r.attendees || undefined, createdAt: iso(r.starts_at),
    }));

    const chat = (await db.query<{ id: number; project_id: number; sender: string; body: string; attachments: unknown; created_at: Date }>(
      `SELECT id, project_id, sender, body, attachments, created_at FROM chat_messages
       WHERE project_id = ANY($1::int[]) ORDER BY id DESC`, [pids])).rows;
    take(chat, messageSearchText, (r) => ({
      kind: "chat", id: r.id, ...at(r.project_id), title: r.sender,
      snippet: r.body.trim() ? snippetAround(r.body, q) : chatSnippet("", r.attachments as ChatAttachment[]), createdAt: iso(r.created_at),
    }));
  }

  const cids = scope.conversations.map((c) => c.id);
  if (cids.length) {
    const convTitle = new Map(scope.conversations.map((c) => [c.id, c.title]));
    const dm = (await db.query<{ id: number; conversation_id: number; sender: string; body: string; attachments: unknown; created_at: Date }>(
      `SELECT id, conversation_id, sender, body, attachments, created_at FROM chat_messages
       WHERE conversation_id = ANY($1::int[]) ORDER BY id DESC`, [cids])).rows;
    take(dm, messageSearchText, (r) => ({
      kind: "dm", id: r.id, conversationId: r.conversation_id, conversationTitle: convTitle.get(r.conversation_id), title: r.sender,
      snippet: r.body.trim() ? snippetAround(r.body, q) : chatSnippet("", r.attachments as ChatAttachment[]), createdAt: iso(r.created_at),
    }));
  }

  // Chia đều theo lượt giữa các nhóm để một nhóm không chiếm hết `limit`.
  const out: GlobalSearchHit[] = [];
  for (let i = 0; out.length < limit && groups.some((g) => i < g.length); i++) {
    for (const g of groups) if (i < g.length && out.length < limit) out.push(g[i]);
  }
  // Trả gom theo nhóm (đúng thứ tự nhóm ở trên) để giao diện chia mục dễ.
  const order = ["issue", "doc", "error", "file", "link", "meeting", "chat", "dm"];
  return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}
