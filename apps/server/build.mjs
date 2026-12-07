// Gói server thành 1 file JS để app desktop chạy kèm (trạm chủ).
// PGlite có file wasm/data riêng nên để ngoài bundle và chép nguyên thư mục package.
import { build } from "esbuild";
import { cpSync, existsSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const out = "dist";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

await build({
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  outfile: join(out, "server.mjs"),
  external: ["@electric-sql/pglite"],
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: "warning",
});

// npm workspaces đưa package lên node_modules gốc: dò ngược lên để tìm.
let dir = resolve(".");
while (!existsSync(join(dir, "node_modules/@electric-sql/pglite"))) {
  const up = dirname(dir);
  if (up === dir) throw new Error("Không tìm thấy @electric-sql/pglite");
  dir = up;
}
cpSync(join(dir, "node_modules/@electric-sql/pglite"), join(out, "node_modules/@electric-sql/pglite"), { recursive: true });
// Nếu đã build giao diện Mobile PWA (apps/mobile/dist), chép kèm vào dist/mobile để triển khai 1 gói duy nhất.
const mobileDist = resolve("../mobile/dist");
if (existsSync(join(mobileDist, "index.html"))) {
  cpSync(mobileDist, join(out, "mobile"), { recursive: true });
  console.log("mobile pwa -> dist/mobile");
}
writeFileSync(join(out, "package.json"), JSON.stringify({ type: "module" }));
console.log("server bundle -> dist/server.mjs");
