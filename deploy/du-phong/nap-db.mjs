// Nạp bản DB (.tar.gz, cùng định dạng bản sao lưu) vào một thư mục mới, trống.
// Dùng: node nap-db.mjs <file .tar.gz> <thư mục>. PGlite lấy từ ../app (thư mục server đã build).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [file, target] = process.argv.slice(2);
if (!file || !target) { console.error("Dùng: nap-db.mjs <file .tar.gz> <thư mục>"); process.exit(1); }
if (existsSync(target) && readdirSync(target).length) { console.error(`${target} không trống`); process.exit(1); }
const app = process.env.APP_DIR ?? resolve(dirname(fileURLToPath(import.meta.url)), "../app");
const { PGlite } = await import(pathToFileURL(join(app, "node_modules/@electric-sql/pglite/dist/index.js")).href);
const db = await PGlite.create({ dataDir: target, loadDataDir: new Blob([readFileSync(file)]) });
const n = (await db.query("SELECT (SELECT count(*) FROM projects)::int AS p, (SELECT count(*) FROM issues)::int AS i")).rows[0];
await db.close();
console.log(`Đã nạp ${file}: ${n.p} dự án, ${n.i} việc`);
