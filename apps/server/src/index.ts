import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_PORT, ISSUE_STATUSES, type HealthInfo, type IssuePatch, type NewIssue, type ServerEvent } from "@app/shared";
import { createIssue, listIssues, listProjects, openDb, seedIfEmpty, updateIssue } from "./db.js";
import { Backup } from "./backup.js";

// App desktop truyền phiên bản của nó vào; chạy riêng (dev) thì là "dev".
const VERSION = process.env.APP_VERSION ?? "dev";
const PORT = Number(process.env.APP_PORT ?? DEFAULT_PORT);
const HOST = process.env.APP_HOST ?? "0.0.0.0"; // 0.0.0.0 để máy khác trong LAN kết nối được
const DATA_DIR = resolve(process.env.APP_DATA_DIR ?? "data");
const BACKUP_DIR = process.env.APP_BACKUP_DIR?.trim() || null; // trống = tắt sao lưu
const BACKUP_EVERY_MIN = Number(process.env.APP_BACKUP_EVERY_MIN ?? 30);
const BACKUP_KEEP = Number(process.env.APP_BACKUP_KEEP ?? 30);

const t0 = performance.now();
mkdirSync(DATA_DIR, { recursive: true });
const db = await openDb(DATA_DIR);
const seeded = await seedIfEmpty(db);
const tDb = performance.now();

const app = Fastify({ logger: { level: process.env.APP_LOG ?? "info" } });
await app.register(cors, { origin: true, methods: ["GET", "POST", "PATCH", "DELETE"] });
await app.register(websocket);

// ---- realtime ----
const clients = new Set<WebSocket>();
const send = (ws: WebSocket, ev: ServerEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(ev));
const broadcast = (ev: ServerEvent) => clients.forEach((ws) => send(ws, ev));

// ---- sao lưu: lúc mở, định kỳ nếu có thay đổi, và lúc tắt ----
const backup = new Backup(db, BACKUP_DIR, BACKUP_KEEP, (b) => broadcast({ type: "backup", backup: b }));
void backup.run("khởi động");
const backupTimer = setInterval(() => { if (backup.dirty) void backup.run("định kỳ"); }, BACKUP_EVERY_MIN * 60_000);
const changed = () => { backup.dirty = true; };

app.get("/ws", { websocket: true }, (socket) => {
  clients.add(socket);
  send(socket, { type: "hello", online: clients.size, backup: backup.info });
  broadcast({ type: "presence", online: clients.size });
  socket.on("close", () => {
    clients.delete(socket);
    broadcast({ type: "presence", online: clients.size });
  });
});

// ---- API ----
const startedAt = new Date().toISOString();
app.get("/api/health", async (): Promise<HealthInfo> => ({ ok: true, version: VERSION, startedAt, db: "pglite", online: clients.size, backup: backup.info }));
app.post("/api/backup", async () => { await backup.run("thủ công"); return backup.info; });

app.get("/api/projects", async () => listProjects(db));

app.get<{ Params: { key: string } }>("/api/projects/:key/issues", async (req) => listIssues(db, req.params.key));

app.post<{ Params: { key: string }; Body: NewIssue }>("/api/projects/:key/issues", async (req, reply) => {
  const b = req.body ?? ({} as NewIssue);
  if (typeof b.title !== "string" || !b.title.trim()) return reply.code(400).send({ error: "Thiếu tiêu đề" });
  if (b.status && !ISSUE_STATUSES.includes(b.status)) return reply.code(400).send({ error: "Trạng thái không hợp lệ" });
  const issue = await createIssue(db, req.params.key, { ...b, title: b.title.trim() });
  if (!issue) return reply.code(404).send({ error: "Không có dự án" });
  changed();
  broadcast({ type: "issue.upserted", issue });
  return reply.code(201).send(issue);
});

app.patch<{ Params: { id: string }; Body: IssuePatch }>("/api/issues/:id", async (req, reply) => {
  const p = req.body ?? {};
  if (p.status && !ISSUE_STATUSES.includes(p.status)) return reply.code(400).send({ error: "Trạng thái không hợp lệ" });
  const issue = await updateIssue(db, Number(req.params.id), p);
  if (!issue) return reply.code(404).send({ error: "Không có việc này" });
  changed();
  broadcast({ type: "issue.upserted", issue });
  return issue;
});

// ---- tắt gọn: đóng DB để không hỏng dữ liệu ----
let closing = false;
async function shutdown(sig: string) {
  if (closing) return;
  closing = true;
  app.log.info(`Nhận ${sig}, đang tắt server`);
  clearInterval(backupTimer);
  await app.close();
  if (backup.dirty) await backup.run("tắt app");
  await db.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
// App desktop đóng stdin khi thoát: server tắt theo.
if (process.env.APP_EXIT_ON_STDIN_CLOSE === "1") process.stdin.on("end", () => void shutdown("stdin-close")).resume();

await app.listen({ port: PORT, host: HOST });
app.log.info(`READY port=${PORT} db=${Math.round(tDb - t0)}ms total=${Math.round(performance.now() - t0)}ms seeded=${seeded}`);
