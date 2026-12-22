// Liên kết cần thiết của dự án: datasheet, bảng giá, trang mua hàng…
import { LINK_GROUP_MAX, LINK_NOTE_MAX, LINK_TITLE_MAX, normalizeLinkUrl, type LinkPatch, type NewLink, type ProjectLink } from "@app/shared";
import type { Db } from "./db.js";

interface LinkRow {
  id: number; project_id: number; url: string; title: string; group_name: string; note: string; pinned: boolean;
  created_by: string; created_at: Date; updated_at: Date;
}
const toLink = (r: LinkRow): ProjectLink => ({
  id: r.id, projectId: r.project_id, url: r.url, title: r.title, group: r.group_name, note: r.note, pinned: r.pinned,
  createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
});
const clip = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export async function listLinks(db: Db, projectId: number): Promise<ProjectLink[]> {
  return (await db.query<LinkRow>(
    `SELECT * FROM project_links WHERE project_id = $1 ORDER BY pinned DESC, created_at DESC`, [projectId])).rows.map(toLink);
}
export async function getLink(db: Db, id: number): Promise<ProjectLink | null> {
  const r = (await db.query<LinkRow>(`SELECT * FROM project_links WHERE id = $1`, [id])).rows[0];
  return r ? toLink(r) : null;
}

/** Kiểm và cắt dữ liệu gửi lên. Lỗi thì trả chuỗi báo lỗi. */
function clean(p: LinkPatch): { url?: string; title?: string; group?: string; note?: string; pinned?: boolean } | string {
  const out: { url?: string; title?: string; group?: string; note?: string; pinned?: boolean } = {};
  if (p.url !== undefined) {
    const url = normalizeLinkUrl(String(p.url));
    if (!url) return "Địa chỉ không hợp lệ, cần dạng https://…";
    out.url = url;
  }
  if (p.title !== undefined) out.title = clip(p.title, LINK_TITLE_MAX);
  if (p.group !== undefined) out.group = clip(p.group, LINK_GROUP_MAX);
  if (p.note !== undefined) out.note = String(p.note ?? "").trim().slice(0, LINK_NOTE_MAX);
  if (p.pinned !== undefined) out.pinned = p.pinned === true;
  return out;
}

export async function createLink(db: Db, projectId: number, body: NewLink, actor: string): Promise<ProjectLink | string> {
  const c = clean(body ?? {});
  if (typeof c === "string") return c;
  if (!c.url) return "Thiếu địa chỉ liên kết";
  const title = c.title || (await fetchPageTitle(c.url)) || fallbackTitle(c.url);
  const r = await db.query<LinkRow>(
    `INSERT INTO project_links (project_id, url, title, group_name, note, pinned, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [projectId, c.url, title, c.group ?? "", c.note ?? "", c.pinned ?? false, actor]);
  return toLink(r.rows[0]);
}

const COLS = { url: "url", title: "title", group: "group_name", note: "note", pinned: "pinned" } as const;
export async function updateLink(db: Db, id: number, p: LinkPatch): Promise<ProjectLink | string | null> {
  const c = clean(p ?? {});
  if (typeof c === "string") return c;
  if (c.title === "") return "Tên liên kết không được để trống";
  const keys = (Object.keys(c) as (keyof typeof COLS)[]).filter((k) => c[k] !== undefined);
  if (!keys.length) return getLink(db, id);
  const sets = keys.map((k, i) => `${COLS[k]} = $${i + 2}`).join(", ");
  const r = (await db.query<LinkRow>(
    `UPDATE project_links SET ${sets}, updated_at = NOW() WHERE id = $1 RETURNING *`, [id, ...keys.map((k) => c[k])])).rows[0];
  return r ? toLink(r) : null;
}

export async function deleteLink(db: Db, id: number): Promise<ProjectLink | null> {
  const r = (await db.query<LinkRow>(`DELETE FROM project_links WHERE id = $1 RETURNING *`, [id])).rows[0];
  return r ? toLink(r) : null;
}

/** Trang không có tên (PDF, ảnh…): tên file nếu có đuôi, không thì tên miền. */
function fallbackTitle(url: string): string {
  const u = new URL(url);
  let last = u.pathname.split("/").pop() ?? "";
  try { last = decodeURIComponent(last); } catch { /* giữ nguyên */ }
  return (/\.\w{2,5}$/.test(last) ? last : u.hostname).slice(0, LINK_TITLE_MAX);
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
/** Tên trang từ og:title hoặc <title>. */
export function htmlTitle(html: string): string {
  const og = /<meta[^>]+property=["']og:title["'][^>]*>/i.exec(html)?.[0];
  const raw = (og && /content=["']([^"']*)["']/i.exec(og)?.[1]) || /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || "";
  return raw
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/\s+/g, " ").trim().slice(0, LINK_TITLE_MAX);
}

/** Mở chính trang được dán để lấy tên (tối đa 4 giây, 256 KB đầu). Lỗi gì cũng trả "" để dùng tên miền. */
async function fetchPageTitle(url: string): Promise<string> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(4000), redirect: "follow", headers: { "user-agent": "Mozilla/5.0 CoreDesk", accept: "text/html" } });
    if (!r.ok || !r.body || !(r.headers.get("content-type") ?? "").includes("html")) return "";
    const reader = r.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (size < 262144) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (/<\/title>/i.test(new TextDecoder().decode(value))) break;
    }
    void reader.cancel().catch(() => {});
    return htmlTitle(new TextDecoder().decode(Buffer.concat(chunks)));
  } catch {
    return "";
  }
}
