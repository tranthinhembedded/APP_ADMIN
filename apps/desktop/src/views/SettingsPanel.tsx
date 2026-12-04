import { useEffect, useRef, useState } from "react";
import type { GmailAccount, GoogleClientConfig, GoogleStatus } from "@app/shared";
import type { AccountRow } from "../accounts";
import { getAutostart, inTauri, setAutostart } from "../api";
import { IconClose, IconKey, IconSettings } from "../icons";
import { AccountsView } from "./AccountsView";

export type SettingsTab = "general" | "accounts";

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
  }, [open, tab]);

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
                      <span>Popup thông báo (góc màn hình & Windows)</span>
                      <span className="set-sub">Hiện thẻ nổi khi có tin nhắn, nhắc tên hoặc giao việc mới</span>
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
