import Fastify, { LogController, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { createReadStream, createWriteStream, mkdirSync, renameSync, statSync, unlinkSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";
import {
  CHAT_MAX_LEN, CHAT_PAGE, CONVERSATION_KINDS, CONVERSATION_NAME_MAX, GROUP_MAX_MEMBERS, DEFAULT_PORT, MEETING_LOCATION_MAX, MEETING_MODES, ERROR_SEVERITIES, FILE_NAME_HEADER, ISSUE_STATUSES, MAX_FILE_MB, PROJECT_KEY_RE, USER_HEADER,
  type NewChatMessage, type NewConversation, type ConversationPatch, type ConversationInfo, type DocPatch, type GoogleClientConfig, type Meeting, type MeetingResult, type MeetingPatch, type NewMeeting, type NewProject,
  type ChecklistPatch, type ErrorPatch, type HealthInfo, type IssuePatch, type NewErrorLog, type NewIssue, type ServerEvent,
} from "@app/shared";
import { createIssue, createProject, getIssue, listIssues, listProjects, openDb, seedIfEmpty, updateIssue } from "./db.js";
import {
  addFile, createDoc, createMeeting, deleteDoc, deleteFileRow, deleteMeeting, getDoc, getFile, getMeeting, listDocs, listFiles,
  listMeetings, projectId, setMeetingUrl, updateDoc, updateMeeting,
} from "./content.js";
import { addActivity, createError, getError, listActivity, listErrors, updateError } from "./logs.js";
import { Backup } from "./backup.js";
import { addCheck, deleteCheck, getCheck, listChecklist, updateCheck } from "./checklist.js";
import { addMessage, deleteMessage, getMessage, listMessages } from "./chat.js";
import {
  addConversationMessage, addMembers, createGroup, dropIfEmpty, getConversation, getConversationMessage, getMember, isMember,
  listConversationMessages, listConversations, listMembers, markRead, openDirect, removeMembers, renameGroup, touchMember, unknownMembers,
} from "./conversations.js";
import { Google, GoogleError, googleDirFor } from "./google.js";

// App desktop truyền phiên bản của nó vào; chạy riêng (dev) thì là "dev".
const VERSION = process.env.APP_VERSION ?? "dev";
const PORT = Number(process.env.APP_PORT ?? DEFAULT_PORT);
const HOST = process.env.APP_HOST ?? "0.0.0.0"; // 0.0.0.0 để máy khác trong LAN kết nối được
const DATA_DIR = resolve(process.env.APP_DATA_DIR ?? "data");
const BACKUP_DIR = process.env.APP_BACKUP_DIR?.trim() || null; // trống = tắt sao lưu
const BACKUP_EVERY_MIN = Number(process.env.APP_BACKUP_EVERY_MIN ?? 30);
const BACKUP_KEEP = Number(process.env.APP_BACKUP_KEEP ?? 30);
// File dự án: mặc định nằm cạnh thư mục sao lưu (cùng Google Drive), không có thì trong thư mục dữ liệu.
const FILES_DIR = resolve(process.env.APP_FILES_DIR?.trim()
  || (BACKUP_DIR ? join(dirname(resolve(BACKUP_DIR)), "APP_ADMIN_FILES") : join(DATA_DIR, "files")));

const t0 = performance.now();
mkdirSync(DATA_DIR, { recursive: true });
const db = await openDb(DATA_DIR);
const seeded = await seedIfEmpty(db);
const tDb = performance.now();

// Không ghi log từng yêu cầu (khoảng 420 byte mỗi lần, ghi đĩa liên tục); lỗi và sự kiện chính vẫn ghi.
// Cần soi từng yêu cầu thì đặt APP_LOG_REQUESTS=1.
const app = Fastify({
  logger: { level: process.env.APP_LOG ?? "info" },
  logController: new LogController({ disableRequestLogging: process.env.APP_LOG_REQUESTS !== "1" }),
});
await app.register(cors, { origin: true, methods: ["GET", "POST", "PATCH", "DELETE"], exposedHeaders: ["content-disposition"] });
// Tải file lên: nhận luồng thô, ghi thẳng xuống đĩa, không giữ cả file trong RAM.
app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));
await app.register(websocket);

// ---- realtime ----
const clients = new Set<WebSocket>();
const clientUser = new Map<WebSocket, string>(); // máy nào đang đăng nhập tên gì (từ /ws?user=)
const send = (ws: WebSocket, ev: ServerEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(ev));
const broadcast = (ev: ServerEvent) => clients.forEach((ws) => send(ws, ev));
/** Chỉ gửi tới máy của những người trong danh sách (sự kiện trò chuyện riêng). */
const sendTo = (names: Iterable<string>, ev: ServerEvent) => {
  const want = new Set(names);
  clientUser.forEach((u, ws) => { if (want.has(u)) send(ws, ev); });
};
const onlineUsers = () => new Set(clientUser.values());
const presence = (): ServerEvent => ({ type: "presence", online: clients.size, users: [...onlineUsers()].sort() });

// ---- sao lưu: lúc mở, định kỳ nếu có thay đổi, và lúc tắt ----
const backup = new Backup(db, BACKUP_DIR, BACKUP_KEEP, (b) => broadcast({ type: "backup", backup: b }));
// Sao lưu lúc mở app chặn server khoảng 0,4 s: hoãn 60 s để app tải dữ liệu lần đầu cho nhanh.
// Tắt app trước lúc đó thì sao lưu ngay khi tắt.
const STARTUP_BACKUP_DELAY_SEC = Number(process.env.APP_STARTUP_BACKUP_DELAY_SEC ?? 60);
let startupBackupPending = true;
const startupBackup = setTimeout(() => { startupBackupPending = false; void backup.run("khởi động"); }, STARTUP_BACKUP_DELAY_SEC * 1000);
const backupTimer = setInterval(() => { if (backup.dirty) void backup.run("định kỳ"); }, BACKUP_EVERY_MIN * 60_000);
const changed = () => { backup.dirty = true; };

// ---- Google: token nằm cạnh thư mục DB trên trạm chủ, ngoài bản sao lưu ----
const GOOGLE_DIR = resolve(process.env.APP_GOOGLE_DIR?.trim() || googleDirFor(DATA_DIR));
const google = new Google(GOOGLE_DIR, (g) => broadcast({ type: "google", google: g }));

// ---- ai thao tác: app gửi tên qua header; ghi nhật ký rồi đẩy realtime ----
const actorOf = (req: FastifyRequest) => {
  const h = req.headers[USER_HEADER];
  try { return decodeURIComponent(String(h ?? "")).trim().slice(0, 60) || "Không rõ"; } catch { return "Không rõ"; }
};
const log = async (...args: Parameters<typeof addActivity> extends [unknown, ...infer R] ? R : never) => {
  const activity = await addActivity(db, ...args);
  broadcast({ type: "activity.added", activity });
};

const cleanName = (v: unknown) => {
  try { return decodeURIComponent(String(v ?? "")).trim().slice(0, 60); } catch { return ""; }
};
app.get<{ Querystring: { user?: string } }>("/ws", { websocket: true }, (socket, req) => {
  clients.add(socket);
  const user = cleanName(req.query.user);
  if (user) clientUser.set(socket, user);
  send(socket, { type: "hello", online: clients.size, backup: backup.info, users: [...onlineUsers()].sort() });
  send(socket, { type: "google", google: google.status });
  broadcast(presence());
  if (user) {
    void touchMember(db, user).then(async (added) => {
      if (!added) return;
      changed();
      const member = await getMember(db, user, onlineUsers());
      if (member) broadcast({ type: "member.added", member });
    }).catch(() => {});
  }
  socket.on("close", () => {
    clients.delete(socket);
    clientUser.delete(socket);
    if (user) void touchMember(db, user).catch(() => {});
    broadcast(presence());
  });
});

// ---- API ----
const startedAt = new Date().toISOString();
app.get("/api/health", async (): Promise<HealthInfo> => ({
  ok: true, version: VERSION, startedAt, db: "pglite", online: clients.size, backup: backup.info, filesDir: FILES_DIR,
}));
app.post("/api/backup", async () => { await backup.run("thủ công"); return backup.info; });

app.get("/api/projects", async () => listProjects(db));

app.post<{ Body: NewProject }>("/api/projects", async (req, reply) => {
  const key = String(req.body?.key ?? "").trim().toUpperCase();
  const name = String(req.body?.name ?? "").trim();
  if (!PROJECT_KEY_RE.test(key)) return reply.code(400).send({ error: "Mã dự án 2–6 ký tự, chữ in hoa hoặc số, bắt đầu bằng chữ" });
  if (!name) return reply.code(400).send({ error: "Thiếu tên dự án" });
  const project = await createProject(db, key, name.slice(0, 120));
  if (!project) return reply.code(409).send({ error: `Mã ${key} đã có` });
  changed();
  broadcast({ type: "project.created", project });
  await log(project.id, actorOf(req), "project.created", project.key, { title: project.name });
  return reply.code(201).send(project);
});

app.get<{ Params: { key: string } }>("/api/projects/:key/issues", async (req) => listIssues(db, req.params.key));

app.post<{ Params: { key: string }; Body: NewIssue }>("/api/projects/:key/issues", async (req, reply) => {
  const b = req.body ?? ({} as NewIssue);
  if (typeof b.title !== "string" || !b.title.trim()) return reply.code(400).send({ error: "Thiếu tiêu đề" });
  if (b.status && !ISSUE_STATUSES.includes(b.status)) return reply.code(400).send({ error: "Trạng thái không hợp lệ" });
  const issue = await createIssue(db, req.params.key, { ...b, title: b.title.trim() });
  if (!issue) return reply.code(404).send({ error: "Không có dự án" });
  changed();
  broadcast({ type: "issue.upserted", issue });
  await log(issue.projectId, actorOf(req), "issue.created", issue.key, { title: issue.title });
  return reply.code(201).send(issue);
});

app.patch<{ Params: { id: string }; Body: IssuePatch }>("/api/issues/:id", async (req, reply) => {
  const p = req.body ?? {};
  if (p.status && !ISSUE_STATUSES.includes(p.status)) return reply.code(400).send({ error: "Trạng thái không hợp lệ" });
  const before = await getIssue(db, Number(req.params.id));
  const issue = await updateIssue(db, Number(req.params.id), p);
  if (!before || !issue) return reply.code(404).send({ error: "Không có việc này" });
  changed();
  broadcast({ type: "issue.upserted", issue });
  if (before.status !== issue.status) {
    await log(issue.projectId, actorOf(req), "issue.moved", issue.key, { title: issue.title, from: before.status, to: issue.status });
  }
  const fields = (["title", "assignee", "tag", "startDate", "dueDate"] as const).filter((f) => p[f] !== undefined && p[f] !== before[f]);
  if (fields.length) await log(issue.projectId, actorOf(req), "issue.updated", issue.key, { title: issue.title, fields });
  return issue;
});

// ---- checklist việc con ----
app.get<{ Params: { id: string } }>("/api/issues/:id/checklist", async (req) => listChecklist(db, Number(req.params.id)));

/** Sau mỗi thay đổi: đẩy danh sách mới + số đếm trên thẻ việc, ghi nhật ký. */
async function checklistChanged(req: FastifyRequest, issueId: number, action: "check.added" | "check.done" | "check.undone" | "check.removed", item: string) {
  const issue = await getIssue(db, issueId);
  if (!issue) return;
  changed();
  broadcast({ type: "checklist.changed", issueId, items: await listChecklist(db, issueId) });
  broadcast({ type: "issue.upserted", issue });
  await log(issue.projectId, actorOf(req), action, issue.key, { title: issue.title, item });
}

app.post<{ Params: { id: string }; Body: { text?: string } }>("/api/issues/:id/checklist", async (req, reply) => {
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text) return reply.code(400).send({ error: "Thiếu nội dung việc con" });
  const issueId = Number(req.params.id);
  if (!(await getIssue(db, issueId))) return reply.code(404).send({ error: "Không có việc này" });
  const item = await addCheck(db, issueId, text);
  await checklistChanged(req, issueId, "check.added", item.text);
  return reply.code(201).send(item);
});

app.patch<{ Params: { id: string }; Body: ChecklistPatch }>("/api/checklist/:id", async (req, reply) => {
  const p = req.body ?? {};
  if (p.text !== undefined && (typeof p.text !== "string" || !p.text.trim())) return reply.code(400).send({ error: "Nội dung trống" });
  const before = await getCheck(db, Number(req.params.id));
  if (!before) return reply.code(404).send({ error: "Không có việc con này" });
  const item = await updateCheck(db, before.id, { ...p, text: p.text?.trim() }, actorOf(req));
  if (!item) return reply.code(404).send({ error: "Không có việc con này" });
  if (before.done !== item.done) await checklistChanged(req, item.issueId, item.done ? "check.done" : "check.undone", item.text);
  else {
    changed();
    broadcast({ type: "checklist.changed", issueId: item.issueId, items: await listChecklist(db, item.issueId) });
  }
  return item;
});

app.delete<{ Params: { id: string } }>("/api/checklist/:id", async (req, reply) => {
  const item = await deleteCheck(db, Number(req.params.id));
  if (!item) return reply.code(404).send({ error: "Không có việc con này" });
  await checklistChanged(req, item.issueId, "check.removed", item.text);
  return item;
});

// ---- tài liệu ----
app.get<{ Params: { key: string } }>("/api/projects/:key/docs", async (req) => listDocs(db, req.params.key));

app.post<{ Params: { key: string }; Body: { title?: string; body?: string } }>("/api/projects/:key/docs", async (req, reply) => {
  const title = String(req.body?.title ?? "").trim();
  if (!title) return reply.code(400).send({ error: "Thiếu tiêu đề tài liệu" });
  const doc = await createDoc(db, req.params.key, title, String(req.body?.body ?? ""), actorOf(req));
  if (!doc) return reply.code(404).send({ error: "Không có dự án" });
  changed();
  broadcast({ type: "doc.upserted", doc });
  await log(doc.projectId, actorOf(req), "doc.created", null, { title: doc.title });
  return reply.code(201).send(doc);
});

app.patch<{ Params: { id: string }; Body: DocPatch }>("/api/docs/:id", async (req, reply) => {
  const p = req.body ?? {};
  if (p.title !== undefined && !String(p.title).trim()) return reply.code(400).send({ error: "Tiêu đề trống" });
  const before = await getDoc(db, Number(req.params.id));
  if (!before) return reply.code(404).send({ error: "Không có tài liệu này" });
  const doc = await updateDoc(db, before.id, { title: p.title?.trim(), body: p.body }, actorOf(req));
  if (!doc) return reply.code(404).send({ error: "Không có tài liệu này" });
  changed();
  broadcast({ type: "doc.upserted", doc });
  // Gõ liên tục sẽ lưu nhiều lần: cùng người sửa trong 10 phút chỉ ghi nhật ký một lần.
  const quiet = before.updatedBy === doc.updatedBy && Date.now() - new Date(before.updatedAt).getTime() < 10 * 60_000;
  if (!quiet || p.title !== undefined) await log(doc.projectId, actorOf(req), "doc.updated", null, { title: doc.title });
  return doc;
});

app.delete<{ Params: { id: string } }>("/api/docs/:id", async (req, reply) => {
  const doc = await deleteDoc(db, Number(req.params.id));
  if (!doc) return reply.code(404).send({ error: "Không có tài liệu này" });
  changed();
  broadcast({ type: "doc.deleted", id: doc.id, projectId: doc.projectId });
  await log(doc.projectId, actorOf(req), "doc.deleted", null, { title: doc.title });
  return doc;
});

// ---- file: lưu trong thư mục Google Drive của trạm chủ ----
const safeName = (n: string) => n.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^\.+/, "_").slice(0, 180) || "file";
const stamp = () => { // giờ máy trạm chủ, VD 20261203-185527
  const d = new Date(), z = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
};

app.get<{ Params: { key: string } }>("/api/projects/:key/files", async (req) => listFiles(db, req.params.key));

app.post<{ Params: { key: string } }>("/api/projects/:key/files", async (req, reply) => {
  let name = "";
  try { name = decodeURIComponent(String(req.headers[FILE_NAME_HEADER] ?? "")).trim(); } catch { /* tên hỏng */ }
  if (!name) return reply.code(400).send({ error: "Thiếu tên file" });
  const pid = await projectId(db, req.params.key);
  if (pid == null) return reply.code(404).send({ error: "Không có dự án" });
  const rel = join(req.params.key, `${stamp()}_${safeName(name)}`);
  const full = join(FILES_DIR, rel);
  mkdirSync(dirname(full), { recursive: true });
  const max = MAX_FILE_MB * 1024 * 1024;
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _e, cb) { size += chunk.length; cb(size > max ? new Error(`File quá ${MAX_FILE_MB} MB`) : null, chunk); },
  });
  try {
    await pipeline(req.body as Readable, counter, createWriteStream(full + ".tmp"));
    renameSync(full + ".tmp", full);
  } catch (e) {
    try { unlinkSync(full + ".tmp"); } catch { /* đã xóa */ }
    const code = (e as NodeJS.ErrnoException).code;
    return reply.code(code ? 500 : 413).send({ error: code ? `Không ghi được vào ${FILES_DIR} (${code})` : (e as Error).message });
  }
  const file = await addFile(db, pid, name, rel, size, actorOf(req));
  changed();
  broadcast({ type: "file.added", file });
  await log(pid, actorOf(req), "file.uploaded", null, { title: name });
  return reply.code(201).send(file);
});

app.get<{ Params: { id: string } }>("/api/files/:id/download", async (req, reply) => {
  const f = await getFile(db, Number(req.params.id));
  const full = f && join(FILES_DIR, f.stored);
  if (!f || !full || !existsSync(full)) return reply.code(404).send({ error: "Không thấy file trên trạm chủ" });
  reply.header("content-type", "application/octet-stream");
  reply.header("content-length", statSync(full).size);
  reply.header("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  return reply.send(createReadStream(full));
});

// Xóa: chuyển file vào thư mục _DA_XOA (Google Drive vẫn giữ), không xóa hẳn.
app.delete<{ Params: { id: string } }>("/api/files/:id", async (req, reply) => {
  const f = await getFile(db, Number(req.params.id));
  if (!f) return reply.code(404).send({ error: "Không có file này" });
  const full = join(FILES_DIR, f.stored);
  if (existsSync(full)) {
    const to = join(FILES_DIR, "_DA_XOA", f.stored);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(full, to);
  }
  await deleteFileRow(db, f.id);
  changed();
  broadcast({ type: "file.deleted", id: f.id, projectId: f.projectId });
  await log(f.projectId, actorOf(req), "file.deleted", null, { title: f.name });
  return { ok: true };
});

// ---- lịch họp ----
const meetingError = (m: Partial<NewMeeting>, partial: boolean): string | null => {
  if ((!partial || m.title !== undefined) && !String(m.title ?? "").trim()) return "Thiếu tên cuộc họp";
  if ((!partial || m.startsAt !== undefined) && Number.isNaN(Date.parse(String(m.startsAt)))) return "Giờ họp không hợp lệ";
  if ((!partial || m.minutes !== undefined) && !(Number(m.minutes) >= 5 && Number(m.minutes) <= 600)) return "Thời lượng 5–600 phút";
  if (m.meetUrl && !/^https:\/\//.test(m.meetUrl)) return "Link họp phải bắt đầu bằng https://";
  if (m.mode !== undefined && !MEETING_MODES.includes(m.mode)) return "Hình thức họp không hợp lệ";
  if (m.location !== undefined && (typeof m.location !== "string" || m.location.length > MEETING_LOCATION_MAX)) {
    return `Địa điểm tối đa ${MEETING_LOCATION_MAX} ký tự`;
  }
  return null;
};

app.get<{ Params: { key: string } }>("/api/projects/:key/meetings", async (req) => listMeetings(db, req.params.key));

app.post<{ Params: { key: string }; Body: NewMeeting }>("/api/projects/:key/meetings", async (req, reply) => {
  const b = req.body ?? ({} as NewMeeting);
  const err = meetingError(b, false);
  if (err) return reply.code(400).send({ error: err });
  let meeting = await createMeeting(db, req.params.key,
    { ...b, title: b.title.trim(), minutes: Number(b.minutes), location: b.location?.trim() }, actorOf(req));
  if (!meeting) return reply.code(404).send({ error: "Không có dự án" });
  // Họp Google Meet mà chưa có link: server tự tạo phòng. Google lỗi thì cuộc họp vẫn lưu, kèm báo lỗi.
  let googleError: string | undefined;
  if (meeting.mode === "meet" && !meeting.meetUrl) {
    const r = await attachMeet(meeting);
    meeting = r.meeting; googleError = r.googleError;
  }
  changed();
  broadcast({ type: "meeting.upserted", meeting });
  await log(meeting.projectId, actorOf(req), "meeting.created", null, { title: meeting.title, to: meeting.startsAt });
  return reply.code(201).send({ ...meeting, googleError } satisfies MeetingResult);
});

app.patch<{ Params: { id: string }; Body: MeetingPatch }>("/api/meetings/:id", async (req, reply) => {
  const p = req.body ?? {};
  const err = meetingError(p, true);
  if (err) return reply.code(400).send({ error: err });
  const meeting = await updateMeeting(db, Number(req.params.id),
    { ...p, title: p.title?.trim(), minutes: p.minutes === undefined ? undefined : Number(p.minutes), location: p.location?.trim() });
  if (!meeting) return reply.code(404).send({ error: "Không có cuộc họp này" });
  changed();
  broadcast({ type: "meeting.upserted", meeting });
  if (p.title !== undefined || p.startsAt !== undefined || p.minutes !== undefined || p.mode !== undefined || p.location !== undefined) {
    await log(meeting.projectId, actorOf(req), "meeting.updated", null, { title: meeting.title, to: meeting.startsAt });
  }
  return meeting;
});

/** Tạo phòng Meet cho cuộc họp đã có (VD: lúc tạo chưa kết nối Google). */
app.post<{ Params: { id: string } }>("/api/meetings/:id/meet", async (req, reply) => {
  const m = await getMeeting(db, Number(req.params.id));
  if (!m) return reply.code(404).send({ error: "Không có cuộc họp này" });
  if (m.mode !== "meet") return reply.code(400).send({ error: "Cuộc họp trực tiếp không cần phòng Meet" });
  if (m.meetUrl) return reply.code(409).send({ error: "Cuộc họp đã có link Meet" });
  const r = await attachMeet(m);
  if (r.googleError) return reply.code(502).send({ error: r.googleError });
  changed();
  broadcast({ type: "meeting.upserted", meeting: r.meeting });
  await log(m.projectId, actorOf(req), "meeting.updated", null, { title: m.title, to: m.startsAt });
  return r.meeting;
});

app.delete<{ Params: { id: string } }>("/api/meetings/:id", async (req, reply) => {
  const m = await deleteMeeting(db, Number(req.params.id));
  if (!m) return reply.code(404).send({ error: "Không có cuộc họp này" });
  changed();
  broadcast({ type: "meeting.deleted", id: m.id, projectId: m.projectId });
  await log(m.projectId, actorOf(req), "meeting.deleted", null, { title: m.title, to: m.startsAt });
  return m;
});

// ---- Google: kết nối 1 lần trên trạm chủ ----
// Chỉ tạo phòng Meet và lưu link; không tạo sự kiện Google Calendar (lịch còn có việc ngoài công việc).
async function attachMeet(m: Meeting): Promise<{ meeting: Meeting; googleError?: string }> {
  try {
    const r = await google.createSpace();
    return { meeting: (await setMeetingUrl(db, m.id, r.meetUrl)) ?? m };
  } catch (e) {
    return { meeting: m, googleError: e instanceof GoogleError ? e.message : `Lỗi gọi Google: ${(e as Error).message}` };
  }
}

// Chỉ app trên chính máy trạm chủ được nhập Client secret, kết nối, ngắt Google.
// Chặn cả trang web lạ mở trên máy trạm chủ gọi vào (kiểm tra Origin).
const APP_ORIGIN = /^(tauri:\/\/localhost|https?:\/\/tauri\.localhost|http:\/\/localhost:1420)$/;
const LOCAL_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const hostOnly = (req: FastifyRequest): string | null => {
  if (!LOCAL_IPS.has(req.ip)) return "Chỉ làm được trên máy trạm chủ";
  const o = req.headers.origin;
  if (o && !APP_ORIGIN.test(o)) return "Nguồn gọi không hợp lệ";
  return null;
};
const callbackUrl = () => `http://127.0.0.1:${PORT}/api/google/callback`;
const page = (ok: boolean, msg: string) => `<!doctype html><html lang="vi"><meta charset="utf-8"><title>APP ADMIN – Google</title>
<body style="font:16px system-ui;background:#0d1215;color:#e7eef2;display:grid;place-items:center;height:90vh">
<div style="text-align:center"><h2 style="color:${ok ? "#3ec46d" : "#ef5350"}">${ok ? "ĐÃ KẾT NỐI GOOGLE" : "KẾT NỐI GOOGLE LỖI"}</h2>
<p>${msg.replace(/[<>&]/g, "")}</p><p style="color:#8a99a3">Có thể đóng tab này và quay lại APP ADMIN.</p></div></body></html>`;

app.get("/api/google/status", async () => google.current());

app.put<{ Body: GoogleClientConfig }>("/api/google/config", async (req, reply) => {
  const deny = hostOnly(req);
  if (deny) return reply.code(403).send({ error: deny });
  const clientId = String(req.body?.clientId ?? "").trim();
  const clientSecret = String(req.body?.clientSecret ?? "").trim();
  if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) return reply.code(400).send({ error: "Client ID phải có dạng ….apps.googleusercontent.com" });
  if (clientSecret.length < 8) return reply.code(400).send({ error: "Thiếu Client secret" });
  google.saveClient({ clientId, clientSecret });
  return google.status;
});

/** POST: trả link đăng nhập để app mở trình duyệt. GET: chuyển thẳng sang Google (mở bằng trình duyệt trên trạm chủ). */
const connect = (req: FastifyRequest): { url?: string; error?: string; code: number } => {
  const deny = hostOnly(req);
  if (deny) return { error: deny, code: 403 };
  try { return { url: google.authUrl(callbackUrl()), code: 200 }; } catch (e) { return { error: (e as Error).message, code: 400 }; }
};
app.post("/api/google/connect", async (req, reply) => {
  const r = connect(req);
  return r.url ? { url: r.url } : reply.code(r.code).send({ error: r.error });
});
app.get("/api/google/connect", async (req, reply) => {
  const r = connect(req);
  return r.url ? reply.redirect(r.url) : reply.code(r.code).type("text/html").send(page(false, r.error!));
});

app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/google/callback", async (req, reply) => {
  reply.type("text/html");
  if (!LOCAL_IPS.has(req.ip)) return reply.code(403).send(page(false, "Chỉ làm được trên máy trạm chủ"));
  const { code, state, error } = req.query;
  if (error) return page(false, error === "access_denied" ? "Anh/chị đã bấm Hủy trên trang Google" : `Google báo: ${error}`);
  if (!code || !state) return reply.code(400).send(page(false, "Thiếu mã đăng nhập từ Google"));
  try {
    await google.finish(code, state);
    return page(true, `Tài khoản ${google.status.email ?? ""}. Từ giờ tạo cuộc họp Google Meet sẽ tự có phòng. App không đụng tới Google Calendar.`);
  } catch (e) {
    return reply.code(400).send(page(false, (e as Error).message));
  }
});

app.post("/api/google/disconnect", async (req, reply) => {
  const deny = hostOnly(req);
  if (deny) return reply.code(403).send({ error: deny });
  await google.disconnect();
  return google.status;
});

// ---- chat ----
// Không ghi nhật ký hoạt động cho tin nhắn để nhật ký khỏi bị ngập.
app.get<{ Params: { key: string }; Querystring: { before?: string; limit?: string } }>("/api/projects/:key/messages", async (req) => {
  const before = Number(req.query.before);
  return listMessages(db, req.params.key, Number.isInteger(before) && before > 0 ? before : null, Number(req.query.limit ?? CHAT_PAGE) || CHAT_PAGE);
});

app.post<{ Params: { key: string }; Body: NewChatMessage }>("/api/projects/:key/messages", async (req, reply) => {
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (!body) return reply.code(400).send({ error: "Tin nhắn trống" });
  if (body.length > CHAT_MAX_LEN) return reply.code(400).send({ error: `Tin nhắn quá ${CHAT_MAX_LEN} ký tự` });
  const pid = await projectId(db, req.params.key);
  if (pid == null) return reply.code(404).send({ error: "Không có dự án" });
  const replyToId = req.body?.replyToId == null ? null : Number(req.body.replyToId);
  if (replyToId != null && (await getMessage(db, replyToId))?.projectId !== pid) {
    return reply.code(400).send({ error: "Tin được trả lời không có hoặc đã bị xóa" });
  }
  const message = await addMessage(db, pid, actorOf(req), body, replyToId);
  changed();
  broadcast({ type: "chat.added", message });
  return reply.code(201).send(message);
});

app.delete<{ Params: { id: string } }>("/api/messages/:id", async (req, reply) => {
  const m = await getMessage(db, Number(req.params.id));
  if (!m) {
    // tin trong cuộc trò chuyện nhóm/cá nhân
    const c = await getConversationMessage(db, Number(req.params.id));
    if (!c) return reply.code(404).send({ error: "Không có tin nhắn này" });
    const me = actorOf(req);
    if (c.sender !== me) return reply.code(403).send({ error: "Chỉ xóa được tin của mình" });
    const conv = await getConversation(db, c.conversationId);
    await deleteMessage(db, c.id);
    changed();
    sendTo(conv?.members ?? [me], { type: "dm.deleted", id: c.id, conversationId: c.conversationId });
    return { ok: true };
  }
  if (m.sender !== actorOf(req)) return reply.code(403).send({ error: "Chỉ xóa được tin của mình" });
  await deleteMessage(db, m.id);
  changed();
  broadcast({ type: "chat.deleted", id: m.id, projectId: m.projectId });
  return { ok: true };
});

// ---- trò chuyện kiểu Teams: nhóm, cá nhân ----
// Chưa có đăng nhập: "mình" là tên gửi kèm request. Không ghi nhật ký hoạt động cho trò chuyện riêng.
app.get("/api/members", async () => listMembers(db, onlineUsers()));

app.get("/api/conversations", async (req) => listConversations(db, actorOf(req)));

/** Đọc danh sách tên từ body: bỏ trống, bỏ trùng, cắt 60 ký tự. */
const nameList = (v: unknown): string[] | null =>
  Array.isArray(v) && v.every((x) => typeof x === "string") ? [...new Set(v.map((x) => x.trim().slice(0, 60)).filter(Boolean))] : null;
const groupName = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");

app.post<{ Body: NewConversation }>("/api/conversations", async (req, reply) => {
  const me = actorOf(req);
  if (me === "Không rõ") return reply.code(400).send({ error: "Máy chưa đặt tên người dùng" });
  const kind = req.body?.kind;
  if (!CONVERSATION_KINDS.includes(kind)) return reply.code(400).send({ error: "Loại trò chuyện không hợp lệ" });
  const list = nameList(req.body?.members);
  if (!list) return reply.code(400).send({ error: "Danh sách thành viên không hợp lệ" });
  const others = list.filter((n) => n !== me);
  const unknown = await unknownMembers(db, others);
  if (unknown.length) return reply.code(400).send({ error: `Không có thành viên: ${unknown.join(", ")}` });
  if (kind === "direct") {
    if (others.length !== 1) return reply.code(400).send({ error: "Chat cá nhân cần đúng 1 người khác" });
    const { conversation, created } = await openDirect(db, me, others[0]);
    if (created) { changed(); sendTo(conversation.members, { type: "conversation.upserted", conversation }); }
    return reply.code(created ? 201 : 200).send(conversation);
  }
  const name = groupName(req.body?.name);
  if (!name) return reply.code(400).send({ error: "Nhóm cần có tên" });
  if (name.length > CONVERSATION_NAME_MAX) return reply.code(400).send({ error: `Tên nhóm quá ${CONVERSATION_NAME_MAX} ký tự` });
  if (others.length < 2) return reply.code(400).send({ error: "Nhóm cần từ 2 người khác trở lên; 1 người thì dùng chat cá nhân" });
  if (others.length + 1 > GROUP_MAX_MEMBERS) return reply.code(400).send({ error: `Nhóm tối đa ${GROUP_MAX_MEMBERS} người` });
  const conversation = await createGroup(db, me, name, others);
  changed();
  sendTo(conversation.members, { type: "conversation.upserted", conversation });
  return reply.code(201).send(conversation);
});

/** Lấy cuộc trò chuyện và kiểm mình có trong đó. */
type Mine = { ok: true; conv: ConversationInfo } | { ok: false; code: number; error: string };
const myConversation = async (req: FastifyRequest<{ Params: { id: string } }>): Promise<Mine> => {
  const conv = await getConversation(db, Number(req.params.id));
  if (!conv) return { ok: false, code: 404, error: "Không có cuộc trò chuyện này" };
  if (!conv.members.includes(actorOf(req))) return { ok: false, code: 403, error: "Bạn không ở trong cuộc trò chuyện này" };
  return { ok: true, conv };
};

app.patch<{ Params: { id: string }; Body: ConversationPatch }>("/api/conversations/:id", async (req, reply) => {
  const r = await myConversation(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const before = r.conv;
  if (before.kind !== "group") return reply.code(400).send({ error: "Chỉ đổi được nhóm, chat cá nhân giữ nguyên" });
  const b = req.body ?? {};
  const name = b.name === undefined ? null : groupName(b.name);
  if (name !== null && (!name || name.length > CONVERSATION_NAME_MAX)) return reply.code(400).send({ error: `Tên nhóm 1–${CONVERSATION_NAME_MAX} ký tự` });
  const add = b.addMembers === undefined ? [] : nameList(b.addMembers);
  const remove = b.removeMembers === undefined ? [] : nameList(b.removeMembers);
  if (!add || !remove) return reply.code(400).send({ error: "Danh sách thành viên không hợp lệ" });
  const unknown = await unknownMembers(db, add);
  if (unknown.length) return reply.code(400).send({ error: `Không có thành viên: ${unknown.join(", ")}` });
  const adding = add.filter((n) => !before.members.includes(n));
  const removing = remove.filter((n) => before.members.includes(n));
  if (before.members.length + adding.length - removing.length > GROUP_MAX_MEMBERS) return reply.code(400).send({ error: `Nhóm tối đa ${GROUP_MAX_MEMBERS} người` });
  if (name !== null) await renameGroup(db, before.id, name);
  if (adding.length) await addMembers(db, before.id, adding);
  if (removing.length) await removeMembers(db, before.id, removing);
  changed();
  if (removing.length) sendTo(removing, { type: "conversation.removed", id: before.id });
  if (await dropIfEmpty(db, before.id)) return { ok: true, removed: true };
  const conversation = (await getConversation(db, before.id))!;
  sendTo(conversation.members, { type: "conversation.upserted", conversation });
  return conversation;
});

app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string } }>("/api/conversations/:id/messages", async (req, reply) => {
  const r = await myConversation(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const before = Number(req.query.before);
  return listConversationMessages(db, r.conv.id, Number.isInteger(before) && before > 0 ? before : null, Number(req.query.limit ?? CHAT_PAGE) || CHAT_PAGE);
});

app.post<{ Params: { id: string }; Body: NewChatMessage }>("/api/conversations/:id/messages", async (req, reply) => {
  const r = await myConversation(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (!body) return reply.code(400).send({ error: "Tin nhắn trống" });
  if (body.length > CHAT_MAX_LEN) return reply.code(400).send({ error: `Tin nhắn quá ${CHAT_MAX_LEN} ký tự` });
  const replyToId = req.body?.replyToId == null ? null : Number(req.body.replyToId);
  if (replyToId != null && (await getConversationMessage(db, replyToId))?.conversationId !== r.conv.id) {
    return reply.code(400).send({ error: "Tin được trả lời không có hoặc đã bị xóa" });
  }
  const me = actorOf(req);
  const message = await addConversationMessage(db, r.conv.id, me, body, replyToId);
  await markRead(db, r.conv.id, me, message.id); // tin mình gửi coi như đã đọc
  changed();
  sendTo(r.conv.members, { type: "dm.added", message });
  return reply.code(201).send(message);
});

app.post<{ Params: { id: string }; Body: { lastId?: number } }>("/api/conversations/:id/read", async (req, reply) => {
  const r = await myConversation(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const lastId = Number(req.body?.lastId);
  if (!Number.isInteger(lastId) || lastId < 0) return reply.code(400).send({ error: "lastId không hợp lệ" });
  const me = actorOf(req);
  const lastReadId = await markRead(db, r.conv.id, me, lastId);
  sendTo([me], { type: "conversation.read", id: r.conv.id, lastReadId });
  return { id: r.conv.id, lastReadId };
});

// ---- error log ----
app.get<{ Params: { key: string } }>("/api/projects/:key/errors", async (req) => listErrors(db, req.params.key));

app.post<{ Params: { key: string }; Body: NewErrorLog }>("/api/projects/:key/errors", async (req, reply) => {
  const b = req.body ?? ({} as NewErrorLog);
  if (typeof b.title !== "string" || !b.title.trim()) return reply.code(400).send({ error: "Thiếu tiêu đề lỗi" });
  if (b.severity && !ERROR_SEVERITIES.includes(b.severity)) return reply.code(400).send({ error: "Mức độ không hợp lệ" });
  const error = await createError(db, req.params.key, { ...b, title: b.title.trim() }, actorOf(req));
  if (!error) return reply.code(404).send({ error: "Không có dự án" });
  changed();
  broadcast({ type: "error.upserted", error });
  await log(error.projectId, actorOf(req), "error.created", error.key, { title: error.title, to: error.severity });
  return reply.code(201).send(error);
});

app.patch<{ Params: { id: string }; Body: ErrorPatch }>("/api/errors/:id", async (req, reply) => {
  const p = req.body ?? {};
  if (p.severity && !ERROR_SEVERITIES.includes(p.severity)) return reply.code(400).send({ error: "Mức độ không hợp lệ" });
  if (p.status && p.status !== "open" && p.status !== "fixed") return reply.code(400).send({ error: "Trạng thái không hợp lệ" });
  const before = await getError(db, Number(req.params.id));
  const error = await updateError(db, Number(req.params.id), p);
  if (!before || !error) return reply.code(404).send({ error: "Không có lỗi này" });
  changed();
  broadcast({ type: "error.upserted", error });
  const fields = (["title", "symptom", "cause", "fix", "severity", "issueKey"] as const).filter((f) => p[f] !== undefined && p[f] !== before[f]);
  if (fields.length) await log(error.projectId, actorOf(req), "error.updated", error.key, { title: error.title, fields });
  if (before.status !== error.status) {
    await log(error.projectId, actorOf(req), error.status === "fixed" ? "error.fixed" : "error.reopened", error.key, { title: error.title });
  }
  return error;
});

// ---- nhật ký hoạt động ----
app.get<{ Params: { key: string }; Querystring: { limit?: string } }>("/api/projects/:key/activity",
  async (req) => listActivity(db, req.params.key, Number(req.query.limit ?? 200)));

// ---- tắt gọn: đóng DB để không hỏng dữ liệu ----
let closing = false;
async function shutdown(sig: string) {
  if (closing) return;
  closing = true;
  app.log.info(`Nhận ${sig}, đang tắt server`);
  clearInterval(backupTimer);
  clearTimeout(startupBackup);
  await app.close();
  if (backup.dirty || startupBackupPending) await backup.run("tắt app");
  await db.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
// App desktop đóng stdin khi thoát: server tắt theo.
if (process.env.APP_EXIT_ON_STDIN_CLOSE === "1") process.stdin.on("end", () => void shutdown("stdin-close")).resume();

await app.listen({ port: PORT, host: HOST });
app.log.info(`READY port=${PORT} db=${Math.round(tDb - t0)}ms total=${Math.round(performance.now() - t0)}ms seeded=${seeded}`);
