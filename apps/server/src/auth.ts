// Đăng nhập bằng PIN: băm PIN bằng scrypt kèm salt ngẫu nhiên, phiên theo token, khóa tạm khi sai PIN nhiều lần.
// Phiên giữ trong RAM (nhóm ít người, mỗi request tra không tốn DB) và ghi xuống auth_sessions
// để server khởi động lại không bắt cả nhóm đăng nhập lại. pin_hash không bao giờ trả ra API.
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { PIN_LOCK_SEC, PIN_MAX_TRIES, SESSION_IDLE_DAYS, cleanPerms, type Permission } from "@app/shared";
import type { Db } from "./db.js";

// ---------------- PIN ----------------
const KEY_LEN = 32;

/** Dạng lưu: saltHex:hashHex. */
export function hashPin(pin: string): string {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(pin, salt, KEY_LEN).toString("hex")}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const want = Buffer.from(hashHex, "hex");
  if (want.length !== KEY_LEN) return false;
  return timingSafeEqual(scryptSync(pin, Buffer.from(saltHex, "hex"), KEY_LEN), want);
}

// ---------------- thành viên ----------------
export interface MemberAuth { name: string; pinHash: string | null }

/** Tìm theo tên, không phân biệt hoa thường; trả về tên đúng như đã lưu. */
export async function findMemberAuth(db: Db, name: string): Promise<MemberAuth | null> {
  const r = (await db.query<{ name: string; pin_hash: string | null }>(
    `SELECT name, pin_hash FROM members WHERE lower(name) = lower($1) ORDER BY (name = $1) DESC LIMIT 1`, [name])).rows[0];
  return r ? { name: r.name, pinHash: r.pin_hash } : null;
}

export async function countMembers(db: Db): Promise<number> {
  return (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM members`)).rows[0]?.n ?? 0;
}

/** Tạo thành viên mới kèm PIN (pinHash null = để người đó tự đặt). false = tên đã có. */
export async function createMember(db: Db, name: string, pinHash: string | null): Promise<boolean> {
  const r = await db.query(`INSERT INTO members (name, pin_hash) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING`, [name, pinHash]);
  return (r.affectedRows ?? 0) > 0;
}

export async function setPinHash(db: Db, name: string, pinHash: string | null): Promise<void> {
  await db.query(`UPDATE members SET pin_hash = $2 WHERE name = $1`, [name, pinHash]);
}

// ---------------- quyền ----------------
/** Quyền trạm chủ đã tích cho người này; không có tài khoản = không quyền gì. */
export async function memberPerms(db: Db, name: string): Promise<Permission[]> {
  const r = (await db.query<{ perms: string[] | null }>(`SELECT perms FROM members WHERE name = $1`, [name])).rows[0];
  return cleanPerms(r?.perms);
}

export async function setMemberPerms(db: Db, name: string, perms: Permission[]): Promise<void> {
  await db.query(`UPDATE members SET perms = $2::TEXT[] WHERE name = $1`, [name, perms]);
}

// ---------------- phiên ----------------
export interface Session { token: string; name: string; createdAt: Date; lastSeen: Date }

const IDLE_MS = SESSION_IDLE_DAYS * 86_400_000;
const SAVE_EVERY_MS = 5 * 60_000; // ghi last_seen xuống DB tối đa 5 phút một lần mỗi phiên

export class Sessions {
  private byToken = new Map<string, Session & { savedAt: number }>();

  constructor(private db: Db, private onError: (msg: string) => void) {}

  /** Đọc phiên còn hạn từ DB lúc khởi động, xóa phiên quá hạn. */
  async load(): Promise<void> {
    await this.db.query(`DELETE FROM auth_sessions WHERE last_seen < now() - make_interval(days => $1)`, [SESSION_IDLE_DAYS]);
    const rows = (await this.db.query<{ token: string; member_name: string; created_at: Date; last_seen: Date }>(
      `SELECT token, member_name, created_at, last_seen FROM auth_sessions`)).rows;
    const now = Date.now();
    for (const r of rows) {
      this.byToken.set(r.token, { token: r.token, name: r.member_name, createdAt: new Date(r.created_at), lastSeen: new Date(r.last_seen), savedAt: now });
    }
  }

  /** Phiên còn hạn của token (null = không có/hết hạn). Mỗi lần dùng thì gia hạn. */
  get(token: string | null | undefined): Session | null {
    if (!token) return null;
    const s = this.byToken.get(token);
    if (!s) return null;
    const now = Date.now();
    if (now - s.lastSeen.getTime() > IDLE_MS) {
      void this.revoke(token);
      return null;
    }
    s.lastSeen = new Date(now);
    if (now - s.savedAt > SAVE_EVERY_MS) {
      s.savedAt = now;
      this.db.query(`UPDATE auth_sessions SET last_seen = now() WHERE token = $1`, [token])
        .catch((e) => this.onError(`[auth] ${(e as Error).message}`));
    }
    return s;
  }

  async create(name: string): Promise<Session> {
    const token = randomBytes(32).toString("base64url");
    const r = (await this.db.query<{ created_at: Date }>(
      `INSERT INTO auth_sessions (token, member_name) VALUES ($1, $2) RETURNING created_at`, [token, name])).rows[0];
    const s = { token, name, createdAt: new Date(r.created_at), lastSeen: new Date(), savedAt: Date.now() };
    this.byToken.set(token, s);
    return s;
  }

  async revoke(token: string): Promise<void> {
    this.byToken.delete(token);
    await this.db.query(`DELETE FROM auth_sessions WHERE token = $1`, [token]);
  }

  /** Thu hồi mọi phiên của một người (trừ phiên except). Trả về các token đã thu hồi. */
  async revokeMember(name: string, except?: string): Promise<string[]> {
    const gone: string[] = [];
    const key = name.toLowerCase();
    for (const [t, s] of this.byToken) {
      if (t !== except && s.name.toLowerCase() === key) { this.byToken.delete(t); gone.push(t); }
    }
    await this.db.query(`DELETE FROM auth_sessions WHERE lower(member_name) = lower($1) AND token <> $2`, [name, except ?? ""]);
    return gone;
  }
}

// ---------------- chống dò PIN ----------------
/** Đếm số lần sai theo khóa (tên + máy); sai PIN_MAX_TRIES lần thì khóa PIN_LOCK_SEC giây. */
export class PinGuard {
  private fails = new Map<string, { count: number; until: number }>();

  /** Số giây còn bị khóa, 0 = không khóa. */
  lockedFor(key: string): number {
    const f = this.fails.get(key);
    if (!f || !f.until) return 0;
    const left = Math.ceil((f.until - Date.now()) / 1000);
    if (left > 0) return left;
    this.fails.delete(key);
    return 0;
  }

  /** Ghi một lần sai. retryAfterSec > 0 = vừa bị khóa. */
  fail(key: string): { triesLeft: number; retryAfterSec: number } {
    const f = this.fails.get(key) ?? { count: 0, until: 0 };
    f.count++;
    if (f.count >= PIN_MAX_TRIES) f.until = Date.now() + PIN_LOCK_SEC * 1000;
    this.fails.set(key, f);
    return { triesLeft: Math.max(0, PIN_MAX_TRIES - f.count), retryAfterSec: f.until ? PIN_LOCK_SEC : 0 };
  }

  ok(key: string): void {
    this.fails.delete(key);
  }
}
