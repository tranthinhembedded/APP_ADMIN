import { useEffect, useMemo, useRef, useState } from "react";
import { FILE_FOLDER_HEADER, FILE_NAME_HEADER, MAX_FILE_MB, USER_HEADER, type FileInfo, type Project } from "@app/shared";
import { authHeaders, can, withToken } from "../api";
import { downloadFromUrl } from "../downloads";
import { IconClose, IconDownload, IconFiles, IconFolder, IconPlus, IconSearch, IconUpload } from "../icons";
import { avatarStyle, fmtDateTime, initials } from "../ui";

export const fmtSize = (b: number) =>
  b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1).replace(".", ",")} MB` : `${(b / 1073741824).toFixed(2).replace(".", ",")} GB`;

const foldVi = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();

interface Up { name: string; pct: number; error?: string }

export function FilesView({ project, files, base, user, filesDir, isHost, canEdit, onDelete, onChangeFolder, onOpenFolder, onFlash }: {
  project: Project; files: FileInfo[]; base: string; user: string; filesDir: string | null; isHost: boolean;
  canEdit: () => boolean;
  onDelete: (id: number) => void;
  onChangeFolder?: (id: number, folder: string) => Promise<void>;
  onOpenFolder: () => void;
  onFlash: (m: string) => void;
}) {
  const [ups, setUps] = useState<Up[]>([]);
  const [over, setOver] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [q, setQ] = useState("");
  // "__all__" = mọi file, "" = chưa phân loại, tên thư mục = lọc theo thư mục đó & gán khi tải file lên
  const [folderFilter, setFolderFilter] = useState<string>("__all__");
  const [customFolders, setCustomFolders] = useState<string[]>([]);
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setQ("");
    setFolderFilter("__all__");
    setCustomFolders([]);
    setAddingFolder(false);
    setNewFolderName("");
  }, [project.key]);

  const folders = useMemo(() => {
    const set = new Set<string>(customFolders);
    for (const f of files) {
      const fl = (f.folder ?? "").trim();
      if (fl) set.add(fl);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "vi"));
  }, [files, customFolders]);

  const visibleFiles = useMemo(() => {
    const needle = foldVi(q.trim());
    return files.filter((f) => {
      const fl = (f.folder ?? "").trim();
      if (folderFilter !== "__all__" && fl !== folderFilter) return false;
      if (needle) {
        const hay = foldVi(`${f.name} ${fl} ${f.uploadedBy}`);
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [files, folderFilter, q]);

  const total = visibleFiles.reduce((s, f) => s + f.size, 0);
  const uploadFolder = folderFilter === "__all__" ? "" : folderFilter;

  const commitNewFolder = () => {
    const clean = newFolderName.trim().replace(/[\\<>:"|?*]+/g, "-").slice(0, 80);
    setAddingFolder(false);
    setNewFolderName("");
    if (!clean) return;
    setCustomFolders((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    setFolderFilter(clean);
  };

  // XHR thay vì fetch để có % tải lên.
  const upload = (f: File) => new Promise<void>((done) => {
    if (f.size > MAX_FILE_MB * 1048576) { onFlash(`${f.name}: quá ${MAX_FILE_MB} MB`); return done(); }
    const set = (u: Partial<Up>) => setUps((l) => l.map((x) => (x.name === f.name ? { ...x, ...u } : x)));
    setUps((l) => [...l.filter((x) => x.name !== f.name), { name: f.name, pct: 0 }]);
    const x = new XMLHttpRequest();
    x.open("POST", `${base}/api/projects/${project.key}/files`);
    x.setRequestHeader("content-type", "application/octet-stream");
    x.setRequestHeader(FILE_NAME_HEADER, encodeURIComponent(f.name));
    if (uploadFolder) x.setRequestHeader(FILE_FOLDER_HEADER, encodeURIComponent(uploadFolder));
    x.setRequestHeader(USER_HEADER, encodeURIComponent(user));
    Object.entries(authHeaders()).forEach(([k, v]) => x.setRequestHeader(k, v));
    x.upload.onprogress = (e) => e.lengthComputable && set({ pct: Math.round((e.loaded / e.total) * 100) });
    x.onload = () => {
      if (x.status < 300) setUps((l) => l.filter((u) => u.name !== f.name));
      else set({ error: (() => { try { return JSON.parse(x.responseText).error; } catch { return `HTTP ${x.status}`; } })() });
      done();
    };
    x.onerror = () => { set({ error: "Mất kết nối trạm chủ" }); done(); };
    x.send(f);
  });
  const uploadAll = async (list: FileList | null) => {
    if (!list?.length || !canEdit()) return;
    for (const f of Array.from(list)) await upload(f); // lần lượt, đỡ nghẽn mạng Tailscale
  };

  return (
    <>
      <div className="crumb"><span>{project.name}</span><span>/</span><b>File Drive</b></div>
      <div className="ph">
        <div>
          <h2>File Drive</h2>
          <div className="muted num">
            {visibleFiles.length}{visibleFiles.length !== files.length ? `/${files.length}` : ""} file · {fmtSize(total)}
            {uploadFolder ? ` · Thư mục: ${uploadFolder}` : ""}
          </div>
        </div>
        <div className="grow" />
        {isHost && <button className="btn2" onClick={onOpenFolder}><IconFiles size={15} />Mở thư mục</button>}
        <button className="btnp" disabled={!can("file.upload")} onClick={() => input.current?.click()}>
          <IconUpload size={15} />{uploadFolder ? `Tải lên (${uploadFolder})` : "Tải file lên"}
        </button>
        <input ref={input} type="file" multiple hidden onChange={(e) => { void uploadAll(e.target.files); e.target.value = ""; }} />
      </div>

      <div className="file-bar" role="search" aria-label="Tìm và lọc file theo thư mục">
        <div className="bf-search">
          <IconSearch size={13} />
          <input
            value={q}
            placeholder="Tìm file theo tên, thư mục, người tải…"
            aria-label="Tìm file"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setQ(""); }}
          />
          {q && <button type="button" className="xbtn" aria-label="Xóa từ khóa" onClick={() => setQ("")}><IconClose size={11} /></button>}
        </div>
        <div className="file-folders">
          <button
            type="button"
            className={`ff-chip ${folderFilter === "__all__" ? "on" : ""}`}
            onClick={() => setFolderFilter("__all__")}
          >
            Tất cả ({files.length})
          </button>
          <button
            type="button"
            className={`ff-chip ${folderFilter === "" ? "on" : ""}`}
            onClick={() => setFolderFilter("")}
          >
            Chưa phân loại ({files.filter((f) => !(f.folder ?? "").trim()).length})
          </button>
          {folders.map((fl) => (
            <button
              key={fl}
              type="button"
              className={`ff-chip ${folderFilter === fl ? "on" : ""}`}
              onClick={() => setFolderFilter(fl)}
            >
              <IconFolder size={12} />{fl} ({files.filter((f) => (f.folder ?? "").trim() === fl).length})
            </button>
          ))}
          {addingFolder ? (
            <input
              className="inp ff-new-inp"
              autoFocus
              value={newFolderName}
              placeholder="VD: Cơ khí, Firmware…"
              onChange={(e) => setNewFolderName(e.target.value)}
              onBlur={commitNewFolder}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitNewFolder();
                if (e.key === "Escape") { setAddingFolder(false); setNewFolderName(""); }
              }}
            />
          ) : (
            <button
              type="button"
              className="ff-chip add"
              disabled={!can("file.upload")}
              onClick={() => setAddingFolder(true)}
            >
              <IconPlus size={12} />Thư mục
            </button>
          )}
        </div>
      </div>

      <div className={`tbl drop ${over ? "over" : ""}`}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void uploadAll(e.dataTransfer.files); }}>
        <div className="tr th ftr"><div>TÊN FILE</div><div>THƯ MỤC</div><div>DUNG LƯỢNG</div><div /><div>THỜI GIAN</div><div /></div>
        <div className="tbody">
          {ups.map((u) => (
            <div key={"up" + u.name} className="tr ftr">
              <div className="wrap">{u.name}</div>
              <div className="muted sm">{uploadFolder || "—"}</div>
              <div className="grow2col">
                {u.error ? <b style={{ color: "var(--bad)" }}>Lỗi – {u.error}</b>
                  : <div className="pbar"><i style={{ width: `${u.pct}%`, background: "linear-gradient(90deg, var(--acc), var(--tech))" }} /></div>}
              </div>
              <div /><div className="muted num">{u.error ? "" : `${u.pct} %`}</div>
              <div>{u.error && <button className="btn2" onClick={() => setUps((l) => l.filter((x) => x !== u))}>Bỏ</button>}</div>
            </div>
          ))}
          {visibleFiles.map((f) => {
            const curFolder = (f.folder ?? "").trim();
            return (
              <div key={f.id} className="tr ftr">
                <div className="wrap">{f.name}</div>
                <div>
                  {onChangeFolder && can("file.upload") ? (
                    <select
                      className="ff-row-sel"
                      aria-label={`Thư mục của ${f.name}`}
                      value={curFolder}
                      onChange={(e) => void onChangeFolder(f.id, e.target.value)}
                    >
                      <option value="">Chưa phân loại</option>
                      {folders.map((fl) => <option key={fl} value={fl}>{fl}</option>)}
                    </select>
                  ) : (
                    <span className="muted sm">{curFolder || "—"}</span>
                  )}
                </div>
                <div className="muted num">{fmtSize(f.size)}</div>
                <div title={f.uploadedBy}><span className="av sm" style={avatarStyle(f.uploadedBy)}>{initials(f.uploadedBy)}</span></div>
                <div className="muted num">{fmtDateTime(f.createdAt)}</div>
                <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                  {confirmId === f.id ? (
                    <><button className="btnbad" onClick={() => { onDelete(f.id); setConfirmId(null); }}>Xóa</button>
                      <button className="btn2" onClick={() => setConfirmId(null)}>Hủy</button></>
                  ) : (
                    <><button
                        type="button"
                        className="btn2"
                        onClick={() => void downloadFromUrl(withToken(`${base}/api/files/${f.id}/download`), f.name, f.size)}
                      ><IconDownload size={14} />Tải về</button>
                      <button className="xbtn" disabled={!can("file.delete")} onClick={() => canEdit() && setConfirmId(f.id)} aria-label="Xóa file"><IconClose size={14} /></button></>
                  )}
                </div>
              </div>
            );
          })}
          {!visibleFiles.length && !ups.length && (
            <div className="empty-row">{files.length ? "Không có file phù hợp bộ lọc" : "Chưa có file"}</div>
          )}
        </div>
      </div>
    </>
  );
}
