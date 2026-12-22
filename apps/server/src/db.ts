import { PGlite } from "@electric-sql/pglite";
import type { Issue, IssuePatch, IssueStatus, NewIssue, Project } from "@app/shared";

// Mỗi phần tử là một bước migration, chạy theo thứ tự, không sửa bước đã chạy.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE projects (
    id         SERIAL PRIMARY KEY,
    key        TEXT NOT NULL UNIQUE,
    name       TEXT NOT NULL,
    next_num   INT  NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE issues (
    id         SERIAL PRIMARY KEY,
    project_id INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    num        INT  NOT NULL,
    title      TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','review','done')),
    assignee   TEXT,
    tag        TEXT,
    due_date   DATE,
    position   DOUBLE PRECISION NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, num)
  );
  CREATE INDEX issues_project_status ON issues(project_id, status, position);
  `,
  // 2: error log + nhật ký hoạt động theo dự án
  `
  ALTER TABLE projects ADD COLUMN next_err INT NOT NULL DEFAULT 1;
  CREATE TABLE error_logs (
    id         SERIAL PRIMARY KEY,
    project_id INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    num        INT  NOT NULL,
    title      TEXT NOT NULL,
    symptom    TEXT NOT NULL DEFAULT '',
    cause      TEXT NOT NULL DEFAULT '',
    fix        TEXT NOT NULL DEFAULT '',
    severity   TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('critical','high','medium','low')),
    status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','fixed')),
    issue_id   INT REFERENCES issues(id) ON DELETE SET NULL,
    reporter   TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    fixed_at   TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, num)
  );
  CREATE INDEX error_logs_project ON error_logs(project_id, status, created_at DESC);
  CREATE TABLE activity (
    id         SERIAL PRIMARY KEY,
    project_id INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    actor      TEXT NOT NULL,
    action     TEXT NOT NULL,
    target_key TEXT,
    detail     JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX activity_project_time ON activity(project_id, created_at DESC);
  `,
  // 3: checklist việc con
  `
  CREATE TABLE checklist_items (
    id         SERIAL PRIMARY KEY,
    issue_id   INT  NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    text       TEXT NOT NULL,
    done       BOOLEAN NOT NULL DEFAULT false,
    position   DOUBLE PRECISION NOT NULL DEFAULT 0,
    done_by    TEXT,
    done_at    TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX checklist_issue ON checklist_items(issue_id, position);
  `,
  // 4: ngày bắt đầu (Timeline), tài liệu, file, lịch họp
  `
  ALTER TABLE issues ADD COLUMN start_date DATE;
  CREATE TABLE docs (
    id         SERIAL PRIMARY KEY,
    project_id INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX docs_project ON docs(project_id, title);
  CREATE TABLE files (
    id          SERIAL PRIMARY KEY,
    project_id  INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    stored      TEXT NOT NULL,
    size        BIGINT NOT NULL,
    uploaded_by TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX files_project ON files(project_id, created_at DESC);
  CREATE TABLE meetings (
    id         SERIAL PRIMARY KEY,
    project_id INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    starts_at  TIMESTAMPTZ NOT NULL,
    minutes    INT  NOT NULL DEFAULT 30,
    attendees  TEXT NOT NULL DEFAULT '',
    meet_url   TEXT NOT NULL DEFAULT '',
    notes      TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX meetings_project_time ON meetings(project_id, starts_at);
  `,
  // 5: chat theo dự án
  `
  CREATE TABLE chat_messages (
    id          SERIAL PRIMARY KEY,
    project_id  INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sender      TEXT NOT NULL,
    body        TEXT NOT NULL,
    reply_to_id INT  REFERENCES chat_messages(id) ON DELETE SET NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX chat_project_id ON chat_messages(project_id, id DESC);
  `,
  // 6: lịch họp 2 hình thức (Google Meet / trực tiếp)
  `
  ALTER TABLE meetings ADD COLUMN mode TEXT NOT NULL DEFAULT 'meet' CHECK (mode IN ('meet', 'in_person'));
  ALTER TABLE meetings ADD COLUMN location TEXT NOT NULL DEFAULT '';
  `,
  // 7: trò chuyện kiểu Teams (nhóm, cá nhân) và danh sách thành viên
  `
  CREATE TABLE members (
    name       TEXT PRIMARY KEY,
    first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen  TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  INSERT INTO members (name)
    SELECT DISTINCT n FROM (SELECT sender AS n FROM chat_messages UNION SELECT actor FROM activity) t
    WHERE n IS NOT NULL AND btrim(n) <> '' AND n <> 'Không rõ'
    ON CONFLICT DO NOTHING;
  CREATE TABLE conversations (
    id         SERIAL PRIMARY KEY,
    kind       TEXT NOT NULL CHECK (kind IN ('group', 'direct')),
    name       TEXT NOT NULL DEFAULT '',
    direct_key TEXT UNIQUE,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((kind = 'direct') = (direct_key IS NOT NULL))
  );
  CREATE TABLE conversation_members (
    conversation_id INT  NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    member          TEXT NOT NULL,
    last_read_id    INT  NOT NULL DEFAULT 0,
    joined_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (conversation_id, member)
  );
  CREATE INDEX conversation_members_member ON conversation_members(member);
  ALTER TABLE chat_messages ALTER COLUMN project_id DROP NOT NULL;
  ALTER TABLE chat_messages ADD COLUMN conversation_id INT REFERENCES conversations(id) ON DELETE CASCADE;
  ALTER TABLE chat_messages ADD CONSTRAINT chat_one_target CHECK ((project_id IS NULL) <> (conversation_id IS NULL));
  CREATE INDEX chat_conversation_id ON chat_messages(conversation_id, id DESC);
  `,
  // 8: mã nguồn – repo git của dự án (nội dung repo nằm ở thư mục <dữ liệu>-repos, đây chỉ là thông tin)
  `
  CREATE TABLE repos (
    id          SERIAL PRIMARY KEY,
    project_id  INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_by  TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    pushed_at   TIMESTAMPTZ
  );
  CREATE UNIQUE INDEX repos_project_name ON repos(project_id, lower(name));
  `,
  // 9: thông báo riêng từng người. group_key gộp thông báo cùng loại khi chưa đọc (VD: tin nhắn cùng cuộc trò chuyện).
  `
  CREATE TABLE notifications (
    id         SERIAL PRIMARY KEY,
    recipient  TEXT NOT NULL,
    kind       TEXT NOT NULL,
    project_id INT REFERENCES projects(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    actor      TEXT NOT NULL DEFAULT '',
    count      INT  NOT NULL DEFAULT 1,
    link       JSONB NOT NULL DEFAULT '{}',
    group_key  TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at    TIMESTAMPTZ
  );
  CREATE INDEX notifications_recipient ON notifications(recipient, updated_at DESC);
  CREATE UNIQUE INDEX notifications_open_group ON notifications(recipient, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL;
  -- họp đã nhắc (để không nhắc lại khi server khởi động lại)
  CREATE TABLE meeting_reminders (
    meeting_id INT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    starts_at  TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (meeting_id, starts_at)
  );
  `,
  // 10: bảng trắng. Mỗi trang giữ cả cảnh Excalidraw trong một cột JSONB; ảnh dán vào nằm trong thư mục file.
  `
  CREATE TABLE boards (
    id         SERIAL PRIMARY KEY,
    project_id INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    position   INT  NOT NULL DEFAULT 0,
    elements   JSONB NOT NULL DEFAULT '[]',
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX boards_project ON boards(project_id, position, id);
  `,
  // 11: thư báo cáo (nháp và đã gửi), mỗi thư thuộc một người soạn
  `
  CREATE TABLE mails (
    id          SERIAL PRIMARY KEY,
    project_id  INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    author      TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent')),
    to_list     JSONB NOT NULL DEFAULT '[]',
    cc_list     JSONB NOT NULL DEFAULT '[]',
    subject     TEXT NOT NULL DEFAULT '',
    body_html   TEXT NOT NULL DEFAULT '',
    period_from DATE,
    period_to   DATE,
    from_email  TEXT,
    gmail_id    TEXT,
    sent_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX mails_author ON mails(project_id, author, updated_at DESC);
  `,
  // 12: cây tài liệu 3 cấp (parent_id trỏ lên mục cha; xóa cha thì xóa theo các trang con)
  `
  ALTER TABLE docs ADD COLUMN parent_id INT REFERENCES docs(id) ON DELETE CASCADE;
  CREATE INDEX docs_parent ON docs(project_id, parent_id);
  `,
  // 13: danh sách Việc hôm nay (Task list today) lưu riêng theo từng tài khoản và từng ngày
  `
  CREATE TABLE daily_tasks (
    id         SERIAL PRIMARY KEY,
    owner      TEXT NOT NULL,
    task_date  TEXT NOT NULL,
    title      TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    done       BOOLEAN NOT NULL DEFAULT FALSE,
    done_at    TIMESTAMPTZ,
    position   INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX daily_tasks_owner_date ON daily_tasks(lower(owner), task_date, position, id);
  `,
  // 14: dự án con (parent_id trỏ lên dự án cha; xóa dự án cha thì xóa theo các dự án con)
  `
  ALTER TABLE projects ADD COLUMN parent_id INT REFERENCES projects(id) ON DELETE CASCADE;
  CREATE INDEX projects_parent ON projects(parent_id);
  `,
  // 15: ảnh và tệp đính kèm trong tin nhắn chat
  `
  CREATE TABLE chat_uploads (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    mime       TEXT NOT NULL DEFAULT 'application/octet-stream',
    size       INT  NOT NULL,
    stored     TEXT NOT NULL,
    uploader   TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  ALTER TABLE chat_messages ADD COLUMN attachments JSONB NOT NULL DEFAULT '[]';
  `,
  // 16: danh sách thành viên riêng của từng dự án (rỗng = mọi thành viên trên trạm chủ)
  `
  CREATE TABLE project_members (
    project_id INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    member     TEXT NOT NULL,
    added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, member)
  );
  CREATE INDEX project_members_member ON project_members(member);
  `,
  // 17: đăng nhập bằng PIN. pin_hash NULL = chưa đặt (thành viên cũ tự đặt ở lần đăng nhập đầu); phiên lưu theo token
  `
  ALTER TABLE members ADD COLUMN pin_hash TEXT;
  CREATE TABLE auth_sessions (
    token       TEXT PRIMARY KEY,
    member_name TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen   TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX auth_sessions_member ON auth_sessions(member_name);
  `,
  // 18: quyền theo từng người. Mặc định = mẫu Kỹ sư (DEFAULT_PERMS trong packages/shared), áp luôn cho thành viên đã có
  `
  ALTER TABLE members ADD COLUMN perms TEXT[] NOT NULL
    DEFAULT ARRAY['issue.edit','doc.edit','error.edit','file.upload','repo.pull','repo.push','meeting.edit','report.send','chat.group']::TEXT[];
  `,
  // 19: mô tả và người tạo việc; bình luận trong việc (đính kèm dùng chung kho chat_uploads)
  `
  ALTER TABLE issues ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
  ALTER TABLE issues ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT '';
  CREATE TABLE IF NOT EXISTS issue_comments (
    id          SERIAL PRIMARY KEY,
    issue_id    INT  NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    author      TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS issue_comments_issue_idx ON issue_comments(issue_id, id);
  `,
  // 20: sửa và ghim tin nhắn (dùng chung kênh dự án và cuộc trò chuyện)
  `
  ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
  ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;
  ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS pinned_by TEXT;
  CREATE INDEX IF NOT EXISTS chat_messages_proj_pin_idx ON chat_messages(project_id, pinned_at) WHERE pinned_at IS NOT NULL;
  CREATE INDEX IF NOT EXISTS chat_messages_conv_pin_idx ON chat_messages(conversation_id, pinned_at) WHERE pinned_at IS NOT NULL;
  `,
  // 21: Đợt 4 — nối Việc hôm nay với Kanban, chống ghi đè + lịch sử Tài liệu, Thùng rác 7 ngày, Error assignee, File Drive folder
  `
  ALTER TABLE daily_tasks ADD COLUMN IF NOT EXISTS issue_id INT REFERENCES issues(id) ON DELETE SET NULL;
  ALTER TABLE docs ADD COLUMN IF NOT EXISTS version INT NOT NULL DEFAULT 1;
  CREATE TABLE IF NOT EXISTS doc_versions (
    id SERIAL PRIMARY KEY,
    doc_id INT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
    version INT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    saved_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS doc_versions_doc_idx ON doc_versions(doc_id, version DESC);
  CREATE TABLE IF NOT EXISTS trash_items (
    id SERIAL PRIMARY KEY,
    project_id INT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    payload JSONB NOT NULL,
    deleted_by TEXT NOT NULL,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '7 days'
  );
  CREATE INDEX IF NOT EXISTS trash_items_proj_idx ON trash_items(project_id, deleted_at DESC);
  ALTER TABLE error_logs ADD COLUMN IF NOT EXISTS assignee TEXT;
  ALTER TABLE files ADD COLUMN IF NOT EXISTS folder TEXT NOT NULL DEFAULT '';
  `,
  // 22: Web Push subscriptions cho ứng dụng Mobile PWA (Android & iOS)
  `
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id           SERIAL PRIMARY KEY,
    member_name  TEXT NOT NULL,
    endpoint     TEXT NOT NULL UNIQUE,
    p256dh       TEXT NOT NULL,
    auth         TEXT NOT NULL,
    device_label TEXT NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS push_subscriptions_member_idx ON push_subscriptions(LOWER(member_name));
  `,
  // 23: liên kết cần thiết của dự án
  `
  CREATE TABLE IF NOT EXISTS project_links (
    id         SERIAL PRIMARY KEY,
    project_id INT  NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    url        TEXT NOT NULL,
    title      TEXT NOT NULL DEFAULT '',
    group_name TEXT NOT NULL DEFAULT '',
    note       TEXT NOT NULL DEFAULT '',
    pinned     BOOLEAN NOT NULL DEFAULT false,
    created_by TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS project_links_project_idx ON project_links(project_id, created_at DESC);
  `,
];

export type Db = PGlite;

export async function openDb(dataDir: string): Promise<Db> {
  const db = await PGlite.create(dataDir);
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_version (version INT NOT NULL)`);
  const cur = (await db.query<{ v: number | null }>(`SELECT max(version) AS v FROM schema_version`)).rows[0]?.v ?? 0;
  for (let i = cur; i < MIGRATIONS.length; i++) {
    await db.transaction(async (tx) => {
      await tx.exec(MIGRATIONS[i]);
      await tx.query(`INSERT INTO schema_version(version) VALUES ($1)`, [i + 1]);
    });
  }
  return db;
}

const ISSUE_SELECT = `
  SELECT i.id, i.project_id, p.key || '-' || i.num AS key, i.title, i.description, i.status, i.assignee, i.tag,
         to_char(i.start_date, 'YYYY-MM-DD') AS start_date, to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.position, i.updated_at, i.created_by,
         (SELECT count(*)::int FROM checklist_items c WHERE c.issue_id = i.id) AS check_total,
         (SELECT count(*)::int FROM checklist_items c WHERE c.issue_id = i.id AND c.done) AS check_done,
         (SELECT count(*)::int FROM issue_comments ic WHERE ic.issue_id = i.id) AS comment_count
  FROM issues i JOIN projects p ON p.id = i.project_id`;

interface IssueRow {
  id: number; project_id: number; key: string; title: string; description: string; status: IssueStatus;
  assignee: string | null; tag: string | null; start_date: string | null; due_date: string | null; position: number; updated_at: Date;
  created_by: string; check_total: number; check_done: number; comment_count: number;
}

const toIssue = (r: IssueRow): Issue => ({
  id: r.id, projectId: r.project_id, key: r.key, title: r.title, description: r.description ?? "", status: r.status,
  assignee: r.assignee, tag: r.tag, startDate: r.start_date, dueDate: r.due_date, position: r.position,
  updatedAt: new Date(r.updated_at).toISOString(), createdBy: r.created_by ?? "",
  checkTotal: r.check_total, checkDone: r.check_done, commentCount: r.comment_count,
});

interface ProjectRow { id: number; key: string; name: string; parent_id: number | null; members?: string[] | null; }
const toProject = (r: ProjectRow): Project => ({
  id: r.id, key: r.key, name: r.name, parentId: r.parent_id ?? null, members: r.members ?? [],
});
const PROJECT_SELECT = `
  SELECT p.id, p.key, p.name, p.parent_id,
         coalesce((SELECT array_agg(pm.member ORDER BY lower(pm.member)) FROM project_members pm WHERE pm.project_id = p.id), '{}'::text[]) AS members
  FROM projects p`;

export async function listProjects(db: Db): Promise<Project[]> {
  return (await db.query<ProjectRow>(`${PROJECT_SELECT} ORDER BY p.id`)).rows.map(toProject);
}

export async function getProjectById(db: Db, id: number): Promise<Project | null> {
  const r = (await db.query<ProjectRow>(`${PROJECT_SELECT} WHERE p.id = $1`, [id])).rows[0];
  return r ? toProject(r) : null;
}

export async function getProjectByKey(db: Db, key: string): Promise<Project | null> {
  const r = (await db.query<ProjectRow>(`${PROJECT_SELECT} WHERE p.key = $1`, [key])).rows[0];
  return r ? toProject(r) : null;
}

/** Trả về dự án đích và toàn bộ dự án con trực thuộc (dùng để dọn file/repo/bảng trắng trước khi xóa). */
export async function listProjectSubtree(db: Db, key: string): Promise<Project[]> {
  const r = await db.query<ProjectRow>(
    `WITH RECURSIVE tree AS (
       SELECT id, key, name, parent_id FROM projects WHERE key = $1
       UNION ALL
       SELECT p.id, p.key, p.name, p.parent_id FROM projects p JOIN tree t ON p.parent_id = t.id
     )
     SELECT id, key, name, parent_id FROM tree ORDER BY id`,
    [key],
  );
  return r.rows.map(toProject);
}

/** null = mã đã có. */
export async function createProject(
  db: Db, key: string, name: string, parentId: number | null = null, members: string[] = [],
): Promise<Project | null> {
  const createdId = await db.transaction(async (tx) => {
    const r = await tx.query<{ id: number }>(
      `INSERT INTO projects (key, name, parent_id) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING RETURNING id`,
      [key, name, parentId],
    );
    const pid = r.rows[0]?.id;
    if (pid == null) return null;
    for (const m of members) {
      await tx.query(`INSERT INTO project_members (project_id, member) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [pid, m]);
    }
    return pid;
  });
  return createdId == null ? null : getProjectById(db, createdId);
}

/** Thêm/bớt thành viên của một dự án. null = không có dự án. */
export async function patchProjectMembers(
  db: Db, key: string, add: string[] = [], remove: string[] = [],
): Promise<Project | null> {
  const cur = await getProjectByKey(db, key);
  if (!cur) return null;
  await db.transaction(async (tx) => {
    for (const m of add) {
      await tx.query(`INSERT INTO project_members (project_id, member) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [cur.id, m]);
    }
    for (const m of remove) {
      await tx.query(`DELETE FROM project_members WHERE project_id = $1 AND member = $2`, [cur.id, m]);
    }
  });
  return getProjectById(db, cur.id);
}

/** Xóa dự án cùng toàn bộ dự án con và dữ liệu liên quan (ON DELETE CASCADE). null = không có dự án. */
export async function deleteProject(db: Db, key: string): Promise<Project | null> {
  const r = await db.query<ProjectRow>(`DELETE FROM projects WHERE key = $1 RETURNING id, key, name, parent_id`, [key]);
  return r.rows[0] ? toProject(r.rows[0]) : null;
}

export async function getIssue(db: Db, id: number): Promise<Issue | null> {
  const r = (await db.query<IssueRow>(`${ISSUE_SELECT} WHERE i.id = $1`, [id])).rows[0];
  return r ? toIssue(r) : null;
}

export async function listIssues(db: Db, projectKey: string): Promise<Issue[]> {
  const rows = (await db.query<IssueRow>(`${ISSUE_SELECT} WHERE p.key = $1 ORDER BY i.status, i.position, i.id`, [projectKey])).rows;
  return rows.map(toIssue);
}

/** Mọi việc trong các dự án cho trước (Việc của tôi lọc tiếp theo người được phân công). */
export async function listIssuesOfProjects(db: Db, projectIds: number[]): Promise<Issue[]> {
  if (!projectIds.length) return [];
  const rows = (await db.query<IssueRow>(`${ISSUE_SELECT} WHERE i.project_id = ANY($1::int[]) AND i.assignee IS NOT NULL`, [projectIds])).rows;
  return rows.map(toIssue);
}

export async function createIssue(db: Db, projectKey: string, input: NewIssue, createdBy = ""): Promise<Issue | null> {
  const id = await db.transaction(async (tx) => {
    const p = (await tx.query<{ id: number; num: number }>(
      `UPDATE projects SET next_num = next_num + 1 WHERE key = $1 RETURNING id, next_num - 1 AS num`, [projectKey])).rows[0];
    if (!p) return null;
    const status = input.status ?? "todo";
    const pos = (await tx.query<{ m: number | null }>(
      `SELECT max(position) AS m FROM issues WHERE project_id = $1 AND status = $2`, [p.id, status])).rows[0].m ?? 0;
    const r = await tx.query<{ id: number }>(
      `INSERT INTO issues (project_id, num, title, description, status, assignee, tag, start_date, due_date, position, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [p.id, p.num, input.title, input.description ?? "", status, input.assignee ?? null, input.tag ?? null,
        input.startDate ?? null, input.dueDate ?? null, pos + 1, createdBy]);
    return r.rows[0].id;
  });
  return id == null ? null : getIssue(db, id);
}

const PATCH_COLUMNS: Record<keyof IssuePatch, string> = {
  title: "title", description: "description", status: "status", assignee: "assignee", tag: "tag", startDate: "start_date", dueDate: "due_date", position: "position",
};

export async function updateIssue(db: Db, id: number, patch: IssuePatch): Promise<Issue | null> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, col] of Object.entries(PATCH_COLUMNS) as [keyof IssuePatch, string][]) {
    if (patch[k] !== undefined) { vals.push(patch[k]); sets.push(`${col} = $${vals.length}`); }
  }
  if (sets.length) {
    vals.push(id);
    await db.query(`UPDATE issues SET ${sets.join(", ")}, updated_at = now() WHERE id = $${vals.length}`, vals);
  }
  return getIssue(db, id);
}

/** Xóa việc (kèm checklist ON DELETE CASCADE; error_logs giữ lại với issue_id = NULL). null = không có việc. */
export async function deleteIssue(db: Db, id: number): Promise<Issue | null> {
  const cur = await getIssue(db, id);
  if (!cur) return null;
  await db.query(`DELETE FROM issues WHERE id = $1`, [id]);
  return cur;
}

/** Dự án mẫu cho lần chạy đầu, để có dữ liệu xem board. */
export async function seedIfEmpty(db: Db): Promise<boolean> {
  const n = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM projects`)).rows[0].n;
  if (n > 0) return false;
  await db.query(`INSERT INTO projects (key, name) VALUES ('DSP', 'DemSP – Đếm sản phẩm (mẫu)')`);
  const sample: NewIssue[] = [
    { title: "Gắn đèn chiếu sáng vòng", status: "done", assignee: "Bình", tag: "Cơ khí" },
    { title: "Test chạy liên tục 8 giờ", status: "done", assignee: "An", tag: "Test" },
    { title: "Vẽ PCB nguồn 24 V rev B", status: "review", assignee: "Châu", tag: "PCB", startDate: "2026-11-24", dueDate: "2026-12-02" },
    { title: "Hiệu chỉnh ngưỡng đếm camera 2", status: "doing", assignee: "Thịnh", tag: "Vision", startDate: "2026-11-30", dueDate: "2026-12-04" },
    { title: "Driver CAN cho board STM32 băng tải", status: "doing", assignee: "Châu", tag: "Firmware", startDate: "2026-11-26", dueDate: "2026-12-02" },
    { title: "Viết tài liệu lắp đặt cho khách", status: "todo", assignee: "An", tag: "Tài liệu", startDate: "2026-12-03", dueDate: "2026-12-07" },
    { title: "Đặt mua camera Hikrobot dự phòng", status: "todo", assignee: "Bình", tag: "BOM", startDate: "2026-12-04", dueDate: "2026-12-05" },
  ];
  for (const s of sample) await createIssue(db, "DSP", s);
  // Việc con mẫu cho DSP-4
  const checks: [string, boolean][] = [
    ["Chụp 2 000 ảnh mẫu ở tốc độ băng tải 1,2 m/s", true],
    ["Thử ngưỡng 0,42 / 0,47 / 0,52", true],
    ["Đếm đối chứng bằng tay 3 ca", false],
    ["Chốt ngưỡng, ghi vào file cấu hình", false],
  ];
  for (const [i, [text, done]] of checks.entries()) {
    await db.query(
      `INSERT INTO checklist_items (issue_id, text, done, position, done_by, done_at)
       SELECT i.id, $1, $2, $3, CASE WHEN $2 THEN 'Thịnh' END, CASE WHEN $2 THEN now() END
       FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.key = 'DSP' AND i.num = 4`,
      [text, done, i + 1]);
  }
  // Vài tin chat mẫu
  const chat: [string, string][] = [
    ["Châu", "Board CAN băng tải đã nạp firmware bản mới, chiều nay test tiếp."],
    ["Thịnh", "Ok. Camera 2 còn đếm thiếu ở tốc độ cao, mình đang chỉnh ngưỡng DSP-4."],
    ["An", "Mai mình gửi bản nháp tài liệu lắp đặt cho khách nhé."],
  ];
  for (const [sender, body] of chat) {
    await db.query(`INSERT INTO chat_messages (project_id, sender, body) SELECT id, $1, $2 FROM projects WHERE key = 'DSP'`, [sender, body]);
  }
  return true;
}
