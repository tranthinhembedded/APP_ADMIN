import Fastify, { LogController, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import type { WebSocket } from "ws";
import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, existsSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";
import {
  CHAT_FILE_MAX_MB, CHAT_MAX_LEN, CHAT_MIME_HEADER, CHAT_PAGE, chatSnippet, DOC_MAX_DEPTH, FILE_FOLDER_HEADER, ISSUE_DESC_MAX, MEETING_MODE_LABEL, NOTIFICATION_PAGE, parseAssignees, STATUS_LABEL, type NewIssueComment, COMMIT_PAGE, REPO_DESC_MAX, REPO_NAME_RE, CONVERSATION_KINDS, CONVERSATION_NAME_MAX, GROUP_MAX_MEMBERS, DEFAULT_PORT, MEETING_LOCATION_MAX, MEETING_MODES, ERROR_SEVERITIES, FILE_NAME_HEADER, ISSUE_STATUSES, MAX_FILE_MB, PROJECT_KEY_RE,
  MAX_UPDATE_MB, UPDATE_NOTES_HEADER, UPDATE_VERSION_HEADER,
  PIN_MAX, PIN_MIN, PIN_RE, TOKEN_HEADER, TOKEN_QUERY,
  type AuthError, type AuthFailReason, type AuthLogin, type AuthMe, type AuthSession, type PinChange, type PinReset,
  ALL_PERMS, cleanPerms, permLabel, type Permission, type PermsUpdate,
  type AppUpdateInfo, type DailyTaskList, type DailyTaskPatch, type NewDailyTask, type UpdatePackageFile, type UpdatePlatform, type UpdateStatus,
  type NewChatMessage, type NewRepo, type RepoPatch, type IssueCode, type NewConversation, type ConversationPatch, type ConversationInfo, type DocPatch, type GoogleClientConfig, type Meeting, type MeetingResult, type MeetingPatch, type NewMeeting, type NewProject,
  type ChecklistPatch, type ErrorPatch, type HealthInfo, type IssuePatch, type NewErrorLog, type NewIssue, type ServerEvent,
  BOARD_IMAGE_MAX_MB, BOARD_TITLE_MAX, DOC_IMAGE_MAX_MB, type DocImage, type BoardPatch, type ClientEvent,
  MAIL_BODY_MAX_KB, MAIL_RECIPIENTS_MAX, MAIL_SUBJECT_MAX, type MailPatch,
  hasAssignee, SEARCH_LIMIT, SEARCH_LIMIT_MAX, type ChatMessageEdit, type ChatMessagePin, type GlobalSearchResult, type MyIssue,
  type PushStatus, type PushSubscriptionInput, type LinkPatch, type NewLink,
} from "@app/shared";
import {
  createIssue, createProject, deleteIssue, deleteProject, getIssue, getProjectById, getProjectByKey, listIssues, listIssuesOfProjects, listProjects,
  listProjectSubtree, openDb, patchProjectMembers, seedIfEmpty, updateIssue,
} from "./db.js";
import {
  addFile, createDoc, createMeeting, deleteDoc, deleteFileRow, deleteMeeting, getDoc, getFile, getMeeting, listDocs, listDocVersions, listFiles,
  listMeetings, listProjectDocsById, projectId, restoreDocVersion, setMeetingUrl, updateDoc, updateFileFolder, updateMeeting,
} from "./content.js";
import { addActivity, createError, deleteError, getError, listActivity, listErrors, updateError } from "./logs.js";
import { deleteTrashItem, listTrash, restoreTrashItem, saveDocToTrash, saveIssueToTrash } from "./trash.js";
import { Backup } from "./backup.js";
import { addCheck, deleteCheck, getCheck, listChecklist, updateCheck } from "./checklist.js";
import {
  addChatUpload, addMessage, deleteMessage, editMessageBody, findChatUploadScope, findMessageScope, getChatUpload, getMessage, isChatImageMime,
  listMessages, listPinnedMessages, resolveChatAttachments, searchMessages, setMessagePinned,
} from "./chat.js";
import { globalSearch } from "./search.js";
import { addIssueComment, countIssueComments, deleteIssueComment, findIssueUploadProjects, getIssueComment, listIssueComments } from "./issue-comments.js";
import {
  addConversationMessage, addMembers, createGroup, deleteMember, dropIfEmpty, getConversation, getConversationMessage, getMember, isMember,
  listConversationMessages, listConversations, listMembers, listPinnedConversationMessages, markRead, openDirect, removeMembers, renameGroup,
  searchConversationMessages, seenMember, touchMember, unknownMembers,
} from "./conversations.js";
import { PinGuard, Sessions, countMembers, createMember, findMemberAuth, hashPin, memberPerms, setMemberPerms, setPinHash, verifyPin } from "./auth.js";
import { Google, GoogleError, googleDirFor } from "./google.js";
import { GitError, GitStore, cleanPath, gitVersion, httpBackend } from "./git.js";
import {
  findMentions, listNotifications, markGroupRead, markNotificationsRead, meetingPeople, takeDueMeetings, unreadCount,
  upsertNotification, type NotifyInput,
} from "./notifications.js";
import { BoardStore } from "./boards.js";
import { buildReport, validDate } from "./report.js";
import { createMail, deleteMail, getMail, listMails, markSent, summary, updateMail } from "./mails.js";
import { EMAIL_RE, GmailError, GmailRelay } from "./gmail.js";
import { findRepoRow, getRepoRow, insertRepo, listRepoRows, setRepoDescription, toRepo, touchPushed, type RepoRow } from "./repos.js";
import { DAILY_DATE_RE, carryOverDailyTasks, createDailyTask, deleteDailyTask, listDailyDates, listDailyTasks, updateDailyTask } from "./daily.js";
import { PushService, pushDirFor } from "./push.js";
import { createLink, deleteLink, listLinks, updateLink } from "./links.js";

declare module "fastify" {
  interface FastifyRequest {
    authUser?: string; // tên thành viên của phiên đăng nhập (hook onRequest gắn vào)
    authToken?: string;
  }
}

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

// Mã nguồn: repo git nằm cạnh thư mục DB (không để trên Google Drive vì git có rất nhiều file nhỏ).
// Sao lưu: mỗi lần push ghi lại 1 file .bundle cho repo đó vào <thư mục sao lưu>/repos.
const REPOS_DIR = resolve(process.env.APP_REPOS_DIR?.trim() || `${DATA_DIR.replace(/[\\/]+$/, "")}-repos`);
const REPO_BACKUP_DIR = BACKUP_DIR ? join(resolve(BACKUP_DIR), "repos") : null;
// Gói cài đặt bản mới do trạm chủ nạp lên để các máy thành viên (Windows + Linux) tự nhận tín hiệu cập nhật.
// Nằm cạnh thư mục DB, không nằm trong: sao lưu gói nguyên thư mục DB, để bên trong thì bản nào cũng kèm ~200 MB bộ cài.
const UPDATES_DIR = ((): string => {
  const set = process.env.APP_UPDATES_DIR?.trim();
  if (set) return resolve(set);
  const dir = resolve(`${DATA_DIR.replace(/[\\/]+$/, "")}-updates`);
  // Bản ≤ 0.12.6 để bộ cài trong <DATA_DIR>/updates: dời ra chỗ mới một lần.
  const old = join(DATA_DIR, "updates");
  if (!existsSync(old)) return dir;
  if (existsSync(dir)) {
    console.warn(`[update] Có cả ${old} lẫn ${dir}: dùng thư mục sau; thư mục trước vẫn bị gói vào bản sao lưu, nên xoá đi`);
    return dir;
  }
  try {
    renameSync(old, dir);
    console.log(`[update] Đã dời bộ cài ${old} -> ${dir}`);
    return dir;
  } catch (e) {
    console.error(`[update] Không dời được ${old}, tạm dùng chỗ cũ: ${(e as Error).message}`);
    return old;
  }
})();
const UPDATE_MANIFEST = join(UPDATES_DIR, "latest.json");
const UPDATE_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(exe|deb|AppImage)$/i;
const UPDATE_VER_RE = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/;
const UPDATE_NAME_VER_RE = /(\d+\.\d+\.\d+)/;

const platformOfUpdateFile = (name: string): UpdatePlatform | null => {
  const low = name.toLowerCase();
  if (low.endsWith(".exe")) return "win";
  if (low.endsWith(".deb")) return "deb";
  if (low.endsWith(".appimage")) return "appimage";
  return null;
};

const cmpSemver = (a: string, b: string): number => {
  const pa = a.replace(/^v/i, "").split("-")[0].split(".").map((n) => Number(n) || 0);
  const pb = b.replace(/^v/i, "").split("-")[0].split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

const sha256File = (fullPath: string): string =>
  createHash("sha256").update(readFileSync(fullPath)).digest("hex");

function normalizeUpdateManifest(raw: Partial<AppUpdateInfo>): AppUpdateInfo | null {
  if (!raw.version || !UPDATE_VER_RE.test(String(raw.version))) return null;
  const pkgs: Partial<Record<UpdatePlatform, UpdatePackageFile>> = {};
  const addPkg = (p: UpdatePlatform, fileName?: string, sha256?: string) => {
    if (!fileName || !UPDATE_FILE_RE.test(fileName) || fileName.includes("..")) return;
    const target = join(UPDATES_DIR, fileName);
    if (!existsSync(target)) return;
    const st = statSync(target);
    if (!st.isFile() || st.size <= 0) return;
    pkgs[p] = {
      fileName,
      size: st.size,
      sha256: (sha256 && /^[a-f0-9]{64}$/i.test(sha256) ? sha256 : sha256File(target)).toLowerCase(),
    };
  };
  if (raw.packages && typeof raw.packages === "object") {
    for (const p of ["win", "deb", "appimage"] as const) {
      const item = raw.packages[p];
      if (item) addPkg(p, item.fileName, item.sha256);
    }
  }
  if (raw.fileName) {
    const p = platformOfUpdateFile(raw.fileName);
    if (p && !pkgs[p]) addPkg(p, raw.fileName, raw.sha256);
  }
  const primary = pkgs.win ?? pkgs.deb ?? pkgs.appimage ?? null;
  if (!primary) return null;
  return {
    version: String(raw.version),
    fileName: primary.fileName,
    size: primary.size,
    sha256: primary.sha256,
    notes: String(raw.notes ?? ""),
    publishedAt: String(raw.publishedAt ?? new Date().toISOString()),
    packages: pkgs,
  };
}

/** Quét thêm các file bộ cài (.exe, .deb, .AppImage) thả trực tiếp vào UPDATES_DIR cùng phiên bản mới nhất. */
function syncUpdatesDir(): AppUpdateInfo | null {
  let manifest: AppUpdateInfo | null = null;
  try {
    if (existsSync(UPDATE_MANIFEST)) {
      manifest = normalizeUpdateManifest(JSON.parse(readFileSync(UPDATE_MANIFEST, "utf8")) as Partial<AppUpdateInfo>);
    }
  } catch { manifest = null; }

  try {
    if (existsSync(UPDATES_DIR)) {
      const found = readdirSync(UPDATES_DIR)
        .filter((f) => !f.startsWith(".") && UPDATE_FILE_RE.test(f))
        .map((fileName) => ({
          fileName,
          platform: platformOfUpdateFile(fileName)!,
          version: UPDATE_NAME_VER_RE.exec(fileName)?.[1] ?? null,
        }))
        .filter((x) => x.platform && x.version && UPDATE_VER_RE.test(x.version));

      if (found.length) {
        let bestVer = manifest?.version ?? "";
        for (const f of found) {
          if (!bestVer || cmpSemver(f.version!, bestVer) > 0) bestVer = f.version!;
        }
        const ofBest = found.filter((f) => f.version === bestVer);
        const pkgs: Partial<Record<UpdatePlatform, UpdatePackageFile>> =
          manifest && manifest.version === bestVer && manifest.packages ? { ...manifest.packages } : {};
        let dirty = !manifest || manifest.version !== bestVer;
        for (const f of ofBest) {
          const cur = pkgs[f.platform];
          const full = join(UPDATES_DIR, f.fileName);
          const st = statSync(full);
          if (!cur || cur.fileName !== f.fileName || cur.size !== st.size) {
            pkgs[f.platform] = { fileName: f.fileName, size: st.size, sha256: sha256File(full) };
            dirty = true;
          }
        }
        const primary = pkgs.win ?? pkgs.deb ?? pkgs.appimage;
        if (primary) {
          manifest = {
            version: bestVer,
            fileName: primary.fileName,
            size: primary.size,
            sha256: primary.sha256,
            notes: manifest && manifest.version === bestVer ? manifest.notes : `Bản phát hành v${bestVer} cho Windows & Linux`,
            publishedAt: manifest && manifest.version === bestVer ? manifest.publishedAt : new Date().toISOString(),
            packages: pkgs,
          };
          if (dirty) {
            const tmpM = `${UPDATE_MANIFEST}.tmp`;
            writeFileSync(tmpM, JSON.stringify(manifest, null, 2), "utf8");
            renameSync(tmpM, UPDATE_MANIFEST);
          }
        }
      }
    }
  } catch { /* bỏ qua lỗi quét đĩa */ }

  return manifest;
}

/**
 * Thông tin bản mới nhất phát tới các máy Windows & Linux:
 * - Nếu đã nạp bộ cài (.exe / .deb / .AppImage) có phiên bản >= server thì trả đủ gói tải tự động.
 * - Nếu server vừa nâng cấp lên phiên bản mới hơn cả gói đang có (hoặc chưa nạp file cài) thì vẫn phát tín hiệu
 *   phiên bản mới `VERSION` để mọi máy Windows & Linux lập tức biết có bản mới.
 */
function loadLatestUpdate(): AppUpdateInfo | null {
  const pkgUpdate = syncUpdatesDir();
  if (VERSION !== "dev" && UPDATE_VER_RE.test(VERSION)) {
    if (!pkgUpdate || cmpSemver(VERSION, pkgUpdate.version) > 0) {
      return {
        version: VERSION,
        fileName: "",
        size: 0,
        sha256: "",
        notes: `Máy chủ đã nâng cấp lên v${VERSION}. Vui lòng cập nhật app trên Windows / Linux.`,
        publishedAt: new Date().toISOString(),
        packages: {},
      };
    }
  }
  return pkgUpdate;
}

const updateSignature = (u: AppUpdateInfo | null) => {
  if (!u) return "";
  const p = u.packages ?? {};
  return `${u.version}|${p.win?.sha256 ?? ""}|${p.deb?.sha256 ?? ""}|${p.appimage?.sha256 ?? ""}`;
};

const t0 = performance.now();
mkdirSync(DATA_DIR, { recursive: true });
const db = await openDb(DATA_DIR);
const seeded = await seedIfEmpty(db);
const tDb = performance.now();
const GIT_VERSION = await gitVersion();
const git = new GitStore(REPOS_DIR);

// Không ghi log từng yêu cầu (khoảng 420 byte mỗi lần, ghi đĩa liên tục); lỗi và sự kiện chính vẫn ghi.
// Cần soi từng yêu cầu thì đặt APP_LOG_REQUESTS=1.
const app = Fastify({
  logger: { level: process.env.APP_LOG ?? "info" },
  logController: new LogController({ disableRequestLogging: process.env.APP_LOG_REQUESTS !== "1" }),
});
await app.register(cors, { origin: true, methods: ["GET", "POST", "PUT", "PATCH", "DELETE"], exposedHeaders: ["content-disposition", "x-update-sha256"] });
// Tải file lên: nhận luồng thô, ghi thẳng xuống đĩa, không giữ cả file trong RAM.
app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));
// Cổng git: chuyển nguyên luồng cho git http-backend.
app.addContentTypeParser(["application/x-git-upload-pack-request", "application/x-git-receive-pack-request"], (_req, payload, done) => done(null, payload));
await app.register(websocket);

// ---- đăng nhập PIN: phiên theo token ----
const sessions = new Sessions(db, (msg) => app.log.error(msg));
await sessions.load();
const pinGuard = new PinGuard();

// ---- quyền dự án: member chỉ thấy dự án mình được thêm vào; quản trị / máy trạm chủ thấy toàn bộ ----
const sameUser = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const hasUser = (list: Iterable<string>, user: string) => {
  const u = user.trim().toLowerCase();
  if (!u) return false;
  for (const item of list) if (item.trim().toLowerCase() === u) return true;
  return false;
};
const ADMIN_USERS = new Set(
  (process.env.APP_ADMIN_USERS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);
const SUPER_ADMIN_USERS = new Set(
  (process.env.APP_SUPER_ADMIN_USERS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);
const HAS_ADMIN_LIST = ADMIN_USERS.size > 0 || SUPER_ADMIN_USERS.size > 0;
const isSuperAdminName = (name?: string | null) => Boolean(name && SUPER_ADMIN_USERS.has(name.trim().toLowerCase()));
const isAdminName = (name?: string | null) =>
  Boolean(name && (ADMIN_USERS.has(name.trim().toLowerCase()) || SUPER_ADMIN_USERS.has(name.trim().toLowerCase())));
const projectAccess = new Map<number, { key: string; members: string[] }>();
const refreshProjectAccess = async () => {
  const list = await listProjects(db);
  projectAccess.clear();
  for (const p of list) projectAccess.set(p.id, { key: p.key, members: p.members });
};
await refreshProjectAccess();
const canSeeMembers = (members: string[], user: string, isHost = false) => {
  if (!user) return false;
  // Tài khoản toàn quyền của máy chủ (APP_SUPER_ADMIN_USERS): luôn thấy tất cả dự án.
  if (isSuperAdminName(user)) return true;
  // Dự án đã có danh sách thành viên: chỉ những người tham gia mới thấy (kể cả quản trị viên thường).
  if (members.length > 0) return hasUser(members, user);
  // Dự án cũ chưa phân công thành viên (members = []): chỉ quản trị/trạm chủ thấy để mở tab Thành viên gán người.
  return isHost || isAdminName(user);
};
const canSee = (projectId: number, user: string, isHost = false) => {
  const p = projectAccess.get(projectId);
  return !!p && canSeeMembers(p.members, user, isHost);
};
const projectIdOfKey = (key: string) => {
  for (const [id, p] of projectAccess) if (p.key === key) return id;
  return null;
};

// ---- realtime ----
// Mọi kết nối /ws đều đã đăng nhập (token trong ?token=), nên clientUser có đủ mọi máy đang mở.
const clients = new Set<WebSocket>();
const clientUser = new Map<WebSocket, string>(); // máy nào đang đăng nhập tên gì
const clientToken = new Map<WebSocket, string>(); // để đóng đúng máy khi phiên bị thu hồi
const clientHost = new Set<WebSocket>(); // kết nối mở từ chính máy trạm chủ hoặc tài khoản quản trị (đủ quyền)
const WS_UNAUTHORIZED = 4401;
const send = (ws: WebSocket, ev: ServerEvent) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(ev));
const sendWhere = (ev: ServerEvent, ok: (user: string, ws: WebSocket) => boolean) =>
  clientUser.forEach((u, ws) => { if (ok(u, ws)) send(ws, ev); });
/** Sự kiện thuộc dự án nào: projectId ở ngoài hoặc trong đối tượng đi kèm (issue, doc, activity…). null = sự kiện chung. */
const eventProjectId = (ev: ServerEvent): number | null => {
  if ("projectId" in ev && typeof ev.projectId === "number") return ev.projectId;
  for (const v of Object.values(ev)) {
    const pid = v && typeof v === "object" ? (v as { projectId?: unknown }).projectId : undefined;
    if (typeof pid === "number") return pid;
  }
  return null;
};
/** Gửi tới mọi máy; sự kiện của một dự án chỉ tới thành viên được thêm vào dự án đó (và quản trị/trạm chủ). */
const broadcast = (ev: ServerEvent) => {
  if (ev.type === "project.created" || ev.type === "project.updated") {
    const p = ev.project;
    const before = projectAccess.get(p.id);
    projectAccess.set(p.id, { key: p.key, members: p.members });
    sendWhere(ev, (u, ws) => canSee(p.id, u, clientHost.has(ws)));
    // Người vừa bị bỏ khỏi dự án (kể cả quản trị viên): báo project.deleted để app gỡ ngay khỏi thanh bên.
    if (before) {
      const sawBefore = (u: string, ws: WebSocket) => canSeeMembers(before.members, u, clientHost.has(ws));
      sendWhere({ type: "project.deleted", id: p.id, key: p.key }, (u, ws) => sawBefore(u, ws) && !canSee(p.id, u, clientHost.has(ws)));
    }
    return;
  }
  if (ev.type === "project.deleted") {
    const id = ev.id;
    sendWhere(ev, (u, ws) => canSee(id, u, clientHost.has(ws)));
    projectAccess.delete(id);
    return;
  }
  const pid = eventProjectId(ev);
  sendWhere(ev, (u, ws) => pid === null || canSee(pid, u, clientHost.has(ws)));
};
/** Chỉ gửi tới máy của những người trong danh sách (sự kiện trò chuyện riêng & kênh dự án giới hạn thành viên). */
const sendTo = (names: Iterable<string>, ev: ServerEvent) => {
  const want = new Set([...names].map((n) => n.trim().toLowerCase()).filter(Boolean));
  clientUser.forEach((u, ws) => { if (want.has(u.trim().toLowerCase())) send(ws, ev); });
};
/** Báo và đóng kết nối realtime của các phiên vừa bị thu hồi. */
const kickTokens = (tokens: Iterable<string>, reason: string) => {
  const gone = new Set(tokens);
  clientToken.forEach((t, ws) => {
    if (!gone.has(t)) return;
    send(ws, { type: "auth.revoked", reason });
    ws.close(WS_UNAUTHORIZED, "revoked");
  });
};
const onlineUsers = () => new Set(clientUser.values());
const presence = (): ServerEvent => ({ type: "presence", online: clients.size, users: [...onlineUsers()].sort() });

// ---- hai server (chính + dự phòng): xem deploy/du-phong ----
// Có file STANDBY_FILE = server đang chờ: chỉ trả /api/health và /api/replica/db, không nhắc lịch, không sao lưu.
// Script đồng bộ tạo/xoá file này; server kiểm mỗi 2 s nên không cần khởi động lại.
const STANDBY_FILE = resolve(process.env.APP_STANDBY_FILE?.trim() || `${DATA_DIR.replace(/[\\/]+$/, "")}-standby`);
const PEER_ADDRESS = process.env.APP_PEER_ADDRESS?.trim() || null; // máy còn lại; app tự chuyển sang khi máy này mất
const REPLICA_TOKEN = process.env.APP_REPLICA_TOKEN?.trim() || ""; // trống = tắt /api/replica/db
const WS_STANDBY = 4503;
let standby = existsSync(STANDBY_FILE);
let lastChangeAt: string | null = null; // lần ghi dữ liệu gần nhất, để script biết có cần đồng bộ không
const standbyTimer = setInterval(() => {
  const now = existsSync(STANDBY_FILE);
  if (now && !standby) for (const ws of clients) ws.close(WS_STANDBY, "standby");
  standby = now;
}, 2000);

// ---- sao lưu: lúc mở, định kỳ nếu có thay đổi, và lúc tắt ----
const backup = new Backup(db, BACKUP_DIR, BACKUP_KEEP, (b) => broadcast({ type: "backup", backup: b }));
// Bảng trắng giữ hình trong RAM và ghi theo đợt: ghi hết trước mỗi lần sao lưu để bản sao lưu đủ nét mới nhất.
const boards = new BoardStore(db, (msg) => app.log.error(msg));
const runBackup = async (why: string) => { if (standby) return; await boards.flush(); return backup.run(why); };
// Sao lưu lúc mở app chặn server khoảng 0,4 s: hoãn 60 s để app tải dữ liệu lần đầu cho nhanh.
// Tắt app trước lúc đó thì sao lưu ngay khi tắt.
const STARTUP_BACKUP_DELAY_SEC = Number(process.env.APP_STARTUP_BACKUP_DELAY_SEC ?? 60);
let startupBackupPending = true;
const startupBackup = setTimeout(() => { startupBackupPending = false; void runBackup("khởi động"); }, STARTUP_BACKUP_DELAY_SEC * 1000);
const backupTimer = setInterval(() => { if (backup.dirty) void runBackup("định kỳ"); }, BACKUP_EVERY_MIN * 60_000);
const changed = () => { backup.dirty = true; lastChangeAt = new Date().toISOString(); };

// ---- Google: token nằm cạnh thư mục DB trên trạm chủ, ngoài bản sao lưu ----
const GOOGLE_DIR = resolve(process.env.APP_GOOGLE_DIR?.trim() || googleDirFor(DATA_DIR));
const google = new Google(GOOGLE_DIR, (g) => broadcast({ type: "google", google: g }));
// Gmail của từng người: dùng chung OAuth client với Meet, token nằm trên máy từng người.
const gmail = new GmailRelay(() => google.clientConfig());
// Web Push (VAPID): khóa lưu riêng cạnh DB (chmod 600), dùng đẩy thông báo sang điện thoại Android/iOS (PWA).
const PUSH_DIR = resolve(process.env.APP_PUSH_DIR?.trim() || pushDirFor(DATA_DIR));
const push = new PushService(PUSH_DIR, (msg) => app.log.error(msg));

// ---- máy trạm chủ & tài khoản quản trị từ xa ----
// Khi chạy trên trạm chủ: request từ loopback (127.0.0.1) được toàn quyền quản trị.
// Khi triển khai lên server riêng (Ubuntu/Linux): đặt APP_ADMIN_USERS="Thinh" để tài khoản quản trị
// (sau khi đăng nhập PIN hợp lệ) vẫn quản lý thành viên, PIN, phân quyền, Google và cập nhật từ xa.
const APP_ORIGIN = /^(tauri:\/\/localhost|https?:\/\/tauri\.localhost|http:\/\/localhost:1420)$/;
const LOCAL_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const hostOnly = (req: FastifyRequest): string | null => {
  const o = req.headers.origin;
  if (o && !APP_ORIGIN.test(o)) return "Nguồn gọi không hợp lệ";
  if (HAS_ADMIN_LIST) {
    return isAdminName(req.authUser) ? null : "Chỉ quản trị viên mới thực hiện được";
  }
  if (LOCAL_IPS.has(req.ip)) return null;
  return "Chỉ quản trị hoặc máy trạm chủ mới thực hiện được";
};

// ---- kiểm đăng nhập và quyền dự án cho mọi API ----
const PUBLIC_ROUTES = new Set(["/", "/m", "/m/", "/m/*", "/api/health", "/api/replica/db", "/api/google/callback", "/api/update/latest", "/api/update/download", "/api/auth/login"]);
const deny = (reply: FastifyReply, code: number, error: string, reason: AuthFailReason, extra: Partial<AuthError> = {}) =>
  reply.code(code).send({ ...extra, error, reason } satisfies AuthError);
const tokenOf = (req: FastifyRequest) => {
  const h = req.headers[TOKEN_HEADER];
  if (typeof h === "string" && h.trim()) return h.trim();
  const q = (req.query as Record<string, unknown> | undefined)?.[TOKEN_QUERY];
  return typeof q === "string" ? q.trim() : "";
};
// Route theo id của một mục: tra dự án chứa mục đó. Tin nhắn trò chuyện riêng (project_id NULL) do handler tự kiểm.
const ITEM_PROJECT_SQL: Record<string, string> = {
  issues: `SELECT project_id FROM issues WHERE id = $1`,
  checklist: `SELECT i.project_id FROM checklist_items c JOIN issues i ON i.id = c.issue_id WHERE c.id = $1`,
  docs: `SELECT project_id FROM docs WHERE id = $1`,
  boards: `SELECT project_id FROM boards WHERE id = $1`,
  mails: `SELECT project_id FROM mails WHERE id = $1`,
  files: `SELECT project_id FROM files WHERE id = $1`,
  links: `SELECT project_id FROM project_links WHERE id = $1`,
  meetings: `SELECT project_id FROM meetings WHERE id = $1`,
  errors: `SELECT project_id FROM error_logs WHERE id = $1`,
  repos: `SELECT project_id FROM repos WHERE id = $1`,
  messages: `SELECT project_id FROM chat_messages WHERE id = $1`,
  "issue-comments": `SELECT i.project_id FROM issue_comments ic JOIN issues i ON i.id = ic.issue_id WHERE ic.id = $1`,
  trash: `SELECT project_id FROM trash_items WHERE id = $1`,
};
// ---- quyền theo từng người: route ghi dữ liệu → quyền cần có. Máy trạm chủ luôn đủ quyền. ----
// Tạo nhóm chat kiểm trong handler (chỉ khi kind = group); git kiểm trong gitHandler; bảng trắng WS kiểm trong onClientEvent.
const ROUTE_PERM: Record<string, Permission> = {
  "POST /api/projects": "project.manage",
  "PATCH /api/projects/:key/members": "project.manage",
  "DELETE /api/projects/:key": "project.delete",
  "POST /api/projects/:key/issues": "issue.edit",
  "PATCH /api/issues/:id": "issue.edit",
  "DELETE /api/issues/:id": "issue.delete",
  "POST /api/issues/:id/checklist": "issue.edit",
  "PATCH /api/checklist/:id": "issue.edit",
  "DELETE /api/checklist/:id": "issue.edit",
  // Bình luận: Kỹ sư và Quản lý đều có issue.edit, Chỉ xem không có. Xóa bình luận kiểm trong handler (tác giả / issue.delete).
  "POST /api/issues/:id/comments": "issue.edit",
  "POST /api/projects/:key/docs": "doc.edit",
  "PATCH /api/docs/:id": "doc.edit",
  "POST /api/docs/:id/restore": "doc.edit",
  "DELETE /api/docs/:id": "doc.delete",
  "PUT /api/docs/:id/images/:name": "doc.edit",
  "DELETE /api/docs/:id/images/:name": "doc.edit",
  "POST /api/projects/:key/boards": "doc.edit",
  "PATCH /api/boards/:id": "doc.edit",
  "DELETE /api/boards/:id": "doc.delete",
  "PUT /api/boards/:id/files/:fileId": "doc.edit",
  "POST /api/projects/:key/mails": "report.send",
  "PATCH /api/mails/:id": "report.send",
  "DELETE /api/mails/:id": "report.send",
  "POST /api/mails/:id/send": "report.send",
  "POST /api/projects/:key/files": "file.upload",
  "PATCH /api/files/:id": "file.upload",
  "DELETE /api/files/:id": "file.delete",
  "POST /api/projects/:key/links": "doc.edit",
  "PATCH /api/links/:id": "doc.edit",
  "DELETE /api/links/:id": "doc.edit",
  "POST /api/projects/:key/meetings": "meeting.edit",
  "PATCH /api/meetings/:id": "meeting.edit",
  "POST /api/meetings/:id/meet": "meeting.edit",
  "DELETE /api/meetings/:id": "meeting.edit",
  "POST /api/projects/:key/errors": "error.edit",
  "PATCH /api/errors/:id": "error.edit",
  "DELETE /api/errors/:id": "error.edit",
  "POST /api/projects/:key/repos": "repo.push",
  "PATCH /api/repos/:id": "repo.push",
  "POST /api/trash/:id/restore": "issue.edit",
  "DELETE /api/trash/:id": "issue.delete",
};
const isHostReq = (req: FastifyRequest) => !hostOnly(req);
/** Quyền đang có của phiên: máy trạm chủ đủ quyền, máy khác theo bảng members.perms. */
const effectivePerms = async (req: FastifyRequest, name: string): Promise<Permission[]> =>
  isHostReq(req) ? ALL_PERMS : memberPerms(db, name);
const hasPerm = async (req: FastifyRequest, name: string, p: Permission) => isHostReq(req) || (await memberPerms(db, name)).includes(p);
const denyPerm = (reply: FastifyReply, p: Permission) =>
  deny(reply, 403, `Bạn chưa có quyền: ${permLabel(p)}. Nhờ trạm chủ cấp quyền`, "forbidden", { missing: p });

// Trạm chủ xóa dự án; đổi thành viên dự án đã có kiểm riêng (thành viên dự án hoặc trạm chủ).
const ACCESS_EXEMPT = new Set(["DELETE /api/projects/:key", "PATCH /api/projects/:key/members"]);
/** Dự án mà route này đụng tới; null = route không gắn dự án hoặc không có mục đó (handler tự trả 404). */
async function projectOfRoute(req: FastifyRequest, route: string): Promise<number | null> {
  if (ACCESS_EXEMPT.has(`${req.method} ${route}`)) return null;
  const params = (req.params ?? {}) as Record<string, string>;
  if (route.startsWith("/api/projects/:key")) return projectIdOfKey(String(params.key ?? "").trim().toUpperCase());
  const m = /^\/api\/([\w-]+)\/:id(\/|$)/.exec(route);
  const sql = m ? ITEM_PROJECT_SQL[m[1]] : undefined;
  const id = Number(params.id);
  if (!sql || !Number.isInteger(id) || id <= 0) return null;
  return (await db.query<{ project_id: number | null }>(sql, [id])).rows[0]?.project_id ?? null;
}
app.addHook("onRequest", async (req, reply) => {
  const route = req.routeOptions.url;
  if (standby && route !== "/api/health" && route !== "/api/replica/db" && req.method !== "OPTIONS") {
    return reply.code(503).send({ error: "Server dự phòng đang chờ, máy chính vẫn chạy", reason: "standby" });
  }
  // Bỏ qua: không khớp route (404), preflight CORS, route công khai, cổng git (Basic auth riêng), /ws (kiểm trong handler để đóng với mã 4401).
  if (!route || req.method === "OPTIONS" || PUBLIC_ROUTES.has(route) || route === "/ws" || route.startsWith("/git/")) return;
  const s = sessions.get(tokenOf(req));
  if (!s) return deny(reply, 401, "Cần đăng nhập bằng PIN", "no_token");
  req.authUser = s.name;
  req.authToken = s.token;
  const pid = await projectOfRoute(req, route);
  if (pid !== null && !canSee(pid, s.name, isHostReq(req))) return deny(reply, 403, "Bạn không thuộc dự án này", "forbidden");
  const need = ROUTE_PERM[`${req.method} ${route}`];
  if (need && !(await hasPerm(req, s.name, need))) return denyPerm(reply, need);
});

// ---- ai thao tác: tên lấy từ phiên đăng nhập; ghi nhật ký rồi đẩy realtime ----
const rawUserOf = (req: FastifyRequest) => req.authUser ?? "";
const actorOf = (req: FastifyRequest) => rawUserOf(req) || "Không rõ";
const canAccessProjectChat = (proj: { members: string[] }, user: string, isHost = false) =>
  canSeeMembers(proj.members, user, isHost);
const log = async (...args: Parameters<typeof addActivity> extends [unknown, ...infer R] ? R : never) => {
  const activity = await addActivity(db, ...args);
  broadcast({ type: "activity.added", activity });
};

// ---- thông báo: lưu cho từng người rồi gửi tới đúng máy của người đó ----
function mobileUrlOf(n: NotifyInput): string {
  if (n.link.conversationId) return `/m/#conv/${n.link.conversationId}`;
  if (n.link.projectKey && n.link.view === "chat") return `/m/#proj/${encodeURIComponent(n.link.projectKey)}`;
  return "/m/#notifs";
}
/** Báo cho danh sách người nhận (bỏ người gây ra và tên trống). Lỗi chỉ ghi log, không làm hỏng thao tác chính. */
async function notify(recipients: Iterable<string>, n: NotifyInput) {
  try {
    const done = new Set<string>();
    for (const raw of recipients) {
      const to = raw.trim();
      if (!to || to === n.actor || to === "Không rõ" || done.has(to)) continue;
      if (n.projectId != null && !canSee(n.projectId, to)) continue; // người ngoài dự án không nhận thông báo của dự án
      done.add(to);
      const notification = await upsertNotification(db, to, n);
      const unread = await unreadCount(db, to);
      sendTo([to], { type: "notification.upserted", notification, unread });
      void push.sendPush(db, to, {
        title: notification.title,
        body: notification.count > 1 ? `(${notification.count} tin mới) ${notification.body}` : notification.body,
        tag: n.groupKey || `${n.kind}:${notification.id}`,
        url: mobileUrlOf(n),
        kind: n.kind,
        unread,
        meetUrl: n.link.meetUrl,
      }).catch((e) => app.log.error(`[push] ${(e as Error).message}`));
    }
    if (done.size) changed();
  } catch (e) { app.log.error(`[notify] ${(e as Error).message}`); }
}
const memberNames = async () => (await listMembers(db, new Set())).map((m) => m.name);
const projectKeyOf = (key: string) => key.replace(/-E?\d+$/, "");

app.get<{ Querystring: { token?: string } }>("/ws", { websocket: true }, (socket, req) => {
  const s = sessions.get(req.query.token);
  if (!s) {
    send(socket, { type: "auth.revoked", reason: "Cần đăng nhập bằng PIN" });
    socket.close(WS_UNAUTHORIZED, "unauthorized");
    return;
  }
  const user = s.name;
  clients.add(socket);
  clientUser.set(socket, user);
  clientToken.set(socket, s.token);
  const isHostSocket = HAS_ADMIN_LIST ? isAdminName(user) : !hostOnly(req);
  if (isHostSocket) clientHost.add(socket);
  send(socket, { type: "hello", online: clients.size, backup: backup.info, users: [...onlineUsers()].sort() });
  send(socket, { type: "google", google: google.status });
  const latestUpd = loadLatestUpdate();
  if (latestUpd) send(socket, { type: "update.available", update: latestUpd, force: true });
  broadcast(presence());
  void seenMember(db, user).catch(() => {});
  socket.on("message", (raw) => void onClientEvent(socket, user, raw.toString()));
  socket.on("close", () => {
    clients.delete(socket);
    clientUser.delete(socket);
    clientToken.delete(socket);
    clientHost.delete(socket);
    leaveBoard(socket);
    void seenMember(db, user).catch(() => {});
    broadcast(presence());
  });
});

// ---- bảng trắng: máy gửi hình và con trỏ lên qua cùng kết nối /ws ----
const boardOf = new Map<WebSocket, number>(); // máy nào đang mở trang nào
const viewersOf = (boardId: number) => {
  const names = new Set<string>();
  boardOf.forEach((b, ws) => { if (b === boardId) names.add(clientUser.get(ws) ?? "Không rõ"); });
  return [...names].sort();
};
/** Gửi tới các máy đang mở trang này, trừ máy gửi. */
const sendBoard = (boardId: number, ev: ServerEvent, except?: WebSocket) =>
  boardOf.forEach((b, ws) => { if (b === boardId && ws !== except) send(ws, ev); });
const announceViewers = (boardId: number) => sendBoard(boardId, { type: "board.viewers", boardId, users: viewersOf(boardId) });
function leaveBoard(socket: WebSocket) {
  const was = boardOf.get(socket);
  if (was === undefined) return;
  boardOf.delete(socket);
  announceViewers(was);
}
const boardEditLogged = new Map<string, number>(); // "id|người" -> lần ghi nhật ký gần nhất
async function onClientEvent(socket: WebSocket, user: string, raw: string) {
  let ev: ClientEvent;
  try { ev = JSON.parse(raw); } catch { return; }
  const actor = user || "Không rõ";
  try {
    if (ev?.type === "board.view") {
      leaveBoard(socket);
      const id = Number(ev.boardId);
      const info = Number.isInteger(id) ? await boards.info(id) : null;
      if (!info || !canSee(info.projectId, user, clientHost.has(socket))) return;
      boardOf.set(socket, id);
      announceViewers(id);
    } else if (ev?.type === "board.elements") {
      const id = Number(ev.boardId);
      if (!Array.isArray(ev.elements) || !Number.isInteger(id)) return;
      const info = await boards.info(id);
      if (info && !canSee(info.projectId, user, clientHost.has(socket))) return;
      if (!clientHost.has(socket) && !(await memberPerms(db, user)).includes("doc.edit")) {
        return send(socket, { type: "board.rejected", boardId: id, reason: `Bạn chưa có quyền: ${permLabel("doc.edit")}` });
      }
      const r = await boards.apply(id, ev.elements, actor);
      if (!r) return send(socket, { type: "board.rejected", boardId: id, reason: "Trang này đã bị xóa" });
      if (r.rejected) send(socket, { type: "board.rejected", boardId: id, reason: `Bỏ ${r.rejected} hình: hình hỏng hoặc trang đã quá nhiều hình` });
      if (!r.accepted.length) return;
      changed();
      sendBoard(id, { type: "board.elements", boardId: id, elements: r.accepted, by: actor }, socket);
      // Vẽ liên tục: cùng người trên cùng trang chỉ ghi nhật ký 10 phút một lần.
      const k = `${id}|${actor}`, now = Date.now();
      if (now - (boardEditLogged.get(k) ?? 0) > 10 * 60_000) {
        boardEditLogged.set(k, now);
        const b = await boards.info(id);
        if (b) await log(b.projectId, actor, "board.edited", null, { title: b.title });
      }
    } else if (ev?.type === "board.pointer") {
      const id = Number(ev.boardId), x = Number(ev.x), y = Number(ev.y);
      if (boardOf.get(socket) !== id || !Number.isFinite(x) || !Number.isFinite(y)) return;
      sendBoard(id, { type: "board.pointer", boardId: id, user: actor, x, y, button: ev.button === "down" ? "down" : "up" }, socket);
    }
  } catch (e) { app.log.error(`[ws ${ev?.type}] ${(e as Error).message}`); }
}

// ---- API ----
const startedAt = new Date().toISOString();
app.get("/api/health", async (): Promise<HealthInfo> => ({
  ok: true, version: VERSION, startedAt, db: "pglite", online: clients.size, backup: backup.info, filesDir: FILES_DIR, git: GIT_VERSION,
  standby, peer: PEER_ADDRESS, lastChangeAt,
}));
// Máy còn lại kéo bản DB mới nhất (cùng định dạng bản sao lưu) để chạy dự phòng.
app.get("/api/replica/db", async (req, reply) => {
  const got = Buffer.from(String(req.headers["x-replica-token"] ?? ""));
  const want = Buffer.from(REPLICA_TOKEN);
  if (!REPLICA_TOKEN || got.length !== want.length || !timingSafeEqual(got, want)) return reply.code(403).send({ error: "Sai mã đồng bộ" });
  await boards.flush();
  const blob = await db.dumpDataDir("gzip");
  return reply.type("application/gzip").send(Buffer.from(await blob.arrayBuffer()));
});
app.post("/api/backup", async () => { await runBackup("thủ công"); return backup.info; });

// ---- đăng nhập PIN ----
const personName = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, 60) : "");
const pinOf = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const BAD_PIN = `PIN gồm ${PIN_MIN}–${PIN_MAX} chữ số`;
const startSession = async (req: FastifyRequest, name: string): Promise<AuthSession> => {
  const s = await sessions.create(name);
  void seenMember(db, name).catch(() => {});
  const admin = HAS_ADMIN_LIST ? isAdminName(name) : !hostOnly(req);
  return {
    token: s.token,
    name,
    isHost: admin,
    isSuperAdmin: isSuperAdminName(name),
    createdAt: s.createdAt.toISOString(),
    perms: admin ? ALL_PERMS : await memberPerms(db, name),
  };
};
const memberChanged = async (name: string, type: "member.added" | "member.updated") => {
  changed();
  const member = await getMember(db, name, onlineUsers());
  if (member) broadcast({ type, member });
  return member;
};
/** Sai PIN: đếm, quá số lần thì khóa tạm (429), chưa quá thì 401 kèm số lần còn lại. */
const wrongPin = (reply: FastifyReply, guardKey: string) => {
  const f = pinGuard.fail(guardKey);
  return f.retryAfterSec
    ? deny(reply, 429, `Sai PIN nhiều lần, thử lại sau ${Math.ceil(f.retryAfterSec / 60)} phút`, "locked", { retryAfterSec: f.retryAfterSec })
    : deny(reply, 401, `Sai PIN, còn ${f.triesLeft} lần thử`, "wrong_pin", { triesLeft: f.triesLeft });
};
const lockedReply = (reply: FastifyReply, wait: number) =>
  deny(reply, 429, `Sai PIN nhiều lần, thử lại sau ${Math.ceil(wait / 60)} phút`, "locked", { retryAfterSec: wait });

app.post<{ Body: AuthLogin }>("/api/auth/login", async (req, reply) => {
  const name = personName(req.body?.name);
  if (!name || name === "Không rõ") return deny(reply, 400, "Nhập tên của bạn", "unknown_member");
  const pin = pinOf(req.body?.pin);
  const setup = req.body?.setupPin === true;
  const guardKey = `${name.toLowerCase()}|${req.ip}`;
  const wait = pinGuard.lockedFor(guardKey);
  if (wait) return lockedReply(reply, wait);
  const member = await findMemberAuth(db, name);
  if (!member) {
    // Chỉ quản trị (khi đặt APP_ADMIN_USERS/APP_SUPER_ADMIN_USERS) hoặc máy trạm chủ được tự tạo tài khoản mới.
    const canBootstrap = HAS_ADMIN_LIST ? isAdminName(name) : !hostOnly(req);
    if (!canBootstrap || !(setup || (await countMembers(db)) === 0)) {
      return deny(reply, 403, "Tài khoản chưa có trên trạm chủ. Nhờ trạm chủ thêm tên bạn vào nhóm", "unknown_member");
    }
    if (!pin) return deny(reply, 401, "Đặt PIN cho tài khoản mới", "need_setup");
    if (!PIN_RE.test(pin)) return deny(reply, 400, BAD_PIN, "bad_pin");
    await createMember(db, name, hashPin(pin));
    await memberChanged(name, "member.added");
    return reply.code(201).send(await startSession(req, name));
  }
  if (!member.pinHash) {
    // Thành viên cũ chưa có PIN: lần đăng nhập đầu tự đặt.
    if (!setup || !pin) return deny(reply, 401, "Tài khoản chưa có PIN, đặt PIN để tiếp tục", "need_setup");
    if (!PIN_RE.test(pin)) return deny(reply, 400, BAD_PIN, "bad_pin");
    await setPinHash(db, member.name, hashPin(pin));
    await memberChanged(member.name, "member.updated");
    return reply.code(201).send(await startSession(req, member.name));
  }
  if (!pin) return deny(reply, 401, "Nhập PIN", "need_pin");
  if (!verifyPin(pin, member.pinHash)) return wrongPin(reply, guardKey);
  pinGuard.ok(guardKey);
  return startSession(req, member.name);
});

app.get("/api/auth/me", async (req): Promise<AuthMe> => {
  const s = sessions.get(req.authToken)!;
  return {
    name: s.name,
    isHost: !hostOnly(req),
    isSuperAdmin: isSuperAdminName(s.name),
    createdAt: s.createdAt.toISOString(),
    perms: await effectivePerms(req, s.name),
  };
});

app.post("/api/auth/logout", async (req) => {
  const token = req.authToken!;
  await sessions.revoke(token);
  kickTokens([token], "Đã đăng xuất");
  return { ok: true };
});

/** Đổi PIN của mình. Chưa có PIN thì không cần PIN cũ. Đổi xong các máy khác của mình phải đăng nhập lại. */
app.post<{ Body: PinChange }>("/api/auth/pin", async (req, reply) => {
  const next = pinOf(req.body?.newPin);
  if (!PIN_RE.test(next)) return deny(reply, 400, BAD_PIN, "bad_pin");
  const member = await findMemberAuth(db, rawUserOf(req));
  if (!member) return deny(reply, 401, "Tài khoản không còn trên trạm chủ", "no_token");
  const guardKey = `${member.name.toLowerCase()}|${req.ip}`;
  const wait = pinGuard.lockedFor(guardKey);
  if (wait) return lockedReply(reply, wait);
  if (member.pinHash && !verifyPin(pinOf(req.body?.currentPin), member.pinHash)) return wrongPin(reply, guardKey);
  pinGuard.ok(guardKey);
  await setPinHash(db, member.name, hashPin(next));
  kickTokens(await sessions.revokeMember(member.name, req.authToken), "PIN vừa đổi, đăng nhập lại bằng PIN mới");
  await memberChanged(member.name, "member.updated");
  return { ok: true };
});

app.get("/api/projects", async (req) => (await listProjects(db)).filter((p) => canSee(p.id, rawUserOf(req), isHostReq(req))));
app.get("/api/admin/projects", async (req, reply) => {
  const blocked = hostOnly(req);
  if (blocked) return reply.code(403).send({ error: blocked });
  return listProjects(db);
});

const cleanMemberList = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of raw) {
    const n = typeof x === "string" ? x.trim().replace(/\s+/g, " ").slice(0, 60) : "";
    if (!n) continue;
    const k = n.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(n);
    if (out.length >= 100) break;
  }
  return out;
};
/** Thêm tên chưa có vào nhóm là quản lý thành viên: chỉ trạm chủ. Trả lỗi nếu máy thành viên đưa tên lạ. */
const unknownForNonHost = async (req: FastifyRequest, names: string[]): Promise<string | null> => {
  if (!hostOnly(req)) return null;
  const known = await memberNames();
  const unknown = names.filter((n) => !hasUser(known, n));
  return unknown.length ? `Chưa có thành viên: ${unknown.join(", ")}. Nhờ trạm chủ thêm vào nhóm trước` : null;
};

app.post<{ Body: NewProject }>("/api/projects", async (req, reply) => {
  const key = String(req.body?.key ?? "").trim().toUpperCase();
  const name = String(req.body?.name ?? "").trim();
  if (!PROJECT_KEY_RE.test(key)) return reply.code(400).send({ error: "Mã dự án 2–6 ký tự, chữ in hoa hoặc số, bắt đầu bằng chữ" });
  if (!name) return reply.code(400).send({ error: "Thiếu tên dự án" });
  let parentId: number | null = null;
  if (req.body?.parentId != null) {
    const pid = Number(req.body.parentId);
    if (!Number.isInteger(pid) || pid <= 0) return reply.code(400).send({ error: "Dự án cha không hợp lệ" });
    const parent = await getProjectById(db, pid);
    if (!parent) return reply.code(404).send({ error: "Không có dự án cha" });
    if (parent.parentId != null) return reply.code(400).send({ error: "Chỉ hỗ trợ tạo dự án con dưới dự án chính" });
    if (!canSee(parent.id, rawUserOf(req), isHostReq(req))) return deny(reply, 403, "Bạn không thuộc dự án cha này", "forbidden");
    parentId = parent.id;
  }
  const memberList = cleanMemberList(req.body?.members);
  // Luôn gắn người tạo vào danh sách thành viên để dự án mới luôn có quyền hiển thị rõ ràng.
  if (rawUserOf(req) && !hasUser(memberList, rawUserOf(req))) memberList.unshift(rawUserOf(req));
  const unknownErr = await unknownForNonHost(req, memberList);
  if (unknownErr) return reply.code(400).send({ error: unknownErr });
  const project = await createProject(db, key, name.slice(0, 120), parentId, memberList);
  if (!project) return reply.code(409).send({ error: `Mã ${key} đã có` });
  for (const m of memberList) {
    const added = await touchMember(db, m);
    if (added) {
      const member = await getMember(db, m, onlineUsers());
      if (member) broadcast({ type: "member.added", member });
    }
  }
  changed();
  broadcast({ type: "project.created", project });
  await log(project.id, actorOf(req), "project.created", project.key, { title: project.name });
  return reply.code(201).send(project);
});

app.patch<{ Params: { key: string }; Body: { add?: string[]; remove?: string[] } }>("/api/projects/:key/members", async (req, reply) => {
  const key = String(req.params.key ?? "").trim().toUpperCase();
  if (!PROJECT_KEY_RE.test(key)) return reply.code(400).send({ error: "Mã dự án không hợp lệ" });
  const cur = await getProjectByKey(db, key);
  if (!cur) return reply.code(404).send({ error: "Không có dự án này" });
  const isHost = !hostOnly(req);
  if (!isHost && !canAccessProjectChat(cur, rawUserOf(req), false)) {
    return reply.code(403).send({ error: "Chỉ thành viên dự án hoặc trạm chủ mới đổi được thành viên dự án" });
  }
  const add = cleanMemberList(req.body?.add);
  const remove = cleanMemberList(req.body?.remove);
  const unknownErr = await unknownForNonHost(req, add);
  if (unknownErr) return reply.code(400).send({ error: unknownErr });
  for (const m of add) {
    const added = await touchMember(db, m);
    if (added) {
      const member = await getMember(db, m, onlineUsers());
      if (member) broadcast({ type: "member.added", member });
    }
  }
  const project = await patchProjectMembers(db, key, add, remove);
  if (!project) return reply.code(404).send({ error: "Không có dự án này" });
  changed();
  broadcast({ type: "project.updated", project });
  return project;
});

app.delete<{ Params: { key: string } }>("/api/projects/:key", async (req, reply) => {
  // Quyền project.delete đã kiểm ở hook; máy thành viên còn phải vào được dự án (và mọi dự án con) mới xóa được.
  const key = String(req.params.key ?? "").trim().toUpperCase();
  if (!PROJECT_KEY_RE.test(key)) return reply.code(400).send({ error: "Mã dự án không hợp lệ" });
  const subtree = await listProjectSubtree(db, key);
  if (!subtree.length) return reply.code(404).send({ error: "Không có dự án này" });
  if (!isHostReq(req) && subtree.some((p) => !canSee(p.id, rawUserOf(req)))) {
    return deny(reply, 403, "Bạn không thuộc dự án này", "forbidden");
  }
  await boards.flush();
  for (const p of subtree) {
    const projBoards = await boards.list(p.key);
    for (const b of projBoards) {
      await boards.remove(b.id);
      for (const [ws, bid] of boardOf) {
        if (bid === b.id) boardOf.delete(ws);
      }
    }
  }
  const deleted = await deleteProject(db, key);
  if (!deleted) return reply.code(404).send({ error: "Không có dự án này" });
  for (const p of subtree) {
    try { rmSync(join(FILES_DIR, p.key), { recursive: true, force: true }); } catch {}
    try { rmSync(join(REPOS_DIR, p.key), { recursive: true, force: true }); } catch {}
  }
  changed();
  for (const p of subtree) {
    broadcast({ type: "project.deleted", id: p.id, key: p.key });
  }
  return { ok: true, id: deleted.id, key: deleted.key, deletedKeys: subtree.map((p) => p.key) };
});

app.get<{ Params: { key: string } }>("/api/projects/:key/issues", async (req) => listIssues(db, req.params.key));

app.post<{ Params: { key: string }; Body: NewIssue }>("/api/projects/:key/issues", async (req, reply) => {
  const b = req.body ?? ({} as NewIssue);
  if (typeof b.title !== "string" || !b.title.trim()) return reply.code(400).send({ error: "Thiếu tiêu đề" });
  if (b.status && !ISSUE_STATUSES.includes(b.status)) return reply.code(400).send({ error: "Trạng thái không hợp lệ" });
  if (b.description != null && typeof b.description !== "string") return reply.code(400).send({ error: "Mô tả không hợp lệ" });
  const description = (b.description ?? "").slice(0, ISSUE_DESC_MAX);
  const issue = await createIssue(db, req.params.key, { ...b, title: b.title.trim(), description }, rawUserOf(req));
  if (!issue) return reply.code(404).send({ error: "Không có dự án" });
  changed();
  broadcast({ type: "issue.upserted", issue });
  await log(issue.projectId, actorOf(req), "issue.created", issue.key, { title: issue.title });
  const assignedList = parseAssignees(issue.assignee);
  if (assignedList.length) {
    await notify(assignedList, {
      kind: "issue.assigned", title: actorOf(req), body: `giao cho bạn ${issue.key}: ${issue.title}`, actor: actorOf(req),
      projectId: issue.projectId, link: { projectKey: projectKeyOf(issue.key), issueId: issue.id, issueKey: issue.key, view: "issue" },
    });
  }
  return reply.code(201).send(issue);
});

app.patch<{ Params: { id: string }; Body: IssuePatch }>("/api/issues/:id", async (req, reply) => {
  const p = { ...(req.body ?? {}) };
  if (p.status && !ISSUE_STATUSES.includes(p.status)) return reply.code(400).send({ error: "Trạng thái không hợp lệ" });
  if (p.title !== undefined) {
    if (typeof p.title !== "string" || !p.title.trim()) return reply.code(400).send({ error: "Tiêu đề trống" });
    p.title = p.title.trim();
  }
  if (p.description !== undefined) {
    if (typeof p.description !== "string") return reply.code(400).send({ error: "Mô tả không hợp lệ" });
    if (p.description.length > ISSUE_DESC_MAX) return reply.code(400).send({ error: `Mô tả quá ${ISSUE_DESC_MAX} ký tự` });
  }
  const before = await getIssue(db, Number(req.params.id));
  const issue = await updateIssue(db, Number(req.params.id), p);
  if (!before || !issue) return reply.code(404).send({ error: "Không có việc này" });
  changed();
  broadcast({ type: "issue.upserted", issue });
  if (before.status !== issue.status) {
    await log(issue.projectId, actorOf(req), "issue.moved", issue.key, { title: issue.title, from: before.status, to: issue.status });
  }
  const fields = (["title", "description", "assignee", "tag", "startDate", "dueDate"] as const).filter((f) => p[f] !== undefined && p[f] !== before[f]);
  if (fields.length) await log(issue.projectId, actorOf(req), "issue.updated", issue.key, { title: issue.title, fields });
  const actor = actorOf(req);
  const link = { projectKey: projectKeyOf(issue.key), issueId: issue.id, issueKey: issue.key, view: "issue" as const };
  const beforeSet = new Set(parseAssignees(before.assignee).map((x) => x.toLowerCase()));
  const afterList = parseAssignees(issue.assignee);
  const newlyAssigned = afterList.filter((n) => !beforeSet.has(n.toLowerCase()));
  if (newlyAssigned.length) {
    await notify(newlyAssigned, {
      kind: "issue.assigned", title: actor, body: `giao cho bạn ${issue.key}: ${issue.title}`, actor, projectId: issue.projectId, link,
    });
  }
  if (before.status !== issue.status) {
    const existingAssigned = afterList.filter((n) => beforeSet.has(n.toLowerCase()));
    if (existingAssigned.length) {
      await notify(existingAssigned, {
        kind: "issue.moved", title: actor, body: `chuyển ${issue.key} sang ${STATUS_LABEL[issue.status]}: ${issue.title}`, actor,
        projectId: issue.projectId, link,
      });
    }
    // Xong việc: báo thêm người tạo việc, nếu người đó chưa nhận thông báo nào ở trên (notify tự bỏ người thao tác và người ngoài dự án).
    if (issue.status === "done" && issue.createdBy && !hasUser(afterList, issue.createdBy)) {
      await notify([issue.createdBy], {
        kind: "issue.moved", title: actor, body: `đã đánh dấu xong ${issue.key} – ${issue.title}`, actor, projectId: issue.projectId, link,
      });
    }
  }
  return issue;
});

app.delete<{ Params: { id: string } }>("/api/issues/:id", async (req, reply) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Mã việc không hợp lệ" });
  await saveIssueToTrash(db, id, actorOf(req));
  const gone = await deleteIssue(db, id);
  if (!gone) return reply.code(404).send({ error: "Không có việc này" });
  changed();
  broadcast({ type: "issue.deleted", id: gone.id, projectId: gone.projectId });
  broadcast({ type: "trash.changed", projectId: gone.projectId });
  await log(gone.projectId, actorOf(req), "issue.deleted", gone.key, { title: gone.title });
  return { ok: true, id: gone.id };
});

// ---- checklist việc con ----
app.get<{ Params: { id: string } }>("/api/issues/:id/checklist", async (req) => listChecklist(db, Number(req.params.id)));

/** Sau mỗi thay đổi: đẩy danh sách mới + số đếm trên thẻ việc, ghi nhật ký. */
async function checklistChanged(req: FastifyRequest, issueId: number, action: "check.added" | "check.done" | "check.undone" | "check.removed", item: string) {
  const issue = await getIssue(db, issueId);
  if (!issue) return;
  changed();
  broadcast({ type: "checklist.changed", issueId, projectId: issue.projectId, items: await listChecklist(db, issueId) });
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
    const issue = await getIssue(db, item.issueId);
    if (issue) broadcast({ type: "checklist.changed", issueId: item.issueId, projectId: issue.projectId, items: await listChecklist(db, item.issueId) });
  }
  return item;
});

app.delete<{ Params: { id: string } }>("/api/checklist/:id", async (req, reply) => {
  const item = await deleteCheck(db, Number(req.params.id));
  if (!item) return reply.code(404).send({ error: "Không có việc con này" });
  await checklistChanged(req, item.issueId, "check.removed", item.text);
  return item;
});

// ---- bình luận trong việc ----
// Quyền dự án kiểm ở onRequest theo id việc / id bình luận. Không ghi nhật ký hoạt động, giống chat.
app.get<{ Params: { id: string } }>("/api/issues/:id/comments", async (req, reply) => {
  const issueId = Number(req.params.id);
  if (!(await getIssue(db, issueId))) return reply.code(404).send({ error: "Không có việc này" });
  return listIssueComments(db, issueId);
});

app.post<{ Params: { id: string }; Body: NewIssueComment }>("/api/issues/:id/comments", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (body.length > CHAT_MAX_LEN) return reply.code(400).send({ error: `Bình luận quá ${CHAT_MAX_LEN} ký tự` });
  const issue = await getIssue(db, Number(req.params.id));
  if (!issue) return reply.code(404).send({ error: "Không có việc này" });
  const attachments = await resolveChatAttachments(db, req.body?.attachments, me);
  if (!body && !attachments.length) return reply.code(400).send({ error: "Bình luận trống" });
  const comment = await addIssueComment(db, issue.id, me, body, attachments);
  const commentCount = await countIssueComments(db, issue.id);
  changed();
  broadcast({ type: "issue.comment.added", projectId: issue.projectId, issueId: issue.id, comment, commentCount });
  const key = projectKeyOf(issue.key);
  const link = { projectKey: key, issueId: issue.id, issueKey: issue.key, view: "issue" as const };
  const preview = chatSnippet(body, attachments);
  const proj = await getProjectById(db, issue.projectId);
  const pool = proj && proj.members.length > 0 ? proj.members : await memberNames();
  const mentioned = body ? findMentions(body, pool) : [];
  if (mentioned.length) {
    await notify(mentioned, {
      kind: "mention", title: me, body: `nhắc bạn trong ${issue.key}: ${preview}`, actor: me, projectId: issue.projectId, link,
    });
  }
  // Người được phân công và người tạo việc: bỏ ai đã nhận thông báo nhắc tên ở trên.
  const followers = [...parseAssignees(issue.assignee), issue.createdBy].filter((n) => n && !hasUser(mentioned, n));
  if (followers.length) {
    await notify(followers, {
      kind: "chat", title: me, body: `bình luận ${issue.key} – ${issue.title}: ${preview}`, actor: me, projectId: issue.projectId, link,
      groupKey: `issue-comments:${issue.id}`,
    });
  }
  return reply.code(201).send(comment);
});

app.delete<{ Params: { id: string } }>("/api/issue-comments/:id", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  const c = await getIssueComment(db, Number(req.params.id));
  if (!c) return reply.code(404).send({ error: "Không có bình luận này" });
  if (!sameUser(c.author, me) && !(await hasPerm(req, me, "issue.delete"))) {
    return reply.code(403).send({ error: "Chỉ người viết hoặc người có quyền xóa việc mới xóa được bình luận" });
  }
  const issue = await getIssue(db, c.issueId);
  await deleteIssueComment(db, c.id);
  const commentCount = await countIssueComments(db, c.issueId);
  changed();
  if (issue) broadcast({ type: "issue.comment.deleted", projectId: issue.projectId, issueId: c.issueId, id: c.id, commentCount });
  return { ok: true as const, id: c.id, issueId: c.issueId, commentCount };
});

// ---- tài liệu ----
app.get<{ Params: { key: string } }>("/api/projects/:key/docs", async (req) => listDocs(db, req.params.key));

/** Kiểm tra độ sâu cây tài liệu (tối đa 3 cấp) và tránh vòng lặp cha-con. */
async function validateDocParent(projectIdNum: number, docId: number | null, parentId: number | null): Promise<string | null> {
  if (parentId == null) return null;
  if (docId != null && parentId === docId) return "Không thể chọn chính trang này làm mục cha";
  const all = await listProjectDocsById(db, projectIdNum);
  const byId = new Map(all.map((d) => [d.id, d]));
  if (!byId.has(parentId)) return "Mục cha không thuộc dự án này";

  let depth = 0;
  let cur: number | null = parentId;
  const seen = new Set<number>();
  while (cur != null) {
    if (docId != null && cur === docId) return "Không thể chuyển mục vào bên trong trang con của chính nó";
    if (seen.has(cur)) return "Cây tài liệu bị vòng lặp";
    seen.add(cur);
    depth++;
    cur = byId.get(cur)?.parentId ?? null;
  }

  const heightOf = (id: number, visited = new Set<number>()): number => {
    if (visited.has(id)) return 1;
    visited.add(id);
    let maxChild = 0;
    for (const d of all) if (d.parentId === id) maxChild = Math.max(maxChild, heightOf(d.id, visited));
    return 1 + maxChild;
  };
  const subtreeH = docId != null ? heightOf(docId) : 1;
  if (depth + subtreeH > DOC_MAX_DEPTH) return `Tài liệu tối đa ${DOC_MAX_DEPTH} cấp`;
  return null;
}

app.post<{ Params: { key: string }; Body: { title?: string; body?: string; parentId?: number | null } }>("/api/projects/:key/docs", async (req, reply) => {
  const title = String(req.body?.title ?? "").trim();
  if (!title) return reply.code(400).send({ error: "Thiếu tiêu đề tài liệu" });
  const pid = await projectId(db, req.params.key);
  if (pid == null) return reply.code(404).send({ error: "Không có dự án" });
  const parentId = req.body?.parentId == null ? null : Number(req.body.parentId);
  if (parentId != null && (!Number.isInteger(parentId) || parentId <= 0)) return reply.code(400).send({ error: "Mục cha không hợp lệ" });
  const parentErr = await validateDocParent(pid, null, parentId);
  if (parentErr) return reply.code(400).send({ error: parentErr });
  const doc = await createDoc(db, req.params.key, title, String(req.body?.body ?? ""), actorOf(req), parentId);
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
  let nextParent: number | null | undefined = undefined;
  if (p.parentId !== undefined) {
    nextParent = p.parentId == null ? null : Number(p.parentId);
    if (nextParent != null && (!Number.isInteger(nextParent) || nextParent <= 0)) return reply.code(400).send({ error: "Mục cha không hợp lệ" });
    const parentErr = await validateDocParent(before.projectId, before.id, nextParent);
    if (parentErr) return reply.code(400).send({ error: parentErr });
  }
  const res = await updateDoc(db, before.id, {
    title: p.title?.trim(), body: p.body, parentId: nextParent, expectedVersion: p.expectedVersion,
  }, actorOf(req));
  if (!res) return reply.code(404).send({ error: "Không có tài liệu này" });
  if (!res.ok) {
    return reply.code(409).send({
      error: `Tài liệu vừa được ${res.current.updatedBy} cập nhật (phiên bản v${res.current.version})`,
      conflict: true,
      current: res.current,
    });
  }
  const doc = res.doc;
  changed();
  broadcast({ type: "doc.upserted", doc });
  // Gõ liên tục sẽ lưu nhiều lần: cùng người sửa trong 10 phút chỉ ghi nhật ký một lần.
  const quiet = before.updatedBy === doc.updatedBy && Date.now() - new Date(before.updatedAt).getTime() < 10 * 60_000;
  if (!quiet || p.title !== undefined || p.parentId !== undefined) await log(doc.projectId, actorOf(req), "doc.updated", null, { title: doc.title });
  return doc;
});

app.get<{ Params: { id: string } }>("/api/docs/:id/versions", async (req) => listDocVersions(db, Number(req.params.id)));

app.post<{ Params: { id: string }; Body: { versionId?: number } }>("/api/docs/:id/restore", async (req, reply) => {
  const vid = Number(req.body?.versionId);
  if (!Number.isInteger(vid) || vid <= 0) return reply.code(400).send({ error: "Phiên bản không hợp lệ" });
  const doc = await restoreDocVersion(db, Number(req.params.id), vid, actorOf(req));
  if (!doc) return reply.code(404).send({ error: "Không thấy tài liệu hoặc phiên bản này" });
  changed();
  broadcast({ type: "doc.upserted", doc });
  await log(doc.projectId, actorOf(req), "doc.updated", null, { title: `${doc.title} (khôi phục)` });
  return doc;
});

app.delete<{ Params: { id: string } }>("/api/docs/:id", async (req, reply) => {
  const before = await getDoc(db, Number(req.params.id));
  if (!before) return reply.code(404).send({ error: "Không có tài liệu này" });
  await saveDocToTrash(db, before, actorOf(req));
  const res = await deleteDoc(db, before.id);
  if (!res) return reply.code(404).send({ error: "Không có tài liệu này" });
  const key = projectAccess.get(res.doc.projectId)?.key;
  if (key) for (const id of res.deletedIds) moveDir(docImagesDir(key, id), deletedDocImagesDir(key, id));
  changed();
  for (const id of res.deletedIds) broadcast({ type: "doc.deleted", id, projectId: res.doc.projectId });
  broadcast({ type: "trash.changed", projectId: res.doc.projectId });
  await log(res.doc.projectId, actorOf(req), "doc.deleted", null, { title: res.doc.title });
  return res.doc;
});

// ---- ảnh của tài liệu: <KEY>/_tai-lieu/<id tài liệu>/<tên file>, trỏ tới theo tên file ----
const DOC_IMAGE_MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp",
};
const docImagesDir = (key: string, id: number) => join(FILES_DIR, key, "_tai-lieu", String(id));
/** Xóa tài liệu thì ảnh cất ở đây, khôi phục từ thùng rác thì chuyển về. */
const deletedDocImagesDir = (key: string, id: number) => join(FILES_DIR, "_DA_XOA", key, "_tai-lieu", String(id));
const moveDir = (from: string, to: string) => {
  if (!existsSync(from)) return;
  rmSync(to, { recursive: true, force: true });
  mkdirSync(dirname(to), { recursive: true });
  renameSync(from, to);
};
/** Tên ảnh dùng được: chỉ tên file (bỏ thư mục), đuôi ảnh quen, không ký tự lạ. */
const docImageName = (raw: string) => {
  const n = basename(raw.replace(/\\/g, "/")).trim();
  return n.length <= 120 && !n.startsWith(".") && !/[\x00-\x1f:*?"<>|]/.test(n) && DOC_IMAGE_MIME[extname(n).slice(1).toLowerCase()] ? n : null;
};
const docImageTarget = async (idRaw: string, nameRaw: string) => {
  const doc = await getDoc(db, Number(idRaw));
  const key = doc && projectAccess.get(doc.projectId)?.key;
  const name = docImageName(nameRaw);
  return { doc, dir: key ? docImagesDir(key, doc.id) : null, name };
};

app.get<{ Params: { id: string } }>("/api/docs/:id/images", async (req, reply) => {
  const { dir } = await docImageTarget(req.params.id, "x.png");
  if (!dir) return reply.code(404).send({ error: "Không có tài liệu này" });
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => docImageName(n)); } catch { /* chưa có ảnh */ }
  return names.sort((a, b) => a.localeCompare(b, "vi")).map((name): DocImage => {
    const st = statSync(join(dir, name));
    return { name, size: st.size, updatedAt: st.mtime.toISOString() };
  });
});

/** Tải ảnh lên, thân là byte ảnh (application/octet-stream). Trùng tên thì thay ảnh cũ. */
app.put<{ Params: { id: string; name: string } }>("/api/docs/:id/images/:name", async (req, reply) => {
  const { dir, name } = await docImageTarget(req.params.id, req.params.name);
  if (!dir) return reply.code(404).send({ error: "Không có tài liệu này" });
  if (!name) return reply.code(415).header("connection", "close").send({ error: "Chỉ nhận ảnh PNG, JPG, GIF, WEBP, SVG, BMP" });
  const full = join(dir, name);
  mkdirSync(dir, { recursive: true });
  const max = DOC_IMAGE_MAX_MB * 1024 * 1024;
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _e, cb) { size += chunk.length; cb(size > max ? new Error(`Ảnh quá ${DOC_IMAGE_MAX_MB} MB`) : null, chunk); },
  });
  try {
    await pipeline(req.body as Readable, counter, createWriteStream(full + ".tmp"));
    renameSync(full + ".tmp", full);
  } catch (e) {
    try { unlinkSync(full + ".tmp"); } catch { /* đã xóa */ }
    const code = (e as NodeJS.ErrnoException).code;
    return reply.code(code ? 500 : 413).header("connection", "close").send({ error: code ? `Không ghi được ảnh (${code})` : (e as Error).message });
  }
  changed();
  return reply.code(201).send({ name, size, updatedAt: new Date().toISOString() } satisfies DocImage);
});

app.get<{ Params: { id: string; name: string } }>("/api/docs/:id/images/:name", async (req, reply) => {
  const { dir, name } = await docImageTarget(req.params.id, req.params.name);
  const full = dir && name ? join(dir, name) : null;
  if (!full || !existsSync(full)) return reply.code(404).send({ error: "Không có ảnh này" });
  return reply
    .header("content-type", DOC_IMAGE_MIME[extname(full).slice(1).toLowerCase()])
    .header("cache-control", "no-cache")
    .header("x-content-type-options", "nosniff")
    .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox") // SVG mở thẳng cũng không chạy được script
    .send(createReadStream(full));
});

app.delete<{ Params: { id: string; name: string } }>("/api/docs/:id/images/:name", async (req, reply) => {
  const { dir, name } = await docImageTarget(req.params.id, req.params.name);
  const full = dir && name ? join(dir, name) : null;
  if (!full || !existsSync(full)) return reply.code(404).send({ error: "Không có ảnh này" });
  unlinkSync(full);
  changed();
  return { ok: true };
});

// ---- thùng rác 7 ngày (thẻ Kanban & Tài liệu) ----
app.get<{ Params: { key: string } }>("/api/projects/:key/trash", async (req) => listTrash(db, req.params.key));

app.post<{ Params: { id: string } }>("/api/trash/:id/restore", async (req, reply) => {
  const restored = await restoreTrashItem(db, Number(req.params.id), actorOf(req));
  if (!restored) return reply.code(404).send({ error: "Không thấy mục này trong thùng rác" });
  changed();
  if (restored.issue) broadcast({ type: "issue.upserted", issue: restored.issue });
  if (restored.doc) {
    const key = projectAccess.get(restored.projectId)?.key;
    if (key && restored.fromDocId) moveDir(deletedDocImagesDir(key, restored.fromDocId), docImagesDir(key, restored.doc.id));
    broadcast({ type: "doc.upserted", doc: restored.doc });
  }
  broadcast({ type: "trash.changed", projectId: restored.projectId });
  return restored;
});

app.delete<{ Params: { id: string } }>("/api/trash/:id", async (req, reply) => {
  const gone = await deleteTrashItem(db, Number(req.params.id));
  if (!gone) return reply.code(404).send({ error: "Không thấy mục này trong thùng rác" });
  changed();
  broadcast({ type: "trash.changed", projectId: gone.projectId });
  return { ok: true, id: gone.id };
});

// ---- bảng trắng: trang, ảnh dán vào trang ----
const BOARD_FILE_ID = /^[A-Za-z0-9_-]{1,100}$/;
const BOARD_IMAGE_EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/bmp": "bmp",
};
const BOARD_EXT_MIME = Object.fromEntries(Object.entries(BOARD_IMAGE_EXT).map(([m, e]) => [e, m]));
/** Ảnh của trang nằm trong thư mục file của dự án: <KEY>/_bang-trang/<id trang>/<id ảnh>.<đuôi> */
const boardFilesDir = (key: string, id: number) => join(FILES_DIR, key, "_bang-trang", String(id));
const boardFiles = (key: string, id: number) => {
  try { return readdirSync(boardFilesDir(key, id)).filter((n) => !n.endsWith(".tmp")).map((n) => n.replace(/\.[^.]+$/, "")); }
  catch { return []; }
};
const findBoardFile = (key: string, id: number, fileId: string) => {
  for (const ext of Object.values(BOARD_IMAGE_EXT)) {
    const full = join(boardFilesDir(key, id), `${fileId}.${ext}`);
    if (existsSync(full)) return { full, mime: BOARD_EXT_MIME[ext] };
  }
  return null;
};
const boardTitle = (v: unknown) => String(v ?? "").trim().slice(0, BOARD_TITLE_MAX);

app.get<{ Params: { key: string } }>("/api/projects/:key/boards", async (req) => boards.list(req.params.key));

app.post<{ Params: { key: string }; Body: { title?: string } }>("/api/projects/:key/boards", async (req, reply) => {
  const title = boardTitle(req.body?.title);
  if (!title) return reply.code(400).send({ error: "Thiếu tên trang" });
  const pid = await projectId(db, req.params.key);
  if (pid == null) return reply.code(404).send({ error: "Không có dự án" });
  const board = await boards.create(pid, title, actorOf(req));
  changed();
  broadcast({ type: "board.upserted", board });
  await log(pid, actorOf(req), "board.created", null, { title });
  return reply.code(201).send(board);
});

app.get<{ Params: { id: string } }>("/api/boards/:id", async (req, reply) => {
  const id = Number(req.params.id);
  const info = await boards.info(id);
  if (!info) return reply.code(404).send({ error: "Không có trang này" });
  return boards.get(id, boardFiles(info.projectKey, id));
});

app.patch<{ Params: { id: string }; Body: BoardPatch }>("/api/boards/:id", async (req, reply) => {
  const p = req.body ?? {};
  const patch: BoardPatch = {};
  if (p.title !== undefined) {
    patch.title = boardTitle(p.title);
    if (!patch.title) return reply.code(400).send({ error: "Tên trang trống" });
  }
  if (p.position !== undefined) {
    if (!Number.isInteger(p.position) || p.position < 0) return reply.code(400).send({ error: "Thứ tự không hợp lệ" });
    patch.position = p.position;
  }
  const before = await boards.info(Number(req.params.id));
  if (!before) return reply.code(404).send({ error: "Không có trang này" });
  const board = await boards.patch(before.id, patch, actorOf(req));
  if (!board) return reply.code(404).send({ error: "Không có trang này" });
  changed();
  broadcast({ type: "board.upserted", board });
  if (patch.title !== undefined && patch.title !== before.title) {
    await log(board.projectId, actorOf(req), "board.renamed", null, { title: board.title, from: before.title, to: board.title });
  }
  return board;
});

app.delete<{ Params: { id: string } }>("/api/boards/:id", async (req, reply) => {
  const id = Number(req.params.id);
  const board = await boards.remove(id);
  if (!board) return reply.code(404).send({ error: "Không có trang này" });
  try { rmSync(boardFilesDir(board.projectKey, id), { recursive: true, force: true }); } catch { /* không có ảnh */ }
  boardOf.forEach((b, ws) => { if (b === id) boardOf.delete(ws); });
  changed();
  broadcast({ type: "board.deleted", id, projectId: board.projectId });
  await log(board.projectId, actorOf(req), "board.deleted", null, { title: board.title });
  return board;
});

/** Tải ảnh lên: thân là byte ảnh (application/octet-stream), ?type=image/png. Đã có thì bỏ qua. */
app.put<{ Params: { id: string; fileId: string }; Querystring: { type?: string } }>("/api/boards/:id/files/:fileId", async (req, reply) => {
  const id = Number(req.params.id), { fileId } = req.params;
  const ext = BOARD_IMAGE_EXT[String(req.query.type ?? "")];
  if (!BOARD_FILE_ID.test(fileId)) return reply.code(400).send({ error: "Mã ảnh không hợp lệ" });
  if (!ext) return reply.code(415).send({ error: "Chỉ nhận ảnh PNG, JPG, GIF, WEBP, SVG, BMP" });
  const info = await boards.info(id);
  if (!info) return reply.code(404).send({ error: "Không có trang này" });
  if (findBoardFile(info.projectKey, id, fileId)) { (req.body as Readable)?.resume?.(); return { id: fileId, existed: true }; }
  const full = join(boardFilesDir(info.projectKey, id), `${fileId}.${ext}`);
  mkdirSync(dirname(full), { recursive: true });
  const max = BOARD_IMAGE_MAX_MB * 1024 * 1024;
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _e, cb) { size += chunk.length; cb(size > max ? new Error(`Ảnh quá ${BOARD_IMAGE_MAX_MB} MB`) : null, chunk); },
  });
  try {
    await pipeline(req.body as Readable, counter, createWriteStream(full + ".tmp"));
    renameSync(full + ".tmp", full);
  } catch (e) {
    try { unlinkSync(full + ".tmp"); } catch { /* đã xóa */ }
    const code = (e as NodeJS.ErrnoException).code;
    // Chưa đọc hết thân yêu cầu: đóng kết nối để máy gửi không dùng lại kết nối dở dang.
    return reply.code(code ? 500 : 413).header("connection", "close").send({ error: code ? `Không ghi được ảnh (${code})` : (e as Error).message });
  }
  return reply.code(201).send({ id: fileId, existed: false, size });
});

app.get<{ Params: { id: string; fileId: string } }>("/api/boards/:id/files/:fileId", async (req, reply) => {
  const id = Number(req.params.id), { fileId } = req.params;
  if (!BOARD_FILE_ID.test(fileId)) return reply.code(400).send({ error: "Mã ảnh không hợp lệ" });
  const info = await boards.info(id);
  const f = info && findBoardFile(info.projectKey, id, fileId);
  if (!f) return reply.code(404).send({ error: "Không có ảnh này" });
  // id ảnh là mã băm nội dung: không bao giờ đổi, cho máy giữ lâu.
  return reply.header("content-type", f.mime).header("cache-control", "max-age=31536000, immutable").send(createReadStream(f.full));
});

// ---- báo cáo: tổng hợp việc và lỗi theo kỳ ----
app.get<{ Params: { key: string }; Querystring: { from?: string; to?: string } }>("/api/projects/:key/report", async (req, reply) => {
  const { from, to } = req.query;
  if (!validDate(from) || !validDate(to)) return reply.code(400).send({ error: "Kỳ báo cáo cần from, to dạng YYYY-MM-DD" });
  if (from > to) return reply.code(400).send({ error: "Ngày bắt đầu sau ngày kết thúc" });
  if (Date.parse(to) - Date.parse(from) > 366 * 86_400_000) return reply.code(400).send({ error: "Kỳ báo cáo dài quá 1 năm" });
  const r = await buildReport(db, req.params.key, from, to);
  if (!r) return reply.code(404).send({ error: "Không có dự án" });
  return r;
});

// ---- thư báo cáo: nháp, đã gửi; mỗi người chỉ thấy thư của mình ----
/** Danh sách email: bỏ trống, bỏ trùng; sai dạng thì trả lỗi. */
function emails(v: unknown, label: string): string[] | string {
  if (!Array.isArray(v)) return `${label} phải là danh sách email`;
  const out: string[] = [];
  for (const raw of v) {
    const e = String(raw ?? "").trim();
    if (!e) continue;
    if (!EMAIL_RE.test(e) || e.length > 254) return `${label}: "${e.slice(0, 60)}" không phải email`;
    if (!out.some((x) => x.toLowerCase() === e.toLowerCase())) out.push(e);
  }
  return out;
}
function mailPatch(b: Record<string, unknown> | undefined): MailPatch | string {
  const p: MailPatch = {};
  if (!b) return p;
  if (b.to !== undefined) { const r = emails(b.to, "Người nhận"); if (typeof r === "string") return r; p.to = r; }
  if (b.cc !== undefined) { const r = emails(b.cc, "CC"); if (typeof r === "string") return r; p.cc = r; }
  if ((p.to?.length ?? 0) + (p.cc?.length ?? 0) > MAIL_RECIPIENTS_MAX) return `Tối đa ${MAIL_RECIPIENTS_MAX} người nhận`;
  if (b.subject !== undefined) {
    p.subject = String(b.subject ?? "").replace(/[\r\n]+/g, " ").trim();
    if (p.subject.length > MAIL_SUBJECT_MAX) return `Tiêu đề dài quá ${MAIL_SUBJECT_MAX} ký tự`;
  }
  if (b.bodyHtml !== undefined) {
    p.bodyHtml = String(b.bodyHtml ?? "");
    if (Buffer.byteLength(p.bodyHtml) > MAIL_BODY_MAX_KB * 1024) return `Nội dung thư quá ${MAIL_BODY_MAX_KB} KB`;
  }
  for (const k of ["periodFrom", "periodTo"] as const) {
    if (b[k] === undefined) continue;
    if (b[k] !== null && !validDate(b[k])) return "Kỳ báo cáo phải dạng YYYY-MM-DD";
    p[k] = b[k] as string | null;
  }
  return p;
}
/** Thư của chính người hỏi; thư người khác coi như không có. */
async function ownMail(req: FastifyRequest<{ Params: { id: string } }>) {
  const m = await getMail(db, Number(req.params.id));
  return m && m.author === actorOf(req) ? m : null;
}
const mailChanged = (m: Awaited<ReturnType<typeof getMail>>) => {
  if (!m) return;
  changed();
  sendTo([m.author], { type: "mail.upserted", mail: summary(m) });
};

app.get<{ Params: { key: string } }>("/api/projects/:key/mails", async (req) => listMails(db, req.params.key, actorOf(req)));

app.post<{ Params: { key: string }; Body: Record<string, unknown> }>("/api/projects/:key/mails", async (req, reply) => {
  const p = mailPatch(req.body);
  if (typeof p === "string") return reply.code(400).send({ error: p });
  const pid = await projectId(db, req.params.key);
  if (pid == null) return reply.code(404).send({ error: "Không có dự án" });
  const m = await createMail(db, pid, actorOf(req), p);
  mailChanged(m);
  return reply.code(201).send(m);
});

app.get<{ Params: { id: string } }>("/api/mails/:id", async (req, reply) =>
  (await ownMail(req)) ?? reply.code(404).send({ error: "Không có thư này" }));

app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>("/api/mails/:id", async (req, reply) => {
  const before = await ownMail(req);
  if (!before) return reply.code(404).send({ error: "Không có thư này" });
  if (before.status === "sent") return reply.code(409).send({ error: "Thư đã gửi, không sửa được" });
  const p = mailPatch(req.body);
  if (typeof p === "string") return reply.code(400).send({ error: p });
  if ((p.to ?? before.to).length + (p.cc ?? before.cc).length > MAIL_RECIPIENTS_MAX) return reply.code(400).send({ error: `Tối đa ${MAIL_RECIPIENTS_MAX} người nhận` });
  const m = await updateMail(db, before.id, p);
  mailChanged(m);
  return m;
});

app.delete<{ Params: { id: string } }>("/api/mails/:id", async (req, reply) => {
  const before = await ownMail(req);
  if (!before) return reply.code(404).send({ error: "Không có thư này" });
  const m = await deleteMail(db, before.id);
  changed();
  sendTo([before.author], { type: "mail.deleted", id: before.id, projectId: before.projectId });
  return m;
});

const sendingMail = new Set<number>(); // chống bấm GỬI hai lần
app.post<{ Params: { id: string }; Body: { refreshToken?: string } }>("/api/mails/:id/send", async (req, reply) => {
  const m = await ownMail(req);
  if (!m) return reply.code(404).send({ error: "Không có thư này" });
  if (m.status === "sent") return reply.code(409).send({ error: "Thư này đã gửi rồi" });
  const token = String(req.body?.refreshToken ?? "");
  if (!token) return reply.code(401).send({ error: "Chưa kết nối Gmail trên máy này (Cài đặt → Kết nối Gmail)", reconnect: true });
  if (!m.to.length) return reply.code(400).send({ error: "Chưa có người nhận" });
  if (!m.subject.trim()) return reply.code(400).send({ error: "Chưa có tiêu đề" });
  if (!m.bodyHtml.replace(/<[^>]*>|&nbsp;|\s/g, "")) return reply.code(400).send({ error: "Thư chưa có nội dung" });
  if (sendingMail.has(m.id)) return reply.code(409).send({ error: "Thư đang được gửi" });
  sendingMail.add(m.id);
  try {
    const r = await gmail.send(token, { fromName: m.author, to: m.to, cc: m.cc, subject: m.subject, html: m.bodyHtml });
    const sent = await markSent(db, m.id, r.email, r.id);
    mailChanged(sent);
    await log(m.projectId, m.author, "report.sent", null, { title: m.subject, count: m.to.length + m.cc.length });
    return sent;
  } catch (e) {
    if (e instanceof GmailError) return reply.code(e.status).send({ error: e.message, reconnect: e.reconnect });
    throw e;
  } finally { sendingMail.delete(m.id); }
});

// ---- Gmail của từng người: trạm chủ chỉ làm trung gian, không lưu token ----
const gmailFail = (reply: FastifyReply, e: unknown) => {
  if (e instanceof GmailError) return reply.code(e.status).send({ error: e.message, reconnect: e.reconnect });
  throw e;
};
app.post<{ Body: { redirect?: string; loginHint?: string } }>("/api/gmail/auth", async (req, reply) => {
  try { return gmail.start(String(req.body?.redirect ?? ""), req.body?.loginHint); } catch (e) { return gmailFail(reply, e); }
});
app.post<{ Body: { code?: string; state?: string } }>("/api/gmail/token", async (req, reply) => {
  const { code, state } = req.body ?? {};
  if (!code || !state) return reply.code(400).send({ error: "Thiếu mã đăng nhập" });
  try { return await gmail.finish(String(code), String(state)); } catch (e) { return gmailFail(reply, e); }
});
/** Thử token Gmail của máy gọi tới: còn dùng được không (không gửi thư). */
app.post<{ Body: { refreshToken?: string } }>("/api/gmail/check", async (req, reply) => {
  if (!req.body?.refreshToken) return reply.code(400).send({ error: "Thiếu token" });
  try { return await gmail.check(String(req.body.refreshToken)); } catch (e) { return gmailFail(reply, e); }
});
app.post<{ Body: { refreshToken?: string } }>("/api/gmail/revoke", async (req) => {
  if (req.body?.refreshToken) await gmail.revoke(String(req.body.refreshToken));
  return { ok: true };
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
  let folder = "";
  try { folder = decodeURIComponent(String(req.headers[FILE_FOLDER_HEADER] ?? "")).trim().replace(/^\/+|\/+$/g, "").slice(0, 80); } catch {}
  const file = await addFile(db, pid, name, rel, size, actorOf(req), folder);
  changed();
  broadcast({ type: "file.added", file });
  await log(pid, actorOf(req), "file.uploaded", null, { title: name });
  return reply.code(201).send(file);
});

app.patch<{ Params: { id: string }; Body: { folder?: string } }>("/api/files/:id", async (req, reply) => {
  const folder = String(req.body?.folder ?? "").trim().replace(/^\/+|\/+$/g, "").slice(0, 80);
  const file = await updateFileFolder(db, Number(req.params.id), folder);
  if (!file) return reply.code(404).send({ error: "Không có file này" });
  changed();
  broadcast({ type: "file.updated", file });
  return file;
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
  const where = meeting.mode === "in_person" ? (meeting.location ? ` · ${meeting.location}` : "") : ` · ${MEETING_MODE_LABEL.meet}`;
  const recips = await meetingRecipients(meeting.projectId, meeting.attendees, meeting.createdBy);
  await notify(recips, {
    kind: "meeting.soon",
    title: `Lịch họp mới: ${meeting.title}`,
    body: `${actorOf(req)} đặt lịch lúc ${fmtDateTimeVn(new Date(meeting.startsAt))}${where}`,
    actor: actorOf(req),
    projectId: meeting.projectId,
    link: { projectKey: req.params.key.toUpperCase(), meetingId: meeting.id, meetUrl: meeting.meetUrl || undefined, view: "meetings" },
    groupKey: `meeting-new:${meeting.id}`,
  });
  void remindMeetings();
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

// Chỉ app trên chính máy trạm chủ được nhập Client secret, kết nối, ngắt Google (hostOnly ở đầu file).
const callbackUrl = () => `http://127.0.0.1:${PORT}/api/google/callback`;
const page = (ok: boolean, msg: string) => `<!doctype html><html lang="vi"><meta charset="utf-8"><title>CoreDesk – Google</title>
<body style="font:16px system-ui;background:#0d1215;color:#e7eef2;display:grid;place-items:center;height:90vh">
<div style="text-align:center"><h2 style="color:${ok ? "#3ec46d" : "#ef5350"}">${ok ? "ĐÃ KẾT NỐI GOOGLE" : "KẾT NỐI GOOGLE LỖI"}</h2>
<p>${msg.replace(/[<>&]/g, "")}</p><p style="color:#8a99a3">Có thể đóng tab này và quay lại CoreDesk.</p></div></body></html>`;

app.get("/api/google/status", async () => google.current());
/** Thử token Google của trạm chủ. Máy nào gọi cũng được (chỉ đọc trạng thái), mỗi 10 s tối đa một lần gọi Google. */
app.post("/api/google/check", async () => google.check());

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
app.post("/api/chat/files", async (req, reply) => {
  const uploader = rawUserOf(req);
  if (!uploader) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  let name = "";
  try { name = decodeURIComponent(String(req.headers[FILE_NAME_HEADER] ?? "")).trim(); } catch { /* tên hỏng */ }
  if (!name) name = `tep_${stamp()}`;
  const rawMime = String(req.headers[CHAT_MIME_HEADER] ?? "application/octet-stream").trim().slice(0, 120);
  const mime = /^[a-z0-9.+-]+\/[a-z0-9.+_-]+$/i.test(rawMime.split(";")[0].trim())
    ? rawMime.split(";")[0].trim().toLowerCase()
    : "application/octet-stream";
  const id = `${stamp()}_${Math.random().toString(36).slice(2, 8)}`;
  const rel = join("_CHAT", `${id}_${safeName(name)}`);
  const full = join(FILES_DIR, rel);
  mkdirSync(dirname(full), { recursive: true });
  const max = CHAT_FILE_MAX_MB * 1024 * 1024;
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _e, cb) { size += chunk.length; cb(size > max ? new Error(`Tệp quá ${CHAT_FILE_MAX_MB} MB`) : null, chunk); },
  });
  try {
    await pipeline(req.body as Readable, counter, createWriteStream(full + ".tmp"));
    renameSync(full + ".tmp", full);
  } catch (e) {
    try { unlinkSync(full + ".tmp"); } catch { /* đã xóa */ }
    const code = (e as NodeJS.ErrnoException).code;
    return reply.code(code ? 500 : 413).send({ error: code ? `Không ghi được vào ${FILES_DIR} (${code})` : (e as Error).message });
  }
  const att = await addChatUpload(db, id, name.slice(0, 180), mime, size, rel, uploader);
  changed();
  return reply.code(201).send(att);
});

app.get<{ Params: { id: string }; Querystring: { download?: string } }>("/api/chat/files/:id", async (req, reply) => {
  const id = String(req.params.id ?? "").trim();
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) return reply.code(400).send({ error: "Mã tệp không hợp lệ" });
  const f = await getChatUpload(db, id);
  const full = f && join(FILES_DIR, f.stored);
  if (!f || !full || !existsSync(full)) return reply.code(404).send({ error: "Không thấy tệp trên trạm chủ" });
  const requester = rawUserOf(req);
  const scope = await findChatUploadScope(db, f.id);
  // Tệp gắn trong bình luận việc / chèn vào mô tả việc: thành viên dự án đó được xem.
  const issueProjects = await findIssueUploadProjects(db, f.id, (pid) => canSee(pid, f.uploader));
  if (issueProjects.some((pid) => canSee(pid, requester))) {
    // thành viên dự án có việc chứa tệp: cho xem
  } else if (scope?.conversationId != null) {
    const conv = await getConversation(db, scope.conversationId);
    if (!conv || !requester || !hasUser(conv.members, requester)) {
      return reply.code(403).send({ error: "Bạn không có quyền xem tệp của cuộc trò chuyện này" });
    }
  } else if (scope?.projectId != null) {
    const proj = await getProjectById(db, scope.projectId);
    if (!proj || !canAccessProjectChat(proj, requester)) {
      return reply.code(403).send({ error: "Chỉ thành viên thuộc dự án mới xem được tệp này" });
    }
  } else if (issueProjects.length) {
    return reply.code(403).send({ error: "Chỉ thành viên thuộc dự án mới xem được tệp này" });
  } else {
    // Tệp vừa tải lên chờ gửi tin: chỉ đúng người tải lên mới xem được.
    if (!requester || !sameUser(f.uploader, requester)) {
      return reply.code(403).send({ error: "Không có quyền truy cập tệp này" });
    }
  }
  const inline = isChatImageMime(f.mime) && req.query.download !== "1";
  reply.header("content-type", inline ? f.mime : "application/octet-stream");
  reply.header("content-length", statSync(full).size);
  reply.header("content-disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  if (inline) reply.header("cache-control", "private, max-age=86400");
  return reply.send(createReadStream(full));
});

app.get<{ Params: { key: string }; Querystring: { before?: string; limit?: string; pinned?: string; q?: string } }>("/api/projects/:key/messages", async (req, reply) => {
  const proj = await getProjectByKey(db, req.params.key);
  if (!proj) return reply.code(404).send({ error: "Không có dự án" });
  if (!canAccessProjectChat(proj, rawUserOf(req), isHostReq(req))) {
    return reply.code(403).send({ error: "Chỉ thành viên thuộc dự án này mới xem được chat nhóm dự án" });
  }
  if (req.query.pinned === "1") return listPinnedMessages(db, proj.key);
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (q) return searchMessages(db, proj.key, q.slice(0, 200));
  const before = Number(req.query.before);
  return listMessages(db, req.params.key, Number.isInteger(before) && before > 0 ? before : null, Number(req.query.limit ?? CHAT_PAGE) || CHAT_PAGE);
});

app.post<{ Params: { key: string }; Body: NewChatMessage }>("/api/projects/:key/messages", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (body.length > CHAT_MAX_LEN) return reply.code(400).send({ error: `Tin nhắn quá ${CHAT_MAX_LEN} ký tự` });
  const proj = await getProjectByKey(db, req.params.key);
  if (!proj) return reply.code(404).send({ error: "Không có dự án" });
  if (!canAccessProjectChat(proj, me, isHostReq(req))) {
    return reply.code(403).send({ error: "Chỉ thành viên thuộc dự án này mới gửi được tin trong chat nhóm dự án" });
  }
  const attachments = await resolveChatAttachments(db, req.body?.attachments, me);
  if (!body && !attachments.length) return reply.code(400).send({ error: "Tin nhắn trống" });
  const replyToId = req.body?.replyToId == null ? null : Number(req.body.replyToId);
  if (replyToId != null && (await getMessage(db, replyToId))?.projectId !== proj.id) {
    return reply.code(400).send({ error: "Tin được trả lời không có hoặc đã bị xóa" });
  }
  const message = await addMessage(db, proj.id, me, body, replyToId, attachments);
  changed();
  broadcast({ type: "chat.added", message });
  const pool = proj.members.length > 0 ? proj.members : (await memberNames()).filter((n) => isAdminName(n));
  const mentioned = body ? findMentions(body, pool) : [];
  const preview = chatSnippet(body, attachments);
  const link = { projectKey: proj.key, messageId: message.id, view: "chat" as const };
  if (mentioned.length) {
    await notify(mentioned, {
      kind: "mention", title: message.sender, body: `nhắc bạn trong chat ${proj.key}: ${preview}`, actor: message.sender, projectId: proj.id,
      link,
    });
  }
  const rest = pool.filter((m) => !sameUser(m, me) && !mentioned.some((x) => sameUser(x, m)));
  if (rest.length) {
    await notify(rest, {
      kind: "chat", title: `Chat ${proj.key} · ${proj.name}`, body: `${message.sender}: ${preview}`, actor: message.sender, projectId: proj.id,
      link, groupKey: `proj-chat:${proj.id}`,
    });
  }
  return reply.code(201).send(message);
});

app.post<{ Params: { key: string } }>("/api/projects/:key/chat/read", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  const proj = await getProjectByKey(db, req.params.key);
  if (!proj) return reply.code(404).send({ error: "Không có dự án" });
  const done = await markGroupRead(db, me, `proj-chat:${proj.id}`);
  const unread = await unreadCount(db, me);
  if (done.length) { changed(); sendTo([me], { type: "notification.read", ids: done, unread }); }
  return { ids: done, unread };
});

app.delete<{ Params: { id: string } }>("/api/messages/:id", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  const m = await getMessage(db, Number(req.params.id));
  if (!m) {
    // tin trong cuộc trò chuyện nhóm/cá nhân
    const c = await getConversationMessage(db, Number(req.params.id));
    if (!c) return reply.code(404).send({ error: "Không có tin nhắn này" });
    if (!sameUser(c.sender, me)) return reply.code(403).send({ error: "Chỉ xóa được tin của mình" });
    const conv = await getConversation(db, c.conversationId);
    await deleteMessage(db, c.id);
    changed();
    sendTo(conv?.members ?? [me], { type: "dm.deleted", id: c.id, conversationId: c.conversationId });
    return { ok: true };
  }
  if (!sameUser(m.sender, me)) return reply.code(403).send({ error: "Chỉ xóa được tin của mình" });
  await deleteMessage(db, m.id);
  changed();
  broadcast({ type: "chat.deleted", id: m.id, projectId: m.projectId });
  return { ok: true };
});

/**
 * Tin thuộc kênh dự án hay cuộc trò chuyện, và người gọi có ở trong đó không.
 * Kênh dự án: hook onRequest đã chặn người ngoài dự án (ITEM_PROJECT_SQL.messages); ở đây kiểm thêm để không phụ thuộc hook.
 */
type MsgTarget =
  | { ok: true; sender: string; body: string; hasAttachments: boolean; projectId: number; members: string[]; conv: null }
  | { ok: true; sender: string; body: string; hasAttachments: boolean; projectId: null; members: string[]; conv: ConversationInfo }
  | { ok: false; code: number; error: string };
async function messageTarget(req: FastifyRequest<{ Params: { id: string } }>): Promise<MsgTarget> {
  const me = rawUserOf(req);
  if (!me) return { ok: false, code: 401, error: "Thiếu thông tin người dùng" };
  const s = await findMessageScope(db, Number(req.params.id));
  if (!s) return { ok: false, code: 404, error: "Không có tin nhắn này" };
  const base = { ok: true as const, sender: s.sender, body: s.body, hasAttachments: s.attachments.length > 0 };
  if (s.conversationId != null) {
    const conv = await getConversation(db, s.conversationId);
    if (!conv || !hasUser(conv.members, me)) return { ok: false, code: 403, error: "Bạn không ở trong cuộc trò chuyện này" };
    return { ...base, projectId: null, members: conv.members, conv };
  }
  const proj = s.projectId == null ? null : await getProjectById(db, s.projectId);
  if (!proj) return { ok: false, code: 404, error: "Không có tin nhắn này" };
  if (!canSee(proj.id, me) || !canAccessProjectChat(proj, me)) return { ok: false, code: 403, error: "Bạn không thuộc dự án này" };
  return { ...base, projectId: proj.id, members: proj.members, conv: null };
}
/** Đọc lại tin sau khi sửa/ghim và báo realtime đúng người. */
async function messageChanged(t: Extract<MsgTarget, { ok: true }>, id: number) {
  changed();
  if (t.conv) {
    const message = (await getConversationMessage(db, id))!;
    sendTo(t.conv.members, { type: "dm.updated", message });
    return message;
  }
  const message = (await getMessage(db, id))!;
  broadcast({ type: "chat.updated", message });
  return message;
}

app.patch<{ Params: { id: string }; Body: ChatMessageEdit }>("/api/messages/:id", async (req, reply) => {
  const t = await messageTarget(req);
  if (!t.ok) return reply.code(t.code).send({ error: t.error });
  if (!sameUser(t.sender, rawUserOf(req))) return reply.code(403).send({ error: "Chỉ sửa được tin của mình" });
  if (typeof req.body?.body !== "string") return reply.code(400).send({ error: "Thiếu nội dung tin nhắn" });
  const body = req.body.body.trim();
  if (body.length > CHAT_MAX_LEN) return reply.code(400).send({ error: `Tin nhắn quá ${CHAT_MAX_LEN} ký tự` });
  if (!body && !t.hasAttachments) return reply.code(400).send({ error: "Tin nhắn trống" });
  const id = Number(req.params.id);
  if (body !== t.body) await editMessageBody(db, id, body);
  return messageChanged(t, id);
});

/** Ghim/bỏ ghim: mọi người trong kênh dự án hoặc cuộc trò chuyện đều làm được (như gửi tin). */
app.post<{ Params: { id: string }; Body: ChatMessagePin }>("/api/messages/:id/pin", async (req, reply) => {
  const t = await messageTarget(req);
  if (!t.ok) return reply.code(t.code).send({ error: t.error });
  if (typeof req.body?.pinned !== "boolean") return reply.code(400).send({ error: "Thiếu pinned (true/false)" });
  const id = Number(req.params.id);
  await setMessagePinned(db, id, req.body.pinned ? rawUserOf(req) : null);
  return messageChanged(t, id);
});

// ---- Việc của tôi (mọi dự án) và tìm toàn cục ----
/** Dự án người gọi vào được, cùng cách lọc với GET /api/projects. */
const myProjects = async (req: FastifyRequest) => (await listProjects(db)).filter((p) => canSee(p.id, rawUserOf(req), isHostReq(req)));

app.get("/api/my-issues", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  const projects = await myProjects(req);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const list: MyIssue[] = (await listIssuesOfProjects(db, [...byId.keys()]))
    .filter((i) => hasAssignee(i.assignee, me))
    .map((i) => ({ ...i, projectKey: byId.get(i.projectId)!.key, projectName: byId.get(i.projectId)!.name }));
  // Chưa xong lên trước; có hạn sớm hơn trước, không có hạn sau; cùng hạn thì sửa gần nhất trước.
  return list.sort((a, b) =>
    Number(a.status === "done") - Number(b.status === "done")
    || (a.dueDate ?? "9999-12-31").localeCompare(b.dueDate ?? "9999-12-31")
    || b.updatedAt.localeCompare(a.updatedAt));
});

app.get<{ Querystring: { q?: string; limit?: string } }>("/api/search", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
  if (!query) return { query: "", hits: [] } satisfies GlobalSearchResult;
  const n = Number(req.query.limit);
  const limit = Number.isInteger(n) && n > 0 ? Math.min(n, SEARCH_LIMIT_MAX) : SEARCH_LIMIT;
  // Kênh chat dự án dùng cùng điều kiện canSee; cuộc trò chuyện chỉ lấy cái mình là thành viên.
  const projects = (await myProjects(req)).map((p) => ({ id: p.id, key: p.key, name: p.name }));
  const conversations = (await listConversations(db, me)).map((c) => ({
    id: c.id,
    title: c.kind === "direct" ? c.members.filter((m) => !sameUser(m, me)).join(", ") || c.name : c.name,
  }));
  const hits = await globalSearch(db, { projects, conversations }, query, limit);
  return { query, hits } satisfies GlobalSearchResult;
});

// ---- liên kết cần thiết của dự án ----
app.get<{ Params: { key: string } }>("/api/projects/:key/links", async (req, reply) => {
  const pid = await projectId(db, req.params.key);
  if (pid == null) return reply.code(404).send({ error: "Không có dự án" });
  return listLinks(db, pid);
});
app.post<{ Params: { key: string }; Body: NewLink }>("/api/projects/:key/links", async (req, reply) => {
  const pid = await projectId(db, req.params.key);
  if (pid == null) return reply.code(404).send({ error: "Không có dự án" });
  const link = await createLink(db, pid, req.body, actorOf(req));
  if (typeof link === "string") return reply.code(400).send({ error: link });
  changed();
  broadcast({ type: "link.upserted", link });
  await log(pid, actorOf(req), "link.added", null, { title: link.title });
  return reply.code(201).send(link);
});
app.patch<{ Params: { id: string }; Body: LinkPatch }>("/api/links/:id", async (req, reply) => {
  const link = await updateLink(db, Number(req.params.id), req.body);
  if (typeof link === "string") return reply.code(400).send({ error: link });
  if (!link) return reply.code(404).send({ error: "Không có liên kết này" });
  changed();
  broadcast({ type: "link.upserted", link });
  return link;
});
app.delete<{ Params: { id: string } }>("/api/links/:id", async (req, reply) => {
  const link = await deleteLink(db, Number(req.params.id));
  if (!link) return reply.code(404).send({ error: "Không có liên kết này" });
  changed();
  broadcast({ type: "link.deleted", id: link.id, projectId: link.projectId });
  await log(link.projectId, actorOf(req), "link.deleted", null, { title: link.title });
  return { ok: true };
});

// ---- trò chuyện kiểu Teams: nhóm, cá nhân ----
// "Mình" là người của phiên đăng nhập. Không ghi nhật ký hoạt động cho trò chuyện riêng.
app.get("/api/members", async () => listMembers(db, onlineUsers()));

/** Thêm thành viên (chỉ trạm chủ). Có pin thì đặt luôn, không thì người đó tự đặt ở lần đăng nhập đầu. */
app.post<{ Body: { name?: string; pin?: string; perms?: Permission[] } }>("/api/members", async (req, reply) => {
  const blocked = hostOnly(req);
  if (blocked) return deny(reply, 403, blocked, "forbidden");
  const name = personName(req.body?.name);
  if (!name || name === "Không rõ") return reply.code(400).send({ error: "Tên thành viên trống" });
  const pin = pinOf(req.body?.pin);
  if (pin && !PIN_RE.test(pin)) return deny(reply, 400, BAD_PIN, "bad_pin");
  const existing = await findMemberAuth(db, name);
  if (existing) return reply.code(200).send(await getMember(db, existing.name, onlineUsers()));
  await createMember(db, name, pin ? hashPin(pin) : null);
  if (Array.isArray(req.body?.perms)) await setMemberPerms(db, name, cleanPerms(req.body.perms));
  return reply.code(201).send(await memberChanged(name, "member.added"));
});

/** Trạm chủ tích quyền cho một người (áp cho mọi dự án người đó vào được). Máy của người đó nhận member.updated và tự đọc lại quyền. */
app.put<{ Params: { name: string }; Body: PermsUpdate }>("/api/members/:name/perms", async (req, reply) => {
  const blocked = hostOnly(req);
  if (blocked) return deny(reply, 403, blocked, "forbidden");
  const target = await findMemberAuth(db, nameParam(req.params.name));
  if (!target) return reply.code(404).send({ error: "Không thấy thành viên này" });
  if (!Array.isArray(req.body?.perms)) return reply.code(400).send({ error: "Thiếu danh sách quyền" });
  await setMemberPerms(db, target.name, cleanPerms(req.body.perms));
  return memberChanged(target.name, "member.updated");
});

const nameParam = (v: unknown) => {
  const raw = String(v ?? "");
  try { return decodeURIComponent(raw).trim(); } catch { return raw.trim(); }
};

/** Trạm chủ đặt PIN mới cho một người, hoặc bỏ trống để xóa PIN (người đó tự đặt lại). Các máy của người đó phải đăng nhập lại. */
app.post<{ Params: { name: string }; Body: PinReset }>("/api/members/:name/pin", async (req, reply) => {
  const blocked = hostOnly(req);
  if (blocked) return deny(reply, 403, blocked, "forbidden");
  const target = await findMemberAuth(db, nameParam(req.params.name));
  if (!target) return reply.code(404).send({ error: "Không thấy thành viên này" });
  const pin = pinOf(req.body?.pin);
  if (pin && !PIN_RE.test(pin)) return deny(reply, 400, BAD_PIN, "bad_pin");
  await setPinHash(db, target.name, pin ? hashPin(pin) : null);
  // Trạm chủ đặt lại PIN của chính mình thì giữ phiên đang dùng.
  const keep = sameUser(target.name, rawUserOf(req)) ? req.authToken : undefined;
  kickTokens(await sessions.revokeMember(target.name, keep),
    pin ? "Trạm chủ vừa đặt PIN mới, đăng nhập lại" : "Trạm chủ vừa xóa PIN, đăng nhập lại để đặt PIN mới");
  return memberChanged(target.name, "member.updated");
});

app.delete<{ Params: { name: string } }>("/api/members/:name", async (req, reply) => {
  const blocked = hostOnly(req);
  if (blocked) return deny(reply, 403, blocked, "forbidden");
  const found = await findMemberAuth(db, nameParam(req.params.name));
  if (!found) return reply.code(404).send({ error: "Không thấy thành viên này" });
  const target = found.name;
  if (sameUser(target, rawUserOf(req))) {
    return reply.code(400).send({ error: "Không thể tự xóa chính mình" });
  }
  if (isSuperAdminName(target)) {
    return reply.code(400).send({ error: "Không thể xóa tài khoản toàn quyền của máy chủ" });
  }
  const { deleted, affectedConversationIds } = await deleteMember(db, target);
  if (!deleted) return reply.code(404).send({ error: "Không thấy thành viên này" });
  kickTokens(await sessions.revokeMember(deleted), "Tài khoản đã bị trạm chủ xóa");
  await refreshProjectAccess(); // người này vừa bị gỡ khỏi các dự án
  for (const cid of affectedConversationIds) {
    const empty = await dropIfEmpty(db, cid);
    sendTo([deleted], { type: "conversation.removed", id: cid });
    if (!empty) {
      const updated = await getConversation(db, cid);
      if (updated) sendTo(updated.members, { type: "conversation.upserted", conversation: updated });
    }
  }
  changed();
  broadcast({ type: "member.removed", name: deleted });
  return { ok: true, name: deleted };
});

app.get("/api/conversations", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  return listConversations(db, me);
});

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
  if (kind === "group" && !(await hasPerm(req, me, "chat.group"))) return denyPerm(reply, "chat.group");
  if (kind === "direct") {
    if (others.length !== 1) return reply.code(400).send({ error: "Chat cá nhân cần đúng 1 người khác" });
    const { conversation, created } = await openDirect(db, me, others[0]);
    if (created) { changed(); sendTo(conversation.members, { type: "conversation.upserted", conversation }); }
    return reply.code(created ? 201 : 200).send(conversation);
  }
  const name = groupName(req.body?.name);
  if (!name) return reply.code(400).send({ error: "Nhóm cần có tên" });
  if (name.length > CONVERSATION_NAME_MAX) return reply.code(400).send({ error: `Tên nhóm quá ${CONVERSATION_NAME_MAX} ký tự` });
  if (others.length < 1) return reply.code(400).send({ error: "Nhóm cần chọn ít nhất 1 thành viên khác" });
  if (others.length + 1 > GROUP_MAX_MEMBERS) return reply.code(400).send({ error: `Nhóm tối đa ${GROUP_MAX_MEMBERS} người` });
  const conversation = await createGroup(db, me, name, others);
  changed();
  sendTo(conversation.members, { type: "conversation.upserted", conversation });
  return reply.code(201).send(conversation);
});

/** Lấy cuộc trò chuyện và kiểm mình có trong đó. */
type Mine = { ok: true; conv: ConversationInfo } | { ok: false; code: number; error: string };
const myConversation = async (req: FastifyRequest<{ Params: { id: string } }>): Promise<Mine> => {
  const me = rawUserOf(req);
  if (!me) return { ok: false, code: 401, error: "Thiếu thông tin người dùng" };
  const conv = await getConversation(db, Number(req.params.id));
  if (!conv) return { ok: false, code: 404, error: "Không có cuộc trò chuyện này" };
  if (!hasUser(conv.members, me)) return { ok: false, code: 403, error: "Bạn không ở trong cuộc trò chuyện này" };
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

app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string; pinned?: string; q?: string } }>("/api/conversations/:id/messages", async (req, reply) => {
  const r = await myConversation(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  if (req.query.pinned === "1") return listPinnedConversationMessages(db, r.conv.id);
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (q) return searchConversationMessages(db, r.conv.id, q.slice(0, 200));
  const before = Number(req.query.before);
  return listConversationMessages(db, r.conv.id, Number.isInteger(before) && before > 0 ? before : null, Number(req.query.limit ?? CHAT_PAGE) || CHAT_PAGE);
});

app.post<{ Params: { id: string }; Body: NewChatMessage }>("/api/conversations/:id/messages", async (req, reply) => {
  const r = await myConversation(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const me = rawUserOf(req);
  const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
  if (body.length > CHAT_MAX_LEN) return reply.code(400).send({ error: `Tin nhắn quá ${CHAT_MAX_LEN} ký tự` });
  const attachments = await resolveChatAttachments(db, req.body?.attachments, me);
  if (!body && !attachments.length) return reply.code(400).send({ error: "Tin nhắn trống" });
  const replyToId = req.body?.replyToId == null ? null : Number(req.body.replyToId);
  if (replyToId != null && (await getConversationMessage(db, replyToId))?.conversationId !== r.conv.id) {
    return reply.code(400).send({ error: "Tin được trả lời không có hoặc đã bị xóa" });
  }
  const message = await addConversationMessage(db, r.conv.id, me, body, replyToId, attachments);
  await markRead(db, r.conv.id, me, message.id); // tin mình gửi coi như đã đọc
  changed();
  // Nếu là tin nhắn đầu tiên trong cuộc trò chuyện, đẩy kèm conversation.upserted (lastMessage: null)
  // trước dm.added để máy người nhận hiện ngay mục Cá nhân / Nhóm kèm avatar và số chưa đọc mà không cần tải lại.
  if (!r.conv.lastMessage) sendTo(r.conv.members, { type: "conversation.upserted", conversation: r.conv });
  sendTo(r.conv.members, { type: "dm.added", message });
  // Nhóm: người được @tên nhận "nhắc tên", người khác nhận "tin nhắn" (gộp theo cuộc trò chuyện).
  const others = r.conv.members.filter((m) => m !== me);
  const mentioned = r.conv.kind === "group" && body ? findMentions(body, others) : [];
  const preview = chatSnippet(body, attachments);
  const link = { conversationId: r.conv.id, messageId: message.id, view: "chat" as const };
  if (mentioned.length) {
    await notify(mentioned, { kind: "mention", title: me, body: `nhắc bạn trong ${r.conv.name}: ${preview}`, actor: me, link });
  }
  await notify(others.filter((m) => !mentioned.includes(m)), {
    kind: "chat", title: r.conv.kind === "group" ? r.conv.name : me, body: r.conv.kind === "group" ? `${me}: ${preview}` : preview,
    actor: me, link, groupKey: `conv:${r.conv.id}`,
  });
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
  // Đã mở cuộc trò chuyện: thông báo tin nhắn của nó coi như đã đọc
  const done = await markGroupRead(db, me, `conv:${r.conv.id}`);
  if (done.length) sendTo([me], { type: "notification.read", ids: done, unread: await unreadCount(db, me) });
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
  if (error.severity === "critical") await notifyCritical(error, actorOf(req), "created");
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
  const fields = (["title", "symptom", "cause", "fix", "severity", "issueKey", "assignee"] as const).filter((f) => p[f] !== undefined && p[f] !== before[f]);
  if (fields.length) await log(error.projectId, actorOf(req), "error.updated", error.key, { title: error.title, fields });
  if (before.status !== error.status) {
    await log(error.projectId, actorOf(req), error.status === "fixed" ? "error.fixed" : "error.reopened", error.key, { title: error.title });
  }
  if (error.severity === "critical" && before.severity !== "critical" && error.status === "open") {
    await notifyCritical(error, actorOf(req), "escalated");
  }
  if (error.assignee && error.assignee !== before.assignee) {
    await notify([error.assignee], {
      kind: "error.critical",
      title: actorOf(req),
      body: `giao xử lý lỗi ${error.key}: ${error.title}`,
      actor: actorOf(req),
      projectId: error.projectId,
      groupKey: `error-asg:${error.id}`,
      link: { projectKey: projectKeyOf(error.key), errorId: error.id, errorKey: error.key, view: "errors" },
    });
  }
  return error;
});

app.delete<{ Params: { id: string } }>("/api/errors/:id", async (req, reply) => {
  const gone = await deleteError(db, Number(req.params.id));
  if (!gone) return reply.code(404).send({ error: "Không có lỗi này" });
  changed();
  broadcast({ type: "error.deleted", id: gone.id, projectId: gone.projectId });
  await log(gone.projectId, actorOf(req), "error.updated", gone.key, { title: `Đã xóa lỗi ${gone.key}: ${gone.title}` });
  return { ok: true, id: gone.id };
});

/** Lỗi nghiêm trọng: báo cho mọi thành viên (gộp theo từng lỗi để đổi mức độ qua lại không spam lặp). */
async function notifyCritical(
  error: { id: number; key: string; title: string; projectId: number },
  actor: string,
  reason: "created" | "escalated",
) {
  const verb = reason === "created" ? "ghi lỗi nghiêm trọng" : "đổi mức độ lên nghiêm trọng";
  await notify(await memberNames(), {
    kind: "error.critical",
    title: actor,
    body: `${verb} ${error.key}: ${error.title}`,
    actor,
    projectId: error.projectId,
    groupKey: `error:${error.id}`,
    link: { projectKey: projectKeyOf(error.key), errorId: error.id, errorKey: error.key, view: "errors" },
  });
}

// ---- mã nguồn ----
const NO_GIT = { error: "Trạm chủ chưa cài Git: cài Git rồi mở lại app (hoặc đặt APP_GIT trỏ tới git)" };
type RepoRoute = { Params: { id: string }; Querystring: Record<string, string | undefined> };
type RepoReq = FastifyRequest<RepoRoute>;
/** Lấy repo theo :id, kèm thư mục; lỗi thì trả mã + thông báo. */
async function repoOf(req: RepoReq): Promise<{ ok: true; row: RepoRow; dir: string } | { ok: false; code: number; error: string }> {
  if (!GIT_VERSION) return { ok: false, code: 503, ...NO_GIT };
  const row = await getRepoRow(db, Number(req.params.id));
  if (!row) return { ok: false, code: 404, error: "Không có repo này" };
  const dir = git.dir(row.project_key, row.name);
  if (!existsSync(dir)) return { ok: false, code: 410, error: `Không thấy thư mục repo trên trạm chủ (${dir})` };
  return { ok: true, row, dir };
}
/** ref trong query → sha commit; repo trống hoặc ref sai thì null. */
const refOf = (dir: string, req: RepoReq) => git.resolve(dir, req.query.ref);
const gitFail = (reply: FastifyReply, e: unknown) => {
  if (e instanceof GitError) return reply.code(e.code === 504 || e.code === 503 ? e.code : 500).send({ error: e.message });
  throw e;
};

/** Sao lưu repo sau khi push: chạy nối tiếp từng repo, lỗi chỉ ghi log. */
const bundling = new Map<number, Promise<void>>();
function backupRepo(row: RepoRow) {
  if (!REPO_BACKUP_DIR) return;
  const prev = bundling.get(row.id) ?? Promise.resolve();
  const next = prev.then(async () => {
    const out = join(REPO_BACKUP_DIR, row.project_key, `${row.name}.bundle`);
    try { if (await git.bundle(git.dir(row.project_key, row.name), out)) app.log.info(`[repo-backup] ${out}`); }
    catch (e) { app.log.error(`[repo-backup] ${row.project_key}/${row.name} LỖI: ${(e as Error).message}`); }
  });
  bundling.set(row.id, next);
  void next.finally(() => { if (bundling.get(row.id) === next) bundling.delete(row.id); });
}

app.get<{ Params: { key: string } }>("/api/projects/:key/repos", async (req, reply) => {
  if (!GIT_VERSION) return reply.code(503).send(NO_GIT);
  return Promise.all((await listRepoRows(db, req.params.key)).map((r) => toRepo(git, r)));
});

app.post<{ Params: { key: string }; Body: NewRepo }>("/api/projects/:key/repos", async (req, reply) => {
  if (!GIT_VERSION) return reply.code(503).send(NO_GIT);
  const name = String(req.body?.name ?? "").trim().replace(/\.git$/i, "");
  const description = String(req.body?.description ?? "").trim().slice(0, REPO_DESC_MAX);
  if (!REPO_NAME_RE.test(name)) return reply.code(400).send({ error: "Tên repo 1–64 ký tự: chữ, số, dấu chấm, gạch dưới, gạch ngang; bắt đầu bằng chữ hoặc số" });
  const pid = await projectId(db, req.params.key);
  if (pid == null) return reply.code(404).send({ error: "Không có dự án" });
  const dir = git.dir(req.params.key, name);
  if (await findRepoRow(db, req.params.key, name)) return reply.code(409).send({ error: `Repo ${name} đã có` });
  if (existsSync(dir)) return reply.code(409).send({ error: `Thư mục ${dir} đã có trên trạm chủ, đổi tên khác` });
  try { await git.init(dir); } catch (e) { return gitFail(reply, e); }
  const id = await insertRepo(db, pid, name, description, actorOf(req));
  if (id == null) { await git.discard(dir); return reply.code(409).send({ error: `Repo ${name} đã có` }); }
  const repo = await toRepo(git, (await getRepoRow(db, id))!);
  changed();
  broadcast({ type: "repo.upserted", repo });
  await log(pid, actorOf(req), "repo.created", repo.name, { title: repo.name });
  return reply.code(201).send(repo);
});

app.get<RepoRoute>("/api/repos/:id", async (req, reply) => {
  const r = await repoOf(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  return toRepo(git, r.row);
});

app.patch<RepoRoute & { Body: RepoPatch }>("/api/repos/:id", async (req, reply) => {
  const r = await repoOf(req as unknown as RepoReq);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const p = req.body ?? {};
  if (p.description !== undefined) {
    if (typeof p.description !== "string") return reply.code(400).send({ error: "Mô tả không hợp lệ" });
    await setRepoDescription(db, r.row.id, p.description.trim().slice(0, REPO_DESC_MAX));
  }
  if (p.defaultBranch !== undefined && !(await git.setDefaultBranch(r.dir, String(p.defaultBranch)))) {
    return reply.code(400).send({ error: `Không có nhánh ${p.defaultBranch}` });
  }
  const repo = await toRepo(git, (await getRepoRow(db, r.row.id))!);
  changed();
  broadcast({ type: "repo.upserted", repo });
  return repo;
});

app.get<RepoRoute>("/api/repos/:id/refs", async (req, reply) => {
  const r = await repoOf(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  try { return await git.refs(r.dir); } catch (e) { return gitFail(reply, e); }
});

app.get<RepoRoute>("/api/repos/:id/tree", async (req, reply) => {
  const r = await repoOf(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const path = cleanPath(req.query.path);
  if (path == null) return reply.code(400).send({ error: "Đường dẫn không hợp lệ" });
  const sha = await refOf(r.dir, req);
  if (!sha) return reply.code(404).send({ error: req.query.ref ? `Không có nhánh hoặc commit ${req.query.ref}` : "Repo chưa có commit nào" });
  try {
    const tree = await git.tree(r.dir, sha, path);
    if (!tree) return reply.code(404).send({ error: `Không có thư mục ${path}` });
    return { ...tree, ref: req.query.ref || (await git.defaultBranch(r.dir)) };
  } catch (e) { return gitFail(reply, e); }
});

app.get<RepoRoute>("/api/repos/:id/files", async (req, reply) => {
  const r = await repoOf(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const sha = await refOf(r.dir, req);
  if (!sha) return { paths: [], truncated: false };
  try { return await git.files(r.dir, sha); } catch (e) { return gitFail(reply, e); }
});

app.get<RepoRoute>("/api/repos/:id/blob", async (req, reply) => {
  const r = await repoOf(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const path = cleanPath(req.query.path);
  if (!path) return reply.code(400).send({ error: "Thiếu đường dẫn file" });
  const sha = await refOf(r.dir, req);
  if (!sha) return reply.code(404).send({ error: `Không có nhánh hoặc commit ${req.query.ref ?? ""}`.trim() });
  try {
    const blob = await git.blob(r.dir, sha, path);
    if (!blob) return reply.code(404).send({ error: `Không có file ${path}` });
    return { ...blob, ref: req.query.ref || (await git.defaultBranch(r.dir)) };
  } catch (e) { return gitFail(reply, e); }
});

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  bmp: "image/bmp", ico: "image/x-icon", pdf: "application/pdf",
};
app.get<RepoRoute>("/api/repos/:id/raw", async (req, reply) => {
  const r = await repoOf(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const path = cleanPath(req.query.path);
  if (!path) return reply.code(400).send({ error: "Thiếu đường dẫn file" });
  const sha = await refOf(r.dir, req);
  const blob = sha ? await git.blob(r.dir, sha, path).catch(() => null) : null;
  if (!sha || !blob) return reply.code(404).send({ error: `Không có file ${path}` });
  const name = path.split("/").pop()!;
  const mime = MIME[name.split(".").pop()!.toLowerCase()];
  // svg có thể chứa script: không cho mở thẳng trong app, chỉ tải về
  const inline = mime && mime !== "image/svg+xml";
  reply.header("content-type", inline ? mime : "application/octet-stream");
  reply.header("content-length", blob.size);
  reply.header("content-disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`);
  return reply.send(git.rawStream(r.dir, sha, path));
});

/** Lịch sử commit: theo nhánh (ref), theo file/thư mục (path), hoặc mọi nhánh (all=1) để vẽ đồ thị. */
app.get<RepoRoute>("/api/repos/:id/commits", async (req, reply) => {
  const r = await repoOf(req);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const path = cleanPath(req.query.path);
  if (path == null) return reply.code(400).send({ error: "Đường dẫn không hợp lệ" });
  const all = req.query.all === "1" || req.query.all === "true";
  const sha = all && !req.query.ref ? undefined : await refOf(r.dir, req);
  if (!all && !sha) return req.query.ref ? reply.code(404).send({ error: `Không có nhánh hoặc commit ${req.query.ref}` }) : [];
  const skip = Math.max(0, Number(req.query.skip) || 0);
  const limit = Math.min(Math.max(1, Number(req.query.limit) || COMMIT_PAGE), 200);
  try { return await git.log(r.dir, { sha: sha ?? undefined, all, path: path || undefined, skip, limit }); }
  catch (e) { return gitFail(reply, e); }
});

app.get<{ Params: { id: string; sha: string } }>("/api/repos/:id/commits/:sha", async (req, reply) => {
  const r = await repoOf(req as unknown as RepoReq);
  if (!r.ok) return reply.code(r.code).send({ error: r.error });
  const sha = /^[0-9a-f]{4,64}$/i.test(req.params.sha) ? await git.resolve(r.dir, req.params.sha) : null;
  if (!sha) return reply.code(404).send({ error: `Không có commit ${req.params.sha}` });
  try { return await git.commit(r.dir, sha); } catch (e) { return gitFail(reply, e); }
});

/** Commit và nhánh nhắc tới một việc, trong mọi repo của dự án chứa việc đó. */
app.get<{ Params: { id: string } }>("/api/issues/:id/code", async (req, reply): Promise<IssueCode | unknown> => {
  const issue = await getIssue(db, Number(req.params.id));
  if (!issue) return reply.code(404).send({ error: "Không có việc này" });
  const res: IssueCode = { commits: [], branches: [] };
  if (!GIT_VERSION) return res;
  const projectKey = issue.key.replace(/-\d+$/, "");
  const re = new RegExp(`(^|[^A-Za-z0-9])${issue.key}([^0-9]|$)`, "i");
  for (const row of await listRepoRows(db, projectKey)) {
    const dir = git.dir(row.project_key, row.name);
    if (!existsSync(dir)) continue;
    const [commits, refs] = await Promise.all([git.grepIssue(dir, issue.key).catch(() => []), git.refs(dir).catch(() => [])]);
    for (const c of commits) res.commits.push({ repoId: row.id, repoName: row.name, commit: c });
    for (const b of refs) if (b.kind === "branch" && re.test(b.name)) res.branches.push({ repoId: row.id, repoName: row.name, branch: b });
  }
  res.commits.sort((a, b) => b.commit.date.localeCompare(a.commit.date));
  return res;
});

// Cổng git: git clone/fetch/push http://<trạm chủ>:<cổng>/git/<DỰ ÁN>/<repo>.git
// Đăng nhập bằng Basic auth: tên thành viên + PIN (hoặc token phiên của app). Chỉ thành viên dự án mới clone/push được.
const GIT_URL = /^\/git\/([A-Z][A-Z0-9]{1,5})\/([A-Za-z0-9][A-Za-z0-9._-]{0,63}?)(?:\.git)?(\/.*)?$/;
/** Tên thành viên từ Basic auth, null = thiếu hoặc sai. Sai PIN tính chung bộ đếm khóa tạm với màn đăng nhập. */
async function gitUserOf(req: FastifyRequest): Promise<string | null> {
  const auth = String(req.headers.authorization ?? "");
  if (!auth.startsWith("Basic ")) return null;
  const raw = Buffer.from(auth.slice(6), "base64").toString("utf8");
  const i = raw.indexOf(":");
  const user = i > 0 ? raw.slice(0, i).trim() : "";
  const pass = i > 0 ? raw.slice(i + 1) : "";
  if (!user || !pass) return null;
  const s = sessions.get(pass);
  if (s && sameUser(s.name, user)) return s.name;
  const guardKey = `${user.toLowerCase()}|${req.ip}`;
  if (pinGuard.lockedFor(guardKey)) return null;
  const member = await findMemberAuth(db, user);
  if (!member?.pinHash || !verifyPin(pass, member.pinHash)) { pinGuard.fail(guardKey); return null; }
  pinGuard.ok(guardKey);
  return member.name;
}
const gitHandler = async (req: FastifyRequest, reply: FastifyReply) => {
  if (!GIT_VERSION) return reply.code(503).send(NO_GIT.error);
  const basicUser = await gitUserOf(req);
  if (!basicUser) {
    return reply.code(401).header("www-authenticate", 'Basic realm="CoreDesk git: ten thanh vien + PIN"').send("Cần tên thành viên và PIN");
  }
  req.authUser = basicUser;
  const m = GIT_URL.exec(decodeURIComponent((req.raw.url ?? "").split("?")[0]));
  const row = m ? await findRepoRow(db, m[1], m[2]) : null;
  if (!m || !row) return reply.code(404).send("Không có repo này");
  if (!canSee(row.project_id, basicUser)) return reply.code(403).send("Bạn không thuộc dự án này");
  const rest = m[3] ?? "/";
  const pushing = rest === "/git-receive-pack";
  const wantsPush = pushing || /[?&]service=git-receive-pack(&|$)/.test(req.raw.url ?? "");
  const needGit: Permission = wantsPush ? "repo.push" : "repo.pull";
  if (!(await hasPerm(req, basicUser, needGit))) return reply.code(403).send(`Bạn chưa có quyền: ${permLabel(needGit)}`);
  const dir = git.dir(row.project_key, row.name);
  const before = pushing ? await git.snapshot(dir).catch(() => null) : null;

  reply.hijack();
  const code = await httpBackend({
    root: REPOS_DIR, pathInfo: `/${row.project_key}/${row.name}.git${rest}`, req: req.raw, res: reply.raw,
    body: req.method === "POST" ? (req.body as import("node:stream").Readable) : null, remoteUser: basicUser || "app-admin",
  });
  if (!pushing || code !== 0 || !before) return;
  void afterPush(row, dir, before, basicUser).catch((e) => app.log.error(`[push] ${(e as Error).message}`));
};
app.get("/git/*", gitHandler);
app.post("/git/*", gitHandler);

/** Sau khi push: ghi nhật ký từng nhánh đổi, cập nhật giờ push, đẩy realtime, sao lưu repo. */
async function afterPush(row: RepoRow, dir: string, before: Map<string, string>, basicUser: string) {
  const after = await git.snapshot(dir);
  const changedRefs = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k));
  if (!changedRefs.length) return;
  for (const ref of changedRefs) {
    const from = before.get(ref) ?? "", to = after.get(ref) ?? "";
    // Nhánh cũ: số commit mới so với đầu cũ. Nhánh mới: commit chưa có ở nhánh nào khác. Tag: không đếm.
    const others = [...after].filter(([k]) => k !== ref && k.startsWith("refs/heads/")).map(([, v]) => v);
    const count = !to || ref.startsWith("refs/tags/") ? 0
      : await git.countNew(dir, to, from ? [from] : others).catch(() => 0);
    const tip = to ? (await git.log(dir, { sha: to, limit: 1 }).catch(() => []))[0] : undefined;
    const actor = basicUser || tip?.author || "Không rõ";
    await log(row.project_id, actor, "repo.pushed", row.name, {
      title: row.name, item: ref.replace(/^refs\/(heads|tags)\//, ref.startsWith("refs/tags/") ? "tag " : ""),
      from, to, count,
    });
  }
  await touchPushed(db, row.id);
  changed();
  broadcast({ type: "repo.upserted", repo: await toRepo(git, (await getRepoRow(db, row.id))!) });
  backupRepo(row);
}

// ---- thông báo ----
app.get<{ Querystring: { limit?: string } }>("/api/notifications", async (req) => {
  const me = actorOf(req);
  return { items: await listNotifications(db, me, Number(req.query.limit) || NOTIFICATION_PAGE), unread: await unreadCount(db, me) };
});
/** Đánh dấu đã đọc: { ids: [..] }, bỏ trống = đọc hết. */
app.post<{ Body: { ids?: unknown } }>("/api/notifications/read", async (req, reply) => {
  const me = actorOf(req);
  const raw = req.body?.ids;
  if (raw !== undefined && (!Array.isArray(raw) || !raw.every((x) => Number.isInteger(x)))) return reply.code(400).send({ error: "ids phải là mảng số" });
  const ids = raw as number[] | undefined;
  const done = await markNotificationsRead(db, me, ids ?? null);
  const unread = await unreadCount(db, me);
  if (done.length) { changed(); sendTo([me], { type: "notification.read", ids: ids ? done : "all", unread }); }
  return { ids: done, unread };
});

// ---- Web Push (PWA mobile Android / iOS) ----
app.get("/api/push/status", async (req): Promise<PushStatus> => {
  const me = actorOf(req);
  return { supported: true, publicKey: push.publicKey, subscriptions: await push.listSubscriptions(db, me) };
});
app.post<{ Body: PushSubscriptionInput }>("/api/push/subscribe", async (req, reply) => {
  const me = rawUserOf(req);
  if (!me) return reply.code(401).send({ error: "Thiếu thông tin người dùng" });
  try {
    const device = await push.saveSubscription(db, me, req.body);
    changed();
    return reply.code(201).send(device);
  } catch (e) {
    return reply.code(400).send({ error: (e as Error).message });
  }
});
app.post<{ Body: { endpoint?: string } }>("/api/push/unsubscribe", async (req) => {
  const me = rawUserOf(req);
  const removed = me && typeof req.body?.endpoint === "string"
    ? await push.removeSubscription(db, me, req.body.endpoint)
    : false;
  if (removed) changed();
  return { ok: true, removed };
});
app.post("/api/push/test", async (req) => {
  const me = actorOf(req);
  const unread = await unreadCount(db, me);
  const res = await push.sendPush(db, me, {
    title: "CoreDesk · Thử thông báo",
    body: `Xin chào ${me}! Thông báo đẩy trên điện thoại đang hoạt động tốt.`,
    tag: "coredesk-test",
    url: "/m/#notifs",
    kind: "test",
    unread,
  });
  return { ok: true, ...res };
});

/** Mỗi phút: nhắc những cuộc họp sắp bắt đầu. */
const fmtTime = (d: Date) =>
  d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Ho_Chi_Minh" });
const fmtDateTimeVn = (d: Date) => {
  const parts = new Intl.DateTimeFormat("vi-VN", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Ho_Chi_Minh",
  }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${g("hour")}:${g("minute")} ngày ${g("day")}/${g("month")}`;
};
/** Danh sách người nhận thông báo họp: nếu không ghi rõ attendees thì gửi toàn bộ thành viên dự án. */
async function meetingRecipients(projectId: number, attendees: string, createdBy: string): Promise<string[]> {
  const explicit = attendees.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (explicit.length > 0) return meetingPeople({ attendees, created_by: createdBy });
  const projMembers = projectAccess.get(projectId)?.members ?? [];
  if (projMembers.length > 0) return [...new Set([...projMembers, createdBy].filter(Boolean))];
  const admins = (await memberNames()).filter((n) => isAdminName(n));
  return [...new Set([...admins, createdBy].filter(Boolean))];
}
async function remindMeetings() {
  if (standby) return; // máy đang chờ không gửi nhắc, máy chính đã gửi
  try {
    for (const m of await takeDueMeetings(db)) {
      const where = m.mode === "in_person" ? (m.location ? ` · ${m.location}` : "") : ` · ${MEETING_MODE_LABEL.meet}`;
      const recips = await meetingRecipients(m.project_id, m.attendees, m.created_by);
      await notify(recips, {
        kind: "meeting.soon", title: `Sắp họp: ${m.title}`, body: `Bắt đầu lúc ${fmtTime(new Date(m.starts_at))}${where}`, actor: "",
        projectId: m.project_id, link: { projectKey: m.project_key, meetingId: m.id, meetUrl: m.meet_url || undefined, view: "meetings" }, groupKey: `meeting:${m.id}`,
      });
    }
  } catch (e) { app.log.error(`[remind] ${(e as Error).message}`); }
}
const remindTimer = setInterval(() => void remindMeetings(), Number(process.env.APP_REMIND_EVERY_SEC ?? 60) * 1000);
void remindMeetings();

// ---- Việc hôm nay (Task list today – riêng từng tài khoản, người khác không thấy) ----
const localServerYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const dailyOwnerOf = (req: FastifyRequest): string | null => rawUserOf(req) || null;

app.get<{ Querystring: { date?: string } }>("/api/daily-tasks", async (req, reply): Promise<DailyTaskList | void> => {
  const me = dailyOwnerOf(req);
  if (!me) return reply.code(401).send({ error: "Cần xác định tài khoản cá nhân" });
  const date = (req.query.date ?? localServerYmd()).trim();
  if (!DAILY_DATE_RE.test(date)) return reply.code(400).send({ error: "Ngày không hợp lệ (YYYY-MM-DD)" });
  const [items, dates] = await Promise.all([listDailyTasks(db, me, date), listDailyDates(db, me)]);
  return { date, items, dates };
});

app.post<{ Body: Partial<NewDailyTask> }>("/api/daily-tasks", async (req, reply) => {
  const me = dailyOwnerOf(req);
  if (!me) return reply.code(401).send({ error: "Cần xác định tài khoản cá nhân" });
  const taskDate = String(req.body?.taskDate ?? localServerYmd()).trim();
  if (!DAILY_DATE_RE.test(taskDate)) return reply.code(400).send({ error: "Ngày không hợp lệ (YYYY-MM-DD)" });
  const title = String(req.body?.title ?? "").trim().slice(0, 300);
  if (!title) return reply.code(400).send({ error: "Cần nhập nội dung công việc" });
  const note = String(req.body?.note ?? "").trim().slice(0, 1000);
  const rawIssueId = req.body?.issueId == null ? null : Number(req.body.issueId);
  const issueId = rawIssueId && Number.isInteger(rawIssueId) && rawIssueId > 0 ? rawIssueId : null;
  const task = await createDailyTask(db, me, { taskDate, title, note, done: Boolean(req.body?.done), issueId });
  changed();
  sendTo([me], { type: "daily.upserted", task });
  return reply.code(201).send(task);
});

app.patch<{ Params: { id: string }; Body: DailyTaskPatch }>("/api/daily-tasks/:id", async (req, reply) => {
  const me = dailyOwnerOf(req);
  if (!me) return reply.code(401).send({ error: "Cần xác định tài khoản cá nhân" });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Mã việc không hợp lệ" });
  const patch: DailyTaskPatch = {};
  if (req.body?.title !== undefined) {
    const t = String(req.body.title).trim().slice(0, 300);
    if (!t) return reply.code(400).send({ error: "Nội dung công việc không được trống" });
    patch.title = t;
  }
  if (req.body?.note !== undefined) patch.note = String(req.body.note).trim().slice(0, 1000);
  if (req.body?.done !== undefined) patch.done = Boolean(req.body.done);
  if (req.body?.position !== undefined && Number.isFinite(Number(req.body.position))) patch.position = Math.trunc(Number(req.body.position));
  const task = await updateDailyTask(db, id, me, patch);
  if (!task) return reply.code(404).send({ error: "Không thấy việc này" });
  // Nếu đánh dấu xong một Việc hôm nay đã nối thẻ Kanban -> tự chuyển thẻ sang XONG (nếu có quyền).
  if (patch.done === true && task.issueId) {
    const linked = await getIssue(db, task.issueId);
    if (linked && linked.status !== "done" && canSee(linked.projectId, me) && (await hasPerm(req, me, "issue.edit"))) {
      const updatedIssue = await updateIssue(db, linked.id, { status: "done" });
      if (updatedIssue) {
        broadcast({ type: "issue.upserted", issue: updatedIssue });
        await log(updatedIssue.projectId, me, "issue.moved", updatedIssue.key, { title: updatedIssue.title, from: linked.status, to: "done" });
      }
    }
  }
  changed();
  sendTo([me], { type: "daily.upserted", task });
  return task;
});

app.delete<{ Params: { id: string } }>("/api/daily-tasks/:id", async (req, reply) => {
  const me = dailyOwnerOf(req);
  if (!me) return reply.code(401).send({ error: "Cần xác định tài khoản cá nhân" });
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ error: "Mã việc không hợp lệ" });
  const gone = await deleteDailyTask(db, id, me);
  if (!gone) return reply.code(404).send({ error: "Không thấy việc này" });
  changed();
  sendTo([me], { type: "daily.deleted", id: gone.id, taskDate: gone.taskDate });
  return { ok: true, id: gone.id };
});

app.post<{ Body: { fromDate?: string; toDate?: string } }>("/api/daily-tasks/carry-over", async (req, reply) => {
  const me = dailyOwnerOf(req);
  if (!me) return reply.code(401).send({ error: "Cần xác định tài khoản cá nhân" });
  const fromDate = String(req.body?.fromDate ?? "").trim();
  const toDate = String(req.body?.toDate ?? localServerYmd()).trim();
  if (!DAILY_DATE_RE.test(fromDate) || !DAILY_DATE_RE.test(toDate)) {
    return reply.code(400).send({ error: "Ngày không hợp lệ (YYYY-MM-DD)" });
  }
  const added = await carryOverDailyTasks(db, me, fromDate, toDate);
  if (added.length) {
    changed();
    for (const task of added) sendTo([me], { type: "daily.upserted", task });
  }
  return { added };
});

// ---- cập nhật ứng dụng từ xa qua trạm chủ ----
app.get("/api/update/latest", async (): Promise<UpdateStatus> => ({
  update: loadLatestUpdate(),
  hostVersion: VERSION,
}));

app.get<{ Querystring: { platform?: string } }>("/api/update/download", async (req, reply) => {
  const upd = loadLatestUpdate();
  if (!upd) return reply.code(404).send({ error: "Trạm chủ chưa nạp bộ cài bản mới" });
  const want = String(req.query.platform ?? "").trim().toLowerCase() as UpdatePlatform | "";
  const chosen =
    (want && upd.packages?.[want]) ||
    (!want && upd.fileName ? { fileName: upd.fileName, size: upd.size, sha256: upd.sha256 } : null);
  if (!chosen?.fileName) {
    return reply.code(404).send({
      error: want ? `Trạm chủ chưa nạp bộ cài cho hệ điều hành này (${want})` : "Trạm chủ chưa nạp file bộ cài bản mới",
    });
  }
  const full = join(UPDATES_DIR, chosen.fileName);
  if (!existsSync(full)) return reply.code(404).send({ error: "Không thấy file bộ cài trên trạm chủ" });
  const st = statSync(full);
  reply.header("content-type", "application/octet-stream");
  reply.header("content-length", String(st.size));
  reply.header("content-disposition", `attachment; filename="${chosen.fileName}"`);
  reply.header("x-update-sha256", chosen.sha256);
  return reply.send(createReadStream(full));
});

app.post("/api/update/upload", async (req, reply) => {
  const blocked = hostOnly(req);
  if (blocked) return reply.code(403).send({ error: blocked });

  const rawName = String(req.headers[FILE_NAME_HEADER] ?? "");
  let fileName = "";
  try { fileName = decodeURIComponent(rawName).trim(); } catch { fileName = rawName.trim(); }
  const platform = platformOfUpdateFile(fileName);
  if (!fileName || !platform || fileName.includes("..") || fileName.includes("/") || fileName.includes("\\") || !UPDATE_FILE_RE.test(fileName)) {
    return reply.code(400).send({ error: "Tên bộ cài không hợp lệ (chỉ nhận .exe, .deb, .AppImage, không dấu)" });
  }

  const version = String(req.headers[UPDATE_VERSION_HEADER] ?? "").trim().replace(/^v/i, "");
  if (!UPDATE_VER_RE.test(version)) {
    return reply.code(400).send({ error: "Số phiên bản không hợp lệ (VD: 0.12.5)" });
  }

  const rawNotes = String(req.headers[UPDATE_NOTES_HEADER] ?? "");
  let notes = "";
  try { notes = decodeURIComponent(rawNotes).trim().slice(0, 300); } catch { notes = rawNotes.trim().slice(0, 300); }

  const stream = req.body as Readable | undefined;
  if (!stream || typeof stream.pipe !== "function") {
    return reply.code(400).send({ error: "Thiếu dữ liệu file bộ cài (Content-Type: application/octet-stream)" });
  }

  mkdirSync(UPDATES_DIR, { recursive: true });
  const prev = syncUpdatesDir();
  const tmpPath = join(UPDATES_DIR, `.tmp-${Date.now()}-${Math.random().toString(16).slice(2, 8)}-${fileName}`);
  const finalPath = join(UPDATES_DIR, fileName);
  const maxBytes = MAX_UPDATE_MB * 1024 * 1024;
  const hash = createHash("sha256");
  let size = 0;

  try {
    await pipeline(
      stream,
      new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > maxBytes) { cb(new Error("TOO_BIG")); return; }
          hash.update(chunk);
          cb(null, chunk);
        },
      }),
      createWriteStream(tmpPath),
    );
  } catch (e) {
    try { unlinkSync(tmpPath); } catch {}
    if ((e as Error).message === "TOO_BIG") {
      return reply.code(413).send({ error: `Bộ cài vượt quá ${MAX_UPDATE_MB} MB` });
    }
    return reply.code(500).send({ error: `Không lưu được bộ cài: ${(e as Error).message}` });
  }

  if (size <= 0) {
    try { unlinkSync(tmpPath); } catch {}
    return reply.code(400).send({ error: "File bộ cài rỗng" });
  }

  try {
    renameSync(tmpPath, finalPath);
    const sameVer = prev && prev.version === version;
    const pkgs: Partial<Record<UpdatePlatform, UpdatePackageFile>> = sameVer && prev?.packages ? { ...prev.packages } : {};
    // Dọn file cũ: nếu cùng phiên bản chỉ xóa file cũ cùng nền tảng; nếu phiên bản mới xóa các file bản cũ.
    if (prev?.packages) {
      for (const [k, p] of Object.entries(prev.packages)) {
        if (!p || p.fileName === fileName) continue;
        if (!sameVer || k === platform) {
          try { unlinkSync(join(UPDATES_DIR, p.fileName)); } catch {}
        }
      }
    } else if (prev?.fileName && prev.fileName !== fileName && !sameVer) {
      try { unlinkSync(join(UPDATES_DIR, prev.fileName)); } catch {}
    }

    pkgs[platform] = { fileName, size, sha256: hash.digest("hex") };
    const primary = pkgs.win ?? pkgs.deb ?? pkgs.appimage!;
    const update: AppUpdateInfo = {
      version,
      fileName: primary.fileName,
      size: primary.size,
      sha256: primary.sha256,
      notes: notes || (sameVer ? prev?.notes ?? "" : ""),
      publishedAt: new Date().toISOString(),
      packages: pkgs,
    };
    const tmpManifest = `${UPDATE_MANIFEST}.tmp`;
    writeFileSync(tmpManifest, JSON.stringify(update, null, 2), "utf8");
    renameSync(tmpManifest, UPDATE_MANIFEST);
    lastAnnouncedUpdateSig = updateSignature(update);
    app.log.info(`[update] đã nạp v${update.version} (${platform}: ${fileName}, ${(size / 1048576).toFixed(1)} MB)`);
    broadcast({ type: "update.available", update, force: true });
    return reply.code(201).send(update);
  } catch (e) {
    try { unlinkSync(tmpPath); } catch {}
    return reply.code(500).send({ error: `Không ghi được gói cập nhật: ${(e as Error).message}` });
  }
});

app.post("/api/update/notify", async (req, reply) => {
  const blocked = hostOnly(req);
  if (blocked) return reply.code(403).send({ error: blocked });
  const update = loadLatestUpdate();
  if (!update) return reply.code(404).send({ error: "Trạm chủ chưa nạp bộ cài bản mới" });
  lastAnnouncedUpdateSig = updateSignature(update);
  broadcast({ type: "update.available", update, force: true });
  return { ok: true, update, online: clients.size };
});

// Tự quét thư mục updates mỗi 30 giây: hễ thả bộ cài Windows/Linux mới vào server là tự phát tín hiệu cập nhật ngay.
let lastAnnouncedUpdateSig = updateSignature(loadLatestUpdate());
const updateScanTimer = setInterval(() => {
  const latest = loadLatestUpdate();
  const sig = updateSignature(latest);
  if (latest && sig && sig !== lastAnnouncedUpdateSig) {
    lastAnnouncedUpdateSig = sig;
    app.log.info(`[update] phát hiện bản mới v${latest.version}, tự động phát tín hiệu cập nhật tới ${clients.size} máy`);
    broadcast({ type: "update.available", update: latest, force: true });
  }
}, Number(process.env.APP_UPDATE_SCAN_SEC ?? 30) * 1000);

// ---- nhật ký hoạt động ----
app.get<{ Params: { key: string }; Querystring: { limit?: string } }>("/api/projects/:key/activity",
  async (req) => listActivity(db, req.params.key, Number(req.query.limit ?? 200)));

// ---- nhắc việc sắp / đã trễ hạn (tối đa 1 lần/ngày/việc) ----
async function checkOverdueIssues() {
  if (standby) return;
  try {
    const today = localServerYmd();
    const rows = (await db.query<{ id: number; project_id: number; key: string; title: string; assignee: string | null; due_date: string }>(
      `SELECT i.id, i.project_id, p.key || '-' || i.num AS key, i.title, i.assignee, to_char(i.due_date, 'YYYY-MM-DD') AS due_date
       FROM issues i JOIN projects p ON p.id = i.project_id
       WHERE i.status <> 'done' AND i.due_date IS NOT NULL AND to_char(i.due_date, 'YYYY-MM-DD') <= $1`,
      [today],
    )).rows;
    for (const r of rows) {
      const people = parseAssignees(r.assignee);
      if (!people.length) continue;
      const isToday = r.due_date === today;
      await notify(people, {
        kind: "issue.due",
        title: isToday ? `Đến hạn hôm nay · ${r.key}` : `Đã trễ hạn · ${r.key}`,
        body: `${r.title} (hạn ${r.due_date})`,
        actor: "",
        projectId: r.project_id,
        groupKey: `overdue:${r.id}:${today}`,
        link: { projectKey: projectKeyOf(r.key), issueId: r.id, issueKey: r.key, view: "issue" },
      });
    }
  } catch (e) { app.log.error(`[overdue] ${(e as Error).message}`); }
}
const overdueStartup = setTimeout(() => void checkOverdueIssues(), 5_000);
const overdueTimer = setInterval(() => void checkOverdueIssues(), 60 * 60_000);

// ---- Mobile PWA (phục vụ giao diện nhẹ Chat + Thông báo tại /m/) ----
const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const MOBILE_CANDIDATES = [
  process.env.APP_MOBILE_DIR?.trim() ? resolve(process.env.APP_MOBILE_DIR.trim()) : "",
  join(SERVER_DIR, "mobile"),
  resolve(SERVER_DIR, "../../mobile/dist"),
].filter(Boolean);
const findMobileDir = () => MOBILE_CANDIDATES.find((d) => existsSync(join(d, "index.html"))) ?? null;
const STATIC_MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};
function serveMobilePath(rel: string, reply: FastifyReply) {
  const dir = findMobileDir();
  if (!dir) return reply.code(404).type("text/plain; charset=utf-8").send("Chưa build giao diện Mobile (/m/).");
  const clean = rel.replace(/^\/+/, "");
  if (clean.includes("..")) return reply.code(400).send({ error: "Đường dẫn không hợp lệ" });
  let target = join(dir, clean || "index.html");
  if (!existsSync(target) || statSync(target).isDirectory()) {
    if (extname(clean)) return reply.code(404).send({ error: "Không tìm thấy tệp" });
    target = join(dir, "index.html");
  }
  const resolved = resolve(target);
  if (!resolved.startsWith(resolve(dir))) return reply.code(403).send({ error: "Truy cập bị từ chối" });
  const ext = extname(resolved).toLowerCase();
  const mime = STATIC_MIME[ext] ?? "application/octet-stream";
  const isImmutable = clean.startsWith("assets/");
  reply.header("content-type", mime);
  reply.header("cache-control", isImmutable ? "public, max-age=31536000, immutable" : "no-cache");
  if (clean === "sw.js") reply.header("service-worker-allowed", "/m/");
  return reply.send(createReadStream(resolved));
}
app.get("/", async (_req, reply) => reply.redirect("/m/"));
app.get("/m", async (_req, reply) => reply.redirect("/m/"));
app.get("/m/", async (_req, reply) => serveMobilePath("index.html", reply));
app.get<{ Params: { "*": string } }>("/m/*", async (req, reply) => serveMobilePath(req.params["*"] ?? "", reply));

// ---- tắt gọn: đóng DB để không hỏng dữ liệu ----
let closing = false;
async function shutdown(sig: string) {
  if (closing) return;
  closing = true;
  app.log.info(`Nhận ${sig}, đang tắt server`);
  clearInterval(backupTimer);
  clearInterval(remindTimer);
  clearTimeout(startupBackup);
  clearTimeout(overdueStartup);
  clearInterval(overdueTimer);
  clearInterval(updateScanTimer);
  clearInterval(standbyTimer);
  await app.close();
  await boards.flush();
  if (!standby && (backup.dirty || startupBackupPending)) await backup.run("tắt app");
  await db.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
// App desktop đóng stdin khi thoát: server tắt theo.
if (process.env.APP_EXIT_ON_STDIN_CLOSE === "1") process.stdin.on("end", () => void shutdown("stdin-close")).resume();

await app.listen({ port: PORT, host: HOST });
app.log.info(`READY port=${PORT} db=${Math.round(tDb - t0)}ms total=${Math.round(performance.now() - t0)}ms seeded=${seeded}`);
