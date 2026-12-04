// Cài đặt → Tài khoản: gom các tài khoản app đang dùng thành từng dòng có sẵn trạng thái, để giao diện chỉ việc vẽ.
//   app    – người dùng trong app (tên, vai trò). Không có mật khẩu, không hết hạn.
//   gmail  – Gmail gửi báo cáo, riêng từng máy (token nằm trên máy này).
//   google – Google của trạm chủ, dùng tạo phòng Meet (token nằm trên trạm chủ, chỉ trạm chủ kết nối/ngắt được).
// Hạn đăng nhập: Google chỉ báo hạn khi app Google còn ở chế độ Testing (7 ngày); đã Publish thì không hết hạn,
// chỉ hỏng khi bị thu hồi hoặc lâu không dùng – lúc đó phải bấm Kiểm tra mới biết.
import type { GoogleStatus } from "@app/shared";
import { googleCheck, type MachineConfig } from "./api";
import { checkGmail, loadGmail, loadGmailCheck } from "./gmail";

export type AccountKind = "app" | "gmail" | "google";
/** ok = xanh, warn = vàng (sắp hết hạn / chưa kiểm tra được), error = đỏ (phải đăng nhập lại), off = xám (chưa kết nối). */
export type AccountLevel = "ok" | "warn" | "error" | "off";

export interface AccountRow {
  kind: AccountKind;
  label: string; // tên loại tài khoản
  use: string; // dùng để làm gì
  where: string; // token/tài khoản nằm ở đâu
  who: string | null; // tên người dùng hoặc email
  level: AccountLevel;
  status: string; // chữ in hoa ngắn đi kèm màu
  connectedAt: string | null; // ISO
  expiresAt: string | null; // ISO, null = không hết hạn hoặc không biết
  daysLeft: number | null; // số ngày còn lại (làm tròn xuống), null = không hết hạn
  checkedAt: string | null; // ISO, lần thử token gần nhất
  error: string | null; // lý do lỗi gần nhất
  canManage: boolean; // máy này được kết nối/ngắt tài khoản này không
}

/** Còn dưới mức này thì báo vàng. */
export const WARN_BEFORE_MS = 2 * 86_400_000;
/** Lần kiểm tra cũ hơn mức này thì tự kiểm lại (lúc mở app hoặc mở trang Tài khoản). */
export const AUTO_CHECK_MS = 12 * 3_600_000;

const DAY = 86_400_000;
const left = (expiresAt: string | null, now: number) =>
  expiresAt ? Math.floor((Date.parse(expiresAt) - now) / DAY) : null;

/** Trạng thái chung của tài khoản có token. */
function tokenState(o: {
  connected: boolean; expiresAt: string | null; checkOk: boolean | null; reconnect: boolean; now: number; offText: string;
}): { level: AccountLevel; status: string } {
  if (!o.connected) return o.reconnect ? { level: "error", status: "CẦN ĐĂNG NHẬP LẠI" } : { level: "off", status: o.offText };
  const ms = o.expiresAt ? Date.parse(o.expiresAt) - o.now : null;
  if (ms !== null && ms <= 0) return { level: "error", status: "HẾT HẠN – ĐĂNG NHẬP LẠI" };
  if (ms !== null && ms < WARN_BEFORE_MS) {
    const h = Math.max(1, Math.round(ms / 3_600_000));
    return { level: "warn", status: h < 24 ? `CÒN ${h} GIỜ` : `CÒN ${Math.floor(ms / DAY)} NGÀY` };
  }
  if (o.checkOk === false) return { level: "warn", status: "CHƯA KIỂM TRA ĐƯỢC" };
  return { level: "ok", status: "ĐANG DÙNG ĐƯỢC" };
}

export function gmailRow(now = Date.now()): AccountRow {
  const a = loadGmail();
  const c = loadGmailCheck();
  const expiresAt = a ? (a.expiresAt ?? null) : null;
  const s = tokenState({
    connected: !!a, expiresAt, checkOk: c ? c.ok : null, reconnect: !a && !!c?.reconnect, now, offText: "CHƯA KẾT NỐI",
  });
  return {
    kind: "gmail", label: "Gmail gửi báo cáo", use: "Gửi thư báo cáo cho sếp bằng Gmail của bạn", where: "Máy này",
    who: a?.email ?? c?.email ?? null, ...s,
    connectedAt: a?.connectedAt ?? null, expiresAt, daysLeft: a ? left(expiresAt, now) : null,
    checkedAt: c?.checkedAt ?? null, error: c && !c.ok ? c.error : null, canManage: true,
  };
}

export function googleRow(cfg: MachineConfig, g: GoogleStatus | null, now = Date.now()): AccountRow {
  const base = {
    kind: "google" as const, label: "Google trạm chủ", use: "Tự tạo phòng Google Meet khi lên lịch họp", where: "Trạm chủ",
    canManage: cfg.role === "host",
  };
  if (!g) {
    return { ...base, who: null, level: "off", status: "CHƯA RÕ (MẤT KẾT NỐI TRẠM CHỦ)", connectedAt: null, expiresAt: null,
      daysLeft: null, checkedAt: null, error: null };
  }
  // Token bị thu hồi/hết hạn thì server đã xóa token và ghi lý do vào error.
  const s = !g.configured
    ? { level: "off" as const, status: "CHƯA CÀI OAUTH CLIENT" }
    : tokenState({
      connected: g.connected, expiresAt: g.expiresAt, checkOk: g.connected && g.checkedAt ? !g.error : null,
      reconnect: !g.connected && !!g.error, now, offText: "CHƯA KẾT NỐI",
    });
  return {
    ...base, who: g.email, ...s, connectedAt: g.connectedAt, expiresAt: g.expiresAt,
    daysLeft: g.connected ? left(g.expiresAt, now) : null, checkedAt: g.checkedAt, error: g.error,
  };
}

export function appRow(cfg: MachineConfig): AccountRow {
  return {
    kind: "app", label: "Người dùng app", use: "Tên ký trên việc, chat, nhật ký và thư báo cáo",
    where: cfg.role === "host" ? "Máy này là trạm chủ" : `Thành viên, nối trạm chủ ${cfg.hostAddress.trim()}`,
    who: cfg.userName, level: "ok", status: "ĐANG DÙNG", connectedAt: null, expiresAt: null, daysLeft: null,
    checkedAt: null, error: null, canManage: false,
  };
}

/** Các dòng của trang Tài khoản, theo thứ tự hiển thị. */
export function accountRows(cfg: MachineConfig, google: GoogleStatus | null, now = Date.now()): AccountRow[] {
  return [appRow(cfg), gmailRow(now), googleRow(cfg, google, now)];
}

/**
 * Mức cần chú ý nhất, để tô chấm trên nút Cài đặt: "error" > "warn" > "ok".
 * Tài khoản chưa kết nối (off) không tính; riêng Google trạm chủ chỉ tính trên máy trạm chủ (thành viên không sửa được).
 */
export function attention(rows: AccountRow[]): "ok" | "warn" | "error" {
  const counted = rows.filter((r) => r.kind !== "google" || r.canManage);
  if (counted.some((r) => r.level === "error")) return "error";
  if (counted.some((r) => r.level === "warn")) return "warn";
  return "ok";
}

const stale = (checkedAt: string | null, now: number) => !checkedAt || now - Date.parse(checkedAt) > AUTO_CHECK_MS;

/**
 * Kiểm tra lại các token đã cũ hơn 12 giờ (gọi lúc mở app và khi mở trang Tài khoản).
 * force = bấm nút Kiểm tra: kiểm luôn. Trả trạng thái Google mới (hoặc giữ nguyên nếu không kiểm).
 */
export async function checkAccounts(base: string, cfg: MachineConfig, google: GoogleStatus | null, force = false): Promise<GoogleStatus | null> {
  const now = Date.now();
  const jobs: Promise<unknown>[] = [];
  const g = loadGmail();
  if (g && (force || stale(loadGmailCheck()?.checkedAt ?? null, now))) jobs.push(checkGmail(base));
  let next: Promise<GoogleStatus | null> = Promise.resolve(google);
  if (google?.connected && (force || (cfg.role === "host" && stale(google.checkedAt, now)))) {
    next = googleCheck(base).catch(() => google);
  }
  const [gs] = await Promise.all([next, ...jobs]);
  return gs;
}

/** dd/mm/yyyy hh:mm theo giờ máy; null -> "". */
export const vnDateTime = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso), z = (n: number) => String(n).padStart(2, "0");
  return `${z(d.getDate())}/${z(d.getMonth() + 1)}/${d.getFullYear()} ${z(d.getHours())}:${z(d.getMinutes())}`;
};
