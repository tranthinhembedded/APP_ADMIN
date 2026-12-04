import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  COMMIT_PAGE, REPO_DESC_MAX, REPO_NAME_RE,
  type CommitDetail, type CommitSummary, type FileChange, type FileChangeStatus, type GitRef, type Issue, type Project, type Repo, type RepoBlob, type TreeEntry,
} from "@app/shared";
import { code } from "../api";
import { downloadFromUrl } from "../downloads";
import {
  IconArrowLeft, IconCheck, IconChevron, IconChevronDown, IconChevronUp, IconClose, IconCode, IconCopy,
  IconDownload, IconFileText, IconFilter, IconFolder, IconFolderOpen, IconGitBranch, IconGitCommit, IconHistory,
  IconPlus, IconSearch, IconTag,
} from "../icons";
import { Markdown } from "../markdown";
import { fmtBytes, fmtDateTime, fmtRelativeTime } from "../ui";

export interface CodeFocus {
  repoId: number;
  commitSha?: string;
  ref?: string;
  seq: number;
}

const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i;
const MD_RE = /\.(md|markdown)$/i;

const FILE_STATUS_LABEL: Record<FileChangeStatus, string> = {
  added: "Thêm",
  modified: "Sửa",
  deleted: "Xóa",
  renamed: "Đổi tên",
  copied: "Sao chép",
  typechange: "Đổi loại",
};

const GRAPH_COLORS = ["#5865F2", "#2DD4BF", "#23A55A", "#F0B232", "#38BDF8", "#FB7185", "#FB923C"];

// ================= tô màu cú pháp gọn nhẹ (tự viết) =================
type TokKind = "" | "kw" | "str" | "cmt" | "num" | "pp" | "key";
interface Tok { kind: TokKind; text: string }

const KW_C = new Set([
  "auto", "break", "case", "char", "class", "const", "constexpr", "continue", "default", "delete", "do",
  "double", "else", "enum", "extern", "false", "float", "for", "goto", "if", "inline", "int", "long",
  "namespace", "new", "nullptr", "NULL", "operator", "private", "protected", "public", "register", "return",
  "short", "signed", "sizeof", "static", "struct", "switch", "template", "this", "true", "typedef",
  "typename", "union", "unsigned", "using", "virtual", "void", "volatile", "while",
  "uint8_t", "uint16_t", "uint32_t", "uint64_t", "int8_t", "int16_t", "int32_t", "int64_t", "size_t", "bool",
]);
const KW_PY = new Set([
  "False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def",
  "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is",
  "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield", "self",
]);
const KW_JS = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger", "default",
  "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "from", "function",
  "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "null", "of", "private",
  "protected", "public", "readonly", "return", "static", "super", "switch", "this", "throw", "true",
  "try", "type", "typeof", "undefined", "var", "void", "while", "yield",
]);

type Lang = "c" | "py" | "js" | "json" | "md" | "plain";

function detectLang(path: string): Lang {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (["c", "h", "cpp", "hpp", "cc", "cxx", "ino"].includes(ext)) return "c";
  if (ext === "py") return "py";
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs"].includes(ext)) return "js";
  if (ext === "json") return "json";
  if (ext === "md" || ext === "markdown") return "md";
  return "plain";
}

function tokenizeCode(source: string, lang: Lang): Tok[][] {
  const normalized = source.replace(/\r\n/g, "\n");
  if (lang === "plain") {
    return normalized.split("\n").map((line) => (line ? [{ kind: "", text: line }] : []));
  }
  if (lang === "md") {
    return normalized.split("\n").map((line) => {
      if (!line) return [];
      if (/^\s*#{1,6}\s/.test(line)) return [{ kind: "kw", text: line }];
      if (/^\s*>\s?/.test(line)) return [{ kind: "cmt", text: line }];
      if (/^\s*```/.test(line)) return [{ kind: "pp", text: line }];
      const toks: Tok[] = [];
      const re = /(`[^`]+`)|(\[[^\]]+\]\([^)]+\))/g;
      let last = 0, m: RegExpExecArray | null;
      while ((m = re.exec(line))) {
        if (m.index > last) toks.push({ kind: "", text: line.slice(last, m.index) });
        toks.push({ kind: m[1] ? "str" : "pp", text: m[0] });
        last = m.index + m[0].length;
      }
      if (last < line.length) toks.push({ kind: "", text: line.slice(last) });
      return toks;
    });
  }

  const lines: Tok[][] = [[]];
  const push = (kind: TokKind, text: string) => {
    if (!text) return;
    const parts = text.split("\n");
    parts.forEach((p, idx) => {
      if (idx > 0) lines.push([]);
      if (!p) return;
      const cur = lines[lines.length - 1];
      const prev = cur[cur.length - 1];
      if (prev && prev.kind === kind) prev.text += p;
      else cur.push({ kind, text: p });
    });
  };

  const kwSet = lang === "c" ? KW_C : lang === "py" ? KW_PY : lang === "js" ? KW_JS : null;
  let i = 0;
  const n = normalized.length;
  let lineStart = true;

  while (i < n) {
    const ch = normalized[i];
    if (ch === "\n") {
      lines.push([]);
      i++;
      lineStart = true;
      continue;
    }
    if (ch === " " || ch === "\t") {
      const s = i;
      while (i < n && (normalized[i] === " " || normalized[i] === "\t")) i++;
      push("", normalized.slice(s, i));
      continue;
    }

    // C/C++ preprocessor directive at line start
    if (lang === "c" && lineStart && ch === "#") {
      const s = i;
      while (i < n && normalized[i] !== "\n") i++;
      push("pp", normalized.slice(s, i));
      lineStart = false;
      continue;
    }
    lineStart = false;

    // Comments
    if ((lang === "c" || lang === "js") && ch === "/" && normalized[i + 1] === "/") {
      const s = i;
      while (i < n && normalized[i] !== "\n") i++;
      push("cmt", normalized.slice(s, i));
      continue;
    }
    if ((lang === "c" || lang === "js") && ch === "/" && normalized[i + 1] === "*") {
      const s = i;
      i += 2;
      while (i < n && !(normalized[i] === "*" && normalized[i + 1] === "/")) i++;
      if (i < n) i += 2;
      push("cmt", normalized.slice(s, i));
      continue;
    }
    if (lang === "py" && ch === "#") {
      const s = i;
      while (i < n && normalized[i] !== "\n") i++;
      push("cmt", normalized.slice(s, i));
      continue;
    }

    // Strings
    if (lang === "py" && (normalized.startsWith('"""', i) || normalized.startsWith("'''", i))) {
      const q = normalized.slice(i, i + 3);
      const s = i;
      i += 3;
      while (i < n && !normalized.startsWith(q, i)) {
        if (normalized[i] === "\\") i += 2; else i++;
      }
      if (i < n) i += 3;
      push("str", normalized.slice(s, i));
      continue;
    }
    if (ch === '"' || ch === "'" || (lang === "js" && ch === "`")) {
      const s = i;
      i++;
      while (i < n && normalized[i] !== ch) {
        if (normalized[i] === "\\") i += 2;
        else if (ch !== "`" && normalized[i] === "\n") break;
        else i++;
      }
      if (i < n && normalized[i] === ch) i++;
      const str = normalized.slice(s, i);
      if (lang === "json") {
        let j = i;
        while (j < n && (normalized[j] === " " || normalized[j] === "\t")) j++;
        push(normalized[j] === ":" ? "key" : "str", str);
      } else {
        push("str", str);
      }
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      const s = i;
      while (i < n && /[0-9a-fA-FxXbBoO._]/.test(normalized[i])) i++;
      push("num", normalized.slice(s, i));
      continue;
    }

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      const s = i;
      while (i < n && /[A-Za-z0-9_$]/.test(normalized[i])) i++;
      const w = normalized.slice(s, i);
      if (lang === "json" && (w === "true" || w === "false" || w === "null")) push("kw", w);
      else if (kwSet?.has(w)) push("kw", w);
      else push("", w);
      continue;
    }

    push("", ch);
    i++;
  }
  return lines;
}

// ================= tính toán đồ thị nhánh từ parents =================
interface GraphRow {
  col: number;
  color: string;
  lanes: number;
  passThrough: Array<{ from: number; to: number; color: string }>;
  mergeIn: Array<{ from: number; color: string }>;
  branchOut: Array<{ to: number; color: string }>;
  hasTop: boolean;
  hasBottom: boolean;
}

function computeGraph(commits: CommitSummary[]): GraphRow[] {
  const rows: GraphRow[] = [];
  let lanes: Array<{ sha: string; color: string } | null> = [];
  let nextColor = 0;
  const pickColor = () => GRAPH_COLORS[nextColor++ % GRAPH_COLORS.length];

  for (const c of commits) {
    // Tìm mọi lane đang trỏ về commit hiện tại
    const matching: number[] = [];
    lanes.forEach((l, idx) => { if (l && l.sha === c.sha) matching.push(idx); });

    let col: number;
    let color: string;
    let hasTop = false;
    const mergeIn: Array<{ from: number; color: string }> = [];

    if (matching.length > 0) {
      col = matching[0];
      color = lanes[col]!.color;
      hasTop = true;
      for (let k = 1; k < matching.length; k++) {
        const from = matching[k];
        mergeIn.push({ from, color: lanes[from]!.color });
        lanes[from] = null;
      }
    } else {
      const free = lanes.indexOf(null);
      col = free >= 0 ? free : lanes.length;
      color = pickColor();
      if (col === lanes.length) lanes.push({ sha: c.sha, color });
      else lanes[col] = { sha: c.sha, color };
    }

    const prevLanes = [...lanes];
    const nextLanes: Array<{ sha: string; color: string } | null> = prevLanes.map((l, idx) => (idx === col ? null : l));
    const branchOut: Array<{ to: number; color: string }> = [];
    let hasBottom = false;

    c.parents.forEach((pSha, pIdx) => {
      const existing = nextLanes.findIndex((l) => l && l.sha === pSha);
      if (pIdx === 0) {
        if (existing >= 0) {
          branchOut.push({ to: existing, color });
        } else {
          nextLanes[col] = { sha: pSha, color };
          hasBottom = true;
        }
      } else {
        if (existing >= 0) {
          branchOut.push({ to: existing, color: nextLanes[existing]!.color });
        } else {
          const pColor = pickColor();
          const free = nextLanes.indexOf(null);
          const to = free >= 0 ? free : nextLanes.length;
          if (to === nextLanes.length) nextLanes.push({ sha: pSha, color: pColor });
          else nextLanes[to] = { sha: pSha, color: pColor };
          branchOut.push({ to, color: pColor });
        }
      }
    });

    // Giữ cột các lane đi xuyên qua (không đổi cột để đường thẳng mượt)
    const passThrough: Array<{ from: number; to: number; color: string }> = [];
    prevLanes.forEach((l, idx) => {
      if (!l || idx === col) return;
      if (nextLanes[idx] && nextLanes[idx]!.sha === l.sha) {
        passThrough.push({ from: idx, to: idx, color: l.color });
      }
    });

    while (nextLanes.length > 0 && nextLanes[nextLanes.length - 1] === null) nextLanes.pop();

    const maxLane = Math.max(
      col + 1,
      prevLanes.length,
      nextLanes.length,
      ...mergeIn.map((m) => m.from + 1),
      ...branchOut.map((b) => b.to + 1),
    );
    rows.push({ col, color, lanes: maxLane, passThrough, mergeIn, branchOut, hasTop, hasBottom });
    lanes = nextLanes;
  }
  return rows;
}

const LANE_W = 14;
const ROW_H = 36;

function CommitGraphSvg({ row, maxCols }: { row: GraphRow; maxCols: number }) {
  const cols = Math.min(Math.max(maxCols, 1), 6);
  const w = cols * LANE_W + 6;
  const cx = (col: number) => Math.min(col, cols - 1) * LANE_W + LANE_W / 2 + 2;
  const cy = ROW_H / 2;
  const x = cx(row.col);

  return (
    <svg className="commit-graph" width={w} height={ROW_H} viewBox={`0 0 ${w} ${ROW_H}`} aria-hidden="true">
      {row.passThrough.map((p, i) => (
        <line key={`p${i}`} x1={cx(p.from)} y1={0} x2={cx(p.to)} y2={ROW_H} stroke={p.color} strokeWidth={1.8} strokeOpacity={0.78} />
      ))}
      {row.hasTop && <line x1={x} y1={0} x2={x} y2={cy} stroke={row.color} strokeWidth={1.8} />}
      {row.hasBottom && <line x1={x} y1={cy} x2={x} y2={ROW_H} stroke={row.color} strokeWidth={1.8} />}
      {row.mergeIn.map((m, i) => {
        const mx = cx(m.from);
        return <path key={`mi${i}`} d={`M ${mx} 0 C ${mx} ${cy * 0.75}, ${x} ${cy * 0.25}, ${x} ${cy}`} fill="none" stroke={m.color} strokeWidth={1.8} />;
      })}
      {row.branchOut.map((b, i) => {
        const bx = cx(b.to);
        return <path key={`bo${i}`} d={`M ${x} ${cy} C ${x} ${cy + (ROW_H - cy) * 0.75}, ${bx} ${cy + (ROW_H - cy) * 0.25}, ${bx} ${ROW_H}`} fill="none" stroke={b.color} strokeWidth={1.8} />;
      })}
      <circle cx={x} cy={cy} r={4} fill={row.color} stroke="#091728" strokeWidth={1.8} />
    </svg>
  );
}

// ================= đọc unified diff (từ dòng @@) =================
interface DiffLine {
  kind: "hunk" | "add" | "del" | "ctx";
  oldLn: number | null;
  newLn: number | null;
  mark: string;
  text: string;
}

function parseUnifiedDiff(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldLn = 0;
  let newLn = 0;
  for (const raw of patch.replace(/\r\n/g, "\n").split("\n")) {
    if (raw.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (m) {
        oldLn = Number(m[1]);
        newLn = Number(m[2]);
      }
      out.push({ kind: "hunk", oldLn: null, newLn: null, mark: "", text: raw });
    } else if (raw.startsWith("+")) {
      out.push({ kind: "add", oldLn: null, newLn: newLn++, mark: "+", text: raw.slice(1) });
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", oldLn: oldLn++, newLn: null, mark: "-", text: raw.slice(1) });
    } else if (raw.startsWith("\\")) {
      out.push({ kind: "ctx", oldLn: null, newLn: null, mark: "", text: raw });
    } else {
      out.push({ kind: "ctx", oldLn: oldLn++, newLn: newLn++, mark: " ", text: raw.startsWith(" ") ? raw.slice(1) : raw });
    }
  }
  return out;
}

// ================= copy clipboard an toàn =================
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

// ================= thành phần chính =================
export function CodeView({
  project, repos, base, gitVersion, isHost, lanIp, tsIp,
  issues, canEditNow, repoRev, focus,
  onRepoCreated, onOpenIssue, onOpenExternal, onFlash,
}: {
  project: Project;
  repos: Repo[];
  base: string;
  gitVersion: string | null | undefined;
  isHost: boolean;
  lanIp: string | null;
  tsIp: string | null;
  issues: Issue[];
  canEditNow: boolean;
  repoRev: { repoId: number; seq: number };
  focus: CodeFocus | null;
  onRepoCreated: (repo: Repo) => void;
  onOpenIssue: (issueId: number) => void;
  onOpenExternal: (url: string) => void;
  onFlash: (m: string, ok?: boolean) => void;
}) {
  const [activeRepoId, setActiveRepoId] = useState<number | null>(() => focus?.repoId ?? null);
  const [createOpen, setCreateOpen] = useState(false);

  // Refs & file explorer state
  const [refs, setRefs] = useState<GitRef[]>([]);
  const [activeRef, setActiveRef] = useState<string>(() => focus?.ref ?? "");
  const [treeCache, setTreeCache] = useState<Record<string, TreeEntry[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [treeLoading, setTreeLoading] = useState(false);
  const [fileSearch, setFileSearch] = useState("");
  const [allFiles, setAllFiles] = useState<string[] | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);

  // File viewer state
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [blob, setBlob] = useState<RepoBlob | null>(null);
  const [blobLoading, setBlobLoading] = useState(false);
  const [blobError, setBlobError] = useState<string | null>(null);
  const [mdPretty, setMdPretty] = useState(true);

  // Clone popover
  const [cloneOpen, setCloneOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const cloneWrapRef = useRef<HTMLDivElement>(null);

  // Commit history state
  const [commits, setCommits] = useState<CommitSummary[]>([]);
  const [commitsLoading, setCommitsLoading] = useState(false);
  const [commitsMore, setCommitsMore] = useState(false);
  const [allBranches, setAllBranches] = useState(true);
  const [filterByFile, setFilterByFile] = useState(false);
  const [codeMode, setCodeMode] = useState<"files" | "graph">(() => (focus?.commitSha ? "graph" : "files"));
  const [histExpanded, setHistExpanded] = useState(() => Boolean(focus?.commitSha));
  const [selectedSha, setSelectedSha] = useState<string | null>(() => focus?.commitSha ?? null);
  const [commitDetail, setCommitDetail] = useState<CommitDetail | null>(null);
  const [commitDetailLoading, setCommitDetailLoading] = useState(false);

  const activeRepo = useMemo(() => repos.find((r) => r.id === activeRepoId) ?? null, [repos, activeRepoId]);
  const issueIdByKey = useMemo(() => new Map(issues.map((i) => [i.key.toUpperCase(), i.id])), [issues]);

  // Reset khi thực sự đổi dự án (không xóa nhầm state khởi tạo từ focus trong StrictMode)
  const prevProjectKey = useRef(project.key);
  useEffect(() => {
    if (prevProjectKey.current === project.key) return;
    prevProjectKey.current = project.key;
    setActiveRepoId(null);
    setSelectedFile(null);
    setSelectedSha(null);
    setCommitDetail(null);
    setCloneOpen(false);
  }, [project.key]);

  // Nếu danh sách repo đã tải mà repo đang xem không còn tồn tại thì quay lại danh sách
  useEffect(() => {
    if (repos.length > 0 && activeRepoId != null && !repos.some((r) => r.id === activeRepoId)) {
      setActiveRepoId(null);
    }
  }, [repos, activeRepoId]);

  // Nhảy tới repo / commit / nhánh mới từ chi tiết việc (IssueDetail) khi CodeView đang mở sẵn
  const lastFocusSeq = useRef(focus?.seq ?? 0);
  useEffect(() => {
    if (!focus || focus.seq === lastFocusSeq.current) return;
    lastFocusSeq.current = focus.seq;
    setActiveRepoId(focus.repoId);
    setActiveRef(focus.ref ?? "");
    if (focus.commitSha) {
      setSelectedSha(focus.commitSha);
      setAllBranches(true);
      setFilterByFile(false);
      setHistExpanded(true);
    } else {
      setSelectedSha(null);
    }
  }, [focus]);

  // Đóng popover Clone khi bấm ngoài hoặc Esc
  useEffect(() => {
    if (!cloneOpen) return;
    const onDown = (e: MouseEvent) => {
      if (cloneWrapRef.current && !cloneWrapRef.current.contains(e.target as Node)) setCloneOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setCloneOpen(false); };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("mousedown", onDown); window.removeEventListener("keydown", onKey); };
  }, [cloneOpen]);

  const cloneUrlFor = useCallback((repo: Repo) => {
    const raw = code.cloneUrl(base, repo);
    const shareHost = isHost ? (tsIp || lanIp) : null;
    return shareHost ? raw.replace("://127.0.0.1", `://${shareHost}`) : raw;
  }, [base, isHost, tsIp, lanIp]);

  const doCopy = async (text: string, key: string, toastMsg = "Đã chép vào bộ nhớ tạm") => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedKey(key);
      onFlash(toastMsg, true);
      window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1800);
    } else {
      onFlash("Không chép được");
    }
  };

  const openRepo = (id: number) => {
    setActiveRepoId(id);
    setActiveRef("");
    setTreeCache({});
    setExpandedDirs({});
    setAllFiles(null);
    setFileSearch("");
    setSelectedFile(null);
    setBlob(null);
    setBlobError(null);
    setSelectedSha(null);
    setCommitDetail(null);
    setFilterByFile(false);
    setCloneOpen(false);
  };

  // Biến đếm làm mới khi repo hiện tại có push (WS repo.upserted)
  const repoVersion = activeRepoId != null && repoRev.repoId === activeRepoId ? repoRev.seq : 0;

  // Tải refs khi mở repo hoặc có push mới
  useEffect(() => {
    if (!activeRepo || activeRepo.empty) {
      setRefs([]);
      return;
    }
    let alive = true;
    code.refs(base, activeRepo.id)
      .then((list) => {
        if (!alive) return;
        setRefs(list);
        setActiveRef((cur) => {
          if (cur && list.some((r) => r.name === cur)) return cur;
          const def = list.find((r) => r.isDefault) ?? list.find((r) => r.kind === "branch") ?? list[0];
          return def?.name ?? activeRepo.defaultBranch;
        });
      })
      .catch(() => { if (alive) setRefs([]); });
    return () => { alive = false; };
  }, [base, activeRepo?.id, activeRepo?.empty, activeRepo?.defaultBranch, repoVersion]);

  // Tải cây thư mục gốc khi đổi repo / ref / push
  useEffect(() => {
    if (!activeRepo || activeRepo.empty) {
      setTreeCache({});
      return;
    }
    let alive = true;
    setTreeLoading(true);
    setAllFiles(null);
    setTreeCache({});
    setExpandedDirs({});
    code.tree(base, activeRepo.id, activeRef, "")
      .then((t) => {
        if (!alive) return;
        setTreeCache({ "": t.entries });
        setSelectedFile((cur) => {
          if (cur) return cur;
          const readme = t.entries.find((e) => e.type === "file" && /^readme(\.md)?$/i.test(e.name));
          return readme ? readme.path : null;
        });
      })
      .catch(() => { if (alive) setTreeCache({}); })
      .finally(() => { if (alive) setTreeLoading(false); });
    return () => { alive = false; };
  }, [base, activeRepo?.id, activeRepo?.empty, activeRef, repoVersion]);

  // Tải lười danh sách mọi file khi dùng ô tìm file nhanh
  const ensureAllFiles = useCallback(() => {
    if (!activeRepo || activeRepo.empty || allFiles !== null || filesLoading) return;
    setFilesLoading(true);
    code.files(base, activeRepo.id, activeRef)
      .then((r) => setAllFiles(r.paths))
      .catch(() => setAllFiles([]))
      .finally(() => setFilesLoading(false));
  }, [base, activeRepo, activeRef, allFiles, filesLoading]);

  // Mở/đóng thư mục lười từng cấp
  const toggleDir = async (dirPath: string) => {
    if (!activeRepo) return;
    const willOpen = !expandedDirs[dirPath];
    setExpandedDirs((m) => ({ ...m, [dirPath]: willOpen }));
    if (willOpen && !treeCache[dirPath]) {
      try {
        const t = await code.tree(base, activeRepo.id, activeRef, dirPath);
        setTreeCache((c) => ({ ...c, [dirPath]: t.entries }));
      } catch (e) {
        onFlash(`Không mở được thư mục: ${(e as Error).message}`);
      }
    }
  };

  // Tải nội dung file đang chọn
  useEffect(() => {
    if (!activeRepo || activeRepo.empty || !selectedFile) {
      setBlob(null);
      setBlobError(null);
      return;
    }
    let alive = true;
    setBlobLoading(true);
    setBlobError(null);
    setMdPretty(true);
    code.blob(base, activeRepo.id, activeRef || activeRepo.defaultBranch, selectedFile)
      .then((b) => { if (alive) setBlob(b); })
      .catch((e) => { if (alive) { setBlob(null); setBlobError((e as Error).message); } })
      .finally(() => { if (alive) setBlobLoading(false); });
    return () => { alive = false; };
  }, [base, activeRepo?.id, activeRepo?.empty, activeRepo?.defaultBranch, activeRef, selectedFile, repoVersion]);

  // Tải danh sách commit (lịch sử)
  useEffect(() => {
    if (!activeRepo || activeRepo.empty) {
      setCommits([]);
      setCommitsMore(false);
      return;
    }
    let alive = true;
    setCommitsLoading(true);
    const opts = {
      all: allBranches,
      ref: allBranches ? undefined : (activeRef || activeRepo.defaultBranch),
      path: filterByFile && selectedFile ? selectedFile : undefined,
      skip: 0,
      limit: COMMIT_PAGE,
    };
    code.commits(base, activeRepo.id, opts)
      .then((list) => {
        if (!alive) return;
        setCommits(list);
        setCommitsMore(list.length === COMMIT_PAGE);
      })
      .catch(() => { if (alive) { setCommits([]); setCommitsMore(false); } })
      .finally(() => { if (alive) setCommitsLoading(false); });
    return () => { alive = false; };
  }, [base, activeRepo?.id, activeRepo?.empty, activeRepo?.defaultBranch, activeRef, allBranches, filterByFile, selectedFile, repoVersion]);

  const loadMoreCommits = async () => {
    if (!activeRepo || commitsLoading) return;
    setCommitsLoading(true);
    try {
      const more = await code.commits(base, activeRepo.id, {
        all: allBranches,
        ref: allBranches ? undefined : (activeRef || activeRepo.defaultBranch),
        path: filterByFile && selectedFile ? selectedFile : undefined,
        skip: commits.length,
        limit: COMMIT_PAGE,
      });
      setCommits((cur) => [...cur, ...more.filter((m) => !cur.some((x) => x.sha === m.sha))]);
      setCommitsMore(more.length === COMMIT_PAGE);
    } catch (e) {
      onFlash(`Không tải thêm được lịch sử: ${(e as Error).message}`);
    } finally {
      setCommitsLoading(false);
    }
  };

  // Tải chi tiết commit khi bấm 1 dòng
  useEffect(() => {
    if (!activeRepo || activeRepo.empty || !selectedSha) {
      setCommitDetail(null);
      return;
    }
    let alive = true;
    setCommitDetailLoading(true);
    code.commit(base, activeRepo.id, selectedSha)
      .then((d) => { if (alive) setCommitDetail(d); })
      .catch((e) => {
        if (alive) {
          setCommitDetail(null);
          onFlash(`Không tải được commit: ${(e as Error).message}`);
        }
      })
      .finally(() => { if (alive) setCommitDetailLoading(false); });
    return () => { alive = false; };
  }, [base, activeRepo?.id, activeRepo?.empty, selectedSha, repoVersion]);

  const graphRows = useMemo(() => computeGraph(commits), [commits]);
  const graphMaxCols = useMemo(() => Math.max(1, ...graphRows.map((r) => r.lanes)), [graphRows]);

  const searchResults = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    if (!q || !allFiles) return [];
    return allFiles.filter((p) => p.toLowerCase().includes(q)).slice(0, 200);
  }, [fileSearch, allFiles]);

  const highlightedLines = useMemo(() => {
    if (!blob?.text || !selectedFile) return null;
    if (MD_RE.test(selectedFile) && mdPretty) return null;
    if (IMAGE_RE.test(selectedFile) && mdPretty) return null;
    return tokenizeCode(blob.text, detectLang(selectedFile));
  }, [blob?.text, selectedFile, mdPretty]);

  const handleIssueClick = (key: string) => {
    const id = issueIdByKey.get(key.toUpperCase());
    if (id != null) onOpenIssue(id);
    else onFlash(`Không tìm thấy việc ${key} trong dự án này`);
  };

  // ---- Trạm chủ chưa cài Git ----
  if (gitVersion === null) {
    return (
      <>
        <div className="crumb"><span>{project.name}</span><span>/</span><b>Mã nguồn</b></div>
        <div className="empty">Trạm chủ chưa cài Git</div>
      </>
    );
  }

  // ---- Đang chờ danh sách repo tải về cho deep-link ----
  if (!activeRepo && activeRepoId != null && repos.length === 0) {
    return (
      <>
        <div className="crumb"><span>{project.name}</span><span>/</span><b>Mã nguồn</b></div>
        <div className="empty">Đang tải repo…</div>
      </>
    );
  }

  // ---- Màn danh sách repo ----
  if (!activeRepo) {
    return (
      <>
        <div className="crumb"><span>{project.name}</span><span>/</span><b>Mã nguồn</b></div>
        <div className="ph">
          <div>
            <h2>Mã nguồn</h2>
            <div className="muted num">{repos.length} repo{gitVersion ? ` · Git ${gitVersion}` : ""}</div>
          </div>
          <div className="grow" />
          <button className="btnp" disabled={!canEditNow} onClick={() => setCreateOpen(true)}>
            <IconPlus size={15} />Repo mới
          </button>
        </div>
        {repos.length === 0 ? (
          <div className="empty">
            <div style={{ marginBottom: 12 }}>Dự án chưa có repo nào</div>
            <button className="btnp" disabled={!canEditNow} onClick={() => setCreateOpen(true)}>
              <IconPlus size={15} />Repo mới
            </button>
          </div>
        ) : (
          <div className="repo-grid">
            {repos.map((r) => (
              <button key={r.id} className="repo-card" onClick={() => openRepo(r.id)}>
                <div className="repo-card-head">
                  <IconCode size={17} />
                  <span className="repo-card-name ell">{r.name}</span>
                  <span className="grow" />
                  {r.empty ? (
                    <span className="repo-badge empty-b">Trống</span>
                  ) : (
                    <span className="repo-badge num"><IconGitBranch size={11} />{r.branchCount} nhánh</span>
                  )}
                </div>
                <div className="repo-card-desc ell">{r.description || "Không có mô tả"}</div>
                <div className="repo-card-foot">
                  {r.lastCommit ? (
                    <>
                      <span className="commit-sha">{r.lastCommit.shortSha}</span>
                      <span className="ell grow" style={{ color: "var(--ink)" }}>{r.lastCommit.subject}</span>
                      <span className="num" title={fmtDateTime(r.lastCommit.date)}>{fmtRelativeTime(r.lastCommit.date)}</span>
                    </>
                  ) : (
                    <span>Chưa có commit nào</span>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
        {createOpen && (
          <NewRepoModal
            base={base}
            projectKey={project.key}
            taken={repos.map((r) => r.name.toLowerCase())}
            onCreated={(repo) => {
              onRepoCreated(repo);
              setCreateOpen(false);
              openRepo(repo.id);
              onFlash(`Đã tạo repo ${repo.name}`, true);
            }}
            onCancel={() => setCreateOpen(false)}
          />
        )}
      </>
    );
  }

  // ---- Trong một repo ----
  const cloneUrl = cloneUrlFor(activeRepo);
  const branches = refs.filter((r) => r.kind === "branch");
  const tags = refs.filter((r) => r.kind === "tag");
  const currentRef = activeRef || activeRepo.defaultBranch;
  const currentRawUrl = selectedFile ? code.rawUrl(base, activeRepo.id, currentRef, selectedFile) : "";
  const selectedFileName = selectedFile ? selectedFile.split("/").pop() ?? selectedFile : "";
  const isImageFile = !!selectedFile && IMAGE_RE.test(selectedFile);
  const isMdFile = !!selectedFile && MD_RE.test(selectedFile);

  const renderTreeNodes = (dirPath: string, depth: number) => {
    const list = treeCache[dirPath] ?? [];
    return list.map((entry) => {
      const isDir = entry.type === "dir";
      const isOpen = !!expandedDirs[entry.path];
      const isSel = !isDir && selectedFile === entry.path;
      return (
        <div key={entry.path}>
          <button
            className={`tree-row ${isSel ? "on" : ""}`}
            style={{ paddingLeft: 8 + depth * 14 }}
            onClick={() => (isDir ? void toggleDir(entry.path) : setSelectedFile(entry.path))}
            title={entry.path}
          >
            {isDir ? (
              <>
                <span className={`chev ${isOpen ? "open" : ""}`}><IconChevron size={11} /></span>
                {isOpen ? <IconFolderOpen size={14} className="dir-ico" /> : <IconFolder size={14} className="dir-ico" />}
              </>
            ) : (
              <>
                <span style={{ width: 11, flex: "none" }} />
                <IconFileText size={13} className="file-ico" />
              </>
            )}
            <span className="ell">{entry.name}</span>
          </button>
          {isDir && isOpen && renderTreeNodes(entry.path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <>
      <div className="crumb">
        <span>{project.name}</span><span>/</span>
        <button className="link" style={{ padding: 0, fontSize: 12.5 }} onClick={() => setActiveRepoId(null)}>Mã nguồn</button>
        <span>/</span>
        <b>{activeRepo.name}</b>
      </div>

      {/* Thanh công cụ trên cùng */}
      <div className="code-bar">
        <button className="btn2 chat-smbtn" onClick={() => setActiveRepoId(null)} title="Quay lại danh sách repo">
          <IconArrowLeft size={13} />Danh sách
        </button>

        <select
          className="code-sel"
          aria-label="Chọn repo"
          value={activeRepo.id}
          onChange={(e) => openRepo(Number(e.target.value))}
        >
          {repos.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>

        {!activeRepo.empty && (
          <div className="row" style={{ gap: 5 }}>
            <IconGitBranch size={14} style={{ color: "var(--tech)" }} />
            <select
              className="code-sel"
              aria-label="Chọn nhánh hoặc tag"
              value={currentRef}
              onChange={(e) => {
                setActiveRef(e.target.value);
                setSelectedFile(null);
              }}
            >
              {branches.length > 0 && (
                <optgroup label="Nhánh">
                  {branches.map((b) => (
                    <option key={`b:${b.name}`} value={b.name}>{b.name}{b.isDefault ? " (mặc định)" : ""}</option>
                  ))}
                </optgroup>
              )}
              {tags.length > 0 && (
                <optgroup label="Tag">
                  {tags.map((t) => (
                    <option key={`t:${t.name}`} value={t.name}>tag: {t.name}</option>
                  ))}
                </optgroup>
              )}
              {refs.length === 0 && <option value={activeRepo.defaultBranch}>{activeRepo.defaultBranch}</option>}
            </select>
          </div>
        )}

        {activeRepo.description && (
          <span className="muted ell" style={{ fontSize: 12.5, maxWidth: 260 }} title={activeRepo.description}>
            {activeRepo.description}
          </span>
        )}

        <div className="grow" />

        {!activeRepo.empty && (
          <div className="seg" style={{ fontSize: 12, padding: 2 }}>
            <div className={`click ${codeMode === "files" ? "on" : ""}`} style={{ padding: "3px 10px" }} onClick={() => setCodeMode("files")}>
              <IconFolder size={13} />Tệp
            </div>
            <div className={`click ${codeMode === "graph" ? "on" : ""}`} style={{ padding: "3px 10px" }} onClick={() => { setCodeMode("graph"); setAllBranches(true); setFilterByFile(false); }}>
              <IconGitBranch size={13} />Đồ thị nhánh
            </div>
          </div>
        )}

        <button className="btn2 chat-smbtn" disabled={!canEditNow} onClick={() => setCreateOpen(true)}>
          <IconPlus size={13} />Repo mới
        </button>

        <div className="code-clone-wrap" ref={cloneWrapRef}>
          <button className="btnp chat-smbtn" onClick={() => setCloneOpen((v) => !v)}>
            <IconCopy size={13} />Clone
          </button>
          {cloneOpen && (
            <div className="code-clone-pop">
              <div className="row">
                <b style={{ fontSize: 13 }}>Clone qua HTTP</b>
                <div className="grow" />
                {isHost && (tsIp || lanIp) && (
                  <span className="muted sm">{tsIp ? "Tailscale" : "LAN"}</span>
                )}
              </div>
              <div className="code-clone-url">
                <code title={cloneUrl}>{cloneUrl}</code>
                <button className="btnp chat-smbtn" onClick={() => void doCopy(cloneUrl, "clone", "Đã chép URL clone")}>
                  {copiedKey === "clone" ? <><IconCheck size={12} />Đã chép</> : <><IconCopy size={12} />Copy</>}
                </button>
              </div>
              <div className="code-clone-url">
                <code title={`git clone ${cloneUrl}`}>git clone {cloneUrl}</code>
                <button className="btn2 chat-smbtn" onClick={() => void doCopy(`git clone ${cloneUrl}`, "gitclone", "Đã chép lệnh git clone")}>
                  {copiedKey === "gitclone" ? <IconCheck size={12} /> : <IconCopy size={12} />}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Repo trống */}
      {activeRepo.empty ? (
        <div className="code-empty-box">
          <h3>
            <IconCode size={18} style={{ color: "var(--tech)" }} />
            <span>{activeRepo.name}</span>
            <span className="repo-badge empty-b">Repo trống</span>
          </h3>
          <div className="code-clone-url">
            <code title={cloneUrl}>{cloneUrl}</code>
            <button className="btnp chat-smbtn" onClick={() => void doCopy(cloneUrl, "empty-url", "Đã chép URL clone")}>
              {copiedKey === "empty-url" ? <><IconCheck size={12} />Đã chép</> : <><IconCopy size={12} />Copy</>}
            </button>
          </div>
          <div style={{ position: "relative" }}>
            <pre className="code-cmd">{`git clone ${cloneUrl}\ncd ${activeRepo.name}\ngit add .\ngit commit -m "Khoi tao ma nguon"\ngit push -u origin ${activeRepo.defaultBranch || "main"}`}</pre>
            <button
              className="btn2 chat-smbtn"
              style={{ position: "absolute", top: 8, right: 8 }}
              onClick={() => void doCopy(
                `git clone ${cloneUrl}\ncd ${activeRepo.name}\ngit add .\ngit commit -m "Khoi tao ma nguon"\ngit push -u origin ${activeRepo.defaultBranch || "main"}`,
                "empty-cmd",
                "Đã chép lệnh khởi tạo",
              )}
            >
              {copiedKey === "empty-cmd" ? <><IconCheck size={12} />Đã chép</> : <><IconCopy size={12} />Copy</>}
            </button>
          </div>
        </div>
      ) : (
        /* Bố cục kiểu IDE (Tệp) hoặc kiểu SourceTree (Đồ thị nhánh toàn màn hình) */
        <div className={`code-shell ${codeMode === "graph" ? "graph-mode" : ""}`}>
          {codeMode === "files" && (
          <div className={`code-top ${histExpanded ? "compact" : ""}`}>
            {/* Cây thư mục bên trái */}
            <aside className="code-tree">
              <div className="code-tree-search">
                <IconSearch size={13} />
                <input
                  value={fileSearch}
                  placeholder="Tìm file nhanh…"
                  onFocus={ensureAllFiles}
                  onChange={(e) => { setFileSearch(e.target.value); ensureAllFiles(); }}
                />
                {fileSearch && (
                  <button className="xbtn" style={{ width: 20, height: 20 }} onClick={() => setFileSearch("")} aria-label="Xóa tìm kiếm">
                    <IconClose size={12} />
                  </button>
                )}
              </div>
              <div className="code-tree-list">
                {fileSearch.trim() ? (
                  filesLoading ? (
                    <div className="muted sm" style={{ padding: 10 }}>Đang tải danh sách file…</div>
                  ) : searchResults.length === 0 ? (
                    <div className="muted sm" style={{ padding: 10 }}>Không tìm thấy file</div>
                  ) : (
                    searchResults.map((p) => {
                      const idx = p.lastIndexOf("/");
                      const name = idx >= 0 ? p.slice(idx + 1) : p;
                      const dir = idx >= 0 ? p.slice(0, idx) : "";
                      return (
                        <button
                          key={p}
                          className={`tree-row ${selectedFile === p ? "on" : ""}`}
                          onClick={() => setSelectedFile(p)}
                          title={p}
                        >
                          <IconFileText size={13} className="file-ico" />
                          <span className="ell">{name}</span>
                          {dir && <span className="tree-path ell">{dir}</span>}
                        </button>
                      );
                    })
                  )
                ) : treeLoading && !(treeCache[""]?.length) ? (
                  <div className="muted sm" style={{ padding: 10 }}>Đang tải…</div>
                ) : (treeCache[""]?.length ?? 0) === 0 ? (
                  <div className="muted sm" style={{ padding: 10 }}>Thư mục trống</div>
                ) : (
                  renderTreeNodes("", 0)
                )}
              </div>
            </aside>

            {/* Khung xem file bên phải */}
            <section className="code-view">
              <div className="code-view-hd">
                <IconFileText size={14} style={{ color: "var(--lav)", flex: "none" }} />
                <span className="code-view-path ell" title={selectedFile ?? ""}>
                  {selectedFile ?? "Chưa chọn file"}
                </span>
                {blob && <span className="muted sm num" style={{ flex: "none" }}>{fmtBytes(blob.size)}</span>}
                <div className="grow" />
                {selectedFile && (isMdFile || (isImageFile && blob?.text)) && (
                  <div className="seg" style={{ fontSize: 11.5, padding: 2 }}>
                    <div className={`click ${mdPretty ? "on" : ""}`} style={{ padding: "2px 8px" }} onClick={() => setMdPretty(true)}>Xem đẹp</div>
                    <div className={`click ${!mdPretty ? "on" : ""}`} style={{ padding: "2px 8px" }} onClick={() => setMdPretty(false)}>Mã nguồn</div>
                  </div>
                )}
                {selectedFile && (
                  <button
                    className={`code-chip-btn ${filterByFile ? "on" : ""}`}
                    onClick={() => setFilterByFile((v) => !v)}
                    title="Lọc lịch sử commit theo file đang xem"
                  >
                    <IconFilter size={11} />Lịch sử file này
                  </button>
                )}
                {selectedFile && (
                  <button
                    type="button"
                    className="btn2 chat-smbtn"
                    onClick={() => void downloadFromUrl(currentRawUrl, selectedFileName, blob?.size ?? 0)}
                  >
                    <IconDownload size={12} />Tải về
                  </button>
                )}
              </div>

              <div className="code-view-body">
                {!selectedFile ? (
                  <div className="empty">Chọn một file bên trái để xem nội dung</div>
                ) : blobLoading ? (
                  <div className="empty">Đang tải file…</div>
                ) : blobError ? (
                  <div className="empty" style={{ color: "var(--bad)" }}>{blobError}</div>
                ) : !blob ? null : isImageFile && (mdPretty || blob.binary || blob.truncated) ? (
                  <div className="code-img-stage">
                    <img src={currentRawUrl} alt={selectedFileName} />
                    <div className="muted sm num">{selectedFileName} · {fmtBytes(blob.size)}</div>
                  </div>
                ) : blob.binary || blob.truncated || blob.text === null ? (
                  <div className="code-bin">
                    <IconFileText size={28} />
                    <div style={{ color: "var(--ink)", fontWeight: 600 }}>{selectedFileName}</div>
                    <div className="sm num">
                      {blob.truncated ? "File lớn hơn 1 MB" : "File nhị phân"} · {fmtBytes(blob.size)}
                    </div>
                    <button
                      type="button"
                      className="btnp"
                      onClick={() => void downloadFromUrl(currentRawUrl, selectedFileName, blob?.size ?? 0)}
                    >
                      <IconDownload size={14} />Tải về
                    </button>
                  </div>
                ) : isMdFile && mdPretty ? (
                  <div className="code-md">
                    <Markdown text={blob.text} onLink={onOpenExternal} />
                  </div>
                ) : (
                  <table className="code-table">
                    <tbody>
                      {(highlightedLines ?? []).map((toks, idx) => (
                        <tr key={idx}>
                          <td className="code-ln">{idx + 1}</td>
                          <td className="code-src">
                            {toks.length === 0 ? "\n" : toks.map((tk, j) => (
                              tk.kind ? <span key={j} className={`tok-${tk.kind}`}>{tk.text}</span> : <span key={j}>{tk.text}</span>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </section>
          </div>
          )}

          {/* Chế độ Đồ thị nhánh (SourceTree): cột trái Nhánh/Tag + đồ thị commit toàn chiều cao */}
          <div className={`code-graph-layout ${codeMode === "graph" ? "full" : ""}`}>
            {codeMode === "graph" && (
              <aside className="code-ref-side">
                <div className="code-ref-sec">LỊCH SỬ</div>
                <button
                  type="button"
                  className={`code-ref-it ${allBranches ? "on" : ""}`}
                  onClick={() => { setAllBranches(true); setFilterByFile(false); }}
                >
                  <IconHistory size={13} />
                  <span className="ell grow">Tất cả nhánh</span>
                  <span className="muted sm num">{branches.length}</span>
                </button>

                <div className="code-ref-sec">NHÁNH ({branches.length})</div>
                {branches.map((b) => (
                  <button
                    key={b.name}
                    type="button"
                    className={`code-ref-it ${!allBranches && currentRef === b.name ? "on" : ""}`}
                    onClick={() => { setActiveRef(b.name); setAllBranches(false); setFilterByFile(false); }}
                    title={`${b.name} · ${b.subject}`}
                  >
                    <IconGitBranch size={13} style={{ color: b.isDefault ? "var(--tech)" : "var(--lav)" }} />
                    <span className="ell grow">{b.name}</span>
                    {b.isDefault && <span className="tag" style={{ fontSize: 10 }}>mặc định</span>}
                  </button>
                ))}

                {tags.length > 0 && (
                  <>
                    <div className="code-ref-sec">TAG ({tags.length})</div>
                    {tags.map((t) => (
                      <button
                        key={t.name}
                        type="button"
                        className={`code-ref-it ${!allBranches && currentRef === t.name ? "on" : ""}`}
                        onClick={() => { setActiveRef(t.name); setAllBranches(false); setFilterByFile(false); }}
                        title={t.subject}
                      >
                        <IconTag size={12} style={{ color: "var(--warn)" }} />
                        <span className="ell grow">{t.name}</span>
                      </button>
                    ))}
                  </>
                )}
              </aside>
            )}

          {/* Ô Lịch sử commit luôn thấy được */}
          <section className={`code-hist ${selectedSha ? "has-det" : ""} ${histExpanded ? "expanded" : ""} ${codeMode === "graph" ? "full" : ""}`}>
            <div className="code-hist-hd">
              <b><IconHistory size={14} style={{ color: "var(--tech)" }} />Lịch sử commit</b>
              <span className="muted sm num">{commits.length}{commitsMore ? "+" : ""}</span>

              <div className="seg" style={{ fontSize: 11.5, padding: 2 }}>
                <div className={`click ${allBranches ? "on" : ""}`} style={{ padding: "2px 8px" }} onClick={() => setAllBranches(true)}>Mọi nhánh</div>
                <div className={`click ${!allBranches ? "on" : ""}`} style={{ padding: "2px 8px" }} onClick={() => setAllBranches(false)}>Nhánh này</div>
              </div>

              {filterByFile && selectedFile && (
                <button className="code-chip-btn on" onClick={() => setFilterByFile(false)} title="Bỏ lọc theo file">
                  <IconFilter size={11} />
                  <span className="ell" style={{ maxWidth: 180 }}>{selectedFile}</span>
                  <IconClose size={11} />
                </button>
              )}

              <div className="grow" />

              <button
                className="xbtn"
                style={{ width: 26, height: 26 }}
                onClick={() => setHistExpanded((v) => !v)}
                aria-label={histExpanded ? "Thu gọn lịch sử commit" : "Mở rộng lịch sử commit"}
                title={histExpanded ? "Thu gọn" : "Mở rộng"}
              >
                {histExpanded ? <IconChevronDown size={14} /> : <IconChevronUp size={14} />}
              </button>
            </div>

            <div className="code-hist-body">
              <div className={`commit-list ${selectedSha ? "split-on" : ""}`}>
                {commits.map((c, idx) => (
                  <div
                    key={c.sha}
                    role="button"
                    tabIndex={0}
                    className={`commit-row click ${selectedSha === c.sha ? "on" : ""}`}
                    onClick={() => setSelectedSha((cur) => (cur === c.sha ? null : c.sha))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedSha((cur) => (cur === c.sha ? null : c.sha));
                      }
                    }}
                  >
                    <CommitGraphSvg row={graphRows[idx]} maxCols={graphMaxCols} />
                    <span className="commit-sha">{c.shortSha}</span>
                    <div className="commit-main">
                      {c.refs.map((r) => {
                        const isTag = r.startsWith("tag: ");
                        const label = isTag ? r.slice(5) : r;
                        const isDef = !isTag && label === activeRepo.defaultBranch;
                        return (
                          <span key={r} className={`ref-tag ${isTag ? "tag" : "branch"} ${isDef ? "def" : ""}`} title={r}>
                            {isTag ? <IconTag size={10} /> : <IconGitBranch size={10} />}
                            {label}
                          </span>
                        );
                      })}
                      <span className="commit-subj ell" title={c.subject}>{c.subject}</span>
                      {c.issueKeys.map((k) => (
                        <button
                          key={k}
                          className="issue-chip"
                          onClick={(e) => { e.stopPropagation(); handleIssueClick(k); }}
                          title={`Mở việc ${k}`}
                        >
                          {k}
                        </button>
                      ))}
                    </div>
                    <div className="commit-meta">
                      <span className="commit-author ell" title={c.author}>{c.author}</span>
                      <span className="num" title={fmtDateTime(c.date)}>{fmtRelativeTime(c.date)}</span>
                    </div>
                  </div>
                ))}

                {!commitsLoading && commits.length === 0 && (
                  <div className="empty-row">Chưa có commit nào{filterByFile && selectedFile ? ` cho ${selectedFile}` : ""}</div>
                )}

                {commitsMore && (
                  <div className="commit-more">
                    <button className="btn2 chat-smbtn" disabled={commitsLoading} onClick={() => void loadMoreCommits()}>
                      {commitsLoading ? "Đang tải…" : "Tải thêm"}
                    </button>
                  </div>
                )}
              </div>

              {/* Chi tiết commit mở ngay bên cạnh */}
              {selectedSha && (
                <div className="commit-det">
                  {commitDetailLoading ? (
                    <div className="muted" style={{ margin: "auto" }}>Đang tải chi tiết commit…</div>
                  ) : !commitDetail ? (
                    <div className="muted" style={{ margin: "auto" }}>Không đọc được commit</div>
                  ) : (
                    <CommitDetailPane
                      detail={commitDetail}
                      defaultBranch={activeRepo.defaultBranch}
                      copiedKey={copiedKey}
                      onCopySha={(sha) => void doCopy(sha, "sha", "Đã chép mã commit")}
                      onOpenIssue={handleIssueClick}
                      onClose={() => setSelectedSha(null)}
                    />
                  )}
                </div>
              )}
            </div>
          </section>
          </div>
        </div>
      )}

      {createOpen && (
        <NewRepoModal
          base={base}
          projectKey={project.key}
          taken={repos.map((r) => r.name.toLowerCase())}
          onCreated={(repo) => {
            onRepoCreated(repo);
            setCreateOpen(false);
            openRepo(repo.id);
            onFlash(`Đã tạo repo ${repo.name}`, true);
          }}
          onCancel={() => setCreateOpen(false)}
        />
      )}
    </>
  );
}

// ================= chi tiết commit & diff =================
function CommitDetailPane({
  detail, defaultBranch, copiedKey, onCopySha, onOpenIssue, onClose,
}: {
  detail: CommitDetail;
  defaultBranch: string;
  copiedKey: string | null;
  onCopySha: (sha: string) => void;
  onOpenIssue: (key: string) => void;
  onClose: () => void;
}) {
  const totalAdd = detail.files.reduce((s, f) => s + (f.additions ?? 0), 0);
  const totalDel = detail.files.reduce((s, f) => s + (f.deletions ?? 0), 0);

  return (
    <>
      <div className="commit-det-hd">
        <div className="grow">
          <div className="commit-det-subj">{detail.subject}</div>
          <div className="commit-det-meta" style={{ marginTop: 5 }}>
            <button className="commit-sha click" onClick={() => onCopySha(detail.sha)} title={`Chép SHA đầy đủ: ${detail.sha}`}>
              {copiedKey === "sha" ? "Đã chép" : detail.shortSha}
            </button>
            <span><b style={{ color: "var(--ink)" }}>{detail.author}</b> · {fmtDateTime(detail.date)}</span>
            {detail.refs.map((r) => {
              const isTag = r.startsWith("tag: ");
              const label = isTag ? r.slice(5) : r;
              return (
                <span key={r} className={`ref-tag ${isTag ? "tag" : "branch"} ${!isTag && label === defaultBranch ? "def" : ""}`}>
                  {isTag ? <IconTag size={10} /> : <IconGitBranch size={10} />}
                  {label}
                </span>
              );
            })}
            {detail.issueKeys.map((k) => (
              <button key={k} className="issue-chip" onClick={() => onOpenIssue(k)} title={`Mở việc ${k}`}>{k}</button>
            ))}
          </div>
        </div>
        <button className="xbtn" onClick={onClose} aria-label="Đóng chi tiết commit"><IconClose size={14} /></button>
      </div>

      {detail.body && <div className="commit-det-body">{detail.body}</div>}

      <div className="row" style={{ gap: 10, fontSize: 12 }}>
        <IconGitCommit size={14} style={{ color: "var(--tech)" }} />
        <span className="num"><b>{detail.files.length}</b> file thay đổi</span>
        <span className="diff-stat-add num">+{totalAdd}</span>
        <span className="diff-stat-del num">−{totalDel}</span>
        {detail.truncated && <span className="repo-badge empty-b">Diff quá dài, đã cắt bớt</span>}
      </div>

      {detail.files.map((f) => <DiffFileCard key={`${f.status}:${f.oldPath ?? ""}:${f.path}`} file={f} />)}
    </>
  );
}

function DiffFileCard({ file }: { file: FileChange }) {
  const lines = useMemo(() => (file.patch ? parseUnifiedDiff(file.patch) : null), [file.patch]);
  return (
    <div className="diff-file">
      <div className="diff-file-hd">
        <span className={`diff-st ${file.status}`}>{FILE_STATUS_LABEL[file.status]}</span>
        <span className="diff-file-path ell grow" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>
          {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
        </span>
        {file.additions !== null && file.deletions !== null ? (
          <span className="row" style={{ gap: 6, flex: "none" }}>
            <span className="diff-stat-add num">+{file.additions}</span>
            <span className="diff-stat-del num">−{file.deletions}</span>
          </span>
        ) : (
          <span className="muted sm" style={{ flex: "none" }}>Nhị phân</span>
        )}
      </div>
      {lines === null ? (
        <div className="diff-empty">file nhị phân hoặc diff quá dài</div>
      ) : (
        <div className="diff-scroll">
          <table className="diff-tbl">
            <tbody>
              {lines.map((ln, i) => (
                <tr key={i} className={ln.kind === "add" ? "diff-add" : ln.kind === "del" ? "diff-del" : ln.kind === "hunk" ? "diff-hunk" : ""}>
                  {ln.kind === "hunk" ? (
                    <td colSpan={4}>{ln.text}</td>
                  ) : (
                    <>
                      <td className="diff-ln">{ln.oldLn ?? ""}</td>
                      <td className="diff-ln">{ln.newLn ?? ""}</td>
                      <td className="diff-mk">{ln.mark}</td>
                      <td className="diff-tx">{ln.text}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ================= hộp thoại tạo repo mới =================
function NewRepoModal({
  base, projectKey, taken, onCreated, onCancel,
}: {
  base: string;
  projectKey: string;
  taken: string[];
  onCreated: (repo: Repo) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const trimmed = name.trim();
  const validName = REPO_NAME_RE.test(trimmed);
  const dup = taken.includes(trimmed.toLowerCase());
  const canSubmit = validName && !dup && !busy;

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setErr(null);
    try {
      const repo = await code.createRepo(base, projectKey, { name: trimmed, description: desc.trim() });
      onCreated(repo);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="modal" onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="mbox2" onKeyDown={(e) => { if (e.key === "Escape" && !busy) onCancel(); }}>
        <div className="row">
          <h3>Repo mới</h3>
          <div className="grow" />
          <button className="xbtn" onClick={onCancel} aria-label="Đóng"><IconClose size={15} /></button>
        </div>
        <label>
          Tên repo
          <input
            className="inp"
            autoFocus
            value={name}
            placeholder="VD: firmware"
            onChange={(e) => { setName(e.target.value); setErr(null); }}
            onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          />
        </label>
        {trimmed && !validName && (
          <div className="chat-err">Chỉ dùng chữ không dấu, số, ".", "_", "-"; bắt đầu bằng chữ hoặc số</div>
        )}
        {dup && <div className="chat-err">Tên repo này đã có trong dự án</div>}
        <label>
          Mô tả
          <textarea
            className="inp"
            rows={2}
            maxLength={REPO_DESC_MAX}
            value={desc}
            placeholder="VD: Mã nguồn điều khiển STM32 và mạch băng tải"
            onChange={(e) => setDesc(e.target.value)}
          />
        </label>
        {err && <div className="chat-err">{err}</div>}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <button className="btn2" disabled={busy} onClick={onCancel}>Hủy</button>
          <button className="btnp" disabled={!canSubmit} onClick={() => void submit()}>
            {busy ? "Đang tạo…" : "Tạo repo"}
          </button>
        </div>
      </div>
    </div>
  );
}
