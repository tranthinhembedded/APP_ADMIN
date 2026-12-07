// Web Push (VAPID) cho CoreDesk Mobile PWA (Android & iOS 16.4+).
// Khóa VAPID tự sinh lần đầu và lưu ở <DATA_DIR>-push/vapid.json (chmod 600, ngoài thư mục sao lưu).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as webpush from "web-push";
import type { NotificationKind, PushDeviceInfo, PushSubscriptionInput } from "@app/shared";
import type { Db } from "./db.js";

interface VapidFile {
  publicKey: string;
  privateKey: string;
  subject: string;
}

interface SubRow {
  id: number;
  member_name: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  device_label: string;
  created_at: Date;
  last_used_at: Date;
}

export interface PushPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  kind?: NotificationKind | "test";
  unread?: number;
  meetUrl?: string;
}

export const pushDirFor = (dataDir: string) => `${dataDir.replace(/[\\/]+$/, "")}-push`;

const isValidEndpoint = (raw: string): boolean => {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return true;
    // Cho phép http://127.0.0.1 hoặc localhost khi kiểm thử E2E cục bộ.
    if (u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) return true;
    return false;
  } catch {
    return false;
  }
};

export class PushService {
  readonly publicKey: string;
  private readonly privateKey: string;
  private readonly subject: string;

  constructor(dir: string, private readonly logError: (msg: string) => void) {
    mkdirSync(dir, { recursive: true });
    try { chmodSync(dir, 0o700); } catch { /* Windows bỏ qua chmod */ }
    const file = join(dir, "vapid.json");
    let keys: VapidFile | null = null;
    if (existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<VapidFile>;
        if (parsed.publicKey && parsed.privateKey) {
          keys = {
            publicKey: parsed.publicKey,
            privateKey: parsed.privateKey,
            subject: parsed.subject || process.env.APP_PUSH_SUBJECT?.trim() || "mailto:coredesk@tamnhinmoi.vn",
          };
        }
      } catch (e) {
        this.logError(`[push] đọc vapid.json lỗi, sẽ tạo khóa mới: ${(e as Error).message}`);
      }
    }
    if (!keys) {
      const gen = webpush.generateVAPIDKeys();
      keys = {
        publicKey: gen.publicKey,
        privateKey: gen.privateKey,
        subject: process.env.APP_PUSH_SUBJECT?.trim() || "mailto:coredesk@tamnhinmoi.vn",
      };
      writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600 });
      try { chmodSync(file, 0o600); } catch { /* Windows bỏ qua chmod */ }
    }
    this.publicKey = keys.publicKey;
    this.privateKey = keys.privateKey;
    this.subject = keys.subject;
    webpush.setVapidDetails(this.subject, this.publicKey, this.privateKey);
  }

  async saveSubscription(db: Db, memberName: string, input: PushSubscriptionInput): Promise<PushDeviceInfo> {
    const endpoint = String(input?.endpoint ?? "").trim();
    const p256dh = String(input?.keys?.p256dh ?? "").trim();
    const auth = String(input?.keys?.auth ?? "").trim();
    const label = String(input?.deviceLabel ?? "").trim().slice(0, 120);
    if (!isValidEndpoint(endpoint)) throw new Error("Endpoint Web Push không hợp lệ");
    if (!p256dh || !auth || p256dh.length > 512 || auth.length > 256) throw new Error("Khóa mã hóa Web Push không hợp lệ");
    const r = await db.query<SubRow>(
      `INSERT INTO push_subscriptions (member_name, endpoint, p256dh, auth, device_label)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE SET
         member_name = EXCLUDED.member_name,
         p256dh = EXCLUDED.p256dh,
         auth = EXCLUDED.auth,
         device_label = CASE WHEN EXCLUDED.device_label <> '' THEN EXCLUDED.device_label ELSE push_subscriptions.device_label END,
         last_used_at = NOW()
       RETURNING *`,
      [memberName, endpoint, p256dh, auth, label],
    );
    return toDevice(r.rows[0]);
  }

  async removeSubscription(db: Db, memberName: string, endpoint: string): Promise<boolean> {
    const ep = endpoint.trim();
    if (!ep) return false;
    const r = await db.query<{ id: number }>(
      `DELETE FROM push_subscriptions WHERE endpoint = $1 AND LOWER(member_name) = LOWER($2) RETURNING id`,
      [ep, memberName],
    );
    return r.rows.length > 0;
  }

  async listSubscriptions(db: Db, memberName: string): Promise<PushDeviceInfo[]> {
    const r = await db.query<SubRow>(
      `SELECT * FROM push_subscriptions WHERE LOWER(member_name) = LOWER($1) ORDER BY last_used_at DESC, id DESC`,
      [memberName],
    );
    return r.rows.map(toDevice);
  }

  async sendPush(db: Db, memberName: string, payload: PushPayload): Promise<{ sent: number; failed: number; removed: number }> {
    const subs = (await db.query<SubRow>(
      `SELECT * FROM push_subscriptions WHERE LOWER(member_name) = LOWER($1)`,
      [memberName],
    )).rows;
    if (!subs.length) return { sent: 0, failed: 0, removed: 0 };

    const bodyJson = JSON.stringify({
      title: payload.title.slice(0, 120),
      body: payload.body.slice(0, 240),
      tag: payload.tag || undefined,
      url: payload.url || "/m/#notifs",
      kind: payload.kind || "chat",
      unread: payload.unread ?? 1,
      meetUrl: payload.meetUrl || undefined,
      ts: Date.now(),
    });

    let sent = 0;
    let failed = 0;
    let removed = 0;

    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          bodyJson,
          { TTL: 86400, urgency: "high" },
        );
        sent++;
        await db.query(`UPDATE push_subscriptions SET last_used_at = NOW() WHERE id = $1`, [s.id]).catch(() => {});
      } catch (err) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          removed++;
          await db.query(`DELETE FROM push_subscriptions WHERE id = $1`, [s.id]).catch(() => {});
        } else {
          failed++;
          this.logError(`[push] gửi tới ${memberName} (#${s.id}, HTTP ${statusCode ?? "?"}) lỗi: ${(err as Error).message}`);
        }
      }
    }));

    return { sent, failed, removed };
  }
}

const toDevice = (r: SubRow): PushDeviceInfo => ({
  id: r.id,
  endpoint: r.endpoint,
  deviceLabel: r.device_label,
  createdAt: new Date(r.created_at).toISOString(),
  lastUsedAt: new Date(r.last_used_at).toISOString(),
});
