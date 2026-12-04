// Gmail của người dùng trên máy này: kết nối, ngắt, gửi thư báo cáo.
// Refresh token chỉ nằm trên máy này (localStorage của app). Trạm chủ làm trung gian, không lưu token.
import type { AccountCheck, GmailAccount, Mail } from "@app/shared";
import { invoke } from "@tauri-apps/api/core";
import { ApiError, gmailAuth, gmailCheck, gmailRevoke, gmailToken, inTauri, openExternal, sendMail } from "./api";

const KEY = "app-admin.gmail";
const CHECK_KEY = "app-admin.gmail-check";
/** Bắn khi tài khoản Gmail trên máy đổi (kết nối, ngắt, kiểm tra, bị thu hồi): trang Tài khoản và chấm ở nút Cài đặt nghe để vẽ lại. */
export const ACCOUNTS_EVENT = "app-admin:accounts";
const changed = () => window.dispatchEvent(new Event(ACCOUNTS_EVENT));

/** Tài khoản Gmail đã kết nối trên máy này; chưa có thì null. */
export function loadGmail(): GmailAccount | null {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) ?? "null") as GmailAccount | null;
    return a?.email && a.refreshToken ? a : null;
  } catch { return null; }
}
const forget = () => { localStorage.removeItem(KEY); changed(); };

/** Lần kiểm tra gần nhất của Gmail trên máy này (giữ cả khi token đã bị xóa để còn biết email nào cần đăng nhập lại). */
export function loadGmailCheck(): AccountCheck | null {
  try { return JSON.parse(localStorage.getItem(CHECK_KEY) ?? "null") as AccountCheck | null; } catch { return null; }
}
const saveCheck = (c: AccountCheck | null) => {
  if (c) localStorage.setItem(CHECK_KEY, JSON.stringify(c)); else localStorage.removeItem(CHECK_KEY);
};

/**
 * Thử token Gmail của máy này với Google. Token hỏng (reconnect) thì xóa khỏi máy như khi gửi thư lỗi.
 * Google báo hạn mới thì cập nhật hạn đã lưu.
 */
export async function checkGmail(base: string): Promise<AccountCheck | null> {
  const a = loadGmail();
  if (!a) return null;
  let c: AccountCheck;
  try {
    c = await gmailCheck(base, a.refreshToken);
  } catch (e) {
    c = { ok: false, reconnect: false, email: a.email, checkedAt: new Date().toISOString(), expiresAt: null,
      error: e instanceof Error ? e.message : String(e) };
  }
  c = { ...c, email: c.email ?? a.email };
  saveCheck(c);
  if (c.reconnect) forget();
  else {
    if (c.expiresAt) localStorage.setItem(KEY, JSON.stringify({ ...a, expiresAt: c.expiresAt }));
    changed();
  }
  return c;
}

/**
 * Kết nối Gmail: mở cổng nhận mã trên máy này, mở trang đăng nhập Google bằng trình duyệt mặc định,
 * chờ người dùng đồng ý (tối đa 5 phút) rồi đổi mã lấy token qua trạm chủ.
 * Google báo "chưa xác minh": bấm Nâng cao → Đi tới APP ADMIN.
 */
export async function connectGmail(base: string, loginHint?: string): Promise<GmailAccount> {
  if (!inTauri) throw new Error("Kết nối Gmail chỉ làm được trong app desktop");
  const port = await invoke<number>("oauth_listen");
  const { url, state } = await gmailAuth(base, `http://127.0.0.1:${port}/`, loginHint);
  await openExternal(url);
  const q = new URLSearchParams(await invoke<string>("oauth_wait", { timeoutSecs: 300 }));
  const err = q.get("error");
  if (err) throw new Error(err === "access_denied" ? "Đã hủy đăng nhập Google" : `Google báo lỗi: ${err}`);
  if (q.get("state") !== state) throw new Error("Phiên đăng nhập không khớp – bấm Kết nối Gmail lại");
  const acc = await gmailToken(base, q.get("code") ?? "", state);
  localStorage.setItem(KEY, JSON.stringify(acc));
  saveCheck({ ok: true, reconnect: false, email: acc.email, checkedAt: acc.connectedAt ?? new Date().toISOString(),
    expiresAt: acc.expiresAt ?? null, error: null });
  changed();
  return acc;
}

/** Ngắt kết nối: xóa token trên máy và thu hồi quyền phía Google. */
export async function disconnectGmail(base: string): Promise<void> {
  const a = loadGmail();
  saveCheck(null);
  forget();
  if (a) await gmailRevoke(base, a.refreshToken).catch(() => { /* đã xóa trên máy là đủ */ });
}

/**
 * Gửi thư đã lưu (lưu nháp trước rồi mới gửi). Lỗi có reconnect = true thì token đã bị xóa khỏi máy:
 * giao diện mời Kết nối Gmail lại.
 */
export async function sendWithGmail(base: string, mailId: number): Promise<Mail> {
  const a = loadGmail();
  if (!a) throw new ApiError("Chưa kết nối Gmail trên máy này (Cài đặt → Kết nối Gmail)", 401, true);
  try {
    return await sendMail(base, mailId, a.refreshToken);
  } catch (e) {
    if (e instanceof ApiError && e.reconnect) {
      saveCheck({ ok: false, reconnect: true, email: a.email, checkedAt: new Date().toISOString(), expiresAt: null, error: e.message });
      forget();
    }
    throw e;
  }
}
