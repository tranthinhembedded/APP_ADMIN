// Gộp DB hai máy: chạy đúng chương trình gop-db.mjs trên DB có schema thật của server.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { openDb } from "../../apps/server/src/db.ts";

const HERE = import.meta.dirname;
const T = mkdtempSync(join(tmpdir(), "gop-db-"));
after(() => rmSync(T, { recursive: true, force: true }));

const load = (f: string) => PGlite.create({ loadDataDir: new Blob([readFileSync(f)]) });
const save = async (db: PGlite, f: string) => writeFileSync(f, Buffer.from(await (await db.dumpDataDir("gzip")).arrayBuffer()));

const BASE = `
  INSERT INTO projects (id, key, name, next_num) VALUES (1,'DSP','Máy đếm',4),(2,'CTH','Chuyền treo',1);
  INSERT INTO members (name, pin_hash) VALUES ('Thinh','a:b'),('Đạt','c:d'),('An','e:f');
  INSERT INTO project_members (project_id, member) VALUES (1,'Thinh'),(1,'Đạt'),(1,'An');
  INSERT INTO issues (id, project_id, num, title, status, updated_at) VALUES
    (1,1,1,'Việc một','todo','2026-12-15T00:00Z'),(2,1,2,'Việc hai','todo','2026-12-15T00:00Z'),(3,1,3,'Việc ba','todo','2026-12-15T00:00Z');
  INSERT INTO checklist_items (id, issue_id, text, position) VALUES (1,2,'con của hai',1),(2,3,'con của ba',1);
  INSERT INTO docs (id, project_id, title, body, updated_by, updated_at) VALUES (1,1,'Tài liệu','gốc','Thinh','2026-12-15T00:00Z');
  INSERT INTO boards (id, project_id, title, elements, created_by, updated_by) VALUES (1,1,'Trang','[{"id":"x","version":1,"versionNonce":5}]','Thinh','Thinh');
  INSERT INTO conversations (id, kind, direct_key, created_by) VALUES (1,'direct','Thinh|Đạt','Thinh');
  INSERT INTO chat_messages (id, conversation_id, sender, body, created_at) VALUES (1,1,'Thinh','chào','2026-12-15T00:00Z');
  INSERT INTO conversation_members (conversation_id, member, last_read_id) VALUES (1,'Thinh',1),(1,'Đạt',1);
  INSERT INTO auth_sessions (token, member_name) VALUES ('tok-an','An');
  SELECT setval(pg_get_serial_sequence(t,'id'), 10) FROM unnest(ARRAY['projects','issues','checklist_items','docs','boards','conversations','chat_messages']) t;`;

let n = 0;
/** Dựng gốc, cho mỗi máy sửa một kiểu, gộp rồi trả DB kết quả. */
async function merge(mini: string, main: string, base = BASE) {
  const d = join(T, String(++n));
  const b = await openDb(d);
  await b.exec(base);
  await save(b, `${d}-goc.tgz`);
  await b.close();
  for (const [name, sql] of [["mini", mini], ["chinh", main]]) {
    const x = await load(`${d}-goc.tgz`);
    await x.exec(sql);
    await save(x, `${d}-${name}.tgz`);
    await x.close();
  }
  return run(`${d}-goc.tgz`, `${d}-mini.tgz`, `${d}-chinh.tgz`, d);
}
async function run(goc: string, mini: string, chinh: string, d: string) {
  const log = execFileSync(process.execPath, [join(HERE, "gop-db.mjs"), goc, mini, chinh, `${d}-gop.tgz`, `${d}-chep.tsv`],
    { env: { ...process.env, APP_DIR: resolve(HERE, "../..") }, encoding: "utf8" });
  const db = await load(`${d}-gop.tgz`);
  const q = async (s: string) => (await db.query<Record<string, any>>(s)).rows;
  return { q, db, log, d, copies: readFileSync(`${d}-chep.tsv`, "utf8"), files: [`${d}-goc.tgz`, `${d}-mini.tgz`, `${d}-chinh.tgz`] };
}

describe("gộp DB hai máy", () => {
  test("hai bên cùng thêm việc: giữ cả hai, trùng mã thì bên tạo sau lấy số kế tiếp", async () => {
    const add = (title: string, at: string, item: string) => `
      INSERT INTO issues (project_id, num, title, created_at) VALUES (1,4,'${title}','${at}');
      UPDATE projects SET next_num = 5 WHERE id = 1;
      INSERT INTO checklist_items (issue_id, text) VALUES (11,'${item}');
      INSERT INTO activity (project_id, actor, action, target_key, detail) VALUES (1,'Đạt','issue.created','DSP-4','{"title":"${title}"}');
      INSERT INTO notifications (recipient, kind, project_id, title, actor, link, group_key)
        VALUES ('Thinh','issue.due',1,'Đã trễ hạn · DSP-4','','{"issueId":11,"issueKey":"DSP-4"}','overdue:11:2026-12-20');`;
    const { q, db } = await merge(add("ở mini", "2026-12-16T01:00Z", "con mini"), add("ở máy chính", "2026-12-16T02:00Z", "con chính"));
    assert.deepEqual(await q(`SELECT i.num, i.title, c.text FROM issues i JOIN checklist_items c ON c.issue_id=i.id WHERE num>3 ORDER BY num`),
      [{ num: 4, title: "ở mini", text: "con mini" }, { num: 5, title: "ở máy chính", text: "con chính" }]);
    assert.deepEqual(await q(`SELECT next_num FROM projects WHERE id=1`), [{ next_num: 6 }]);
    assert.deepEqual(await q(`SELECT target_key k, detail->>'title' t FROM activity ORDER BY k`), [{ k: "DSP-4", t: "ở mini" }, { k: "DSP-5", t: "ở máy chính" }]);
    // thông báo của việc đổi số phải trỏ đúng việc
    const bad = await q(`SELECT 1 FROM notifications n LEFT JOIN issues i ON i.id=(n.link->>'issueId')::int
      WHERE i.id IS NULL OR n.link->>'issueKey' <> 'DSP-'||i.num OR n.title NOT LIKE '%DSP-'||i.num OR n.group_key <> 'overdue:'||i.id||':2026-12-20'`);
    assert.equal(bad.length, 0);
    assert.equal((await q(`SELECT 1 FROM notifications`)).length, 2);
    // thêm mới sau khi gộp không đụng id cũ
    await db.query(`INSERT INTO issues (project_id, num, title) VALUES (1,6,'sau gộp')`);
  });

  test("cùng sửa một việc: khác ô giữ cả hai, cùng ô lấy bản mới hơn", async () => {
    const { q } = await merge(
      `UPDATE issues SET status='done', title='tên mini', updated_at='2026-12-16T01:00Z' WHERE id=1`,
      `UPDATE issues SET assignee='Đạt', title='tên chính', updated_at='2026-12-16T02:00Z' WHERE id=1`);
    assert.deepEqual(await q(`SELECT status, assignee, title FROM issues WHERE id=1`), [{ status: "done", assignee: "Đạt", title: "tên chính" }]);
  });

  test("một bên xóa: bên kia không đụng thì xóa, có sửa thì giữ cả việc con", async () => {
    const del = `DELETE FROM issues WHERE id IN (1,2,3);
      INSERT INTO trash_items (project_id, kind, title, payload, deleted_by) VALUES
        (1,'issue','một','{"issue":{"id":1}}','Thinh'),(1,'issue','hai','{"issue":{"id":2}}','Thinh'),(1,'issue','ba','{"issue":{"id":3}}','Thinh')`;
    const edit = `UPDATE issues SET title='hai đã sửa' WHERE id=2; INSERT INTO checklist_items (issue_id, text) VALUES (3,'thêm vào ba')`;
    for (const [a, b] of [[del, edit], [edit, del]]) {
      const { q } = await merge(a, b);
      assert.deepEqual(await q(`SELECT id, title FROM issues ORDER BY id`), [{ id: 2, title: "hai đã sửa" }, { id: 3, title: "Việc ba" }]);
      assert.deepEqual(await q(`SELECT text FROM checklist_items ORDER BY id`), [{ text: "con của hai" }, { text: "con của ba" }, { text: "thêm vào ba" }]);
      assert.deepEqual(await q(`SELECT title FROM trash_items`), [{ title: "một" }]);
    }
  });

  test("thông báo tự sinh không làm sống lại dự án đã xóa", async () => {
    const { q } = await merge(`DELETE FROM projects WHERE id=1`,
      `INSERT INTO notifications (recipient, kind, project_id, title, actor, link) VALUES ('Thinh','issue.due',1,'x','','{}')`);
    assert.deepEqual(await q(`SELECT key FROM projects`), [{ key: "CTH" }]);
    assert.equal((await q(`SELECT 1 FROM notifications`)).length, 0);
  });

  test("hai bên cùng tạo một dự án cùng mã: thành một, đủ việc cả hai", async () => {
    const add = (t: string, at: string) => `INSERT INTO projects (key, name, next_num) VALUES ('INM','${t}',2);
      INSERT INTO issues (project_id, num, title, created_at) VALUES (11,1,'${t}','${at}');`;
    const { q } = await merge(`INSERT INTO projects (key, name) VALUES ('ABC','lệch id');` + add("mini", "2026-12-16T01:00Z").replace("(11,1", "(12,1"),
      add("chính", "2026-12-16T02:00Z"));
    assert.deepEqual(await q(`SELECT p.key, i.num, i.title FROM projects p JOIN issues i ON i.project_id=p.id WHERE p.key='INM' ORDER BY num`),
      [{ key: "INM", num: 1, title: "mini" }, { key: "INM", num: 2, title: "chính" }]);
    assert.deepEqual(await q(`SELECT key FROM projects ORDER BY key`), [{ key: "ABC" }, { key: "CTH" }, { key: "DSP" }, { key: "INM" }]);
  });

  test("máy chính tạo nhiều dự án: việc con không nhảy sang dự án khác", async () => {
    const p = (id: number, k: string) => `INSERT INTO projects (id, key, name) VALUES (${id},'${k}','${k}'); INSERT INTO issues (project_id, num, title) VALUES (${id},1,'của ${k}');`;
    const { q } = await merge(p(11, "ABC") + p(12, "INM"), p(11, "INM") + p(12, "XYZ")); // INM 11→12, XYZ 12→13
    assert.deepEqual(await q(`SELECT p.key, count(*)::int n FROM projects p JOIN issues i ON i.project_id=p.id AND i.title='của '||p.key WHERE p.id>10 GROUP BY 1 ORDER BY 1`),
      [{ key: "ABC", n: 1 }, { key: "INM", n: 2 }, { key: "XYZ", n: 1 }]);
  });

  test("error log trùng mã: đổi mã, thông báo trỏ đúng", async () => {
    const add = (t: string, at: string) => `INSERT INTO error_logs (id, project_id, num, title, reporter, created_at) VALUES (11,1,1,'${t}','Đạt','${at}'); UPDATE projects SET next_err=2 WHERE id=1;
      INSERT INTO notifications (recipient, kind, project_id, title, actor, link, group_key) VALUES ('Thinh','error.new',1,'Lỗi DSP-E1','Đạt','{"errorId":11,"errorKey":"DSP-E1"}','error:11')`;
    const { q } = await merge(add("mini", "2026-12-16T01:00Z"), add("chính", "2026-12-16T02:00Z"));
    assert.deepEqual(await q(`SELECT e.title, n.link->>'errorKey' k, n.title nt FROM notifications n JOIN error_logs e ON e.id=(n.link->>'errorId')::int AND n.group_key='error:'||e.id ORDER BY k`),
      [{ title: "mini", k: "DSP-E1", nt: "Lỗi DSP-E1" }, { title: "chính", k: "DSP-E2", nt: "Lỗi DSP-E2" }]);
  });

  test("dự án bị xóa ở một bên nhưng bên kia vừa thêm việc: giữ dự án, thành viên và thông báo", async () => {
    const { q } = await merge(`DELETE FROM projects WHERE id=1`,
      `INSERT INTO notifications (recipient, kind, project_id, title, actor, link) VALUES ('Thinh','x',1,'tb','','{}');
       INSERT INTO checklist_items (issue_id, text) VALUES (1,'mới')`);
    assert.deepEqual(await q(`SELECT (SELECT count(*)::int FROM issues) i, (SELECT count(*)::int FROM project_members) m, (SELECT count(*)::int FROM notifications) n, (SELECT count(*)::int FROM docs) d`), [{ i: 3, m: 3, n: 1, d: 1 }]);
  });

  test("chat hai bên xếp theo giờ, tin chưa đọc vẫn là chưa đọc", async () => {
    const { q } = await merge(
      `INSERT INTO chat_messages (conversation_id, sender, body, created_at) VALUES (1,'Đạt','lúc 1h','2026-12-16T01:00Z'),(1,'Đạt','lúc 3h','2026-12-16T03:00Z');
       UPDATE conversation_members SET last_read_id=12`,
      `INSERT INTO chat_messages (conversation_id, sender, body, created_at) VALUES (1,'Đạt','lúc 2h','2026-12-16T02:00Z');
       INSERT INTO chat_messages (conversation_id, sender, body, created_at, reply_to_id) VALUES (1,'Đạt','trả lời 2h','2026-12-16T04:00Z',11);
       UPDATE conversation_members SET last_read_id=12 WHERE member='Đạt'`);
    assert.deepEqual((await q(`SELECT body FROM chat_messages ORDER BY id`)).map((r) => r.body), ["chào", "lúc 1h", "lúc 2h", "lúc 3h", "trả lời 2h"]);
    assert.deepEqual(await q(`SELECT p.body FROM chat_messages c JOIN chat_messages p ON p.id=c.reply_to_id`), [{ body: "lúc 2h" }]);
    const read = await q(`SELECT cm.member, m.body FROM conversation_members cm JOIN chat_messages m ON m.id=cm.last_read_id ORDER BY member`);
    assert.deepEqual(read, [{ member: "Thinh", body: "lúc 1h" }, { member: "Đạt", body: "trả lời 2h" }]);
  });

  test("tài liệu hai bên cùng sửa: bản thua nằm trong lịch sử phiên bản", async () => {
    const { q } = await merge(
      `UPDATE docs SET body='bản mini', version=version+1, updated_by='Đạt', updated_at='2026-12-16T01:00Z'`,
      `UPDATE docs SET body='bản chính', version=version+1, updated_by='Thinh', updated_at='2026-12-16T02:00Z'`);
    assert.deepEqual(await q(`SELECT body, updated_by FROM docs`), [{ body: "bản chính", updated_by: "Thinh" }]);
    assert.deepEqual(await q(`SELECT body, saved_by FROM doc_versions`), [{ body: "bản mini", saved_by: "Đạt" }]);
  });

  test("bảng trắng gộp từng hình; trang mới trùng id thì chép thư mục ảnh", async () => {
    const page = (t: string) => `INSERT INTO boards (project_id, title, elements, created_by, updated_by) VALUES (1,'${t}','[]','Đạt','Đạt');`;
    const { q, copies } = await merge(
      `UPDATE boards SET elements='[{"id":"x","version":3,"versionNonce":1},{"id":"m","version":1,"versionNonce":1}]';` + page("mini"),
      `UPDATE boards SET elements='[{"id":"x","version":2,"versionNonce":1},{"id":"c","version":1,"versionNonce":1}]';` + page("chính"));
    const els = (await q(`SELECT elements FROM boards WHERE id=1`))[0].elements;
    assert.deepEqual(els.map((e: any) => `${e.id}${e.version}`).sort(), ["c1", "m1", "x3"]);
    const id = (await q(`SELECT id FROM boards WHERE title='chính'`))[0].id;
    assert.equal(copies, `DSP/_bang-trang/11\tDSP/_bang-trang/${id}\n`);
  });

  test("tài liệu mới hai bên trùng id thì chép thư mục ảnh tài liệu", async () => {
    const doc = (t: string) => `INSERT INTO docs (project_id, title, body, updated_by) VALUES (1,'${t}','','Đạt');`;
    const { q, copies } = await merge(doc("mini"), doc("chính"));
    const id = (await q(`SELECT id FROM docs WHERE title='chính'`))[0].id;
    assert.equal(copies, `DSP/_tai-lieu/11\tDSP/_tai-lieu/${id}\n`);
  });

  test("xóa thành viên và thu hồi phiên luôn thắng", async () => {
    const { q } = await merge(`UPDATE members SET last_seen=now(), perms='{}' WHERE name='An'; UPDATE auth_sessions SET last_seen=now()`,
      `DELETE FROM auth_sessions; DELETE FROM project_members WHERE member='An'; DELETE FROM members WHERE name='An'`);
    assert.deepEqual((await q(`SELECT name FROM members ORDER BY name`)).map((r) => r.name), ["Thinh", "Đạt"]);
    assert.equal((await q(`SELECT 1 FROM auth_sessions`)).length, 0);
  });

  test("gộp lại lần nữa bằng gốc cũ không nhân đôi", async () => {
    const add = (t: string) => `INSERT INTO issues (project_id, num, title, created_at) VALUES (1,4,'${t}',now()); UPDATE projects SET next_num=5 WHERE id=1;
      INSERT INTO chat_messages (conversation_id, sender, body) VALUES (1,'Đạt','${t}');`;
    const a = await merge(add("mini"), add("chính"));
    const b = await run(a.files[0], a.files[1], `${a.d}-gop.tgz`, `${a.d}-lai`);
    const s = `SELECT (SELECT string_agg(num||title, ',' ORDER BY num) FROM issues) i, (SELECT string_agg(body, ',' ORDER BY id) FROM chat_messages) c`;
    assert.deepEqual(await b.q(s), await a.q(s));
  });

  test("khác phiên bản schema thì từ chối, không ghi file", async () => {
    await assert.rejects(merge(`INSERT INTO schema_version VALUES (999)`, ``), /schema/);
  });
});
