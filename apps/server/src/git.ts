// Mã nguồn: gọi Git trên trạm chủ để lưu repo, đọc cây thư mục, file, commit, và làm cổng git qua HTTP.
// Không dùng thư viện ngoài: mọi thao tác chạy lệnh `git` (đặt APP_GIT nếu git không nằm trong PATH).
import { spawn } from "node:child_process";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Readable } from "node:stream";
import {
  BLOB_MAX_KB, ISSUE_KEY_IN_TEXT,
  type CommitDetail, type CommitSummary, type FileChange, type FileChangeStatus, type GitRef, type RepoBlob, type RepoTree, type TreeEntry,
} from "@app/shared";

const GIT = process.env.APP_GIT?.trim() || "git";
/** Cây rỗng của git (sha1): làm gốc để so sánh commit đầu tiên. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const BASE = ["-c", "core.quotepath=off", "-c", "i18n.logOutputEncoding=UTF-8", "-c", "color.ui=false"];
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", LANG: "C", LC_ALL: "C" };

export class GitError extends Error {
  constructor(message: string, readonly code: number, readonly stderr = "") { super(message); }
}

interface Run { out: Buffer; truncated: boolean }
/**
 * Chạy git, gom stdout tối đa `cap` byte (vượt thì dừng tiến trình và đánh dấu truncated).
 * Mã thoát khác 0 thì báo lỗi, trừ khi đã tự dừng vì đủ dữ liệu.
 */
function run(args: string[], opts: { cap?: number; timeoutMs?: number; input?: string } = {}): Promise<Run> {
  const cap = opts.cap ?? 16 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const p = spawn(GIT, [...BASE, ...args], { env: ENV, windowsHide: true });
    const chunks: Buffer[] = [];
    let size = 0, truncated = false, err = "";
    const timer = setTimeout(() => { p.kill(); reject(new GitError("Git chạy quá lâu", 504)); }, opts.timeoutMs ?? 20_000);
    p.stdout.on("data", (c: Buffer) => {
      if (truncated) return;
      if (size + c.length > cap) { chunks.push(c.subarray(0, cap - size)); size = cap; truncated = true; p.kill(); return; }
      chunks.push(c); size += c.length;
    });
    p.stderr.on("data", (c: Buffer) => { if (err.length < 4000) err += c.toString("utf8"); });
    p.on("error", (e) => { clearTimeout(timer); reject(new GitError(`Không chạy được Git: ${e.message}`, 503)); });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && !truncated) return reject(new GitError(err.trim() || `git thoát mã ${code}`, 500, err));
      resolve({ out: Buffer.concat(chunks), truncated });
    });
    if (opts.input !== undefined) p.stdin.end(opts.input); else p.stdin.end();
  });
}
const text = async (args: string[], cap?: number) => (await run(args, { cap })).out.toString("utf8");

/** Phiên bản Git trên máy, null = chưa cài. */
export async function gitVersion(): Promise<string | null> {
  try { return (await text(["--version"])).trim().replace(/^git version\s*/, ""); } catch { return null; }
}

// ---------------- định dạng log ----------------
const SEP = "\x00", REC = "\x1e";
const LOG_FORMAT = ["%H", "%P", "%an", "%ae", "%aI", "%s", "%D"].join("%x00") + "%x1e";

function issueKeys(...texts: string[]): string[] {
  const keys = new Set<string>();
  for (const t of texts) for (const m of t.matchAll(ISSUE_KEY_IN_TEXT)) keys.add(m[1]);
  return [...keys];
}
function parseRefs(d: string): string[] {
  return d.split(", ").map((r) => r.trim()).filter((r) => r && r !== "HEAD").map((r) => r.replace(/^HEAD -> /, ""));
}
function toSummary(f: string[]): CommitSummary {
  const [sha, parents, author, email, date, subject, deco] = f;
  return {
    sha, shortSha: sha.slice(0, 8), parents: parents ? parents.split(" ") : [], author, email, date,
    subject, refs: parseRefs(deco ?? ""), issueKeys: issueKeys(subject),
  };
}
function parseLog(out: string): CommitSummary[] {
  return out.split(REC).map((r) => r.replace(/^\n/, "")).filter(Boolean).map((r) => toSummary(r.split(SEP)));
}

/** Ref do người dùng gửi lên: chặn chuỗi bắt đầu bằng "-" (bị hiểu thành tùy chọn) và ký tự điều khiển. */
const okRef = (r: string) => r.length > 0 && r.length <= 250 && !r.startsWith("-") && !/[\x00-\x20~^:?*[\\]/.test(r.replace(/\^\{commit\}$/, ""));
/** Đường dẫn trong repo: bỏ "/" đầu cuối, chặn ".." và ký tự điều khiển. */
export function cleanPath(p: string | undefined): string | null {
  const s = String(p ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!s) return "";
  if (/[\x00-\x1f]/.test(s) || s.split("/").some((x) => x === ".." || x === "." || x === "")) return null;
  return s;
}

// ---------------- kho repo ----------------
export class GitStore {
  constructor(readonly root: string) {}

  dir(projectKey: string, name: string) { return join(this.root, projectKey, `${name}.git`); }
  private g(dir: string, ...args: string[]) { return ["--git-dir", dir, ...args]; }

  async init(dir: string) {
    await mkdir(join(dir, ".."), { recursive: true });
    await run(["init", "--bare", "--quiet", "--initial-branch=main", dir]);
    await run(this.g(dir, "config", "http.receivepack", "true"));
  }

  /** Dời repo vào thùng rác của kho (dùng khi tạo repo xong mà ghi DB lỗi). */
  async discard(dir: string) {
    const trash = join(this.root, ".trash", `${Date.now()}`);
    await mkdir(trash, { recursive: true });
    await rename(dir, join(trash, "repo.git")).catch(() => rm(dir, { recursive: true, force: true }));
  }

  /** Ref → sha của commit; rỗng = HEAD. Không có thì null (kể cả repo chưa có commit). */
  async resolve(dir: string, ref: string | undefined): Promise<string | null> {
    const r = (ref ?? "").trim() || "HEAD";
    if (!okRef(r)) return null;
    try { return (await text(this.g(dir, "rev-parse", "--verify", "--quiet", "--end-of-options", `${r}^{commit}`))).trim() || null; }
    catch { return null; }
  }

  async defaultBranch(dir: string): Promise<string> {
    try { return (await text(this.g(dir, "symbolic-ref", "--short", "HEAD"))).trim() || "main"; } catch { return "main"; }
  }
  async setDefaultBranch(dir: string, name: string): Promise<boolean> {
    if (!okRef(name)) return false;
    try { await run(this.g(dir, "rev-parse", "--verify", "--quiet", `refs/heads/${name}`)); } catch { return false; }
    await run(this.g(dir, "symbolic-ref", "HEAD", `refs/heads/${name}`));
    return true;
  }

  async refs(dir: string): Promise<GitRef[]> {
    const def = await this.defaultBranch(dir);
    const fmt = ["%(refname)", "%(objectname)", "%(*objectname)", "%(committerdate:iso-strict)", "%(*committerdate:iso-strict)",
      "%(subject)", "%(*subject)", "%(authorname)", "%(*authorname)"].join("%00");
    const out = await text(this.g(dir, "for-each-ref", "--sort=-committerdate", `--format=${fmt}`, "refs/heads", "refs/tags"));
    return out.split("\n").filter(Boolean).map((line) => {
      const [ref, obj, dObj, date, dDate, subj, dSubj, au, dAu] = line.split(SEP);
      const kind = ref.startsWith("refs/tags/") ? "tag" as const : "branch" as const;
      const name = ref.replace(/^refs\/(heads|tags)\//, "");
      return {
        name, kind, sha: dObj || obj, date: dDate || date, subject: dSubj || subj, author: dAu || au,
        isDefault: kind === "branch" && name === def,
      };
    });
  }
  /** Ảnh chụp mọi ref (để biết push đã đổi gì). */
  async snapshot(dir: string): Promise<Map<string, string>> {
    const out = await text(this.g(dir, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads", "refs/tags"));
    return new Map(out.split("\n").filter(Boolean).map((l) => l.split(" ") as [string, string]));
  }
  async branchCount(dir: string): Promise<number> {
    return (await text(this.g(dir, "for-each-ref", "--format=x", "refs/heads"))).split("\n").filter(Boolean).length;
  }

  async log(dir: string, o: { sha?: string; all?: boolean; path?: string; skip?: number; limit?: number }): Promise<CommitSummary[]> {
    const args = this.g(dir, "log", `--format=${LOG_FORMAT}`, "--date-order", `--skip=${o.skip ?? 0}`, `--max-count=${o.limit ?? 50}`);
    if (o.all) args.push("--branches", "--tags");
    if (o.sha) args.push(o.sha);
    if (o.path) args.push("--", o.path);
    return parseLog(await text(args));
  }

  async countNew(dir: string, sha: string, exclude: string[]): Promise<number> {
    const args = this.g(dir, "rev-list", "--count", sha);
    if (exclude.length) args.push("--not", ...exclude);
    return Number((await text(args)).trim()) || 0;
  }

  /** Commit nhắc tới mã việc (tìm trong mọi nhánh và tag). */
  async grepIssue(dir: string, key: string, limit = 50): Promise<CommitSummary[]> {
    if (!/^[A-Z][A-Z0-9]{1,5}-\d+$/.test(key)) return [];
    return parseLog(await text(this.g(dir, "log", "--branches", "--tags", "--date-order", "-E", "-i",
      `--grep=(^|[^A-Za-z0-9])${key}([^0-9]|$)`, `--format=${LOG_FORMAT}`, `--max-count=${limit}`)));
  }

  async commit(dir: string, sha: string): Promise<CommitDetail> {
    const head = (await text(this.g(dir, "show", "-s",
      `--format=${["%H", "%P", "%an", "%ae", "%aI", "%s", "%D", "%cn", "%cI", "%b"].join("%x00")}`, sha))).split(SEP);
    const sum = toSummary(head);
    const body = (head[9] ?? "").replace(/\s+$/, "");
    const base = sum.parents[0] ?? EMPTY_TREE;
    const [ns, nu, pa] = await Promise.all([
      text(this.g(dir, "diff", "-M", "--name-status", "-z", base, sha)),
      text(this.g(dir, "diff", "-M", "--numstat", "-z", base, sha)),
      run(this.g(dir, "diff", "-M", "-p", "--no-ext-diff", base, sha), { cap: 4 * 1024 * 1024 }),
    ]);
    const files = parseNameStatus(ns);
    const counts = parseNumstat(nu);
    const patches = splitPatch(pa.out.toString("utf8"));
    files.forEach((f, i) => {
      const c = counts[i];
      if (c) { f.additions = c.add; f.deletions = c.del; }
      const p = patches[i];
      // Patch nằm cuối luồng có thể bị cắt dở khi vượt giới hạn: bỏ, để app hiện "diff quá dài".
      const cut = pa.truncated && i === patches.length - 1;
      f.patch = c?.add == null || !p || cut || p.length > 300_000 ? null : p;
    });
    return {
      ...sum, issueKeys: issueKeys(sum.subject, body), body, committer: head[7], committedAt: head[8],
      files, truncated: pa.truncated || patches.length < files.length,
    };
  }

  async tree(dir: string, sha: string, path: string): Promise<RepoTree | null> {
    let out: string;
    try { out = await text(this.g(dir, "ls-tree", "-z", "-l", path ? `${sha}:${path}` : sha)); } catch { return null; }
    const entries: TreeEntry[] = out.split(SEP).filter(Boolean).map((rec) => {
      const tab = rec.indexOf("\t");
      const [mode, type, , size] = rec.slice(0, tab).split(/\s+/);
      const name = rec.slice(tab + 1);
      const t: TreeEntry["type"] = type === "tree" ? "dir" : type === "commit" ? "submodule" : mode === "120000" ? "symlink" : "file";
      return { name, path: path ? `${path}/${name}` : name, type: t, size: t === "file" || t === "symlink" ? Number(size) : null };
    });
    entries.sort((a, b) => Number(b.type === "dir") - Number(a.type === "dir") || a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
    return { ref: "", sha, path, entries };
  }

  async files(dir: string, sha: string, max = 20_000): Promise<{ paths: string[]; truncated: boolean }> {
    const paths = (await text(this.g(dir, "ls-tree", "-r", "-z", "--name-only", sha))).split(SEP).filter(Boolean);
    return { paths: paths.slice(0, max), truncated: paths.length > max };
  }

  /** Nội dung file; null = không có file này ở commit đó. */
  async blob(dir: string, sha: string, path: string): Promise<RepoBlob | null> {
    const spec = `${sha}:${path}`;
    try { if ((await text(this.g(dir, "cat-file", "-t", spec))).trim() !== "blob") return null; } catch { return null; }
    const size = Number((await text(this.g(dir, "cat-file", "-s", spec))).trim());
    const max = BLOB_MAX_KB * 1024;
    const r = await run(this.g(dir, "cat-file", "blob", spec), { cap: size > max ? 8000 : max });
    const binary = r.out.subarray(0, 8000).includes(0);
    const truncated = size > max;
    return { ref: "", sha, path, size, binary, truncated, text: binary || truncated ? null : r.out.toString("utf8") };
  }

  /** Luồng nội dung file để tải về / xem ảnh. */
  rawStream(dir: string, sha: string, path: string): Readable {
    const p = spawn(GIT, [...BASE, ...this.g(dir, "cat-file", "blob", `${sha}:${path}`)], { env: ENV, windowsHide: true });
    p.stdin.end();
    return p.stdout;
  }

  /** Sao lưu cả repo thành 1 file .bundle (ghi file tạm rồi đổi tên). Repo trống thì bỏ qua. */
  async bundle(dir: string, outFile: string): Promise<boolean> {
    if (!(await this.resolve(dir, "HEAD")) && (await this.branchCount(dir)) === 0) return false;
    await mkdir(join(outFile, ".."), { recursive: true });
    const tmp = `${outFile}.tmp`;
    await run(this.g(dir, "bundle", "create", "--quiet", tmp, "--branches", "--tags"), { timeoutMs: 300_000 });
    await rename(tmp, outFile);
    return true;
  }
}

// ---------------- đọc kết quả diff ----------------
const STATUS: Record<string, FileChangeStatus> = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "typechange" };
function parseNameStatus(out: string): FileChange[] {
  const t = out.split(SEP);
  const files: FileChange[] = [];
  for (let i = 0; i < t.length && t[i]; ) {
    const code = t[i][0];
    if (code === "R" || code === "C") { files.push(mk(t[i + 2], t[i + 1], STATUS[code])); i += 3; }
    else { files.push(mk(t[i + 1], null, STATUS[code] ?? "modified")); i += 2; }
  }
  return files;
}
const mk = (path: string, oldPath: string | null, status: FileChangeStatus): FileChange =>
  ({ path, oldPath, status, additions: null, deletions: null, patch: null });

function parseNumstat(out: string): Array<{ add: number | null; del: number | null }> {
  const t = out.split(SEP);
  const res: Array<{ add: number | null; del: number | null }> = [];
  for (let i = 0; i < t.length && t[i]; ) {
    const [a, d, p] = t[i].split("\t");
    res.push({ add: a === "-" ? null : Number(a), del: d === "-" ? null : Number(d) });
    i += p === "" ? 3 : 1; // đổi tên: đường dẫn cũ/mới nằm ở 2 ô tiếp theo
  }
  return res;
}
/** Tách diff theo từng file, mỗi phần chỉ giữ từ dòng "@@" đầu tiên (bỏ phần đầu diff --git, index…). */
function splitPatch(out: string): Array<string | null> {
  return out.split(/^diff --git /m).slice(1).map((sec) => {
    const at = sec.search(/^@@/m);
    return at < 0 ? null : sec.slice(at).replace(/\n$/, "");
  });
}

// ---------------- cổng git qua HTTP (git http-backend, giao thức smart) ----------------
/**
 * Chuyển một yêu cầu clone/fetch/push sang `git http-backend` rồi trả kết quả về.
 * pathInfo dạng /DSP/firmware.git/info/refs; root là thư mục kho.
 * Trả về mã thoát của git (0 = thành công).
 */
export function httpBackend(o: {
  root: string; pathInfo: string; req: IncomingMessage; res: ServerResponse; body: Readable | null; remoteUser: string;
}): Promise<number> {
  const { req, res } = o;
  const q = req.url?.includes("?") ? req.url.slice(req.url.indexOf("?") + 1) : "";
  const env: NodeJS.ProcessEnv = {
    ...ENV,
    GIT_PROJECT_ROOT: o.root, GIT_HTTP_EXPORT_ALL: "1", PATH_INFO: o.pathInfo, REQUEST_METHOD: req.method ?? "GET",
    QUERY_STRING: q, CONTENT_TYPE: String(req.headers["content-type"] ?? ""), REMOTE_USER: o.remoteUser,
    REMOTE_ADDR: req.socket.remoteAddress ?? "", GIT_HTTP_MAX_REQUEST_BUFFER: "100M",
  };
  if (req.headers["content-length"]) env.CONTENT_LENGTH = String(req.headers["content-length"]);
  if (req.headers["content-encoding"]) env.HTTP_CONTENT_ENCODING = String(req.headers["content-encoding"]);
  if (req.headers["git-protocol"]) env.HTTP_GIT_PROTOCOL = env.GIT_PROTOCOL = String(req.headers["git-protocol"]);

  return new Promise((resolve) => {
    const p = spawn(GIT, ["http-backend"], { env, windowsHide: true });
    let head = Buffer.alloc(0), sent = false;
    const fail = (msg: string) => {
      if (!res.headersSent) { res.writeHead(500, { "content-type": "text/plain; charset=utf-8" }); res.end(msg); }
      else res.destroy();
    };
    p.on("error", (e) => { fail(`Không chạy được Git: ${e.message}`); resolve(-1); });
    p.stderr.on("data", (c: Buffer) => console.error(`[git] ${c.toString("utf8").trim()}`));
    p.stdout.on("data", (c: Buffer) => {
      if (sent) { if (!res.write(c)) { p.stdout.pause(); res.once("drain", () => p.stdout.resume()); } return; }
      head = Buffer.concat([head, c]);
      // Phần đầu CGI: các dòng header, kết thúc bằng một dòng trống (\r\n\r\n hoặc \n\n)
      let end = head.indexOf("\r\n\r\n"), skip = 4;
      if (end < 0) { end = head.indexOf("\n\n"); skip = 2; }
      if (end < 0) return;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, end).toString("latin1").split(/\r?\n/)) {
        const i = line.indexOf(":");
        if (i < 0) continue;
        const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
        if (k.toLowerCase() === "status") status = parseInt(v, 10) || 200; else headers[k] = v;
      }
      res.writeHead(status, headers);
      sent = true;
      const rest = head.subarray(end + skip);
      if (rest.length) res.write(rest);
    });
    p.on("close", (code) => {
      if (!sent) fail("Git không trả kết quả"); else res.end();
      resolve(code ?? -1);
    });
    if (o.body) {
      o.body.pipe(p.stdin);
      o.body.on("error", () => p.kill());
    } else p.stdin.end();
    p.stdin.on("error", () => {}); // git có thể đóng stdin sớm khi báo lỗi
    res.on("close", () => { if (p.exitCode === null) p.kill(); });
  });
}
