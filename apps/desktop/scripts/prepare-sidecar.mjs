// Chép node đang chạy thành sidecar cho Tauri: binaries/node-<target-triple>[.exe]
// Trạm chủ dùng node này để chạy server, máy thành viên không cần cài Node.
import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const triple = execSync("rustc -vV").toString().match(/host: (\S+)/)[1];
const ext = process.platform === "win32" ? ".exe" : "";
const dir = join("src-tauri", "binaries");
mkdirSync(dir, { recursive: true });
const dest = join(dir, `node-${triple}${ext}`);
copyFileSync(process.execPath, dest);
console.log(`sidecar: ${process.execPath} -> ${dest}`);
