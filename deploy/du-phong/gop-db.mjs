// Gộp DB của hai máy đã cùng nhận việc. So từng dòng với bản gốc (lần cuối hai máy giống nhau) để biết bên nào thêm, sửa, xóa.
// Dùng: node gop-db.mjs <gốc> <mini> <máy chính> <ra> <chép.tsv>   (4 file đầu cùng định dạng bản sao lưu .tar.gz)
// chép.tsv: thư mục ảnh bảng trắng, ảnh tài liệu cần chép trên máy chính ("cũ<TAB>mới", tính từ thư mục files).
// Lỗi thì thoát mã 1 và không ghi file ra. PGlite lấy từ ../app như nap-db.mjs.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [baseFile, miniFile, mainFile, outFile, copyFile] = process.argv.slice(2);
if (!copyFile) { console.error("Dùng: gop-db.mjs <gốc> <mini> <máy chính> <ra> <chép.tsv>"); process.exit(1); }
const app = process.env.APP_DIR ?? resolve(dirname(fileURLToPath(import.meta.url)), "../app");
const { PGlite } = await import(pathToFileURL(join(app, "node_modules/@electric-sql/pglite/dist/index.js")).href);

// Bị xóa ở một bên là xóa luôn, dù bên kia có đổi: quyền truy cập và dữ liệu server tự sinh.
const DELETE_WINS = new Set(["members", "auth_sessions", "project_members", "conversation_members", "push_subscriptions", "notifications", "meeting_reminders", "doc_versions"]);
// Dòng phụ: cha đã bị xóa thì bỏ theo, không làm cha sống lại.
const FOLLOW_PARENT = new Set(["notifications", "meeting_reminders", "activity", "project_members", "conversation_members", "trash_items"]);
const NOISE = new Set(["last_seen", "last_used_at"]); // tự đổi khi dùng app, không tính là sửa
const TAKE_MAX = new Set(["updated_at", "last_seen", "last_used_at", "pushed_at", "next_num", "next_err", "version", "last_read_id"]);
// Dòng mới ở hai bên mà trùng khóa này thì là cùng một thứ.
const SAME_THING = {
  projects: (r) => r.key,
  conversations: (r) => r.direct_key,
  repos: (r) => `${r.project_id}/${r.name.toLowerCase()}`,
  push_subscriptions: (r) => r.endpoint,
};
// Ảnh nằm trong thư mục files theo id dòng: đổi id thì chép thư mục sang id mới.
const IMAGE_DIR = { boards: "_bang-trang", docs: "_tai-lieu" };
// Số id nằm ngoài khóa ngoại: trong link và group_key của thông báo.
const LINK_IDS = { issueId: "issues", errorId: "error_logs", meetingId: "meetings", conversationId: "conversations", messageId: "chat_messages" };
const GROUP_IDS = {
  "issue-comments": "issues", overdue: "issues", "meeting-new": "meetings", meeting: "meetings",
  "proj-chat": "projects", conv: "conversations", "error-asg": "error_logs", error: "error_logs",
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const time = (s) => (s ? Date.parse(s) : 0);
const log = (s) => console.log(`  ${s}`);
const nameOf = (r) => String(r.title ?? r.name ?? r.body ?? r.text ?? r.key ?? "").slice(0, 60);

// ---- đọc ba bản ----
const open = async (f) => {
  const db = await PGlite.create({ loadDataDir: new Blob([readFileSync(f)]) });
  await db.exec("SET TIME ZONE 'UTC'");
  return db;
};
const rows = async (db, sql, args) => (await db.query(sql, args)).rows;
const db = await open(miniFile); // DB kết quả đi lên từ bản của mini
const mainDb = await open(mainFile);
const baseDb = await open(baseFile);

const ver = async (d) => (await rows(d, "SELECT max(version) v FROM schema_version"))[0].v;
const [vMini, vMain] = [await ver(db), await ver(mainDb)];
if (vMini !== vMain) { console.error(`Hai máy khác phiên bản schema (mini ${vMini}, máy chính ${vMain}): cập nhật cho giống nhau rồi gộp lại`); process.exit(1); }

const PK = {}; // bảng -> cột khóa chính
for (const r of await rows(db, `SELECT c.relname t, array_agg(a.attname::text ORDER BY k.n) cols
  FROM pg_constraint p JOIN pg_class c ON c.oid = p.conrelid, unnest(p.conkey) WITH ORDINALITY k(att, n)
  JOIN pg_attribute a ON a.attnum = k.att WHERE p.contype = 'p' AND p.connamespace = 'public'::regnamespace AND a.attrelid = p.conrelid GROUP BY 1`)) PK[r.t] = r.cols;
const FK = (await rows(db, `SELECT c.relname t, a.attname::text col, f.relname ref, p.confdeltype = 'c' AS cascade
  FROM pg_constraint p JOIN pg_class c ON c.oid = p.conrelid JOIN pg_class f ON f.oid = p.confrelid
  JOIN pg_attribute a ON a.attrelid = p.conrelid AND a.attnum = p.conkey[1] WHERE p.contype = 'f' AND p.connamespace = 'public'::regnamespace`));
const pk = (t, r) => PK[t].map((c) => r[c]).join("\u0001");

// Cha trước, con sau.
const TABLES = [];
const visit = (t) => { if (TABLES.includes(t)) return; for (const f of FK) if (f.t === t && f.ref !== t) visit(f.ref); TABLES.push(t); };
Object.keys(PK).sort().forEach(visit);

const read = async (d) => {
  const have = new Set((await rows(d, "SELECT tablename t FROM pg_tables WHERE schemaname = 'public'")).map((r) => r.t));
  const out = {};
  for (const t of TABLES) out[t] = have.has(t) ? (await rows(d, `SELECT to_jsonb(x) j FROM "${t}" x`)).map((r) => r.j) : [];
  return out;
};
const index = (data) => Object.fromEntries(TABLES.map((t) => [t, new Map(data[t].map((r) => [pk(t, r), r]))]));
const base = index(await read(baseDb));
const miniRows = await read(db);
const mainRows = await read(mainDb);
const original = index(structuredClone(miniRows));

// ---- 1. dòng mới ở máy chính trùng id với dòng khác ở mini: đổi id bên máy chính ----
const copies = [];
const rawId = new Map(); // tin nhắn: id sau khi đổi -> id cũ trên máy chính (để tính đã đọc)
const born = (r) => r.created_at ?? r.deleted_at ?? JSON.stringify(r);
const remap = {}; // bảng -> Map(id cũ -> id mới)
const remapRefs = (list, t, self) => {
  for (const f of FK) if (f.t === t && (f.ref === t) === self && remap[f.ref]) for (const r of list) r[f.col] = remap[f.ref].get(r[f.col]) ?? r[f.col];
};
for (const t of TABLES) {
  remap[t] = new Map();
  remapRefs(mainRows[t], t, false);
  if (!PK[t].includes("id") || typeof (mainRows[t][0] ?? miniRows[t][0])?.id !== "number") continue;
  const mine = new Map(miniRows[t].map((r) => [r.id, r]));
  const key = SAME_THING[t];
  const mineByKey = new Map(key ? miniRows[t].filter((r) => key(r) != null).map((r) => [key(r), r.id]) : []);
  let next = Math.max(0, ...miniRows[t].map((r) => r.id), ...mainRows[t].map((r) => r.id));
  for (const r of mainRows[t]) {
    if (base[t].has(pk(t, r))) continue;
    const twin = key && key(r) != null ? mineByKey.get(key(r)) : undefined;
    const clash = mine.get(r.id);
    if (twin !== undefined) { if (twin !== r.id) remap[t].set(r.id, twin); }
    else if (clash && born(clash) !== born(r)) remap[t].set(r.id, ++next);
  }
  for (const r of mainRows[t]) {
    const id = remap[t].get(r.id);
    if (t === "chat_messages") rawId.set(id ?? r.id, r.id);
    if (id === undefined || base[t].has(pk(t, r))) continue;
    if (IMAGE_DIR[t]) {
      const proj = mainRows.projects.find((p) => p.id === r.project_id).key;
      copies.push(`${proj}/${IMAGE_DIR[t]}/${r.id}\t${proj}/${IMAGE_DIR[t]}/${id}\n`);
    }
    r.id = id;
  }
  remapRefs(mainRows[t], t, true); // khóa trỏ vào chính bảng này (dự án cha, tin trả lời)
}
function fixNotification(n, ids) {
  for (const [k, t] of Object.entries(LINK_IDS)) if (ids[t]?.has(n.link?.[k])) n.link[k] = ids[t].get(n.link[k]);
  const m = /^([a-z-]+):(\d+)(.*)$/.exec(n.group_key ?? "");
  const id = m && ids[GROUP_IDS[m[1]]]?.get(Number(m[2]));
  if (id) n.group_key = `${m[1]}:${id}${m[3]}`;
}
for (const n of mainRows.notifications) if (!base.notifications.has(pk("notifications", n))) fixNotification(n, remap);

// ---- 2. mã việc, mã lỗi trùng: bên tạo sau lấy số kế tiếp ----
const projKey = new Map([...miniRows.projects, ...mainRows.projects].map((p) => [p.id, p.key]));
for (const [t, counter, code] of [["issues", "next_num", (k, n) => `${k}-${n}`], ["error_logs", "next_err", (k, n) => `${k}-E${n}`]]) {
  const sides = [miniRows, mainRows];
  const taken = new Map(); // "dự án/số" -> dòng đang giữ
  const top = new Map();
  for (const s of sides) for (const p of s.projects) top.set(p.id, Math.max(top.get(p.id) ?? 1, p[counter]));
  for (const s of sides) for (const r of s[t]) top.set(r.project_id, Math.max(top.get(r.project_id), r.num + 1));
  for (const s of sides) for (const r of s[t]) if (base[t].has(pk(t, r))) taken.set(`${r.project_id}/${r.num}`, r.id);
  const fresh = sides.flatMap((s) => s[t].filter((r) => !base[t].has(pk(t, r))).map((r) => ({ s, r })))
    .sort((a, b) => time(a.r.created_at) - time(b.r.created_at));
  for (const { s, r } of fresh) {
    const slot = `${r.project_id}/${r.num}`;
    const holder = taken.get(slot);
    if (holder === undefined || holder === r.id) { taken.set(slot, r.id); continue; }
    const from = code(projKey.get(r.project_id), r.num);
    r.num = top.get(r.project_id);
    top.set(r.project_id, r.num + 1);
    taken.set(`${r.project_id}/${r.num}`, r.id);
    const to = code(projKey.get(r.project_id), r.num);
    for (const a of s.activity) if (a.target_key === from && !base.activity.has(pk("activity", a))) a.target_key = to;
    for (const n of s.notifications) {
      if (n.link?.issueId === r.id && t === "issues") n.link.issueKey = to;
      else if (n.link?.errorId === r.id && t === "error_logs") n.link.errorKey = to;
      else continue;
      n.title = n.title.replace(from, to);
    }
    log(`đổi mã ${from} thành ${to}: ${nameOf(r)}`);
  }
  for (const s of sides) for (const p of s.projects) if (top.has(p.id)) p[counter] = top.get(p.id);
}

// ---- 3. tin nhắn mới ở cả hai bên: xếp lại id theo giờ gửi, tính lại đã đọc ----
const scopeOf = (r) => (r.conversation_id != null ? `c${r.conversation_id}` : `p${r.project_id}`);
const isNew = (r) => !base.chat_messages.has(pk("chat_messages", r));
{
  const mineIds = new Set(miniRows.chat_messages.map((r) => r.id));
  const theirIds = new Set(mainRows.chat_messages.map((r) => r.id));
  const scopes = new Map();
  for (const r of [...miniRows.chat_messages, ...mainRows.chat_messages.filter((x) => !mineIds.has(x.id))])
    if (isNew(r)) scopes.set(scopeOf(r), [...(scopes.get(scopeOf(r)) ?? []), r]);
  const moved = new Map();
  for (const [scope, list] of scopes) {
    list.sort((a, b) => time(a.created_at) - time(b.created_at) || a.id - b.id);
    const mixed = list.some((r) => !theirIds.has(r.id)) && list.some((r) => !mineIds.has(r.id));
    const ids = list.map((r) => r.id);
    if (mixed) ids.sort((a, b) => a - b);
    // Đã đọc: tới ngay trước tin đầu tiên người đó chưa xem ở cả hai bên.
    const conv = Number(scope.slice(1));
    const lastBase = Math.max(0, ...[...base.chat_messages.values()].filter((r) => scopeOf(r) === scope).map((r) => r.id));
    const cursors = scope[0] === "c" ? [miniRows, mainRows].map((s) => new Map(s.conversation_members.filter((m) => m.conversation_id === conv).map((m) => [m.member, m]))) : [];
    for (const member of new Set(cursors.flatMap((c) => [...c.keys()]))) {
      const [a, b] = cursors.map((c) => c.get(member));
      let read = Math.max(Math.min(a?.last_read_id ?? 0, lastBase), Math.min(b?.last_read_id ?? 0, lastBase));
      if (read >= lastBase) for (let i = 0; i < list.length; i++) {
        const r = list[i];
        const seen = r.sender === member || (mineIds.has(r.id) && r.id <= (a?.last_read_id ?? 0)) || (theirIds.has(r.id) && rawId.get(r.id) <= (b?.last_read_id ?? 0));
        if (!seen) break;
        read = ids[i];
      }
      for (const m of [a, b]) if (m) m.last_read_id = read;
    }
    if (mixed) list.forEach((r, i) => moved.set(r.id, ids[i]));
  }
  for (const s of [miniRows, mainRows]) {
    for (const r of s.chat_messages) { r.id = moved.get(r.id) ?? r.id; r.reply_to_id = moved.get(r.reply_to_id) ?? r.reply_to_id; }
    for (const n of s.notifications) if (moved.has(n.link?.messageId)) n.link.messageId = moved.get(n.link.messageId);
  }
}

// ---- 4. gộp từng dòng ----
const mini = index(miniRows), main = index(mainRows);
const changed = (r, b) => Object.keys(r).some((c) => !NOISE.has(c) && !same(r[c], b[c]));
const newerElement = (a, b) => (a.version !== b.version ? a.version > b.version : a.versionNonce < b.versionNonce);
function mergeElements(a, b) {
  const out = new Map(a.map((e) => [e.id, e]));
  for (const e of b) if (!out.has(e.id) || newerElement(e, out.get(e.id))) out.set(e.id, e);
  return [...out.values()];
}
const lostDocs = [];
function mergeRow(t, m, c, b) {
  if (same(m, c)) return m;
  const out = { ...m }, clash = [];
  const mainNewer = time(c.updated_at) > time(m.updated_at); // không có giờ sửa thì theo mini
  for (const col of Object.keys(m)) {
    if (same(m[col], c[col]) || (b && same(c[col], b[col]))) continue;
    if (b && same(m[col], b[col])) { out[col] = c[col]; continue; }
    if (TAKE_MAX.has(col)) out[col] = (typeof m[col] === "number" ? c[col] > m[col] : time(c[col]) > time(m[col])) ? c[col] : m[col];
    else if (t === "boards" && col === "elements") out[col] = mergeElements(m[col], c[col]);
    else if (col === "updated_by") continue;
    else { if (mainNewer) out[col] = c[col]; clash.push(col); }
  }
  if ("updated_by" in m && mainNewer) out.updated_by = c.updated_by;
  const real = clash.filter((x) => x !== "position");
  if (real.length && !DELETE_WINS.has(t)) log(`cùng sửa ${t} "${nameOf(out)}" (${real.join(", ")}): lấy bản ${mainNewer ? "máy chính" : "mini"}`);
  if (t === "docs" && (real.includes("title") || real.includes("body"))) {
    const lost = mainNewer ? m : c;
    lostDocs.push({ doc_id: out.id, version: lost.version, title: lost.title, body: lost.body, saved_by: lost.updated_by, created_at: lost.updated_at });
    out.version++;
  }
  return out;
}
const final = {}, dropped = {};
for (const t of TABLES) {
  final[t] = new Map(); dropped[t] = new Map();
  for (const k of new Set([...mini[t].keys(), ...main[t].keys()])) {
    const m = mini[t].get(k), c = main[t].get(k), b = base[t].get(k);
    if (m && c) final[t].set(k, mergeRow(t, m, c, b));
    else if (!b || (!DELETE_WINS.has(t) && changed(m ?? c, b))) final[t].set(k, m ?? c);
    else dropped[t].set(k, m ?? c);
  }
}

// ---- 5. con còn mà cha đã bị xóa: có người vừa làm việc trên đó, giữ lại cả cha lẫn các con cũ ----
const revived = [];
const parentOf = (f, r) => (r[f.col] == null ? undefined : String(r[f.col]));
const revive = (t, k) => {
  const r = dropped[t].get(k);
  if (!r || final[t].has(k)) return;
  final[t].set(k, r); dropped[t].delete(k); revived.push([t, r]);
  log(`giữ lại ${t} "${nameOf(r)}": một máy xóa nhưng máy kia có người vừa sửa`);
  reviveChildren(t, k);
};
const reviveChildren = (t, k) => {
  for (const f of FK) if (f.ref === t && f.cascade)
    for (const [ck, c] of [...dropped[f.t]]) if (parentOf(f, c) === k) {
      final[f.t].set(ck, c); dropped[f.t].delete(ck);
      reviveChildren(f.t, ck);
    }
};
// Dòng có ở một bên, bên kia đã xóa, nhưng được giữ vì vừa sửa: lấy lại cả các con của nó.
for (const t of TABLES) for (const [k, r] of [...final[t]]) if (base[t].has(k) && !(mini[t].has(k) && main[t].has(k))) {
  revived.push([t, r]);
  log(`giữ lại ${t} "${nameOf(r)}": một máy xóa nhưng máy kia có người vừa sửa`);
  reviveChildren(t, k);
}
for (let again = true; again;) {
  again = false;
  for (const f of FK) for (const [k, r] of [...final[f.t]]) {
    const p = parentOf(f, r);
    if (p === undefined || final[f.ref].has(p)) continue;
    if (f.cascade && !FOLLOW_PARENT.has(f.t) && dropped[f.ref].has(p)) { revive(f.ref, p); again = true; }
  }
}
for (const t of TABLES) for (const f of FK) if (f.t === t) for (const [k, r] of [...final[t]]) { // cha trước con sau
  const p = parentOf(f, r);
  if (p === undefined || final[f.ref].has(p)) continue;
  if (f.cascade) final[t].delete(k); else r[f.col] = null;
}
for (const [t, r] of revived) { // còn sống thì không nằm trong thùng rác nữa
  const kind = { issues: "issue", docs: "doc" }[t];
  if (kind) for (const [k, x] of final.trash_items) if (x.kind === kind && x.payload?.[kind]?.id === r.id) final.trash_items.delete(k);
}
// Mỗi người chỉ có một thông báo chưa đọc cho mỗi nhóm: giữ bản mới nhất.
const openGroup = new Map();
for (const [k, n] of final.notifications) {
  if (n.read_at || n.group_key == null) continue;
  const g = `${n.recipient}\u0001${n.group_key}`, prev = openGroup.get(g);
  if (prev && time(final.notifications.get(prev).updated_at) >= time(n.updated_at)) { final.notifications.delete(k); continue; }
  if (prev) final.notifications.delete(prev);
  openGroup.set(g, k);
}

// ---- 6. ghi lên bản của mini ----
let added = 0, updated = 0, removed = 0;
await db.transaction(async (tx) => {
  await tx.exec("SET LOCAL session_replication_role = replica"); // tắt khóa ngoại lúc ghi, kiểm lại bên dưới
  const insert = (t, r) => tx.query(`INSERT INTO "${t}" (${Object.keys(r).map((c) => `"${c}"`)}) SELECT ${Object.keys(r).map((c) => `r."${c}"`)} FROM jsonb_populate_record(NULL::"${t}", $1::jsonb) r`, [JSON.stringify(r)]);
  for (const t of TABLES) {
    const put = [];
    const drop = (k, r) => tx.query(`DELETE FROM "${t}" WHERE ${PK[t].map((c, i) => `"${c}" = $${i + 1}`).join(" AND ")}`, PK[t].map((c) => r[c]));
    for (const [k, r] of original[t]) if (!same(final[t].get(k), r)) { await drop(k, r); if (!final[t].has(k)) removed++; }
    for (const [k, r] of final[t]) if (!same(original[t].get(k), r)) { put.push(r); if (original[t].has(k)) updated++; else added++; }
    for (const r of put) await insert(t, r);
  }
  const seqs = await tx.query(`SELECT c.relname t, a.attname::text col, pg_get_serial_sequence(quote_ident(c.relname), a.attname) s
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
    AND pg_get_serial_sequence(quote_ident(c.relname), a.attname) IS NOT NULL`);
  const top = async (d, s) => Number((await d.query(`SELECT last_value v FROM ${s}`)).rows[0].v);
  for (const { t, col, s } of seqs.rows) { // không dùng lại id đã cấp ở bên nào
    const max = Number((await tx.query(`SELECT coalesce(max("${col}"), 0) m FROM "${t}"`)).rows[0].m);
    await tx.query(`SELECT setval($1, $2)`, [s, Math.max(1, max, await top(tx, s), await top(mainDb, s))]);
  }
  await tx.exec("SET LOCAL session_replication_role = origin");
  for (const d of lostDocs) await tx.query(`INSERT INTO doc_versions (doc_id, version, title, body, saved_by, created_at) VALUES ($1,$2,$3,$4,$5,$6)`, [d.doc_id, d.version, d.title, d.body, d.saved_by, d.created_at]);
  for (const f of FK) {
    const bad = (await tx.query(`SELECT count(*)::int n FROM "${f.t}" x WHERE x."${f.col}" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "${f.ref}" p WHERE p.id = x."${f.col}")`)).rows[0].n;
    if (bad) throw new Error(`${f.t}.${f.col}: ${bad} dòng trỏ vào ${f.ref} không có`);
  }
});
writeFileSync(copyFile, copies.join(""));
writeFileSync(`${outFile}.tmp`, Buffer.from(await (await db.dumpDataDir("gzip")).arrayBuffer()));
renameSync(`${outFile}.tmp`, outFile);
console.log(`Đã gộp: ${final.projects.size} dự án, ${final.issues.size} việc (so với mini: thêm ${added} dòng, sửa ${updated}, xóa ${removed})`);
process.exit(0);
