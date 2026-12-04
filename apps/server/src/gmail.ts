// Gửi thư báo cáo bằng Gmail của TỪNG NGƯỜI (Gmail API, quyền gmail.send: chỉ gửi, không đọc hộp thư).
// Refresh token nằm trên máy người đó. Trạm chủ giữ OAuth client (Client secret) nên làm trung gian:
// đổi mã đăng nhập lấy token, làm mới token và gửi thư. Trạm chủ KHÔNG ghi token ra đĩa; access token chỉ giữ
// trong RAM tới khi hết hạn (khóa là mã băm của refresh token).
import { createHash, randomBytes } from "node:crypto";
import type { AccountCheck, GmailAccount, GmailAuthStart, GoogleClientConfig } from "@app/shared";

// Đổi được qua biến môi trường để chạy thử với server Google giả.
const AUTH_URL = process.env.APP_GOOGLE_AUTH_URL ?? "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = process.env.APP_GOOGLE_TOKEN_URL ?? "https://oauth2.googleapis.com/token";
const REVOKE_URL = process.env.APP_GOOGLE_REVOKE_URL ?? "https://oauth2.googleapis.com/revoke";
const GMAIL_API = process.env.APP_GMAIL_API_URL ?? "https://gmail.googleapis.com/gmail/v1";
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const SCOPES = `openid email ${GMAIL_SCOPE}`;
const TIMEOUT = 20_000;
/** Mã nhận về cổng tạm trên máy người dùng: chỉ nhận đúng dạng này. */
export const LOOPBACK_RE = /^http:\/\/127\.0\.0\.1:\d{2,5}\/$/;
export const EMAIL_RE = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;

const b64url = (b: Buffer) => b.toString("base64url");
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

/** reconnect = token hỏng/bị thu hồi: app xóa token trên máy và mời kết nối lại. */
export class GmailError extends Error {
  constructor(message: string, readonly status = 400, readonly reconnect = false) { super(message); }
}

interface TokenResp {
  access_token?: string; expires_in?: number; refresh_token?: string; id_token?: string; scope?: string;
  refresh_token_expires_in?: number; // chỉ có khi app Google ở chế độ Testing (refresh token sống 7 ngày)
  error?: string; error_description?: string;
}
/** Hạn refresh token Google báo về (giây) -> ISO; không báo = không hết hạn. */
export const refreshExpiry = (t: { refresh_token_expires_in?: number }, now = Date.now()) =>
  t.refresh_token_expires_in ? new Date(now + t.refresh_token_expires_in * 1000).toISOString() : null;
/** Không cho dồn thử token liên tục: mỗi token cách nhau tối thiểu 10 s. */
const CHECK_GAP = 10_000;

export class GmailRelay {
  private pending = new Map<string, { verifier: string; redirect: string; at: number }>();
  private cache = new Map<string, { token: string; exp: number; email: string | null }>();
  private checked = new Map<string, { at: number; result: AccountCheck }>();

  constructor(private client: () => GoogleClientConfig | null) {}

  private need(): GoogleClientConfig {
    const c = this.client();
    if (!c) throw new GmailError("Trạm chủ chưa nhập OAuth client Google (Lịch họp → Kết nối Google)", 409);
    return c;
  }

  /** Bước 1: link đăng nhập Google. redirect là cổng tạm app vừa mở trên máy người dùng. */
  start(redirect: string, loginHint?: string): GmailAuthStart {
    if (!LOOPBACK_RE.test(redirect)) throw new GmailError("Địa chỉ nhận mã không hợp lệ");
    const c = this.need();
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.at > 10 * 60_000) this.pending.delete(k);
    const state = b64url(randomBytes(16));
    const verifier = b64url(randomBytes(32));
    this.pending.set(state, { verifier, redirect, at: now });
    const q = new URLSearchParams({
      client_id: c.clientId, redirect_uri: redirect, response_type: "code", scope: SCOPES,
      code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
      state, access_type: "offline", prompt: "consent",
    });
    if (loginHint && EMAIL_RE.test(loginHint)) q.set("login_hint", loginHint);
    return { url: `${AUTH_URL}?${q}`, state };
  }

  /** Bước 2: đổi mã lấy token, trả cho app giữ. Trạm chủ không lưu. */
  async finish(code: string, state: string): Promise<GmailAccount> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p) throw new GmailError("Phiên đăng nhập không hợp lệ hoặc đã quá 10 phút – bấm Kết nối Gmail lại");
    const c = this.need();
    const t = await this.tokenCall({
      code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: p.redirect,
      grant_type: "authorization_code", code_verifier: p.verifier,
    });
    if (!t.refresh_token) throw new GmailError("Google không trả refresh token – bấm Kết nối Gmail lại");
    // Màn đồng ý của Google cho bỏ tick từng quyền: thiếu quyền gửi thư thì token vô dụng, thu hồi luôn.
    if (t.scope !== undefined && !t.scope.split(" ").includes(GMAIL_SCOPE)) {
      await this.revoke(t.refresh_token);
      throw new GmailError("Chưa cho phép quyền gửi thư – kết nối lại và tick ô \"Gửi email thay bạn\" trên trang Google");
    }
    const email = emailOf(t.id_token);
    if (!email) { await this.revoke(t.refresh_token); throw new GmailError("Google không cho biết địa chỉ email – kết nối lại"); }
    this.cache.set(hash(t.refresh_token), { token: t.access_token!, exp: Date.now() + (t.expires_in ?? 3600) * 1000, email });
    return { email, refreshToken: t.refresh_token, connectedAt: new Date().toISOString(), expiresAt: refreshExpiry(t) };
  }

  /**
   * Thử làm mới token thật với Google để biết tài khoản còn dùng được không. Không gửi thư.
   * expiresAt: hạn Google báo lại lúc làm mới (nếu có), không thì null để app giữ hạn đã lưu lúc kết nối.
   */
  async check(refreshToken: string): Promise<AccountCheck> {
    const k = hash(refreshToken);
    const last = this.checked.get(k);
    if (last && Date.now() - last.at < CHECK_GAP) return last.result;
    for (const [kk, v] of this.checked) if (Date.now() - v.at > 60 * 60_000) this.checked.delete(kk);
    const checkedAt = new Date().toISOString();
    let result: AccountCheck;
    try {
      this.cache.delete(k); // bỏ access token đang giữ để buộc hỏi Google
      const t = await this.access(refreshToken);
      result = { ok: true, reconnect: false, email: t.email, checkedAt, expiresAt: t.refreshExpiresAt, error: null };
    } catch (e) {
      if (!(e instanceof GmailError)) throw e;
      result = { ok: false, reconnect: e.reconnect, email: null, checkedAt, expiresAt: null, error: e.message };
    }
    this.checked.set(k, { at: Date.now(), result });
    return result;
  }

  /** Gửi thư. Trả id thư Gmail và địa chỉ đã gửi. */
  async send(refreshToken: string, m: OutMail): Promise<{ id: string; email: string | null }> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { token, email } = await this.access(refreshToken);
      const raw = b64url(Buffer.from(buildMime({ ...m, fromEmail: email }), "utf8"));
      let r: Response;
      try {
        r = await fetch(`${GMAIL_API}/users/me/messages/send`, {
          method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ raw }), signal: AbortSignal.timeout(TIMEOUT),
        });
      } catch { throw new GmailError("Không kết nối được Gmail – kiểm tra mạng trạm chủ", 502); }
      const j = await r.json().catch(() => null) as { id?: string; error?: { message?: string } } | null;
      if (r.status === 401 && attempt === 0) { this.cache.delete(hash(refreshToken)); continue; } // token vừa hết hạn: làm mới rồi thử lại
      if (r.status === 403) throw new GmailError(`Gmail từ chối gửi – kiểm tra đã bật Gmail API và quyền gửi thư. ${j?.error?.message ?? ""}`.trim(), 403);
      if (!r.ok || !j?.id) throw new GmailError(`Gmail báo lỗi: ${j?.error?.message ?? `HTTP ${r.status}`}`, 502);
      return { id: j.id, email };
    }
    throw new GmailError("Gmail không nhận token – kết nối lại Gmail", 401, true);
  }

  /** Ngắt kết nối: thu hồi quyền phía Google. */
  async revoke(refreshToken: string) {
    this.cache.delete(hash(refreshToken));
    this.checked.delete(hash(refreshToken));
    await fetch(REVOKE_URL, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }), signal: AbortSignal.timeout(TIMEOUT),
    }).catch(() => { /* app vẫn xóa token trên máy */ });
  }

  private async access(refreshToken: string) {
    const k = hash(refreshToken);
    const c0 = this.cache.get(k);
    if (c0 && Date.now() < c0.exp - 60_000) return { ...c0, refreshExpiresAt: null as string | null };
    const c = this.need();
    const t = await this.tokenCall({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" });
    if (t.scope !== undefined && !t.scope.split(" ").includes(GMAIL_SCOPE)) {
      throw new GmailError("Tài khoản chưa cho phép quyền gửi thư – kết nối lại Gmail", 401, true);
    }
    const v = {
      token: t.access_token!, exp: Date.now() + (t.expires_in ?? 3600) * 1000,
      email: emailOf(t.id_token) ?? c0?.email ?? null, refreshExpiresAt: refreshExpiry(t),
    };
    // Dọn token đã hết hạn để RAM không phình.
    for (const [kk, vv] of this.cache) if (Date.now() > vv.exp) this.cache.delete(kk);
    this.cache.set(k, v);
    return v;
  }

  private async tokenCall(form: Record<string, string>): Promise<TokenResp> {
    let r: Response;
    try {
      r = await fetch(TOKEN_URL, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form), signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch { throw new GmailError("Không kết nối được Google – kiểm tra mạng trạm chủ", 502); }
    const j = await r.json().catch(() => ({})) as TokenResp;
    if (r.ok && j.access_token) return j;
    if (j.error === "invalid_grant") {
      throw form.grant_type === "refresh_token"
        ? new GmailError("Quyền Gmail đã bị thu hồi hoặc hết hạn – kết nối lại Gmail trong Cài đặt", 401, true)
        : new GmailError("Mã đăng nhập đã hết hạn – bấm Kết nối Gmail lại");
    }
    if (j.error === "invalid_client") throw new GmailError("OAuth client trên trạm chủ không đúng", 409);
    throw new GmailError(`Google từ chối: ${j.error_description ?? j.error ?? `HTTP ${r.status}`}`, 502);
  }
}

function emailOf(idToken?: string): string | null {
  try { return JSON.parse(Buffer.from(idToken!.split(".")[1], "base64url").toString("utf8")).email ?? null; } catch { return null; }
}

// ---------------- dựng thư MIME ----------------
export interface OutMail { fromName: string; to: string[]; cc: string[]; subject: string; html: string }

/** Mã hóa tiêu đề/tên theo RFC 2047, cắt theo ký tự (không cắt đôi chữ có dấu), mỗi đoạn ≤ 45 byte. */
export function encodeWords(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return s;
  const parts: string[] = [];
  let cur = "";
  for (const ch of s) {
    if (Buffer.byteLength(cur + ch, "utf8") > 45) { parts.push(cur); cur = ""; }
    cur += ch;
  }
  if (cur) parts.push(cur);
  return parts.map((p) => `=?UTF-8?B?${Buffer.from(p, "utf8").toString("base64")}?=`).join("\r\n ");
}
const b64lines = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");
const ent: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", "#39": "'", nbsp: " " };

/** Bản chữ thường đi kèm (máy đọc thư không hiện HTML). Bảng thành dòng "a | b | c". */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|tr|table|ul|ol)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<\/(td|th)>\s*(?=<t[dh])/gi, " | ")
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_m, k: string) => ent[k])
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function buildMime(m: OutMail & { fromEmail: string | null }): string {
  const boundary = `appadmin_${randomBytes(12).toString("hex")}`;
  const name = m.fromName.replace(/[\r\n"]/g, "").trim();
  const from = m.fromEmail ? (name ? `${encodeWords(name)} <${m.fromEmail}>` : m.fromEmail) : null;
  const head = [
    ...(from ? [`From: ${from}`] : []), // thiếu thì Gmail tự điền địa chỉ của tài khoản
    // Nhiều người nhận: mỗi địa chỉ một dòng gấp, giữ dòng header ngắn.
    `To: ${m.to.join(",\r\n ")}`,
    ...(m.cc.length ? [`Cc: ${m.cc.join(",\r\n ")}`] : []),
    `Subject: ${encodeWords(m.subject.replace(/[\r\n]+/g, " "))}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative;\r\n boundary="${boundary}"`,
  ];
  const html = /<html[\s>]/i.test(m.html) ? m.html : `<!doctype html><html><head><meta charset="utf-8"></head><body>${m.html}</body></html>`;
  return [
    ...head, "",
    `--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64lines(htmlToText(m.html)),
    `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", b64lines(html),
    `--${boundary}--`, "",
  ].join("\r\n");
}
