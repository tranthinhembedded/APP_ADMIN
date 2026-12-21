// Chạy dong-bo.sh với hai server thật trên máy này (cổng 47813, 47814), thay systemd và ssh bằng lệnh cục bộ.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";

const HERE = import.meta.dirname, REPO = resolve(HERE, "../..");
const T = mkdtempSync(join(tmpdir(), "dong-bo-"));
const PORT = { chinh: 47813, mini: 47814 } as const;
type May = keyof typeof PORT;
const url = (m: May) => `http://127.0.0.1:${PORT[m]}`;
const env = (m: May) => ({ ...process.env, C: join(T, m), SVC: join(T, "svc") });
const sh = (m: May, cmd: string) => execFileSync("bash", ["-c", cmd], { env: env(m), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const bat = (m: May) => sh(m, `$SVC start x`);
const tat = (m: May) => sh(m, `$SVC stop x`);
const dongBo = () => { const out = sh("mini", `"$C/bin/dong-bo.sh" 2>&1`); logAll += out; return out; };
let logAll = "";

// Thay cho systemctl --user: chạy server như dịch vụ coredesk, máy chính có ExecStartPre.
const SVC = `#!/usr/bin/env bash
if [ "$1" = stop ]; then
  [ -e "$C/pid" ] || exit 0
  kill "$(cat "$C/pid")"; while kill -0 "$(cat "$C/pid")" 2>/dev/null; do sleep 0.1; done; rm "$C/pid"; exit 0
fi
set -a; . "$C/du-phong.env"; set +a
[ "\${C##*/}" = chinh ] && "$C/bin/kiem-tra-may-kia.sh" >/dev/null
cd "${REPO}"
APP_DATA_DIR=$C/data APP_FILES_DIR=$C/files APP_HOST=127.0.0.1 setsid "$C/node/bin/node" --import tsx apps/server/src/index.ts >>"$C/server.log" 2>&1 </dev/null 9>&- &
echo $! > "$C/pid"
for i in $(seq 100); do curl -sf "http://127.0.0.1:$APP_PORT/api/health" >/dev/null && exit 0; sleep 0.1; done
echo "server không lên"; exit 1
`;

let token = "";
async function goi(m: May, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(url(m) + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { connection: "close", "x-app-token": token, ...(typeof body === "object" ? { "content-type": "application/json" } : { "content-type": "application/octet-stream" }), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${m} ${path}: ${r.status} ${await r.text()}`);
  return r.json() as Promise<any>;
}
const viec = async (m: May) => (await goi(m, "/api/projects/THU/issues")).map((i: any) => `${i.key} ${i.title}`).sort();
const themViec = (m: May, title: string) => goi(m, "/api/projects/THU/issues", { title });
const cho = async (m: May) => (await goi(m, "/api/health")).standby as boolean;
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

before(async () => {
  writeFileSync(join(T, "svc"), SVC); chmodSync(join(T, "svc"), 0o755);
  for (const m of ["chinh", "mini"] as const) {
    const c = join(T, m);
    mkdirSync(join(c, "bin"), { recursive: true }); mkdirSync(join(c, "node/bin"), { recursive: true });
    symlinkSync(process.execPath, join(c, "node/bin/node")); symlinkSync(REPO, join(c, "app"));
    for (const f of readdirSync(HERE)) if (/\.(sh|mjs)$/.test(f)) copyFileSync(join(HERE, f), join(c, "bin", f));
    writeFileSync(join(c, "du-phong.env"), [
      `APP_PORT=${PORT[m]}`, "APP_PEER_ADDRESS=127.0.0.1", "APP_REPLICA_TOKEN=thu", `LOCAL_URL=${url(m)}`,
      `PEER_URL=${url("mini")}`, `PRIMARY_URL=${url("chinh")}`, `PRIMARY_RSH="env C=${join(T, "chinh")} bash -c"`,
      `PRIMARY_RSYNC=${join(T, "chinh")}`, `PRIMARY_C=${join(T, "chinh")}`, "FAIL_LIMIT=1", "SYNC_EVERY=0", "",
    ].join("\n"));
  }
  writeFileSync(join(T, "mini/data-standby"), "");
  bat("mini"); bat("chinh");
  token = (await goi("chinh", "/api/auth/login", { name: "Thinh", pin: "1234", setupPin: true })).token;
  await goi("chinh", "/api/projects", { key: "THU", name: "Máy đếm", members: ["Thinh"] });
  await themViec("chinh", "gốc");
});
after(() => { for (const m of ["chinh", "mini"] as const) try { tat(m); } catch {} rmSync(T, { recursive: true, force: true }); });

describe("đồng bộ hai máy", () => {
  test("bình thường: mini chép theo máy chính", async () => {
    assert.match(dongBo(), /Đã kéo dữ liệu/);
    assert.deepEqual([await cho("chinh"), await cho("mini")], [false, true]);
    assert.ok(existsSync(join(T, "mini/du-phong/goc.tar.gz")));
  });

  test("sự cố 19/12: máy chính bật lúc mini tắt nên chạy dữ liệu cũ, hai bên cùng có việc mới", async () => {
    tat("chinh");
    assert.match(dongBo(), /máy này nhận việc/);
    await new Promise((r) => setTimeout(r, 2500));
    await themViec("mini", "Đạt tạo trên mini");
    await goi("mini", "/api/projects/THU/files", "nội dung mini", { "x-file-name": "mini.txt" });
    tat("mini");
    bat("chinh"); // mini tắt: không hỏi được, chạy dữ liệu cũ
    assert.deepEqual(await viec("chinh"), ["THU-1 gốc"]);
    await themViec("chinh", "tạo trên máy chính");
    await goi("chinh", "/api/projects/THU/files", "nội dung chính", { "x-file-name": "chinh.txt" });
    bat("mini");
    assert.deepEqual([await cho("chinh"), await cho("mini")], [false, false]);
    assert.match(dongBo(), /Đã gộp/);
    assert.deepEqual([await cho("chinh"), await cho("mini")], [false, true]);
    assert.deepEqual(await viec("chinh"), ["THU-1 gốc", "THU-2 Đạt tạo trên mini", "THU-3 tạo trên máy chính"]);
    assert.equal((await goi("chinh", "/api/projects/THU/files")).length, 2);
    for (const m of ["chinh", "mini"]) assert.equal(readdirSync(join(T, m, "files/THU")).length, 2, m);
    await themViec("chinh", "sau khi gộp");
    assert.match(dongBo(), /Đã kéo dữ liệu/);
  });

  test("máy chính bật lại khi mini đang phục vụ: máy chính chờ rồi nhận đủ dữ liệu", async () => {
    tat("chinh"); dongBo();
    await new Promise((r) => setTimeout(r, 2500));
    await themViec("mini", "lúc máy chính tắt");
    bat("chinh");
    assert.equal(await cho("chinh"), true);
    assert.match(dongBo(), /Đã gộp/);
    assert.equal(await cho("chinh"), false);
    assert.ok((await viec("chinh")).includes("THU-5 lúc máy chính tắt"));
  });

  test("gộp lỗi giữa chừng: mini vẫn phục vụ, sửa xong gộp lại đủ", async () => {
    tat("chinh"); dongBo();
    await new Promise((r) => setTimeout(r, 2500));
    await themViec("mini", "không được mất");
    bat("chinh");
    const nap = join(T, "chinh/bin/nap-db.sh"), ok = readFileSync(nap);
    writeFileSync(nap, "#!/bin/sh\nexit 1\n");
    assert.match(dongBo(), /LỖI gộp/);
    await new Promise((r) => setTimeout(r, 2500));
    assert.deepEqual([await cho("chinh"), await cho("mini")], [true, false]);
    assert.equal(dongBo(), ""); // chưa tới giờ thử lại
    writeFileSync(nap, ok);
    // mini mất điện đúng lúc đang gộp: cả hai cùng chờ, vẫn phải gộp chứ không bật máy chính lên với dữ liệu cũ
    rmSync(join(T, "mini/du-phong/gop-loi")); writeFileSync(join(T, "mini/data-standby"), "");
    await new Promise((r) => setTimeout(r, 2500));
    assert.match(dongBo(), /Đã gộp/);
    assert.ok((await viec("chinh")).includes("THU-6 không được mất"));
  });

  test("git: nhánh đi trước thì tiến theo, lệch nhau thì giữ cả hai", () => {
    const w = join(T, "w"), a = join(T, "chinh/data-repos/THU/fw.git"), b = join(T, "chinh/du-phong-repos/THU/fw.git");
    rmSync(join(T, "chinh/du-phong-repos"), { recursive: true, force: true });
    mkdirSync(w); git(w, "init", "-q", "-b", "main");
    const commit = (m: string) => { writeFileSync(join(w, m), m); git(w, "add", "."); git(w, "commit", "-qm", m); };
    commit("goc"); git(w, "branch", "tien"); git(w, "branch", "cu");
    for (const d of [a, b]) git(T, "clone", "-q", "--bare", w, d);
    commit("chinh"); git(w, "push", "-q", a, "main", "main:cu");
    git(w, "reset", "-q", "--hard", "HEAD~"); commit("mini"); git(w, "push", "-q", b, "main", "main:tien", "main:moi");
    const out = sh("chinh", `"$C/bin/gop-repo.sh"`);
    const refs = Object.fromEntries(git(a, "for-each-ref", "--format=%(refname:short) %(subject)").trim().split("\n").map((l) => l.split(" ")));
    const lech = Object.keys(refs).find((r) => /^may-du-phong\/.*\/main$/.test(r));
    assert.ok(lech, out);
    assert.deepEqual({ main: refs.main, tien: refs.tien, moi: refs.moi, cu: refs.cu, lech: refs[lech] }, { main: "chinh", tien: "mini", moi: "mini", cu: "chinh", lech: "mini" });
  });
});
