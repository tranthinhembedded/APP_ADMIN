import { useEffect, useRef, useState } from "react";
import { DEFAULT_PERMS, PERMISSIONS, PERM_PRESETS, PIN_MAX, PIN_MIN, type Permission, type AppUpdateInfo, type GmailAccount, type GoogleClientConfig, type GoogleStatus, type Member, type Project } from "@app/shared";
import type { AccountRow } from "../accounts";
import { api, auth, broadcastUpdateNotice, useCan, getAutostart, inTauri, members as membersApi, setAutostart, uploadUpdatePackage } from "../api";
import { IconClose, IconKey, IconLock, IconLogOut, IconPlus, IconSettings, IconUpload } from "../icons";
import { avatarStyle, initials } from "../ui";
import { AccountsView } from "./AccountsView";

export type SettingsTab = "general" | "security" | "accounts";

const PERM_GROUPS = [...new Set(PERMISSIONS.map((p) => p.group))];
const samePerms = (a: Permission[], b: Permission[]) => a.length === b.length && a.every((p) => b.includes(p));
/** Tên mẫu nếu khớp (Quản lý / Kỹ sư / Chỉ xem), không thì "Tùy chỉnh n/N". */
const permSummary = (perms: Permission[]) =>
  PERM_PRESETS.find((x) => samePerms(perms, x.perms))?.label ?? `Tùy chỉnh ${perms.length}/${PERMISSIONS.length}`;

function guessVersionFromName(name: string): string {
  const m = /(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)/.exec(name);
  return m ? m[1] : "";
}

function fmtMb(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SettingsPanel({
  open,
  tab,
  onTabChange,
  onClose,
  base,
  rows,
  attentionLevel,
  gmail,
  google,
  online,
  checkingAll,
  onOpenAccounts,
  onCheckAll,
  onGmailChange,
  onGoogleChange,
  onGoogleConfig,
  onGoogleConnect,
  onGoogleDisconnect,
  isHost,
  meName,
  membersList,
  onlineUsers,
  onLogout,
  onRefreshMembers,
  myVersion,
  remoteUpdate,
  updateAvailable,
  updatingApp,
  onInstallUpdate,
  onRemoteUpdateChange,
  muted,
  onToggleMuted,
  popupOn,
  onTogglePopup,
  onTestNotify,
  onError,
  onOk,
}: {
  open: boolean;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  base: string;
  rows: AccountRow[];
  attentionLevel: "ok" | "warn" | "error";
  gmail: GmailAccount | null;
  google: GoogleStatus | null;
  online: boolean;
  checkingAll: boolean;
  onOpenAccounts: () => void;
  onCheckAll: () => Promise<void>;
  onGmailChange: (acc: GmailAccount | null) => void;
  onGoogleChange: (g: GoogleStatus) => void;
  onGoogleConfig: (gcfg: GoogleClientConfig) => Promise<boolean>;
  onGoogleConnect: () => Promise<void>;
  onGoogleDisconnect: () => Promise<boolean>;
  isHost: boolean;
  meName: string;
  membersList: Member[];
  onlineUsers: Set<string>;
  onLogout: () => Promise<void>;
  onRefreshMembers: () => Promise<void>;
  myVersion: string;
  remoteUpdate: AppUpdateInfo | null;
  updateAvailable: boolean;
  updatingApp: boolean;
  onInstallUpdate: () => Promise<void>;
  onRemoteUpdateChange: (upd: AppUpdateInfo | null) => void;
  muted: boolean;
  onToggleMuted: (muted: boolean) => void;
  popupOn: boolean;
  onTogglePopup: (on: boolean) => void;
  onTestNotify: () => void;
  onError: (msg: string) => void;
  onOk: (msg: string) => void;
}) {
  const [autostart, setAutostartState] = useState(false);
  const [busy, setBusy] = useState(false);
  const [updFile, setUpdFile] = useState<File | null>(null);
  const [updVer, setUpdVer] = useState("");
  const [updNotes, setUpdNotes] = useState("");
  const [updPct, setUpdPct] = useState<number | null>(null);
  const [notifying, setNotifying] = useState(false);
  // Bảo mật & PIN
  const [curPin, setCurPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [newPin2, setNewPin2] = useState("");
  const [pinBusy, setPinBusy] = useState(false);
  const [addName, setAddName] = useState("");
  const [addPin, setAddPin] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [editPinFor, setEditPinFor] = useState<string | null>(null);
  const [resetPinVal, setResetPinVal] = useState("");
  const [rmMember, setRmMember] = useState<string | null>(null);
  const [memBusy, setMemBusy] = useState(false);
  const [addPreset, setAddPreset] = useState<string>("engineer");
  const [permFor, setPermFor] = useState<string | null>(null); // đang tích quyền cho ai
  const [permDraft, setPermDraft] = useState<Permission[]>([]);
  const [allServerProjects, setAllServerProjects] = useState<Project[]>([]);
  const [projBusyKey, setProjBusyKey] = useState<string | null>(null);
  const can = useCan();
  const fileInpRef = useRef<HTMLInputElement | null>(null);
  const onOpenAccountsRef = useRef(onOpenAccounts);
  onOpenAccountsRef.current = onOpenAccounts;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getAutostart().then((on) => {
      if (!cancelled) setAutostartState(on);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (open && tab === "accounts") {
      onOpenAccountsRef.current();
    }
    if (open && tab === "security" && isHost && online) {
      void api<Project[]>(base, "/api/admin/projects").then(setAllServerProjects).catch(() => {});
    }
  }, [open, tab, isHost, online, base]);

  const toggleJoinProject = async (p: Project, join: boolean) => {
    setProjBusyKey(p.key);
    try {
      const updated = await api<Project>(base, `/api/projects/${encodeURIComponent(p.key)}/members`, {
        method: "PATCH",
        body: join ? { add: [meName] } : { remove: [meName] },
      });
      setAllServerProjects((xs) => xs.map((x) => (x.id === updated.id ? updated : x)));
      onOk(join ? `Đã tham gia dự án ${p.key}` : `Đã rời dự án ${p.key} (ẩn khỏi thanh bên)`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setProjBusyKey(null);
    }
  };

  if (!open) return null;

  const toggleAutostart = async () => {
    if (!inTauri || busy) return;
    const prev = autostart;
    const next = !prev;
    setAutostartState(next);
    setBusy(true);
    try {
      const actual = await setAutostart(next);
      setAutostartState(actual);
    } catch (e) {
      setAutostartState(prev);
      onError(`Không đổi được khởi động cùng Windows: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const pickUpdateFile = (file: File | null) => {
    setUpdFile(file);
    if (file) {
      const g = guessVersionFromName(file.name);
      if (g) setUpdVer(g);
    }
  };

  const publishUpdate = async () => {
    if (!updFile) { onError("Chọn file bộ cài (.exe) trước"); return; }
    const v = updVer.trim().replace(/^v/i, "");
    if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/.test(v)) {
      onError("Nhập đúng số phiên bản (VD: 0.10.1)");
      return;
    }
    setUpdPct(1);
    try {
      const saved = await uploadUpdatePackage(base, updFile, v, updNotes, setUpdPct);
      onRemoteUpdateChange(saved);
      setUpdFile(null);
      setUpdNotes("");
      if (fileInpRef.current) fileInpRef.current.value = "";
      onOk(`Đã nạp v${saved.version} và phát lệnh cập nhật tới các máy thành viên`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setUpdPct(null);
    }
  };

  const resendNotice = async () => {
    if (notifying) return;
    setNotifying(true);
    try {
      const r = await broadcastUpdateNotice(base);
      onRemoteUpdateChange(r.update);
      onOk(`Đã gửi lệnh cập nhật v${r.update.version} tới ${r.online} máy đang mở`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setNotifying(false);
    }
  };

  const submitChangePin = async () => {
    if (pinBusy) return;
    if (curPin.length < PIN_MIN || newPin.length < PIN_MIN) {
      onError(`Mã PIN gồm ${PIN_MIN}–${PIN_MAX} chữ số`);
      return;
    }
    if (newPin !== newPin2) {
      onError("Hai lần nhập PIN mới chưa khớp");
      return;
    }
    setPinBusy(true);
    try {
      await auth.changePin(base, { currentPin: curPin, newPin });
      setCurPin(""); setNewPin(""); setNewPin2("");
      onOk("Đã đổi mã PIN thành công (các thiết bị khác sẽ cần đăng nhập lại)");
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setPinBusy(false);
    }
  };

  const submitAddMember = async () => {
    const clean = addName.trim().replace(/\s+/g, " ");
    if (!clean || addBusy) return;
    const p = addPin.trim();
    if (p && (!/^\d+$/.test(p) || p.length < PIN_MIN || p.length > PIN_MAX)) {
      onError(`Mã PIN phải gồm ${PIN_MIN}–${PIN_MAX} chữ số (hoặc bỏ trống)`);
      return;
    }
    setAddBusy(true);
    try {
      await membersApi.add(base, clean, p || undefined, PERM_PRESETS.find((x) => x.key === addPreset)?.perms ?? DEFAULT_PERMS);
      setAddName(""); setAddPin("");
      await onRefreshMembers();
      onOk(p ? `Đã thêm ${clean} kèm mã PIN ban đầu` : `Đã thêm ${clean} (sẽ tự đặt PIN khi đăng nhập lần đầu)`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setAddBusy(false);
    }
  };

  const submitResetPin = async (memberName: string, clearPin = false) => {
    if (memBusy) return;
    const p = clearPin ? "" : resetPinVal.trim();
    if (!clearPin && (!/^\d+$/.test(p) || p.length < PIN_MIN || p.length > PIN_MAX)) {
      onError(`Mã PIN mới phải gồm ${PIN_MIN}–${PIN_MAX} chữ số`);
      return;
    }
    setMemBusy(true);
    try {
      await membersApi.setPin(base, memberName, clearPin ? {} : { pin: p });
      setEditPinFor(null); setResetPinVal("");
      await onRefreshMembers();
      onOk(clearPin ? `Đã xóa PIN của ${memberName} (người này sẽ tự đặt PIN mới)` : `Đã đặt PIN mới cho ${memberName}`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setMemBusy(false);
    }
  };

  const openPerms = (m: Member) => {
    setPermFor(m.name); setPermDraft(m.perms ?? []); setEditPinFor(null); setRmMember(null);
  };
  const togglePerm = (p: Permission) =>
    setPermDraft((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
  const savePerms = async (memberName: string) => {
    if (memBusy) return;
    setMemBusy(true);
    try {
      await membersApi.setPerms(base, memberName, permDraft);
      setPermFor(null);
      await onRefreshMembers();
      onOk(`Đã lưu quyền của ${memberName} (${permSummary(permDraft)})`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setMemBusy(false);
    }
  };

  const confirmRemoveMember = async (memberName: string) => {
    if (memBusy) return;
    setMemBusy(true);
    try {
      await membersApi.remove(base, memberName);
      setRmMember(null);
      await onRefreshMembers();
      onOk(`Đã xóa thành viên ${memberName} và thu hồi phiên đăng nhập`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setMemBusy(false);
    }
  };

  return (
    <div className="modal" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="set-modal" role="dialog" aria-modal="true" aria-label="Cài đặt">
        <div className="set-mhd">
          <div className="set-mhd-left">
            <IconSettings size={16} />
            <span className="set-mhd-title">Cài đặt</span>
          </div>
          <button type="button" className="xbtn" aria-label="Đóng cài đặt" onClick={onClose}>
            <IconClose size={15} />
          </button>
        </div>

        <div className="set-mbody">
          <nav className="set-nav" aria-label="Mục cài đặt">
            <button
              type="button"
              className={`set-nav-it ${tab === "general" ? "on" : ""}`}
              aria-current={tab === "general" ? "page" : undefined}
              onClick={() => onTabChange("general")}
            >
              <IconSettings size={15} />
              <span>Chung</span>
            </button>
            <button
              type="button"
              className={`set-nav-it ${tab === "security" ? "on" : ""}`}
              aria-current={tab === "security" ? "page" : undefined}
              onClick={() => onTabChange("security")}
            >
              <IconLock size={15} />
              <span>Bảo mật & PIN</span>
            </button>
            <button
              type="button"
              className={`set-nav-it ${tab === "accounts" ? "on" : ""}`}
              aria-current={tab === "accounts" ? "page" : undefined}
              onClick={() => onTabChange("accounts")}
            >
              <IconKey size={15} />
              <span>Tài khoản</span>
              {attentionLevel !== "ok" && (
                <i
                  className={`set-nav-dot ${attentionLevel}`}
                  aria-label={attentionLevel === "error" ? "Cần đăng nhập lại" : "Cần chú ý"}
                />
              )}
            </button>
          </nav>

          <section className="set-pane">
            {tab === "general" ? (
              <div className="set-gen">
                <div className="set-gen-hd">
                  <h3 className="set-pane-title">Chung</h3>
                  <div className="set-pane-sub">Tùy chọn vận hành ứng dụng trên máy này.</div>
                </div>
                <div className="set-card">
                  <div className={`set-row ${!inTauri ? "off" : ""}`}>
                    <div className="set-lbl">
                      <span>Khởi động cùng Windows</span>
                      {!inTauri && <span className="set-sub">Chỉ dùng trong app desktop</span>}
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autostart}
                      aria-label="Khởi động cùng Windows"
                      disabled={!inTauri || busy}
                      className={`sw ${autostart ? "on" : ""}`}
                      onClick={() => void toggleAutostart()}
                    >
                      <span className="sw-thumb" />
                    </button>
                  </div>

                  <div className="set-row">
                    <div className="set-lbl">
                      <span>Âm thanh thông báo</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={!muted}
                      aria-label="Âm thanh thông báo"
                      className={`sw ${!muted ? "on" : ""}`}
                      onClick={() => onToggleMuted(!muted)}
                    >
                      <span className="sw-thumb" />
                    </button>
                  </div>

                  <div className="set-row">
                    <div className="set-lbl">
                      <span>Popup thông báo</span>
                    </div>
                    <div className="row" style={{ gap: 10 }}>
                      <button type="button" className="btn2 chat-smbtn" onClick={onTestNotify}>
                        Thử thông báo
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={popupOn}
                        aria-label="Popup thông báo"
                        className={`sw ${popupOn ? "on" : ""}`}
                        onClick={() => onTogglePopup(!popupOn)}
                      >
                        <span className="sw-thumb" />
                      </button>
                    </div>
                  </div>
                </div>

                <div className="set-card upd-card">
                  <div className="upd-hd">
                    <div className="set-lbl">
                      <span>Cập nhật ứng dụng từ xa</span>
                    </div>
                    <span className="upd-ver-pill">Máy này: {myVersion ? `v${myVersion.replace(/^v/i, "")}` : "—"}</span>
                  </div>

                  <div className={`upd-status ${remoteUpdate ? "ready" : ""}`}>
                    {remoteUpdate ? (
                      <>
                        <span className="upd-dot" />
                        <div className="upd-st-body">
                          <div className="upd-st-line">
                            <b>Đang phát v{remoteUpdate.version}</b>
                            {remoteUpdate.packages && Object.keys(remoteUpdate.packages).length > 0 ? (
                              <span className="muted">
                                {" · "}
                                {(["win", "deb", "appimage"] as const)
                                  .filter((k) => remoteUpdate.packages?.[k])
                                  .map((k) => {
                                    const p = remoteUpdate.packages![k]!;
                                    const lbl = k === "win" ? "Windows" : k === "deb" ? "Linux .deb" : "Linux AppImage";
                                    return `${lbl} (${fmtMb(p.size)})`;
                                  })
                                  .join(" · ")}
                              </span>
                            ) : remoteUpdate.fileName ? (
                              <span className="muted"> · {remoteUpdate.fileName} ({fmtMb(remoteUpdate.size)})</span>
                            ) : (
                              <span className="muted"> · Chưa nạp file bộ cài (chỉ báo phiên bản mới)</span>
                            )}
                          </div>
                          {remoteUpdate.notes && <div className="set-sub">{remoteUpdate.notes}</div>}
                        </div>
                      </>
                    ) : (
                      <span className="set-sub">Trạm chủ chưa nạp bộ cài bản mới.</span>
                    )}
                  </div>

                  {isHost ? (
                    <div className="upd-form">
                      <div className="upd-file-row">
                        <input
                          ref={fileInpRef}
                          type="file"
                          accept=".exe,.deb,.AppImage"
                          className="upd-file-inp"
                          aria-label="Chọn file bộ cài bản mới"
                          onChange={(e) => pickUpdateFile(e.target.files?.[0] ?? null)}
                        />
                        <button
                          type="button"
                          className="btn2"
                          disabled={updPct !== null || !online}
                          onClick={() => fileInpRef.current?.click()}
                        >
                          <IconUpload size={14} />
                          {updFile ? updFile.name : "Chọn bộ cài (.exe / .deb / .AppImage)"}
                        </button>
                        {updFile && <span className="set-sub">{fmtMb(updFile.size)}</span>}
                      </div>

                      <div className="upd-fields">
                        <label className="upd-field upd-field-ver">
                          <span>Phiên bản</span>
                          <input
                            className="inp"
                            value={updVer}
                            disabled={updPct !== null}
                            placeholder="VD: 0.10.1"
                            onChange={(e) => setUpdVer(e.target.value)}
                          />
                        </label>
                        <label className="upd-field grow">
                          <span>Ghi chú</span>
                          <input
                            className="inp"
                            value={updNotes}
                            disabled={updPct !== null}
                            placeholder="VD: Sửa lỗi chat nhóm, thêm import Excel"
                            maxLength={300}
                            onChange={(e) => setUpdNotes(e.target.value)}
                          />
                        </label>
                      </div>

                      {updPct !== null && (
                        <div className="upd-prog" role="progressbar" aria-valuenow={updPct} aria-valuemin={0} aria-valuemax={100}>
                          <div className="upd-prog-bar" style={{ width: `${updPct}%` }} />
                          <span className="upd-prog-lbl">Đang nạp bộ cài… {updPct}%</span>
                        </div>
                      )}

                      <div className="upd-actions">
                        <button
                          type="button"
                          className="btnp"
                          disabled={!online || !updFile || !updVer.trim() || updPct !== null}
                          onClick={() => void publishUpdate()}
                        >
                          {updPct !== null ? `Đang nạp (${updPct}%)…` : "Nạp bộ cài & gửi lệnh cập nhật"}
                        </button>
                        {remoteUpdate && (
                          <button
                            type="button"
                            className="btn2"
                            disabled={!online || notifying || updPct !== null}
                            onClick={() => void resendNotice()}
                          >
                            {notifying ? "Đang gửi…" : "Gửi lại lệnh cập nhật tới các máy"}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="upd-actions">
                      {remoteUpdate && updateAvailable ? (
                        <button
                          type="button"
                          className="btnp"
                          disabled={!online || updatingApp}
                          onClick={() => void onInstallUpdate()}
                        >
                          {updatingApp ? "Đang tải & cài đặt…" : `Cập nhật ngay lên v${remoteUpdate.version}`}
                        </button>
                      ) : remoteUpdate ? (
                        <>
                          <span className="upd-ok-lbl">Đã dùng bản mới nhất</span>
                          <button
                            type="button"
                            className="btn2"
                            disabled={!online || updatingApp}
                            onClick={() => void onInstallUpdate()}
                          >
                            {updatingApp ? "Đang tải…" : `Cài lại v${remoteUpdate.version}`}
                          </button>
                        </>
                      ) : (
                        <span className="set-sub">Chưa có bản mới.</span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : tab === "security" ? (
              <div className="set-gen">
                <div className="set-gen-hd">
                  <h3 className="set-pane-title">Bảo mật & PIN</h3>
                  <div className="set-pane-sub">Đổi mã PIN cá nhân, đăng xuất và quản lý thành viên trên trạm chủ.</div>
                </div>

                <div className="set-card pin-sec-card">
                  <div className="upd-hd">
                    <div className="set-lbl">
                      <span>Mã PIN của bạn ({meName})</span>
                      <span className="set-sub">Dùng chung cho đăng nhập app và Git push/pull.</span>
                    </div>
                    <button type="button" className="btn2 chat-smbtn" onClick={() => void onLogout()}>
                      <IconLogOut size={13} />Đăng xuất
                    </button>
                  </div>
                  <div className="pin-sec-grid">
                    <label className="upd-field">
                      <span>PIN hiện tại</span>
                      <input
                        className="inp"
                        type="password"
                        inputMode="numeric"
                        maxLength={PIN_MAX}
                        value={curPin}
                        disabled={pinBusy || !online}
                        placeholder="••••"
                        onChange={(e) => setCurPin(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
                      />
                    </label>
                    <label className="upd-field">
                      <span>PIN mới ({PIN_MIN}–{PIN_MAX} số)</span>
                      <input
                        className="inp"
                        type="password"
                        inputMode="numeric"
                        maxLength={PIN_MAX}
                        value={newPin}
                        disabled={pinBusy || !online}
                        placeholder="••••"
                        onChange={(e) => setNewPin(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
                      />
                    </label>
                    <label className="upd-field">
                      <span>Nhập lại PIN mới</span>
                      <input
                        className="inp"
                        type="password"
                        inputMode="numeric"
                        maxLength={PIN_MAX}
                        value={newPin2}
                        disabled={pinBusy || !online}
                        placeholder="••••"
                        onChange={(e) => setNewPin2(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
                        onKeyDown={(e) => { if (e.key === "Enter") void submitChangePin(); }}
                      />
                    </label>
                  </div>
                  <div className="upd-actions">
                    <button
                      type="button"
                      className="btnp"
                      disabled={!online || pinBusy || curPin.length < PIN_MIN || newPin.length < PIN_MIN || newPin2.length < PIN_MIN}
                      onClick={() => void submitChangePin()}
                    >
                      {pinBusy ? "Đang lưu…" : "Đổi mã PIN"}
                    </button>
                  </div>
                </div>

                {!isHost && (
                  <div className="set-card pin-sec-card">
                    <div className="set-lbl">
                      <span>Quyền của bạn</span>
                      <span className="set-sub">Trạm chủ cấp. Thiếu quyền thì nhờ trạm chủ tích thêm.</span>
                    </div>
                    <div className="perm-mine">
                      {PERMISSIONS.map((x) => (
                        <span key={x.key} className={`perm-chip ${can(x.key) ? "on" : ""}`}>
                          {can(x.key) ? "✓" : "—"} {x.group}: {x.label}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {isHost && (
                  <div className="set-card pin-sec-card">
                    <div className="upd-hd">
                      <div className="set-lbl">
                        <span>Thành viên, PIN & quyền ({membersList.length})</span>
                        <span className="set-sub">Chỉ máy trạm chủ mới được thêm, xóa thành viên, đặt lại PIN và tích quyền.</span>
                      </div>
                    </div>

                    <div className="pin-add-row">
                      <input
                        className="inp grow"
                        value={addName}
                        maxLength={60}
                        disabled={!online || addBusy}
                        placeholder="Tên thành viên mới (VD: An)…"
                        onChange={(e) => setAddName(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") void submitAddMember(); }}
                      />
                      <input
                        className="inp pin-add-pin"
                        type="password"
                        inputMode="numeric"
                        maxLength={PIN_MAX}
                        value={addPin}
                        disabled={!online || addBusy}
                        placeholder="PIN ban đầu (tùy chọn)"
                        onChange={(e) => setAddPin(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
                        onKeyDown={(e) => { if (e.key === "Enter") void submitAddMember(); }}
                      />
                      <select
                        className="inp pin-add-role"
                        aria-label="Quyền ban đầu"
                        value={addPreset}
                        disabled={!online || addBusy}
                        onChange={(e) => setAddPreset(e.target.value)}
                      >
                        {PERM_PRESETS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                      </select>
                      <button
                        type="button"
                        className="btnp"
                        disabled={!online || addBusy || !addName.trim()}
                        onClick={() => void submitAddMember()}
                      >
                        <IconPlus size={14} />Thêm
                      </button>
                    </div>

                    <div className="pin-mem-list">
                      {membersList.map((m) => {
                        const isMe = m.name.toLowerCase() === meName.toLowerCase();
                        const isOn = isMe || m.online || onlineUsers.has(m.name);
                        const editing = editPinFor === m.name;
                        const confirmingRm = rmMember === m.name;
                        const permOpen = permFor === m.name;
                        return (
                          <div key={m.name} className={`pin-mem-item ${permOpen ? "open" : ""}`}>
                          <div className="pin-mem-row">
                            <span className="chat-avwrap">
                              <span className="av sm" style={avatarStyle(m.name)}>{initials(m.name)}</span>
                              <i className={`chat-presence ${isOn ? "on" : ""}`} />
                            </span>
                            <div className="grow ell">
                              <b>{m.name}</b>{isMe && <span className="muted sm"> (bạn)</span>}
                              <div className="sm">
                                {m.hasPin
                                  ? <span className="pin-badge ok">Đã đặt PIN</span>
                                  : <span className="pin-badge warn">Chưa đặt PIN</span>}
                                <span className="perm-badge">{permSummary(m.perms ?? [])}</span>
                              </div>
                            </div>

                            {editing ? (
                              <div className="row" style={{ gap: 6 }}>
                                <input
                                  className="inp pin-inline-inp"
                                  type="password"
                                  inputMode="numeric"
                                  maxLength={PIN_MAX}
                                  autoFocus
                                  value={resetPinVal}
                                  disabled={memBusy}
                                  placeholder={`${PIN_MIN}–${PIN_MAX} số`}
                                  onChange={(e) => setResetPinVal(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") void submitResetPin(m.name, false);
                                    if (e.key === "Escape") { setEditPinFor(null); setResetPinVal(""); }
                                  }}
                                />
                                <button type="button" className="btnp chat-xsbtn" disabled={memBusy || resetPinVal.length < PIN_MIN} onClick={() => void submitResetPin(m.name, false)}>
                                  Lưu
                                </button>
                                <button type="button" className="btn2 chat-xsbtn" disabled={memBusy} onClick={() => void submitResetPin(m.name, true)} title="Xóa PIN để người này tự đặt PIN mới">
                                  Xóa PIN
                                </button>
                                <button type="button" className="btn2 chat-xsbtn" disabled={memBusy} onClick={() => { setEditPinFor(null); setResetPinVal(""); }}>
                                  Hủy
                                </button>
                              </div>
                            ) : confirmingRm ? (
                              <div className="row" style={{ gap: 6 }}>
                                <button type="button" className="btnbad chat-xsbtn" disabled={memBusy} onClick={() => void confirmRemoveMember(m.name)}>
                                  Xác nhận xóa
                                </button>
                                <button type="button" className="btn2 chat-xsbtn" disabled={memBusy} onClick={() => setRmMember(null)}>
                                  Hủy
                                </button>
                              </div>
                            ) : (
                              <div className="row" style={{ gap: 6 }}>
                                <button
                                  type="button"
                                  className={`btn2 chat-xsbtn ${permOpen ? "on" : ""}`}
                                  disabled={!online || memBusy}
                                  aria-expanded={permOpen}
                                  onClick={() => (permOpen ? setPermFor(null) : openPerms(m))}
                                >
                                  Quyền
                                </button>
                                <button
                                  type="button"
                                  className="btn2 chat-xsbtn"
                                  disabled={!online}
                                  onClick={() => { setEditPinFor(m.name); setResetPinVal(""); setRmMember(null); setPermFor(null); }}
                                >
                                  {m.hasPin ? "Đặt lại PIN" : "Cấp PIN"}
                                </button>
                                {!isMe && (
                                  <button
                                    type="button"
                                    className="xbtn"
                                    disabled={!online}
                                    aria-label={`Xóa thành viên ${m.name}`}
                                    title={`Xóa ${m.name} khỏi hệ thống`}
                                    onClick={() => { setRmMember(m.name); setEditPinFor(null); setPermFor(null); }}
                                  >
                                    <IconClose size={13} />
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                          {permOpen && (
                            <div className="perm-panel" role="group" aria-label={`Quyền của ${m.name}`}>
                              <div className="perm-presets">
                                {PERM_PRESETS.map((x) => (
                                  <button
                                    key={x.key}
                                    type="button"
                                    className={`btn2 chat-xsbtn ${samePerms(permDraft, x.perms) ? "on" : ""}`}
                                    disabled={memBusy}
                                    onClick={() => setPermDraft([...x.perms])}
                                  >
                                    {x.label}
                                  </button>
                                ))}
                                {isMe && isHost && <span className="muted sm">Trên máy trạm chủ bạn luôn đủ quyền</span>}
                              </div>
                              <div className="perm-grid">
                                {PERM_GROUPS.map((g) => (
                                  <div key={g} className="perm-group">
                                    <div className="perm-gname">{g}</div>
                                    {PERMISSIONS.filter((x) => x.group === g).map((x) => (
                                      <label key={x.key} className="perm-check">
                                        <input
                                          type="checkbox"
                                          checked={permDraft.includes(x.key)}
                                          disabled={memBusy}
                                          onChange={() => togglePerm(x.key)}
                                        />
                                        <span>{x.label}</span>
                                      </label>
                                    ))}
                                  </div>
                                ))}
                              </div>
                              <div className="row perm-actions">
                                <button type="button" className="btnp chat-xsbtn" disabled={memBusy || samePerms(permDraft, m.perms ?? [])} onClick={() => void savePerms(m.name)}>
                                  Lưu quyền
                                </button>
                                <button type="button" className="btn2 chat-xsbtn" disabled={memBusy} onClick={() => setPermFor(null)}>
                                  Hủy
                                </button>
                              </div>
                            </div>
                          )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {isHost && allServerProjects.length > 0 && (
                  <div className="set-card pin-sec-card">
                    <div className="set-row">
                      <div className="set-lbl">
                        <span>Tất cả dự án trên máy chủ ({allServerProjects.length})</span>
                        <span className="set-sub">Bạn chỉ thấy dự án mình tham gia ở thanh bên. Quản trị có thể tham gia lại hoặc rời dự án bất kỳ tại đây.</span>
                      </div>
                    </div>
                    <div className="pin-mem-list">
                      {allServerProjects.map((p) => {
                        const joined = p.members.some((n) => n.trim().toLowerCase() === meName.trim().toLowerCase());
                        const busy = projBusyKey === p.key;
                        return (
                          <div key={p.id} className="pin-mem-row">
                            <div className="pin-mem-info">
                              <div className="pin-mem-name">
                                <b>{p.name}</b>
                                <span className="key sm">{p.key}</span>
                                <span className={`pin-badge ${joined ? "ok" : ""}`}>
                                  {joined ? "Đang tham gia" : p.members.length === 0 ? "Chưa phân công" : "Không tham gia"}
                                </span>
                              </div>
                              <div className="set-sub">
                                Thành viên: {p.members.length > 0 ? p.members.join(", ") : "chưa có ai"}
                              </div>
                            </div>
                            <button
                              type="button"
                              className={joined ? "btn2 chat-xsbtn" : "btnp chat-xsbtn"}
                              disabled={busy || !online}
                              onClick={() => void toggleJoinProject(p, !joined)}
                            >
                              {busy ? "…" : joined ? "Rời dự án" : "+ Tham gia"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <AccountsView
                base={base}
                rows={rows}
                gmail={gmail}
                google={google}
                online={online}
                checkingAll={checkingAll}
                onCheckAll={onCheckAll}
                onGmailChange={onGmailChange}
                onGoogleChange={onGoogleChange}
                onGoogleConfig={onGoogleConfig}
                onGoogleConnect={onGoogleConnect}
                onGoogleDisconnect={onGoogleDisconnect}
                onError={onError}
                onOk={onOk}
              />
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
