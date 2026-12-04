// Gmail của người dùng trên máy này: kết nối, ngắt, gửi thư báo cáo.
// Refresh token chỉ nằm trên máy này (localStorage của app). Trạm chủ làm trung gian, không lưu token.
import type { GmailAccount, Mail } from "@app/shared";
import { invoke } from "@tauri-apps/api/core";
import { ApiError, gmailAuth, gmailRevoke, gmailToken, inTauri, openExternal, sendMail } from "./api";

const KEY = "app-admin.gmail";

/** Tài khoản Gmail đã kết nối trên máy này; chưa có thì null. */
export function loadGmail(): GmailAccount | null {
  try {
    const a = JSON.parse(localStorage.getItem(KEY) ?? "null") as GmailAccount | null;
    return a?.email && a.refreshToken ? a : null;
  } catch { return null; }
}
const forget = () => localStorage.removeItem(KEY);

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
  return acc;
}

/** Ngắt kết nối: xóa token trên máy và thu hồi quyền phía Google. */
export async function disconnectGmail(base: string): Promise<void> {
  const a = loadGmail();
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
    if (e instanceof ApiError && e.reconnect) forget();
    throw e;
  }
}
