import { useCallback, useEffect, useRef, useState } from "react";
import { PIN_MAX, PIN_MIN, type AuthMe, type AuthSession } from "@app/shared";
import { ApiError, auth, type MachineConfig } from "../api";
import { IconCoreDeskLogo, IconLock } from "../icons";

type Mode = "probing" | "pin" | "setup" | "unknown";

/** Màn hình khóa PIN: tự nhận diện cần nhập PIN, đặt PIN lần đầu, hay tài khoản chưa được trạm chủ tạo. */
export function PinGate({
  cfg,
  base,
  reason,
  serverReady,
  hostErr,
  onSuccess,
  onSwitchMachine,
}: {
  cfg: MachineConfig;
  base: string;
  reason: string;
  serverReady: boolean;
  hostErr: string | null;
  onSuccess: (session: AuthSession) => void;
  onSwitchMachine: () => void;
}) {
  const [name, setName] = useState(cfg.userName.trim());
  const [mode, setMode] = useState<Mode>("probing");
  const [pin, setPin] = useState("");
  const [pin2, setPin2] = useState("");
  const [err, setErr] = useState<string>(reason);
  const [busy, setBusy] = useState(false);
  const [lockSec, setLockSec] = useState(0);
  const pinRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (reason) setErr(reason);
  }, [reason]);

  useEffect(() => {
    if (lockSec <= 0) return;
    const t = window.setInterval(() => setLockSec((s) => (s > 1 ? s - 1 : 0)), 1000);
    return () => window.clearInterval(t);
  }, [lockSec]);

  const probe = useCallback(async (targetName: string, keepErr = false) => {
    const clean = targetName.trim();
    if (!clean) {
      setMode("unknown");
      setErr("Nhập tên tài khoản để tiếp tục.");
      return;
    }
    setMode("probing");
    if (!keepErr) setErr("");
    setPin("");
    setPin2("");
    try {
      const s = await auth.login(base, { name: clean });
      onSuccess(s);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.reason === "need_pin") {
          setMode("pin");
          if (!keepErr) setErr("");
          window.setTimeout(() => pinRef.current?.focus(), 30);
          return;
        }
        if (e.reason === "need_setup") {
          setMode("setup");
          if (!keepErr) setErr("");
          window.setTimeout(() => pinRef.current?.focus(), 30);
          return;
        }
        if (e.reason === "unknown_member") {
          setMode("unknown");
          setErr(e.message || "Tài khoản chưa được trạm chủ tạo hoặc đã bị xóa.");
          return;
        }
        if (e.reason === "locked") {
          setMode("pin");
          setLockSec(e.detail?.retryAfterSec ?? 60);
          setErr(e.message);
          return;
        }
      }
      setMode("pin");
      setErr((e as Error).message || "Không kết nối được trạm chủ");
    }
  }, [base, onSuccess]);

  useEffect(() => {
    if (!serverReady) return;
    void probe(cfg.userName, Boolean(reason));
  }, [serverReady, cfg.userName, probe]); // eslint-disable-line react-hooks/exhaustive-deps

  const submitPin = async () => {
    if (busy || lockSec > 0) return;
    const cleanName = name.trim();
    const cleanPin = pin.trim();
    if (!cleanName) { setErr("Nhập tên tài khoản"); return; }
    if (!/^\d+$/.test(cleanPin) || cleanPin.length < PIN_MIN || cleanPin.length > PIN_MAX) {
      setErr(`Mã PIN gồm ${PIN_MIN}–${PIN_MAX} chữ số`);
      return;
    }
    if (mode === "setup" && cleanPin !== pin2.trim()) {
      setErr("Hai lần nhập mã PIN chưa khớp");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      const s = await auth.login(base, {
        name: cleanName,
        pin: cleanPin,
        setupPin: mode === "setup",
      });
      onSuccess(s);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.reason === "wrong_pin") {
          const left = e.detail?.triesLeft;
          setErr(left != null ? `Sai mã PIN (còn ${left} lần thử)` : e.message);
          setPin("");
          window.setTimeout(() => pinRef.current?.focus(), 30);
        } else if (e.reason === "locked") {
          setLockSec(e.detail?.retryAfterSec ?? 60);
          setErr(e.message);
          setPin("");
        } else if (e.reason === "need_setup") {
          setMode("setup");
          setErr("Tài khoản chưa có PIN, hãy đặt mã PIN mới.");
        } else if (e.reason === "need_pin") {
          setMode("pin");
          setErr("Tài khoản đã có PIN, hãy nhập mã PIN.");
        } else if (e.reason === "unknown_member") {
          setMode("unknown");
          setErr(e.message);
        } else {
          setErr(e.message);
        }
      } else {
        setErr((e as Error).message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pin-wrap">
      <div className="pin-card" role="dialog" aria-label="Đăng nhập CoreDesk">
        <div className="pin-head">
          <span className="logo"><IconCoreDeskLogo size={32} /></span>
          <div>
            <div className="pin-brand">Core<span>Desk</span></div>
            <div className="muted sm">
              {cfg.role === "host" ? "Trạm chủ · máy này" : `Trạm chủ · ${cfg.hostAddress}`}
            </div>
          </div>
        </div>

        {!serverReady ? (
          <div className="pin-wait">
            <div className="pin-wait-title">
              {hostErr ? "Không khởi động được trạm chủ" : "Đang kết nối tới trạm chủ…"}
            </div>
            <div className="muted sm">
              {hostErr ?? (cfg.role === "host" ? "Đợi máy chủ nội bộ khởi chạy trong giây lát." : `Kiểm tra máy trạm chủ (${cfg.hostAddress}) đang mở CoreDesk.`)}
            </div>
            <button type="button" className="btn2" onClick={onSwitchMachine}>Đổi cấu hình máy</button>
          </div>
        ) : mode === "probing" ? (
          <div className="pin-wait">
            <div className="pin-wait-title">Đang kiểm tra tài khoản…</div>
          </div>
        ) : (
          <div className="pin-form">
            <div className="pin-title">
              <IconLock size={16} />
              <span>
                {mode === "setup"
                  ? "Đặt mã PIN lần đầu"
                  : mode === "unknown"
                    ? "Tài khoản chưa được cấp quyền"
                    : "Nhập mã PIN để vào làm việc"}
              </span>
            </div>

            {mode === "setup" && (
              <p className="muted sm">
                Tài khoản <b>{name}</b> chưa đặt mã PIN. Tạo mã PIN từ {PIN_MIN}–{PIN_MAX} chữ số để bảo vệ tin nhắn riêng và dữ liệu dự án.
              </p>
            )}

            <label className="pin-lbl">
              <span>Tên tài khoản</span>
              <div className="row" style={{ gap: 6 }}>
                <input
                  className="inp grow"
                  value={name}
                  disabled={busy}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && mode === "unknown") void probe(name);
                  }}
                />
                {name.trim().toLowerCase() !== cfg.userName.trim().toLowerCase() || mode === "unknown" ? (
                  <button type="button" className="btn2" disabled={busy || !name.trim()} onClick={() => void probe(name)}>
                    Kiểm tra
                  </button>
                ) : null}
              </div>
            </label>

            {mode !== "unknown" && (
              <>
                <label className="pin-lbl">
                  <span>{mode === "setup" ? `Mã PIN mới (${PIN_MIN}–${PIN_MAX} chữ số)` : "Mã PIN"}</span>
                  <input
                    ref={pinRef}
                    className="inp pin-inp"
                    type="password"
                    inputMode="numeric"
                    autoComplete={mode === "setup" ? "new-password" : "current-password"}
                    maxLength={PIN_MAX}
                    value={pin}
                    disabled={busy || lockSec > 0}
                    placeholder="••••"
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
                    onKeyDown={(e) => { if (e.key === "Enter") void submitPin(); }}
                  />
                </label>

                {mode === "setup" && (
                  <label className="pin-lbl">
                    <span>Nhập lại mã PIN</span>
                    <input
                      className="inp pin-inp"
                      type="password"
                      inputMode="numeric"
                      autoComplete="new-password"
                      maxLength={PIN_MAX}
                      value={pin2}
                      disabled={busy}
                      placeholder="••••"
                      onChange={(e) => setPin2(e.target.value.replace(/\D/g, "").slice(0, PIN_MAX))}
                      onKeyDown={(e) => { if (e.key === "Enter") void submitPin(); }}
                    />
                  </label>
                )}
              </>
            )}

            {err && (
              <div className="pin-err" role="alert">
                {err}
                {lockSec > 0 ? ` (${lockSec}s)` : ""}
              </div>
            )}

            {mode !== "unknown" ? (
              <button
                type="button"
                className="btnp big"
                disabled={busy || lockSec > 0 || pin.length < PIN_MIN || (mode === "setup" && pin2.length < PIN_MIN)}
                onClick={() => void submitPin()}
              >
                {busy
                  ? "Đang xác thực…"
                  : mode === "setup"
                    ? "Lưu mã PIN & vào làm việc"
                    : "Đăng nhập"}
              </button>
            ) : (
              <p className="muted sm">
                Liên hệ trạm chủ để thêm tên của bạn trong <b>Cài đặt → Bảo mật & PIN</b>, sau đó bấm <b>Kiểm tra</b>.
              </p>
            )}

            <div className="pin-foot">
              <button type="button" className="link sm" onClick={onSwitchMachine}>
                Đổi trạm chủ / thiết lập lại máy
              </button>
              {mode === "pin" && (
                <span className="muted sm">Quên PIN? Nhờ trạm chủ đặt lại</span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export type AuthCheckState = { state: "checking" } | { state: "locked"; reason: string } | { state: "ready"; session: AuthMe };
