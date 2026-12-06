import { useRef, useState } from "react";
import { FILE_NAME_HEADER, MAX_FILE_MB, USER_HEADER, type FileInfo, type Project } from "@app/shared";
import { authHeaders, can, withToken } from "../api";
import { downloadFromUrl } from "../downloads";
import { IconClose, IconDownload, IconFiles, IconUpload } from "../icons";
import { avatarStyle, fmtDateTime, initials } from "../ui";

export const fmtSize = (b: number) =>
  b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1).replace(".", ",")} MB` : `${(b / 1073741824).toFixed(2).replace(".", ",")} GB`;

interface Up { name: string; pct: number; error?: string }

export function FilesView({ project, files, base, user, filesDir, isHost, canEdit, onDelete, onOpenFolder, onFlash }: {
  project: Project; files: FileInfo[]; base: string; user: string; filesDir: string | null; isHost: boolean;
  canEdit: () => boolean; onDelete: (id: number) => void; onOpenFolder: () => void; onFlash: (m: string) => void;
}) {
  const [ups, setUps] = useState<Up[]>([]);
  const [over, setOver] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const total = files.reduce((s, f) => s + f.size, 0);

  // XHR thay vì fetch để có % tải lên.
  const upload = (f: File) => new Promise<void>((done) => {
    if (f.size > MAX_FILE_MB * 1048576) { onFlash(`${f.name}: quá ${MAX_FILE_MB} MB`); return done(); }
    const set = (u: Partial<Up>) => setUps((l) => l.map((x) => (x.name === f.name ? { ...x, ...u } : x)));
    setUps((l) => [...l.filter((x) => x.name !== f.name), { name: f.name, pct: 0 }]);
    const x = new XMLHttpRequest();
    x.open("POST", `${base}/api/projects/${project.key}/files`);
    x.setRequestHeader("content-type", "application/octet-stream");
    x.setRequestHeader(FILE_NAME_HEADER, encodeURIComponent(f.name));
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
        <div><h2>File Drive</h2><div className="muted num">{files.length} file · {fmtSize(total)}</div></div>
        <div className="grow" />
        {isHost && <button className="btn2" onClick={onOpenFolder}><IconFiles size={15} />Mở thư mục</button>}
        <button className="btnp" disabled={!can("file.upload")} onClick={() => input.current?.click()}><IconUpload size={15} />Tải file lên</button>
        <input ref={input} type="file" multiple hidden onChange={(e) => { void uploadAll(e.target.files); e.target.value = ""; }} />
      </div>
      <div className={`tbl drop ${over ? "over" : ""}`}
        onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void uploadAll(e.dataTransfer.files); }}>
        <div className="tr th ftr"><div>TÊN FILE</div><div>DUNG LƯỢNG</div><div /><div>THỜI GIAN</div><div /></div>
        <div className="tbody">
          {ups.map((u) => (
            <div key={"up" + u.name} className="tr ftr">
              <div className="wrap">{u.name}</div>
              <div className="grow2col">
                {u.error ? <b style={{ color: "var(--bad)" }}>Lỗi – {u.error}</b>
                  : <div className="pbar"><i style={{ width: `${u.pct}%`, background: "linear-gradient(90deg, var(--acc), var(--tech))" }} /></div>}
              </div>
              <div /><div className="muted num">{u.error ? "" : `${u.pct} %`}</div>
              <div>{u.error && <button className="btn2" onClick={() => setUps((l) => l.filter((x) => x !== u))}>Bỏ</button>}</div>
            </div>
          ))}
          {files.map((f) => (
            <div key={f.id} className="tr ftr">
              <div className="wrap">{f.name}</div>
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
          ))}
          {!files.length && !ups.length && <div className="empty-row">Chưa có file</div>}
        </div>
      </div>
    </>
  );
}
