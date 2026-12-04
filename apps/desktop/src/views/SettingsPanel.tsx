import { useEffect, useRef, useState } from "react";
import { getAutostart, inTauri, setAutostart } from "../api";
import { IconClose, IconSettings } from "../icons";

export function SettingsPanel({
  muted, onToggleMuted, onError,
}: {
  muted: boolean;
  onToggleMuted: (muted: boolean) => void;
  onError: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [autostart, setAutostartState] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getAutostart().then((on) => {
      if (!cancelled) setAutostartState(on);
    });
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); setOpen(false); }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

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
    <div className="set-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`set-btn ${open ? "on" : ""}`}
        aria-label="Cài đặt"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Cài đặt"
        onClick={() => setOpen((v) => !v)}
      >
        <IconSettings size={15} />
      </button>

      {open && (
        <div className="set-pop" role="dialog" aria-label="Cài đặt">
          <div className="set-hd">
            <span className="set-hd-title">Cài đặt</span>
            <button type="button" className="xbtn sm" aria-label="Đóng cài đặt" onClick={() => setOpen(false)}>
              <IconClose size={14} />
            </button>
          </div>

          <div className="set-body">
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
                onClick={toggleAutostart}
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
          </div>
        </div>
      )}
    </div>
  );
}
