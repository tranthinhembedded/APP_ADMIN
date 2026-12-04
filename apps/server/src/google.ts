// Google OAuth2 (OAuth client loại Desktop app: chuyển hướng về 127.0.0.1 + PKCE) và Google Meet REST API
// để tự tạo phòng Meet. Không đụng tới Google Calendar. Gọi thẳng bằng fetch, không dùng thư viện ngoài.
// Token và Client secret nằm trong thư mục riêng trên trạm chủ, không nằm trong DB nên không đi theo bản sao lưu,
// và không bao giờ trả ra cho app.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GoogleClientConfig, GoogleStatus } from "@app/shared";
import { refreshExpiry } from "./gmail.js";

// Đổi được qua biến môi trường để chạy thử với server Google giả.
const AUTH_URL = process.env.APP_GOOGLE_AUTH_URL ?? "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = process.env.APP_GOOGLE_TOKEN_URL ?? "https://oauth2.googleapis.com/token";
const REVOKE_URL = process.env.APP_GOOGLE_REVOKE_URL ?? "https://oauth2.googleapis.com/revoke";
const API = process.env.APP_GOOGLE_API_URL ?? "https://meet.googleapis.com/v2";
// Chỉ xin quyền tạo phòng Meet và biết email tài khoản; không xin quyền lịch, mail, Drive.
const MEET_SCOPE = "https://www.googleapis.com/auth/meetings.space.created";
const SCOPES = `openid email ${MEET_SCOPE}`;
const TIMEOUT = 15_000;

interface Token {
  refreshToken: string; accessToken: string; expiresAt: number; email: string | null;
  connectedAt?: string; refreshExpiresAt?: string | null; checkedAt?: string; // token cũ (trước v0.9) không có
}

const b64url = (b: Buffer) => b.toString("base64url");

export class GoogleError extends Error {}

export class Google {
  status: GoogleStatus = { configured: false, connected: false, email: null, error: null, connectedAt: null, expiresAt: null, checkedAt: null };
  private token: Token | null = null;
  private pending = new Map<string, { verifier: string; redirect: string; at: number }>();

  constructor(private dir: string, private onChange: (s: GoogleStatus) => void) {
    mkdirSync(dir, { recursive: true });
    this.token = this.readJson<Token>("token.json");
    this.refreshStatus();
  }

  // ---------------- lưu trữ ----------------
  private readJson<T>(name: string): T | null {
    try { return JSON.parse(readFileSync(join(this.dir, name), "utf8")) as T; } catch { return null; }
  }
  private writeJson(name: string, v: unknown) {
    writeFileSync(join(this.dir, name), JSON.stringify(v, null, 2), { encoding: "utf8", mode: 0o600 });
  }
  /** config.json do app ghi, hoặc file client_secret_*.json tải nguyên từ Google Cloud Console bỏ vào thư mục. */
  private client(): GoogleClientConfig | null {
    const c = this.readJson<GoogleClientConfig>("config.json");
    if (c?.clientId && c.clientSecret) return c;
    for (const f of readdirSync(this.dir).filter((n) => /^client_secret.*\.json$/i.test(n))) {
      const j = this.readJson<Record<string, { client_id?: string; client_secret?: string }>>(f);
      const k = j?.installed ?? j?.web;
      if (k?.client_id && k.client_secret) return { clientId: k.client_id, clientSecret: k.client_secret };
    }
    return null;
  }
  /** OAuth client cho phần Gmail của từng người (chỉ dùng trong server, không trả ra app). */
  clientConfig(): GoogleClientConfig | null { return this.client(); }
  saveClient(c: GoogleClientConfig) {
    const old = this.client();
    this.writeJson("config.json", c);
    // Đổi sang OAuth client khác thì token cũ không dùng được nữa.
    if (old && old.clientId !== c.clientId) this.dropToken();
    this.setError(null);
  }

  /** Trạng thái đọc lại từ đĩa (người dùng có thể tự bỏ/xóa file client_secret trong thư mục). */
  current(): GoogleStatus { this.refreshStatus(); return this.status; }
  private refreshStatus() {
    const t = this.token;
    this.status = {
      ...this.status, configured: !!this.client(), connected: !!t, email: t?.email ?? null,
      connectedAt: t?.connectedAt ?? null, expiresAt: t?.refreshExpiresAt ?? null, checkedAt: t?.checkedAt ?? null,
    };
  }
  private setError(error: string | null) {
    this.refreshStatus();
    const changed = error !== this.status.error;
    this.status = { ...this.status, error };
    if (changed || error === null) this.onChange(this.status);
  }
  private dropToken() {
    this.token = null;
    rmSync(join(this.dir, "token.json"), { force: true });
  }

  // ---------------- đăng nhập ----------------
  /** Link đăng nhập Google. redirect: http://127.0.0.1:<cổng>/api/google/callback */
  authUrl(redirect: string): string {
    const c = this.client();
    if (!c) throw new GoogleError("Chưa nhập OAuth client (Client ID, Client secret) trên trạm chủ");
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
    return `${AUTH_URL}?${q}`;
  }

  /** Google chuyển hướng về kèm code: đổi lấy token và lưu lại. */
  async finish(code: string, state: string): Promise<void> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p) throw new GoogleError("Phiên đăng nhập không hợp lệ hoặc đã quá 10 phút – bấm kết nối lại");
    const c = this.client();
    if (!c) throw new GoogleError("Chưa nhập OAuth client trên trạm chủ");
    const t = await this.tokenCall({
      code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: p.redirect,
      grant_type: "authorization_code", code_verifier: p.verifier,
    });
    if (!t.refresh_token) throw new GoogleError("Google không trả refresh token – ngắt kết nối rồi kết nối lại");
    // Màn đồng ý của Google cho bỏ tick từng quyền: thiếu quyền Meet thì token vô dụng, thu hồi luôn và báo rõ.
    if (t.scope !== undefined && !t.scope.split(" ").includes(MEET_SCOPE)) {
      await this.revoke(t.refresh_token);
      throw new GoogleError("Chưa cho phép quyền Google Meet – kết nối lại và tick ô quyền Google Meet trên trang Google");
    }
    this.token = {
      refreshToken: t.refresh_token, accessToken: t.access_token, expiresAt: Date.now() + t.expires_in * 1000,
      email: emailOf(t.id_token), connectedAt: new Date().toISOString(), refreshExpiresAt: refreshExpiry(t),
    };
    this.writeJson("token.json", this.token);
    this.setError(null);
  }

  /** Xóa token trên máy và thu hồi quyền phía Google. */
  async disconnect(): Promise<void> {
    const t = this.token;
    this.dropToken();
    this.setError(null);
    if (t) await this.revoke(t.refreshToken);
  }

  private async revoke(token: string) {
    await fetch(REVOKE_URL, {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }), signal: AbortSignal.timeout(TIMEOUT),
    }).catch(() => { /* token trên máy đã bỏ, thu hồi lỗi thì thôi */ });
  }

  private async tokenCall(form: Record<string, string>) {
    let r: Response;
    try {
      r = await fetch(TOKEN_URL, {
        method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form), signal: AbortSignal.timeout(TIMEOUT),
      });
    } catch { throw new GoogleError("Không kết nối được Google – kiểm tra mạng trạm chủ"); }
    const j = await r.json().catch(() => ({})) as {
      access_token?: string; expires_in?: number; refresh_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string;
      refresh_token_expires_in?: number;
    };
    if (!r.ok || !j.access_token) {
      if (j.error === "invalid_grant" && form.grant_type === "refresh_token") {
        this.dropToken();
        throw new GoogleError("Quyền Google đã bị thu hồi hoặc hết hạn – kết nối lại Google trên trạm chủ");
      }
      if (j.error === "invalid_client") throw new GoogleError("Client ID hoặc Client secret không đúng");
      throw new GoogleError(`Google từ chối đăng nhập: ${j.error_description ?? j.error ?? `HTTP ${r.status}`}`);
    }
    return j as { access_token: string; expires_in: number; refresh_token?: string; id_token?: string; scope?: string; refresh_token_expires_in?: number };
  }

  private async accessToken(): Promise<string> {
    if (!this.token) throw new GoogleError("Chưa kết nối Google trên trạm chủ – dán link Meet bằng tay hoặc kết nối Google");
    if (Date.now() < this.token.expiresAt - 60_000) return this.token.accessToken;
    const c = this.client();
    if (!c) throw new GoogleError("Chưa nhập OAuth client trên trạm chủ");
    const t = await this.tokenCall({
      client_id: c.clientId, client_secret: c.clientSecret, refresh_token: this.token.refreshToken, grant_type: "refresh_token",
    });
    this.token = {
      ...this.token, accessToken: t.access_token, expiresAt: Date.now() + t.expires_in * 1000,
      refreshExpiresAt: refreshExpiry(t) ?? this.token.refreshExpiresAt ?? null,
    };
    this.writeJson("token.json", this.token);
    return this.token.accessToken;
  }

  private lastCheck = 0;
  /**
   * Thử làm mới token thật với Google (Cài đặt → Tài khoản → Kiểm tra) để biết còn dùng được không.
   * Token bị thu hồi/hết hạn thì tokenCall đã xóa token: status.connected = false, error ghi lý do.
   */
  async check(): Promise<GoogleStatus> {
    if (!this.token) return this.current();
    if (Date.now() - this.lastCheck < 10_000) return this.current(); // không dồn gọi Google
    this.lastCheck = Date.now();
    try {
      this.token = { ...this.token, expiresAt: 0 }; // buộc làm mới
      await this.accessToken();
      if (this.token) { this.token = { ...this.token, checkedAt: new Date().toISOString() }; this.writeJson("token.json", this.token); }
      this.setError(null);
    } catch (e) {
      if (this.token) { this.token = { ...this.token, checkedAt: new Date().toISOString() }; this.writeJson("token.json", this.token); }
      this.setError(e instanceof GoogleError ? e.message : `Lỗi gọi Google: ${(e as Error).message}`);
    }
    return this.status;
  }

  // ---------------- Meet API ----------------
  /** Tạo phòng Meet (Meet REST API v2). Không tạo sự kiện trên Google Calendar. */
  async createSpace(): Promise<{ meetUrl: string; code: string }> {
    try {
      const token = await this.accessToken();
      let r: Response;
      try {
        r = await fetch(`${API}/spaces`, {
          method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: "{}", signal: AbortSignal.timeout(TIMEOUT),
        });
      } catch { throw new GoogleError("Không kết nối được Google – kiểm tra mạng trạm chủ"); }
      const j = await r.json().catch(() => null) as { meetingUri?: string; meetingCode?: string; error?: { message?: string } } | null;
      if (!r.ok) {
        if (r.status === 401 && this.token) this.token = { ...this.token, expiresAt: 0 }; // lần sau làm mới token
        if (r.status === 403) throw new GoogleError(`Google từ chối tạo phòng Meet – kiểm tra đã bật Google Meet API. ${j?.error?.message ?? ""}`.trim());
        throw new GoogleError(`Google Meet báo lỗi: ${j?.error?.message ?? `HTTP ${r.status}`}`);
      }
      if (!j?.meetingUri) throw new GoogleError("Google không trả link phòng Meet");
      if (this.status.error) this.setError(null);
      return { meetUrl: j.meetingUri, code: j.meetingCode ?? "" };
    } catch (e) {
      const msg = e instanceof GoogleError ? e.message : `Lỗi gọi Google: ${(e as Error).message}`;
      this.setError(msg);
      throw new GoogleError(msg);
    }
  }
}

/** Email trong id_token (nhận thẳng từ Google qua HTTPS nên chỉ cần đọc phần payload). */
function emailOf(idToken?: string): string | null {
  try { return JSON.parse(Buffer.from(idToken!.split(".")[1], "base64url").toString("utf8")).email ?? null; } catch { return null; }
}

/** Thư mục Google nằm cạnh thư mục DB (VD: server-data-google), ngoài phạm vi sao lưu. */
export const googleDirFor = (dataDir: string) => `${dataDir.replace(/[\\/]+$/, "")}-google`;
