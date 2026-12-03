import { mkdir, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BackupInfo } from "@app/shared";
import type { Db } from "./db.js";

const NAME = /^app-admin_\d{8}-\d{6}\.tar\.gz$/;

function stamp(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Sao lưu cả thư mục DB thành 1 file .tar.gz sang thư mục khác (VD: Google Drive).
 * Ghi ra file .tmp rồi mới đổi tên, để Drive không đồng bộ file đang ghi dở.
 * Lỗi sao lưu chỉ ghi nhận và báo lên app, không làm dừng server.
 */
export class Backup {
  info: BackupInfo;
  dirty = false;
  private running: Promise<void> | null = null;

  constructor(private db: Db, dir: string | null, private keep: number, private onChange: (b: BackupInfo) => void) {
    this.info = { dir, lastAt: null, lastFile: null, sizeKb: null, error: null };
  }

  run(reason: string): Promise<void> {
    if (!this.info.dir) return Promise.resolve();
    this.running ??= this.doRun(reason).finally(() => (this.running = null));
    return this.running;
  }

  private async doRun(reason: string) {
    const dir = this.info.dir!;
    try {
      this.dirty = false;
      const blob = await this.db.dumpDataDir("gzip");
      const buf = Buffer.from(await blob.arrayBuffer());
      await mkdir(dir, { recursive: true });
      const name = `app-admin_${stamp()}.tar.gz`;
      await writeFile(join(dir, name + ".tmp"), buf);
      await rename(join(dir, name + ".tmp"), join(dir, name));
      this.info = { ...this.info, lastAt: new Date().toISOString(), lastFile: name, sizeKb: Math.round(buf.length / 1024), error: null };
      await this.prune(dir);
      console.log(`[backup] ${reason}: ${name} (${this.info.sizeKb} KB)`);
    } catch (e) {
      this.dirty = true; // lần sau thử lại
      const code = (e as NodeJS.ErrnoException).code;
      this.info = { ...this.info, error: `Không ghi được vào ${dir}${code ? ` (${code})` : ""}` };
      console.error(`[backup] ${reason} LỖI: ${(e as Error).message}`);
    }
    this.onChange(this.info);
  }

  /** Chỉ xoá file sao lưu do app tạo (đúng mẫu tên), giữ lại `keep` bản mới nhất. */
  private async prune(dir: string) {
    const files = (await readdir(dir)).filter((f) => NAME.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - this.keep))) await unlink(join(dir, f)).catch(() => {});
  }
}
