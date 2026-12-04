// Bảng trắng: trang của từng dự án, gộp hình từ nhiều máy và ghi xuống DB theo đợt.
import { BOARD_MAX_ELEMENTS, type Board, type BoardElement, type BoardInfo } from "@app/shared";
import type { Db } from "./db.js";

const iso = (d: Date | string) => new Date(d).toISOString();
/** Ghi xuống DB sau khi ngừng sửa chừng này (ms): vẽ liên tục không ghi đĩa mỗi nét. */
const SAVE_MS = Number(process.env.APP_BOARD_SAVE_MS ?? 2000);
/** Hình đã xóa giữ lại để máy khác biết mà xóa theo; quá 7 ngày thì bỏ hẳn. */
const TOMBSTONE_DAYS = 7;

interface Row {
  id: number; project_id: number; key: string; title: string; position: number;
  created_by: string; created_at: Date; updated_by: string; updated_at: Date;
}
interface Live { row: Row; els: Map<string, BoardElement>; dirty: boolean; timer?: NodeJS.Timeout; saving: Promise<void> }

const visible = (els: Iterable<BoardElement>) => { let n = 0; for (const e of els) if (!e.isDeleted) n++; return n; };
const toInfo = (r: Row, count: number): BoardInfo => ({
  id: r.id, projectId: r.project_id, projectKey: r.key, title: r.title, position: r.position, elementCount: count,
  createdBy: r.created_by, createdAt: iso(r.created_at), updatedBy: r.updated_by, updatedAt: iso(r.updated_at),
});

/** Hình hợp lệ: có id chuỗi ngắn và version, versionNonce là số nguyên. */
export function validElement(e: unknown): e is BoardElement {
  if (!e || typeof e !== "object") return false;
  const x = e as BoardElement;
  return typeof x.id === "string" && x.id.length > 0 && x.id.length <= 64
    && Number.isSafeInteger(x.version) && Number.isSafeInteger(x.versionNonce);
}
/** Bản đến có mới hơn bản đang giữ không (cùng luật với Excalidraw). */
const newer = (inc: BoardElement, cur: BoardElement | undefined) =>
  !cur || inc.version > cur.version || (inc.version === cur.version && inc.versionNonce < cur.versionNonce);

const COLS = `b.id, b.project_id, p.key, b.title, b.position, b.created_by, b.created_at, b.updated_by, b.updated_at`;
const FROM = `FROM boards b JOIN projects p ON p.id = b.project_id`;

export class BoardStore {
  private live = new Map<number, Live>();
  constructor(private db: Db, private onError: (msg: string) => void) {}

  async list(key: string): Promise<BoardInfo[]> {
    const rows = (await this.db.query<Row & { n: number }>(
      `SELECT ${COLS},
        (SELECT count(*)::int FROM jsonb_array_elements(b.elements) e WHERE coalesce((e->>'isDeleted')::boolean, false) = false) AS n
       ${FROM} WHERE p.key = $1 ORDER BY b.position, b.id`, [key])).rows;
    return rows.map((r) => {
      const l = this.live.get(r.id);
      return l ? toInfo(l.row, visible(l.els.values())) : toInfo(r, r.n);
    });
  }

  /** Trang đang giữ trong RAM (nạp từ DB lần đầu). Không có thì null. */
  private async open(id: number): Promise<Live | null> {
    const have = this.live.get(id);
    if (have) return have;
    const r = (await this.db.query<Row & { elements: BoardElement[] }>(`SELECT ${COLS}, b.elements ${FROM} WHERE b.id = $1`, [id])).rows[0];
    if (!r) return null;
    if (this.live.has(id)) return this.live.get(id)!; // máy khác vừa nạp trong lúc chờ DB
    const cut = Date.now() - TOMBSTONE_DAYS * 86_400_000;
    const els = new Map<string, BoardElement>();
    for (const e of r.elements ?? []) {
      if (!validElement(e)) continue;
      if (e.isDeleted && typeof e.updated === "number" && e.updated < cut) continue;
      els.set(e.id, e);
    }
    const { elements: _drop, ...row } = r;
    const l: Live = { row, els, dirty: false, saving: Promise.resolve() };
    this.live.set(id, l);
    return l;
  }

  async info(id: number): Promise<BoardInfo | null> {
    const l = await this.open(id);
    return l ? toInfo(l.row, visible(l.els.values())) : null;
  }
  async get(id: number, files: string[]): Promise<Board | null> {
    const l = await this.open(id);
    return l ? { ...toInfo(l.row, visible(l.els.values())), elements: [...l.els.values()], files } : null;
  }

  async create(projectId: number, title: string, actor: string): Promise<BoardInfo> {
    const r = await this.db.query<{ id: number }>(
      `INSERT INTO boards (project_id, title, position, created_by, updated_by)
       VALUES ($1, $2, (SELECT coalesce(max(position), -1) + 1 FROM boards WHERE project_id = $1), $3, $3) RETURNING id`,
      [projectId, title, actor]);
    return (await this.info(r.rows[0].id))!;
  }

  async patch(id: number, p: { title?: string; position?: number }, actor: string): Promise<BoardInfo | null> {
    const l = await this.open(id);
    if (!l) return null;
    const r = (await this.db.query<{ updated_at: Date }>(
      `UPDATE boards SET title = COALESCE($2, title), position = COALESCE($3, position), updated_by = $4, updated_at = now()
       WHERE id = $1 RETURNING updated_at`, [id, p.title ?? null, p.position ?? null, actor])).rows[0];
    if (!r) { this.live.delete(id); return null; }
    if (p.title !== undefined) l.row.title = p.title;
    if (p.position !== undefined) l.row.position = p.position;
    l.row.updated_by = actor;
    l.row.updated_at = r.updated_at;
    return toInfo(l.row, visible(l.els.values()));
  }

  async remove(id: number): Promise<BoardInfo | null> {
    const before = await this.info(id);
    if (!before) return null;
    const l = this.live.get(id);
    if (l?.timer) clearTimeout(l.timer);
    this.live.delete(id);
    if (l) await l.saving.catch(() => {}); // đợi lần ghi đang chạy xong rồi mới xóa
    await this.db.query(`DELETE FROM boards WHERE id = $1`, [id]);
    return before;
  }

  /**
   * Gộp hình từ một máy. Trả về các hình được nhận (mới hơn bản đang giữ) để gửi tiếp cho máy khác.
   * Hình mới làm trang vượt BOARD_MAX_ELEMENTS thì bị bỏ, kèm lý do.
   */
  async apply(id: number, incoming: unknown[], actor: string): Promise<{ accepted: BoardElement[]; rejected: number } | null> {
    const l = await this.open(id);
    if (!l) return null;
    const accepted: BoardElement[] = [];
    let rejected = 0;
    let size = l.els.size;
    for (const e of incoming) {
      if (!validElement(e)) { rejected++; continue; }
      const cur = l.els.get(e.id);
      if (!newer(e, cur)) continue;
      if (!cur && size >= BOARD_MAX_ELEMENTS) { rejected++; continue; }
      if (!cur) size++;
      l.els.set(e.id, e);
      accepted.push(e);
    }
    if (accepted.length) {
      l.row.updated_by = actor;
      l.row.updated_at = new Date();
      this.schedule(id, l);
    }
    return { accepted, rejected };
  }

  private schedule(id: number, l: Live) {
    l.dirty = true;
    if (l.timer) clearTimeout(l.timer);
    l.timer = setTimeout(() => { l.timer = undefined; void this.save(id, l); }, SAVE_MS);
  }

  private save(id: number, l: Live): Promise<void> {
    l.saving = l.saving.then(async () => {
      if (!l.dirty || this.live.get(id) !== l) return;
      l.dirty = false;
      try {
        await this.db.query(`UPDATE boards SET elements = $2, updated_by = $3, updated_at = $4 WHERE id = $1`,
          [id, JSON.stringify([...l.els.values()]), l.row.updated_by, l.row.updated_at]);
      } catch (e) {
        l.dirty = true;
        this.onError(`[board ${id}] không ghi được: ${(e as Error).message}`);
      }
    });
    return l.saving;
  }

  /** Ghi ngay mọi trang đang chờ (trước khi sao lưu hoặc tắt server). */
  async flush(): Promise<void> {
    const jobs: Promise<void>[] = [];
    for (const [id, l] of this.live) {
      if (l.timer) { clearTimeout(l.timer); l.timer = undefined; }
      if (l.dirty) jobs.push(this.save(id, l));
    }
    await Promise.all(jobs);
  }
  get pending() { for (const l of this.live.values()) if (l.dirty) return true; return false; }
}
