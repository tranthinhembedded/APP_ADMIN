// Kiểu dữ liệu dùng chung giữa server và app desktop.

export const DEFAULT_PORT = 47800;

export const ISSUE_STATUSES = ["todo", "doing", "review", "done"] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export const STATUS_LABEL: Record<IssueStatus, string> = {
  todo: "CẦN LÀM",
  doing: "ĐANG LÀM",
  review: "CHỜ DUYỆT",
  done: "XONG",
};

export interface Project {
  id: number;
  key: string; // VD: DSP
  name: string;
  parentId: number | null; // null = dự án chính, != null = dự án con
  members: string[]; // rỗng = dùng toàn bộ thành viên trên trạm chủ (tương thích dự án cũ)
}

export interface Issue {
  id: number;
  projectId: number;
  key: string; // VD: DSP-14
  title: string;
  description: string; // mô tả dài, tối đa ISSUE_DESC_MAX ký tự; "" = chưa có
  status: IssueStatus;
  assignee: string | null;
  tag: string | null;
  startDate: string | null; // YYYY-MM-DD, ngày bắt đầu (Timeline)
  dueDate: string | null; // YYYY-MM-DD
  position: number;
  updatedAt: string;
  createdBy: string; // người tạo việc; "" = việc tạo trước v0.12
  checkTotal: number; // số việc con
  checkDone: number; // số việc con đã xong
  commentCount: number; // số bình luận
}

export interface NewIssue {
  title: string;
  description?: string;
  status?: IssueStatus;
  assignee?: string | null;
  tag?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
}

/** Việc giao cho mình ở mọi dự án mình vào được (GET /api/my-issues). */
export interface MyIssue extends Issue {
  projectKey: string;
  projectName: string;
}

export type IssuePatch =Partial<Pick<Issue, "title" | "description" | "status" | "assignee" | "tag" | "startDate" | "dueDate" | "position">>;
export const ISSUE_DESC_MAX = 20_000; // ký tự mô tả việc

/** Tách chuỗi người được phân công ("Đạt, Thịnh") thành mảng tên sạch, không trùng. */
export function parseAssignees(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const n = part.trim().replace(/\s+/g, " ");
    if (!n) continue;
    const k = n.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(n);
  }
  return out;
}
/** Ghép danh sách người được phân công thành chuỗi chuẩn hóa, rỗng -> null. */
export function formatAssignees(names: string[]): string | null {
  const clean = parseAssignees(names.join(","));
  return clean.length ? clean.join(", ") : null;
}
/** Kiểm tra một người có nằm trong danh sách phân công của việc hay không. */
export function hasAssignee(raw: string | null | undefined, user: string): boolean {
  const target = user.trim().toLowerCase();
  if (!target) return false;
  return parseAssignees(raw).some((n) => n.toLowerCase() === target);
}

/** Mã dự án: 2–6 chữ in hoa hoặc số, bắt đầu bằng chữ. VD: DSP, CAM360 */
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{1,5}$/;
/** Độ sâu tối đa của cây dự án: 1 = dự án chính, 2 = dự án con. */
export const PROJECT_MAX_DEPTH = 2;
export interface NewProject { key: string; name: string; parentId?: number | null; members?: string[] }

// ---- Tài liệu dự án (kiểu Confluence, viết Markdown, tối đa 3 cấp) ----
export const DOC_MAX_DEPTH = 3;
export interface Doc {
  id: number;
  projectId: number;
  parentId: number | null;
  title: string;
  body: string; // Markdown
  version: number; // tăng mỗi lần lưu, dùng chống ghi đè đồng thời
  updatedBy: string;
  updatedAt: string;
  createdAt: string;
}
export type DocPatch = Partial<Pick<Doc, "title" | "body" | "parentId">> & { expectedVersion?: number };
export interface DocVersion {
  id: number;
  docId: number;
  version: number;
  title: string;
  body: string;
  savedBy: string;
  createdAt: string;
}

// ---- Thùng rác 7 ngày (thẻ Kanban & Tài liệu bị xóa) ----
export type TrashKind = "issue" | "doc";
export interface TrashItem {
  id: number;
  projectId: number;
  kind: TrashKind;
  title: string;
  deletedBy: string;
  deletedAt: string;
  expiresAt: string;
}

// ---- File: lưu ở thư mục Google Drive của trạm chủ ----
export interface FileInfo {
  id: number;
  projectId: number;
  name: string;
  folder: string; // thư mục phân loại logic (VD: "Datasheet", "Bản vẽ 3D", "" = gốc)
  size: number; // byte
  uploadedBy: string;
  createdAt: string;
}
export const FILE_NAME_HEADER = "x-file-name";
export const FILE_FOLDER_HEADER = "x-file-folder";
export const MAX_FILE_MB = 500;

// ---- Ảnh của tài liệu: trỏ tới bằng ![chú thích](hinh/<tên file>) ----
export const DOC_IMAGE_MAX_MB = 10;
export interface DocImage { name: string; size: number; updatedAt: string }

// ---- Liên kết cần thiết của dự án ----
export const LINK_URL_MAX = 2000;
export const LINK_TITLE_MAX = 200;
export const LINK_GROUP_MAX = 60;
export const LINK_NOTE_MAX = 500;
export interface ProjectLink {
  id: number;
  projectId: number;
  url: string;
  title: string;
  group: string; // nhóm tự gõ (VD: "Datasheet", "Mua hàng"), "" = chưa phân nhóm
  note: string;
  pinned: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}
/** Bỏ trống title thì server tự lấy tên trang. */
export interface NewLink { url: string; title?: string; group?: string; note?: string; pinned?: boolean }
export type LinkPatch = Partial<NewLink>;
/** Thêm https:// khi thiếu, chỉ nhận http/https. Không hợp lệ thì trả null. */
export function normalizeLinkUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t || t.length > LINK_URL_MAX || /\s/.test(t)) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`);
    return (u.protocol === "http:" || u.protocol === "https:") && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}

// ---- Lịch họp ----
export const MEETING_MODES = ["meet", "in_person"] as const;
export type MeetingMode = (typeof MEETING_MODES)[number]; // meet = Google Meet, in_person = họp trực tiếp
export const MEETING_MODE_LABEL: Record<MeetingMode, string> = { meet: "Google Meet", in_person: "Trực tiếp" };
export const MEETING_LOCATION_MAX = 200;
export interface Meeting {
  id: number;
  projectId: number;
  title: string;
  startsAt: string; // ISO
  minutes: number;
  attendees: string; // tên, cách nhau dấu phẩy
  mode: MeetingMode;
  meetUrl: string; // link Google Meet, có thể trống
  location: string; // địa điểm khi họp trực tiếp, có thể trống
  notes: string; // biên bản
  createdBy: string;
}
export type NewMeeting = Pick<Meeting, "title" | "startsAt" | "minutes"> & Partial<Pick<Meeting, "attendees" | "mode" | "meetUrl" | "location" | "notes">>;
export type MeetingPatch = Partial<NewMeeting>;
/** Kết quả tạo cuộc họp. googleError: tạo phòng Meet lỗi nhưng cuộc họp trong app vẫn lưu. */
export type MeetingResult = Meeting & { googleError?: string };

// ---- Google: kết nối 1 lần trên máy trạm chủ để tự tạo phòng Meet ----
// Chỉ tạo phòng qua Google Meet API, không tạo hay đọc gì trên Google Calendar.
export interface GoogleStatus {
  configured: boolean; // đã có OAuth client (Client ID/secret) trên trạm chủ
  connected: boolean; // đã đăng nhập Google, có token
  email: string | null; // tài khoản đã kết nối
  error: string | null; // lỗi gần nhất khi gọi Google, null = ổn
  connectedAt: string | null; // lúc kết nối (ISO); token cũ chưa ghi thì null
  expiresAt: string | null; // Google báo hạn refresh token (app Google ở chế độ Testing: 7 ngày); null = không hết hạn
  checkedAt: string | null; // lần cuối thử làm mới token với Google
}
/** OAuth client loại Desktop app tạo trong Google Cloud Console. */
export interface GoogleClientConfig { clientId: string; clientSecret: string }

// ---- Chat: kênh chung của từng dự án ----
export const CHAT_MAX_LEN = 4000; // ký tự mỗi tin
export const CHAT_PAGE = 50; // số tin mỗi lần tải
export const CHAT_MAX_ATTACHMENTS = 8;
export const CHAT_FILE_MAX_MB = 50;
export const CHAT_MIME_HEADER = "x-file-mime";
export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  isImage: boolean;
}
export const CHAT_REF_RE = /@\[([^\]\r\n]{1,160})\]\((meet|issue|doc|err|wb|file|tab):([a-zA-Z0-9_-]{1,40})\)/g;
export function stripChatTokens(text: string): string {
  return text.replace(CHAT_REF_RE, "@$1");
}
export function chatSnippet(body: string, attachments?: ChatAttachment[] | null): string {
  const clean = stripChatTokens(body).replace(/\s+/g, " ").trim();
  if (clean) return clean.slice(0, 140);
  const first = attachments?.[0];
  if (!first) return "";
  const more = (attachments?.length ?? 0) > 1 ? ` (+${attachments!.length - 1})` : "";
  return `${first.isImage ? "[Ảnh]" : "[Tệp]"} ${first.name}${more}`.slice(0, 140);
}
export interface ChatMessage {
  id: number; // tăng dần theo thời gian gửi
  projectId: number;
  sender: string;
  body: string;
  attachments: ChatAttachment[];
  replyToId: number | null; // trả lời tin nào
  reply: { sender: string; body: string } | null; // trích tin được trả lời (140 ký tự đầu); null khi không trả lời hoặc tin gốc đã xóa
  createdAt: string;
  editedAt: string | null; // lần sửa gần nhất; null = chưa sửa
  pinnedAt: string | null; // lúc ghim; null = không ghim
  pinnedBy: string | null; // người ghim
}
export interface NewChatMessage { body: string; replyToId?: number | null; attachments?: ChatAttachment[] }
/** PATCH /api/messages/:id — chỉ tác giả được sửa. */
export interface ChatMessageEdit { body: string }
/** POST /api/messages/:id/pin — mọi thành viên kênh/cuộc trò chuyện. */
export interface ChatMessagePin { pinned: boolean }
/** Số tin tối đa trả về khi tìm trong một kênh/cuộc trò chuyện (?q=). */
export const CHAT_SEARCH_LIMIT = 60;

// ---- Bình luận trong việc: nội dung giới hạn CHAT_MAX_LEN, đính kèm dùng kho tệp chat (POST /api/chat/files) ----
export interface IssueComment {
  id: number; // tăng dần theo thời gian
  issueId: number;
  author: string;
  body: string;
  attachments: ChatAttachment[];
  createdAt: string;
  updatedAt: string | null;
}
export interface NewIssueComment { body?: string; attachments?: ChatAttachment[] }

// ---- Trò chuyện kiểu Teams: nhóm hoặc cá nhân, dùng chung mọi dự án ----
// Người gửi lấy từ phiên đăng nhập PIN (TOKEN_HEADER), không tin tên máy tự khai.
export const CONVERSATION_KINDS = ["group", "direct"] as const;
export type ConversationKind = (typeof CONVERSATION_KINDS)[number];
export const CONVERSATION_KIND_LABEL: Record<ConversationKind, string> = { group: "Nhóm", direct: "Cá nhân" };
export const CONVERSATION_NAME_MAX = 80;
export const GROUP_MAX_MEMBERS = 50;

/** Một người trong nhóm làm việc: tự ghi lại khi máy của họ kết nối hoặc gọi API. */
export interface Member {
  name: string;
  online: boolean;
  lastSeen: string; // ISO
  hasPin: boolean; // false = chưa đặt PIN, lần đăng nhập tới sẽ đặt
  perms: Permission[]; // quyền trạm chủ đã tích cho người này
}

/** Tin trong cuộc trò chuyện: giống ChatMessage nhưng gắn với cuộc trò chuyện thay vì dự án. */
export interface ConversationMessage extends Omit<ChatMessage, "projectId"> {
  conversationId: number;
}

// ---- Tìm toàn cục (Ctrl+K): GET /api/search?q=&limit= ----
// Chỉ trong dự án mình vào được và cuộc trò chuyện mình là thành viên; khớp không dấu.
export const SEARCH_LIMIT = 40;
export const SEARCH_LIMIT_MAX = 80;
export const SEARCH_PER_KIND = 10;
export interface GlobalSearchHit {
  kind: "issue" | "doc" | "error" | "file" | "link" | "meeting" | "chat" | "dm";
  id: number; // id của việc / tài liệu / lỗi / file / liên kết / cuộc họp / tin nhắn
  projectKey?: string;
  projectName?: string;
  conversationId?: number; // kind = "dm"
  conversationTitle?: string; // tên nhóm, hoặc tên người kia nếu là chat cá nhân
  key?: string; // mã việc (DSP-14) hoặc mã lỗi
  title: string; // tin nhắn: tên người gửi
  snippet?: string;
  meta?: string; // trạng thái việc, mức độ lỗi, người làm…
  createdAt?: string;
  url?: string; // kind = "link"
}
export interface GlobalSearchResult {
  query: string;
  hits: GlobalSearchHit[];
}

/** Bỏ dấu tiếng Việt + chữ thường, để so khớp "dat" với "Đạt". */
const VI_MARKS = new RegExp("[\\u0300-\\u036f]", "g");
export function foldVi(s: string): string {
  return s.normalize("NFD").replace(VI_MARKS, "").replace(/đ/gi, "d").toLowerCase();
}

/** Thông tin chung của cuộc trò chuyện, giống nhau với mọi thành viên. */
export interface ConversationInfo {
  id: number;
  kind: ConversationKind;
  name: string; // nhóm: tên đặt; cá nhân: "" (app hiện tên người kia)
  members: string[]; // gồm cả mình, xếp theo tên
  createdBy: string;
  createdAt: string;
  lastMessage: { id: number; sender: string; body: string; createdAt: string } | null; // body: 140 ký tự đầu
}
/** Cuộc trò chuyện nhìn từ phía mình (GET /api/conversations). */
export interface Conversation extends ConversationInfo {
  lastReadId: number; // id tin cuối mình đã đọc, 0 = chưa đọc tin nào
  unread: number; // số tin của người khác mới hơn lastReadId
}
/** members: người được mời, không cần ghi mình. Cá nhân: đúng 1 người. Nhóm: từ 2 người, có tên. */
export interface NewConversation { kind: ConversationKind; name?: string; members: string[] }
/** Chỉ áp dụng cho nhóm. Bỏ mình khỏi removeMembers = rời nhóm. */
export interface ConversationPatch { name?: string; addMembers?: string[]; removeMembers?: string[] }

// ---- Checklist: việc con trong một việc ----
export interface ChecklistItem {
  id: number;
  issueId: number;
  text: string;
  done: boolean;
  position: number;
  doneBy: string | null;
  doneAt: string | null;
}

export type ChecklistPatch = Partial<Pick<ChecklistItem, "text" | "done" | "position">>;

// ---- Error log: sổ ghi lỗi gặp trong dự án ----
export const ERROR_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type ErrorSeverity = (typeof ERROR_SEVERITIES)[number];
export const SEVERITY_LABEL: Record<ErrorSeverity, string> = {
  critical: "NGHIÊM TRỌNG",
  high: "CAO",
  medium: "TRUNG BÌNH",
  low: "THẤP",
};
export type ErrorStatus = "open" | "fixed";

export interface ErrorLog {
  id: number;
  projectId: number;
  key: string; // VD: DSP-E3
  title: string;
  symptom: string; // hiện tượng
  cause: string; // nguyên nhân
  fix: string; // cách xử lý
  severity: ErrorSeverity;
  status: ErrorStatus;
  issueKey: string | null; // việc liên quan, VD: DSP-14
  assignee: string | null; // người phụ trách xử lý lỗi
  reporter: string;
  createdAt: string;
  fixedAt: string | null;
  updatedAt: string;
}

export interface NewErrorLog {
  title: string;
  symptom?: string;
  severity?: ErrorSeverity;
  issueKey?: string | null;
  assignee?: string | null;
}

export type ErrorPatch = Partial<Pick<ErrorLog, "title" | "symptom" | "cause" | "fix" | "severity" | "status" | "issueKey" | "assignee">>;

// ---- Mã nguồn: repo git lưu trên trạm chủ, team clone/push qua http://<trạm chủ>:<cổng>/git/<DỰ ÁN>/<repo>.git ----
/** Tên repo: chữ, số, ".", "_", "-"; bắt đầu bằng chữ hoặc số; không có đuôi .git. */
export const REPO_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const REPO_DESC_MAX = 300;
/** File lớn hơn mức này thì không trả nội dung, chỉ cho tải về. */
export const BLOB_MAX_KB = 1024;
export const COMMIT_PAGE = 50;
/** Mã việc trong commit hoặc tên nhánh, VD: DSP-12 */
export const ISSUE_KEY_IN_TEXT = /\b([A-Z][A-Z0-9]{1,5}-\d+)\b/g;

export interface CommitSummary {
  sha: string;
  shortSha: string;
  parents: string[]; // sha các commit cha, để vẽ đồ thị nhánh
  author: string;
  email: string;
  date: string; // ISO, ngày tác giả viết
  subject: string; // dòng đầu
  refs: string[]; // nhánh, tag đang trỏ vào commit này. VD: ["main", "tag: v1.0"]
  issueKeys: string[]; // mã việc nhắc trong commit
}

export interface Repo {
  id: number;
  projectId: number;
  projectKey: string;
  name: string;
  description: string;
  defaultBranch: string;
  clonePath: string; // /git/DSP/firmware.git, app tự ghép với địa chỉ trạm chủ
  createdBy: string;
  createdAt: string;
  empty: boolean; // chưa có commit nào
  branchCount: number;
  lastCommit: CommitSummary | null; // commit mới nhất trên nhánh mặc định
  pushedAt: string | null; // lần push gần nhất
}
export interface NewRepo { name: string; description?: string }
export interface RepoPatch { description?: string; defaultBranch?: string }

export interface GitRef {
  name: string; // main, v1.0
  kind: "branch" | "tag";
  sha: string; // commit đích
  date: string;
  subject: string;
  author: string;
  isDefault: boolean;
}

export type TreeEntryType = "dir" | "file" | "symlink" | "submodule";
export interface TreeEntry { name: string; path: string; type: TreeEntryType; size: number | null }
export interface RepoTree { ref: string; sha: string; path: string; entries: TreeEntry[] }

export interface RepoBlob {
  ref: string;
  sha: string; // commit
  path: string;
  size: number; // byte
  binary: boolean;
  truncated: boolean; // quá BLOB_MAX_KB: text = null, chỉ cho tải về
  text: string | null;
}

export type FileChangeStatus = "added" | "modified" | "deleted" | "renamed" | "copied" | "typechange";
export interface FileChange {
  path: string;
  oldPath: string | null; // khi đổi tên
  status: FileChangeStatus;
  additions: number | null; // null = file nhị phân
  deletions: number | null;
  patch: string | null; // unified diff của riêng file này; null = nhị phân hoặc quá dài
}
export interface CommitDetail extends CommitSummary {
  body: string; // phần sau dòng đầu
  committer: string;
  committedAt: string;
  files: FileChange[];
  truncated: boolean; // diff quá dài, đã cắt bớt
}

/** Commit và nhánh nhắc tới một việc, gom từ mọi repo của dự án. */
export interface IssueCode {
  commits: Array<{ repoId: number; repoName: string; commit: CommitSummary }>;
  branches: Array<{ repoId: number; repoName: string; branch: GitRef }>;
}

// ---- Thông báo: riêng cho từng người, server tự tạo ----
export const NOTIFICATION_KINDS = ["chat", "mention", "issue.assigned", "issue.moved", "issue.due", "meeting.soon", "error.critical"] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export const NOTIFICATION_KIND_LABEL: Record<NotificationKind, string> = {
  chat: "Tin nhắn", mention: "Nhắc tên", "issue.assigned": "Giao việc", "issue.moved": "Đổi trạng thái",
  "issue.due": "Sắp / trễ hạn", "meeting.soon": "Sắp họp", "error.critical": "Lỗi nghiêm trọng",
};
/** Họp sắp bắt đầu trong bao nhiêu phút thì báo. */
export const MEETING_REMIND_MIN = 10;
export const NOTIFICATION_PAGE = 50;

/** Bấm thông báo thì mở tới đâu. */
export interface NotificationLink {
  projectKey?: string;
  issueId?: number;
  issueKey?: string;
  conversationId?: number; // chat nhóm/cá nhân
  messageId?: number;
  meetingId?: number;
  meetUrl?: string; // link Google Meet (nếu là thông báo lịch họp)
  errorId?: number;
  errorKey?: string;
  view?: "chat" | "issue" | "meetings" | "errors";
}

// ---- Web Push (PWA mobile Android / iOS) ----
export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  deviceLabel?: string;
}
export interface PushDeviceInfo {
  id: number;
  endpoint: string;
  deviceLabel: string;
  createdAt: string;
  lastUsedAt: string;
}
export interface PushStatus {
  supported: boolean;
  publicKey: string | null;
  subscriptions: PushDeviceInfo[];
}
export interface AppNotification {
  id: number;
  kind: NotificationKind;
  title: string; // VD: "Minh" hoặc "Nhóm Firmware"
  body: string; // VD: nội dung tin mới nhất, "giao cho bạn DSP-12: Sửa CAN"
  actor: string; // ai gây ra; "" nếu do hệ thống (sắp họp)
  count: number; // gộp nhiều tin cùng cuộc trò chuyện: số tin chưa đọc
  link: NotificationLink;
  read: boolean;
  createdAt: string;
  updatedAt: string; // lần gộp gần nhất, dùng để sắp xếp
}
export interface NotificationList { items: AppNotification[]; unread: number }

// ---- Bảng trắng: mỗi dự án có nhiều trang, mỗi trang là một cảnh Excalidraw ----
export const BOARD_TITLE_MAX = 120;
export const BOARD_MAX_ELEMENTS = 20000; // quá số này server từ chối thêm hình mới
export const BOARD_IMAGE_MAX_MB = 10; // ảnh dán vào bảng
/** Gửi cập nhật hình / con trỏ không dày hơn mức này (ms). */
export const BOARD_SYNC_MS = 50;

/**
 * Một hình trên bảng: phần tử Excalidraw giữ nguyên. Server chỉ đọc id, version, versionNonce, isDeleted
 * để chọn bản mới hơn khi hai người cùng sửa (version lớn hơn thắng; bằng nhau thì versionNonce nhỏ hơn thắng).
 */
export interface BoardElement {
  id: string;
  version: number;
  versionNonce: number;
  isDeleted?: boolean;
  fileId?: string | null; // hình ảnh: id ảnh đã tải lên
  [k: string]: unknown;
}
/** Thông tin một trang (không kèm hình), dùng cho cột danh sách trang. */
export interface BoardInfo {
  id: number;
  projectId: number;
  projectKey: string;
  title: string;
  position: number; // thứ tự trong cột trang, nhỏ ở trên
  elementCount: number; // số hình còn hiện (bỏ hình đã xóa)
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
}
/** Cả trang: thêm toàn bộ hình (kể cả hình đã xóa để đồng bộ) và id các ảnh đã có trên server. */
export interface Board extends BoardInfo {
  elements: BoardElement[];
  files: string[];
}
export interface NewBoard { title: string }
export interface BoardPatch { title?: string; position?: number }

/** Máy gửi lên server qua WebSocket (cùng kết nối /ws). */
export type ClientEvent =
  | { type: "board.view"; boardId: number | null } // đang mở trang nào (null = rời bảng trắng)
  | { type: "board.elements"; boardId: number; elements: BoardElement[] } // hình vừa đổi
  | { type: "board.pointer"; boardId: number; x: number; y: number; button: "down" | "up" }; // con trỏ, tọa độ trên bảng

// ---- Báo cáo dự án: app tự phân loại việc và lỗi theo kỳ, người soạn tự viết lời rồi gửi bằng Gmail của mình ----
/** Một việc trong bảng báo cáo. */
export interface ReportIssue {
  key: string;
  title: string;
  status: IssueStatus;
  assignee: string | null;
  dueDate: string | null; // YYYY-MM-DD
  doneAt: string | null; // lúc chuyển sang XONG (ISO), chỉ có ở nhóm done
  overdue: boolean; // chưa xong mà đã qua hạn
  checkDone: number;
  checkTotal: number;
}
export interface ReportError {
  key: string;
  title: string;
  severity: ErrorSeverity;
  status: ErrorStatus;
  issueKey: string | null;
  reporter: string;
  createdAt: string;
  fixedAt: string | null;
}
/** Kết quả nút TỔNG HỢP: from/to là ngày (YYYY-MM-DD) theo giờ trạm chủ, tính cả hai đầu. */
export interface ProjectReport {
  projectKey: string;
  projectName: string;
  from: string;
  to: string;
  generatedAt: string;
  done: ReportIssue[]; // chuyển sang XONG trong kỳ
  doing: ReportIssue[]; // đang ở ĐANG LÀM hoặc CHỜ DUYỆT
  todo: ReportIssue[]; // đang ở CẦN LÀM
  errorsOpen: ReportError[]; // lỗi chưa xử lý (mọi thời điểm)
  errorsFixed: ReportError[]; // lỗi xử lý xong trong kỳ
}

export const MAIL_SUBJECT_MAX = 200;
export const MAIL_RECIPIENTS_MAX = 20;
export const MAIL_BODY_MAX_KB = 512;
export type MailStatus = "draft" | "sent";
/** Thư báo cáo. Mỗi người chỉ thấy thư của mình (author = tên trong app). */
export interface Mail {
  id: number;
  projectId: number;
  projectKey: string;
  author: string;
  status: MailStatus;
  to: string[];
  cc: string[];
  subject: string;
  bodyHtml: string;
  periodFrom: string | null;
  periodTo: string | null;
  fromEmail: string | null; // địa chỉ Gmail đã gửi (lúc gửi mới có)
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export type MailSummary = Omit<Mail, "bodyHtml">;
export type MailPatch = Partial<Pick<Mail, "to" | "cc" | "subject" | "bodyHtml" | "periodFrom" | "periodTo">>;

/**
 * Gmail của từng người: token nằm trên máy người đó. Trạm chủ giữ OAuth client nên chỉ làm trung gian đổi mã
 * và gửi thư, không lưu token.
 */
export interface GmailAccount {
  email: string;
  refreshToken: string;
  connectedAt?: string; // ISO, server ghi lúc đổi mã
  expiresAt?: string | null; // Google báo hạn refresh token (chế độ Testing: 7 ngày); null = không hết hạn
}
/**
 * Kết quả thử làm mới token với Google (Cài đặt → Tài khoản → Kiểm tra).
 * ok = token còn dùng được; reconnect = phải đăng nhập lại; ok=false, reconnect=false là lỗi mạng/cấu hình, chưa rõ.
 */
export interface AccountCheck {
  ok: boolean;
  reconnect: boolean;
  email: string | null;
  checkedAt: string;
  expiresAt: string | null;
  error: string | null;
}
/** Bước 1: app mở cổng nhận mã trên máy mình (redirect = http://127.0.0.1:<cổng>/) rồi xin link đăng nhập. */
export interface GmailAuthStart { url: string; state: string }
export interface MailSend { refreshToken: string }

// ---- Nhật ký hoạt động: server tự ghi, không sửa được ----
export type ActivityAction =
  | "issue.created" | "issue.moved" | "issue.updated" | "issue.deleted"
  | "error.created" | "error.fixed" | "error.reopened" | "error.updated"
  | "check.added" | "check.done" | "check.undone" | "check.removed"
  | "project.created" | "doc.created" | "doc.updated" | "doc.deleted"
  | "file.uploaded" | "file.deleted" | "link.added" | "link.deleted" | "meeting.created" | "meeting.updated" | "meeting.deleted"
  | "repo.created" | "repo.pushed"
  | "board.created" | "board.renamed" | "board.deleted" | "board.edited"
  | "report.sent";

export interface Activity {
  id: number;
  projectId: number;
  actor: string;
  action: ActivityAction;
  targetKey: string | null; // DSP-14, DSP-E3
  // repo.pushed: title = tên repo, item = tên nhánh, from/to = sha cũ/mới (rỗng = tạo mới/xóa nhánh)
  detail: { title?: string; from?: string; to?: string; fields?: string[]; item?: string; count?: number };
  createdAt: string;
}

/** Header cũ gửi tên người dùng. Server không còn tin header này, người thao tác lấy từ phiên đăng nhập. */
export const USER_HEADER = "x-app-user";

// ---- Đăng nhập bằng PIN ----
// Mọi API (trừ health, cập nhật, Google callback, đăng nhập) cần token phiên: gửi qua TOKEN_HEADER,
// hoặc ?token= với chỗ không gắn được header (<img src>, tải file bằng Rust, WebSocket).
// Cổng git dùng Basic auth: tên thành viên + PIN.
export const TOKEN_HEADER = "x-app-token";
export const TOKEN_QUERY = "token";
export const PIN_MIN = 4;
export const PIN_MAX = 8;
export const PIN_RE = /^\d{4,8}$/;
/** Sai PIN quá số lần này thì khóa tạm. */
export const PIN_MAX_TRIES = 5;
export const PIN_LOCK_SEC = 300;
/** Phiên không dùng quá số ngày này thì hết hạn, phải nhập PIN lại. */
export const SESSION_IDLE_DAYS = 30;

/**
 * POST /api/auth/login.
 * - Chỉ có name: server trả 401 kèm reason need_pin hoặc need_setup để app hiện đúng ô nhập.
 * - setupPin = true + pin: đặt PIN lần đầu (thành viên chưa có PIN), hoặc tạo tài khoản đầu tiên trên máy trạm chủ.
 */
export interface AuthLogin { name: string; pin?: string; setupPin?: boolean }
export type AuthFailReason =
  | "unknown_member" // 403: tên chưa có trên trạm chủ
  | "need_pin" // 401: đã có PIN, cần nhập
  | "need_setup" // 401: chưa có PIN, cần đặt (gửi lại với setupPin = true)
  | "wrong_pin" // 401: sai PIN, triesLeft = số lần còn được thử
  | "bad_pin" // 400: PIN không đúng 4–8 chữ số
  | "locked" // 429: sai quá nhiều lần, chờ retryAfterSec
  | "no_token" // 401: thiếu hoặc hết phiên, đăng nhập lại
  | "forbidden"; // 403: không có quyền (không thuộc dự án, không phải trạm chủ)
/** Thân lỗi của mọi API khi bị chặn vì đăng nhập/quyền. */
export interface AuthError { error: string; reason: AuthFailReason; triesLeft?: number; retryAfterSec?: number; missing?: Permission }
export interface AuthSession {
  token: string;
  name: string;
  isHost: boolean; // request đến từ chính máy trạm chủ hoặc tài khoản quản trị
  isSuperAdmin?: boolean; // tài khoản toàn quyền của máy chủ (thấy tất cả dự án + đủ mọi quyền)
  createdAt: string; // ISO
  perms: Permission[]; // quyền đang có; máy trạm chủ luôn đủ quyền
}

// ---- quyền theo từng người (áp cho mọi dự án người đó vào được) ----
/** Quyền xem luôn có; dự án nào xem được do danh sách thành viên dự án quyết định. Quản lý thành viên, PIN, cập nhật app, Google chỉ làm trên máy trạm chủ. */
export const PERMISSIONS = [
  { key: "project.manage", group: "Dự án", label: "Tạo dự án, sửa thành viên dự án" },
  { key: "project.delete", group: "Dự án", label: "Xóa dự án" },
  { key: "issue.edit", group: "Công việc", label: "Tạo, sửa, phân công việc" },
  { key: "issue.delete", group: "Công việc", label: "Xóa việc" },
  { key: "doc.edit", group: "Tài liệu & Bảng trắng", label: "Tạo và sửa" },
  { key: "doc.delete", group: "Tài liệu & Bảng trắng", label: "Xóa" },
  { key: "error.edit", group: "Error log", label: "Ghi lỗi, đổi mức độ" },
  { key: "file.upload", group: "File Drive", label: "Tải file lên" },
  { key: "file.delete", group: "File Drive", label: "Xóa file" },
  { key: "repo.pull", group: "Mã nguồn", label: "Pull" },
  { key: "repo.push", group: "Mã nguồn", label: "Push, tạo kho" },
  { key: "meeting.edit", group: "Lịch họp", label: "Tạo, sửa lịch họp và phòng Meet" },
  { key: "report.send", group: "Báo cáo", label: "Soạn và gửi mail báo cáo" },
  { key: "chat.group", group: "Chat", label: "Tạo nhóm chat" },
] as const;
export type Permission = (typeof PERMISSIONS)[number]["key"];
export const ALL_PERMS: Permission[] = PERMISSIONS.map((p) => p.key);
export const PERM_PRESETS: { key: "manager" | "engineer" | "viewer"; label: string; perms: Permission[] }[] = [
  { key: "manager", label: "Quản lý", perms: ALL_PERMS },
  { key: "engineer", label: "Kỹ sư", perms: ["issue.edit", "doc.edit", "error.edit", "file.upload", "repo.pull", "repo.push", "meeting.edit", "report.send", "chat.group"] },
  { key: "viewer", label: "Chỉ xem", perms: ["repo.pull"] },
];
/** Tài khoản mới và tài khoản có sẵn lúc nâng cấp nhận quyền Kỹ sư (giữ khớp với DEFAULT của cột members.perms, migration 18). */
export const DEFAULT_PERMS: Permission[] = PERM_PRESETS[1].perms;
export const permLabel = (p: Permission) => {
  const d = PERMISSIONS.find((x) => x.key === p);
  return d ? `${d.group}: ${d.label}` : p;
};
/** Lọc danh sách quyền gửi lên: bỏ khóa lạ, bỏ trùng, giữ thứ tự chuẩn. */
export const cleanPerms = (raw: unknown): Permission[] =>
  Array.isArray(raw) ? ALL_PERMS.filter((p) => raw.includes(p)) : [];
/** PUT /api/members/:name/perms (chỉ trạm chủ). */
export interface PermsUpdate { perms: Permission[] }
/** GET /api/auth/me: phiên hiện tại (không kèm token). */
export type AuthMe = Omit<AuthSession, "token">;
/** POST /api/auth/pin: đổi PIN của mình. Đổi xong các phiên khác của mình bị đăng xuất. */
export interface PinChange { currentPin: string; newPin: string }
/** POST /api/members/:name/pin (chỉ trạm chủ): có pin = đặt PIN mới, bỏ trống = xóa PIN để người đó tự đặt lại. */
export interface PinReset { pin?: string }

export interface BackupInfo {
  dir: string | null; // null = tắt sao lưu
  lastAt: string | null; // ISO, lần sao lưu thành công gần nhất
  lastFile: string | null;
  sizeKb: number | null;
  error: string | null; // lỗi lần gần nhất, null = ổn
}

export const UPDATE_VERSION_HEADER = "x-update-version";
export const UPDATE_NOTES_HEADER = "x-update-notes";
export const MAX_UPDATE_MB = 250;

export type UpdatePlatform = "win" | "deb" | "appimage";
export interface UpdatePackageFile {
  fileName: string;
  size: number;
  sha256: string;
}

/** Thông tin gói cài đặt bản mới được nạp trên máy trạm chủ để đẩy cập nhật từ xa cho cả Windows và Linux. */
export interface AppUpdateInfo {
  version: string;
  fileName: string;
  size: number;
  sha256: string;
  notes: string;
  publishedAt: string;
  packages?: Partial<Record<UpdatePlatform, UpdatePackageFile>>;
}

export interface UpdateStatus {
  update: AppUpdateInfo | null;
  hostVersion: string;
}

export interface HealthInfo {
  ok: true;
  version: string;
  startedAt: string;
  db: "pglite" | "postgres";
  online: number;
  backup: BackupInfo;
  filesDir: string; // thư mục chứa file dự án trên trạm chủ
  git: string | null; // phiên bản Git trên trạm chủ, null = chưa cài (trang Mã nguồn không dùng được)
  // Hai server (chính + dự phòng); server cũ không có các trường này.
  standby?: boolean; // true = đang chờ, chưa nhận người dùng
  peer?: string | null; // địa chỉ máy còn lại
  lastChangeAt?: string | null; // lần ghi dữ liệu gần nhất từ lúc server chạy
}

/** Sự kiện server đẩy qua WebSocket. */
export type ServerEvent =
  | { type: "hello"; online: number; backup: BackupInfo; users?: string[] }
  | { type: "backup"; backup: BackupInfo }
  | { type: "presence"; online: number; users?: string[] } // users: tên những người đang online
  | { type: "member.added"; member: Member }
  | { type: "member.removed"; name: string }
  | { type: "member.updated"; member: Member } // VD đặt/xóa PIN
  // Phiên của máy này hết hiệu lực (đăng xuất, đổi PIN, trạm chủ xóa/đặt lại PIN): server đóng kết nối với mã 4401
  | { type: "auth.revoked"; reason: string }
  | { type: "google"; google: GoogleStatus }
  | { type: "update.available"; update: AppUpdateInfo; force?: boolean }
  | { type: "issue.upserted"; issue: Issue }
  | { type: "issue.deleted"; id: number; projectId: number }
  | { type: "checklist.changed"; issueId: number; projectId: number; items: ChecklistItem[] }
  | { type: "issue.comment.added"; projectId: number; issueId: number; comment: IssueComment; commentCount: number }
  | { type: "issue.comment.deleted"; projectId: number; issueId: number; id: number; commentCount: number }
  | { type: "project.created"; project: Project }
  | { type: "project.updated"; project: Project }
  | { type: "project.deleted"; id: number; key: string }
  | { type: "doc.upserted"; doc: Doc }
  | { type: "doc.deleted"; id: number; projectId: number }
  | { type: "file.added"; file: FileInfo }
  | { type: "file.updated"; file: FileInfo }
  | { type: "file.deleted"; id: number; projectId: number }
  | { type: "link.upserted"; link: ProjectLink }
  | { type: "link.deleted"; id: number; projectId: number }
  | { type: "meeting.upserted"; meeting: Meeting }
  | { type: "meeting.deleted"; id: number; projectId: number }
  | { type: "chat.added"; message: ChatMessage }
  | { type: "chat.deleted"; id: number; projectId: number }
  | { type: "chat.updated"; message: ChatMessage } // sửa nội dung hoặc ghim/bỏ ghim
  // Các sự kiện trò chuyện chỉ gửi tới máy của thành viên cuộc trò chuyện đó.
  | { type: "conversation.upserted"; conversation: ConversationInfo }
  | { type: "conversation.removed"; id: number } // mình bị bỏ khỏi nhóm hoặc đã rời nhóm
  | { type: "conversation.read"; id: number; lastReadId: number } // mình đã đọc trên một máy khác
  | { type: "dm.added"; message: ConversationMessage }
  | { type: "dm.deleted"; id: number; conversationId: number }
  | { type: "dm.updated"; message: ConversationMessage }
  | { type: "error.upserted"; error: ErrorLog }
  | { type: "error.deleted"; id: number; projectId: number }
  | { type: "trash.changed"; projectId: number }
  | { type: "activity.added"; activity: Activity }
  | { type: "repo.upserted"; repo: Repo } // tạo, sửa mô tả, hoặc vừa có push
  // chỉ gửi tới người nhận: thông báo mới hoặc vừa gộp thêm (play âm thanh khi isNew/count tăng)
  | { type: "notification.upserted"; notification: AppNotification; unread: number }
  | { type: "notification.read"; ids: number[] | "all"; unread: number } // đã đọc trên máy này hoặc máy khác
  // Bảng trắng: danh sách trang gửi mọi máy; hình, con trỏ, người đang xem chỉ gửi tới máy đang mở trang đó.
  | { type: "board.upserted"; board: BoardInfo } // tạo, đổi tên, đổi thứ tự
  | { type: "board.deleted"; id: number; projectId: number }
  | { type: "board.elements"; boardId: number; elements: BoardElement[]; by: string } // không gửi lại máy vừa gửi
  | { type: "board.pointer"; boardId: number; user: string; x: number; y: number; button: "down" | "up" }
  | { type: "board.viewers"; boardId: number; users: string[] } // ai đang mở trang này
  | { type: "board.rejected"; boardId: number; reason: string } // VD quá số hình: máy gửi tải lại trang
  // Thư báo cáo: chỉ gửi tới máy của người soạn.
  | { type: "mail.upserted"; mail: MailSummary }
  | { type: "mail.deleted"; id: number; projectId: number }
  // Việc hôm nay (Task list today): chỉ gửi tới máy của đúng tài khoản sở hữu.
  | { type: "daily.upserted"; task: DailyTask }
  | { type: "daily.deleted"; id: number; taskDate: string };

/** Một đầu việc trong danh sách Việc hôm nay (lưu riêng theo từng tài khoản và từng ngày). */
export interface DailyTask {
  id: number;
  owner: string;
  taskDate: string; // YYYY-MM-DD theo giờ máy người dùng
  title: string;
  note: string;
  done: boolean;
  doneAt: string | null;
  position: number;
  issueId: number | null; // liên kết với thẻ Kanban (đánh dấu xong sẽ tự chuyển thẻ sang XONG)
  issueKey?: string | null;
  projectKey?: string | null;
  createdAt: string;
}

export interface NewDailyTask {
  taskDate: string;
  title: string;
  note?: string;
  done?: boolean;
  issueId?: number | null;
}

export interface DailyTaskPatch {
  title?: string;
  note?: string;
  done?: boolean;
  position?: number;
}

export interface DailyDateSummary {
  date: string; // YYYY-MM-DD
  total: number;
  done: number;
}

export interface DailyTaskList {
  date: string;
  items: DailyTask[];
  dates: DailyDateSummary[];
}
