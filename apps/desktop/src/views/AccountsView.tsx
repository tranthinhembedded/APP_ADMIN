import { Fragment, useState } from "react";
import type { GmailAccount, GoogleClientConfig, GoogleStatus } from "@app/shared";
import { vnDateTime, type AccountKind, type AccountRow } from "../accounts";
import { googleCheck } from "../api";
import { checkGmail, connectGmail, disconnectGmail } from "../gmail";
import { IconRefresh } from "../icons";

function fmtDaysLeft(daysLeft: number | null): string | null {
  if (daysLeft === null) return null;
  if (daysLeft < 0) return "đã hết hạn";
  if (daysLeft === 0) return "còn dưới 1 ngày";
  return `còn ${daysLeft} ngày`;
}

export function AccountsView({
  base,
  rows,
  gmail,
  google,
  online,
  checkingAll,
  onCheckAll,
  onGmailChange,
  onGoogleChange,
  onGoogleConfig,
  onGoogleConnect,
  onGoogleDisconnect,
  onError,
  onOk,
}: {
  base: string;
  rows: AccountRow[];
  gmail: GmailAccount | null;
  google: GoogleStatus | null;
  online: boolean;
  checkingAll: boolean;
  onCheckAll: () => Promise<void>;
  onGmailChange: (acc: GmailAccount | null) => void;
  onGoogleChange: (g: GoogleStatus) => void;
  onGoogleConfig: (gcfg: GoogleClientConfig) => Promise<boolean>;
  onGoogleConnect: () => Promise<void>;
  onGoogleDisconnect: () => Promise<boolean>;
  onError: (msg: string) => void;
  onOk: (msg: string) => void;
}) {
  const [checkingRow, setCheckingRow] = useState<AccountKind | null>(null);
  const [gmailBusy, setGmailBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [confirmKind, setConfirmKind] = useState<"gmail" | "google" | null>(null);
  const [editOAuth, setEditOAuth] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");

  const canCheckAny = online && (!!gmail || !!google?.connected);

  const handleConnectGmail = async () => {
    if (gmailBusy) return;
    setConfirmKind(null);
    setGmailBusy(true);
    try {
      const acc = await connectGmail(base);
      onGmailChange(acc);
      onOk(`Đã kết nối Gmail ${acc.email}`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setGmailBusy(false);
    }
  };

  const handleDisconnectGmail = async () => {
    if (gmailBusy) return;
    setGmailBusy(true);
    try {
      await disconnectGmail(base);
      onGmailChange(null);
      setConfirmKind(null);
      onOk("Đã ngắt kết nối Gmail");
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setGmailBusy(false);
    }
  };

  const handleCheckGmail = async () => {
    if (checkingRow || checkingAll || !online) return;
    setCheckingRow("gmail");
    try {
      const res = await checkGmail(base);
      if (res?.ok) onOk("Gmail đang dùng bình thường");
      else if (res?.error) onError(res.error);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setCheckingRow(null);
    }
  };

  const handleCheckGoogle = async () => {
    if (checkingRow || checkingAll || !online) return;
    setCheckingRow("google");
    try {
      const next = await googleCheck(base);
      onGoogleChange(next);
      if (next.connected && !next.error) onOk("Google trạm chủ đang dùng bình thường");
      else if (next.error) onError(next.error);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setCheckingRow(null);
    }
  };

  const handleConnectGoogle = async () => {
    if (googleBusy) return;
    setConfirmKind(null);
    setGoogleBusy(true);
    try {
      await onGoogleConnect();
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    if (googleBusy) return;
    setGoogleBusy(true);
    try {
      if (await onGoogleDisconnect()) setConfirmKind(null);
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleSaveOAuth = async () => {
    if (!clientId.trim() || !clientSecret.trim() || googleBusy) return;
    setGoogleBusy(true);
    try {
      if (await onGoogleConfig({ clientId: clientId.trim(), clientSecret: clientSecret.trim() })) {
        setEditOAuth(false);
        setClientSecret("");
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const renderExpiry = (row: AccountRow) => {
    if (row.expiresAt) {
      const sub = fmtDaysLeft(row.daysLeft);
      return (
        <div className="acc-exp">
          <span className="num">{vnDateTime(row.expiresAt)}</span>
          {sub && (
            <span className={`acc-exp-sub ${row.level === "error" || row.level === "warn" ? `lv-${row.level}` : ""}`}>
              {sub}
            </span>
          )}
        </div>
      );
    }
    if (row.kind !== "app" && !row.connectedAt) {
      return <span className="acc-dash">–</span>;
    }
    return <span className="acc-noexp">Không hết hạn</span>;
  };

  const renderActions = (row: AccountRow) => {
    if (row.kind === "app") return null;

    if (row.kind === "gmail") {
      const isChecking = checkingRow === "gmail" || (checkingAll && !!gmail);
      const needsConnect = row.level === "off" || row.level === "error";
      if (needsConnect) {
        return (
          <div className="acc-acts">
            <button
              type="button"
              className="btnp acc-btn"
              disabled={gmailBusy || !online}
              onClick={() => void handleConnectGmail()}
            >
              {gmailBusy ? "Đang chờ Google…" : "KẾT NỐI GMAIL"}
            </button>
          </div>
        );
      }
      return (
        <div className="acc-acts">
          <button
            type="button"
            className="btn2 acc-btn"
            disabled={isChecking || gmailBusy || !online}
            onClick={() => void handleCheckGmail()}
          >
            {isChecking ? "Đang kiểm…" : "KIỂM TRA"}
          </button>
          <button
            type="button"
            className="btnbad acc-btn"
            disabled={gmailBusy || isChecking}
            onClick={() => setConfirmKind((k) => (k === "gmail" ? null : "gmail"))}
          >
            NGẮT
          </button>
        </div>
      );
    }

    // row.kind === "google"
    const isChecking = checkingRow === "google" || (checkingAll && !!google?.connected);
    if (!row.canManage) {
      return (
        <div className="acc-acts stack">
          <button
            type="button"
            className="btn2 acc-btn"
            disabled={isChecking || !online}
            onClick={() => void handleCheckGoogle()}
          >
            {isChecking ? "Đang kiểm…" : "KIỂM TRA"}
          </button>
          <span className="acc-host-note">Chỉ trạm chủ kết nối được</span>
        </div>
      );
    }

    if (!google) {
      return (
        <div className="acc-acts">
          <button type="button" className="btn2 acc-btn" disabled>
            KIỂM TRA
          </button>
        </div>
      );
    }

    if (!google.configured) {
      return (
        <div className="acc-acts">
          <button
            type="button"
            className="btnp acc-btn"
            disabled={googleBusy || !online}
            onClick={() => setEditOAuth((v) => !v)}
          >
            CẤU HÌNH
          </button>
        </div>
      );
    }

    if (!google.connected) {
      return (
        <div className="acc-acts">
          <button
            type="button"
            className="btnp acc-btn"
            disabled={googleBusy || !online}
            onClick={() => void handleConnectGoogle()}
          >
            {googleBusy ? "Đang mở…" : row.level === "error" ? "KẾT NỐI LẠI" : "KẾT NỐI"}
          </button>
        </div>
      );
    }

    return (
      <div className="acc-acts">
        {(row.level === "error" || row.level === "warn") && (
          <button
            type="button"
            className="btnp acc-btn"
            disabled={googleBusy || isChecking || !online}
            onClick={() => void handleConnectGoogle()}
          >
            {googleBusy ? "Đang mở…" : "KẾT NỐI LẠI"}
          </button>
        )}
        <button
          type="button"
          className="btn2 acc-btn"
          disabled={isChecking || googleBusy || !online}
          onClick={() => void handleCheckGoogle()}
        >
          {isChecking ? "Đang kiểm…" : "KIỂM TRA"}
        </button>
        <button
          type="button"
          className="btnbad acc-btn"
          disabled={googleBusy || isChecking || !online}
          onClick={() => setConfirmKind((k) => (k === "google" ? null : "google"))}
        >
          NGẮT
        </button>
      </div>
    );
  };

  return (
    <div className="acc-view">
      <div className="acc-hd">
        <div>
          <h3 className="set-pane-title">Tài khoản</h3>
          <div className="set-pane-sub">Trạng thái tài khoản đang dùng trên máy này và trạm chủ.</div>
        </div>
        <button
          type="button"
          className="btn2 acc-checkall"
          disabled={!canCheckAny || checkingAll || checkingRow !== null}
          onClick={() => void onCheckAll()}
        >
          <IconRefresh size={14} className={checkingAll ? "spin" : ""} />
          {checkingAll ? "Đang kiểm…" : "KIỂM TRA"}
        </button>
      </div>

      <div className="acc-tbl-wrap">
        <table className="acc-tbl">
          <colgroup>
            <col className="acc-c-kind" />
            <col className="acc-c-who" />
            <col className="acc-c-where" />
            <col className="acc-c-status" />
            <col className="acc-c-conn" />
            <col className="acc-c-exp" />
            <col className="acc-c-chk" />
            <col className="acc-c-act" />
          </colgroup>
          <thead>
            <tr>
              <th>Loại</th>
              <th>Email / Tên</th>
              <th>Ở đâu</th>
              <th>Trạng thái</th>
              <th>Kết nối lúc</th>
              <th>Hết hạn</th>
              <th>Kiểm tra lần cuối</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const showErr = !!row.error;
              const showConfirm = confirmKind === row.kind;
              const showOAuth = row.kind === "google" && row.canManage && editOAuth;
              const hasSub = showErr || showConfirm || showOAuth;
              return (
                <Fragment key={row.kind}>
                  <tr className={`acc-row ${hasSub ? "has-sub" : ""}`}>
                    <td>
                      <div className="acc-label">{row.label}</div>
                      <div className="acc-use">{row.use}</div>
                    </td>
                    <td>
                      {row.who ? <span className="acc-who" title={row.who}>{row.who}</span> : <span className="acc-dash">–</span>}
                    </td>
                    <td>
                      <span className="acc-where">{row.where}</span>
                    </td>
                    <td>
                      <span className={`acc-st lv-${row.level}`}>
                        <i className="acc-dot" aria-hidden="true" />
                        <span>{row.status}</span>
                      </span>
                    </td>
                    <td className="num">
                      {row.connectedAt ? vnDateTime(row.connectedAt) : <span className="acc-dash">–</span>}
                    </td>
                    <td>{renderExpiry(row)}</td>
                    <td className="num">
                      {row.checkedAt ? vnDateTime(row.checkedAt) : <span className="acc-dash">–</span>}
                    </td>
                    <td>{renderActions(row)}</td>
                  </tr>

                  {showErr && (
                    <tr className={`acc-subrow acc-err-row lv-${row.level === "warn" ? "warn" : "error"} ${showConfirm || showOAuth ? "has-sub" : ""}`}>
                      <td colSpan={8}>
                        <div className="acc-err-box">
                          <span className="acc-err-lbl">Lý do:</span> {row.error}
                        </div>
                      </td>
                    </tr>
                  )}

                  {showConfirm && (
                    <tr className="acc-subrow acc-cfm-row">
                      <td colSpan={8}>
                        <div className="acc-cfm-box">
                          <span>
                            {row.kind === "gmail"
                              ? `Ngắt Gmail ${row.who ?? ""} trên máy này?`
                              : `Ngắt Google trạm chủ${row.who ? ` (${row.who})` : ""}? Sẽ không tự tạo phòng Meet được nữa.`}
                          </span>
                          <div className="acc-cfm-btns">
                            <button
                              type="button"
                              className="btnbad acc-btn"
                              disabled={gmailBusy || googleBusy}
                              onClick={() => void (row.kind === "gmail" ? handleDisconnectGmail() : handleDisconnectGoogle())}
                            >
                              {gmailBusy || googleBusy ? "Đang ngắt…" : "XÁC NHẬN NGẮT"}
                            </button>
                            <button
                              type="button"
                              className="btn2 acc-btn"
                              disabled={gmailBusy || googleBusy}
                              onClick={() => setConfirmKind(null)}
                            >
                              HỦY
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}

                  {showOAuth && (
                    <tr className="acc-subrow acc-cfg-row">
                      <td colSpan={8}>
                        <div className="acc-cfg-box">
                          <label className="acc-cfg-f">
                            <span>Client ID</span>
                            <input
                              className="inp"
                              autoFocus
                              value={clientId}
                              onChange={(e) => setClientId(e.target.value)}
                              placeholder="xxxx.apps.googleusercontent.com"
                            />
                          </label>
                          <label className="acc-cfg-f">
                            <span>Client secret</span>
                            <input
                              className="inp"
                              type="password"
                              value={clientSecret}
                              onChange={(e) => setClientSecret(e.target.value)}
                              placeholder="GOCSPX-..."
                            />
                          </label>
                          <div className="acc-cfg-acts">
                            <button
                              type="button"
                              className="btnp acc-btn"
                              disabled={!clientId.trim() || !clientSecret.trim() || googleBusy}
                              onClick={() => void handleSaveOAuth()}
                            >
                              {googleBusy ? "Đang lưu…" : "LƯU CẤU HÌNH"}
                            </button>
                            <button
                              type="button"
                              className="btn2 acc-btn"
                              disabled={googleBusy}
                              onClick={() => setEditOAuth(false)}
                            >
                              HỦY
                            </button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="acc-note">
        Lần đầu Google báo "chưa xác minh" thì bấm Nâng cao → Đi tới APP ADMIN.
      </div>
    </div>
  );
}
