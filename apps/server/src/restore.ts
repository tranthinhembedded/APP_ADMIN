// Khôi phục DB từ một file sao lưu .tar.gz vào thư mục dữ liệu MỚI (phải trống).
// Dùng: npm run restore -w @app/server -- "<file .tar.gz>" "<thư mục dữ liệu mới>"
import { PGlite } from "@electric-sql/pglite";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const [file, target] = process.argv.slice(2);
if (!file || !target) {
  console.error('Dùng: restore "<file .tar.gz>" "<thư mục dữ liệu mới>"');
  process.exit(1);
}
const dir = resolve(target);
if (existsSync(dir) && readdirSync(dir).length) {
  console.error(`Thư mục ${dir} không trống. Chọn thư mục mới để không ghi đè dữ liệu đang có.`);
  process.exit(1);
}
const db = await PGlite.create({ dataDir: dir, loadDataDir: new Blob([readFileSync(file)]) });
const n = (await db.query<{ p: number; i: number }>(
  `SELECT (SELECT count(*) FROM projects)::int AS p, (SELECT count(*) FROM issues)::int AS i`)).rows[0];
await db.close();
console.log(`Đã khôi phục vào ${dir}: ${n.p} dự án, ${n.i} việc.`);
console.log("Mở app trạm chủ, bấm Đổi và nhập thư mục này vào ô Thư mục dữ liệu.");
