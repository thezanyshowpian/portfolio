// Backup -> restore round trip over node:sqlite and an in-memory R2. The same round trip on a real local D1 is in
// tests/edge/dashboard-backup.spec.ts.  node src/server/backup.check.ts
import assert from 'node:assert/strict';
import { backupStep, cronTick, discover, getRun, manifestKey, partKey, prune, startRun, STEP_BYTES, type Run } from './backup.ts';
import { MAX_STATEMENT, restoreSql } from './backup-restore.ts';
import { openTestDb } from './testdb.ts';
import { saveContent } from './content-db.ts';
import { projectId } from './content-types.ts';
import { createDoc, deleteDoc, listDocs, seed as seedDocuments, updateDoc } from './docs.ts';
import type { D1Like, R2Like } from './types.ts';

function memoryR2() {
  const store = new Map<string, Uint8Array>();
  const bucket = {
    put: async (k: string, v: ArrayBuffer | string) => void store.set(k, typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v.slice(0))),
    delete: async (k: string | string[]) => void [k].flat().forEach((x) => store.delete(x)),
  } as unknown as R2Like;
  return { store, bucket, text: (k: string) => new TextDecoder().decode(store.get(k)) };
}

/** Stand-in for tables backup.ts has never heard of: external-content FTS5, a composite-key WITHOUT ROWID table, blobs, NUL. */
const EXTRA = `
CREATE TABLE gizmos (id INTEGER PRIMARY KEY, title TEXT NOT NULL, enabled INTEGER NOT NULL, extra BLOB) STRICT;
CREATE VIRTUAL TABLE gizmos_fts USING fts5(title, content='gizmos', content_rowid='id');
CREATE TRIGGER gizmos_fts_ai AFTER INSERT ON gizmos BEGIN INSERT INTO gizmos_fts(rowid, title) VALUES (new.id, new.title); END;
CREATE TABLE pairs (a INTEGER NOT NULL, b TEXT NOT NULL, v TEXT, PRIMARY KEY (a, b)) STRICT, WITHOUT ROWID;
`;

/** A multibyte, quote-and-semicolon heavy string of about `bytes` bytes, different for each seed. */
export const nasty = (bytes: number, seed = '') => {
  const unit = `${seed}it's a "test"; -- BEGIN END\n\u00e9\u4e2d\u{1F600}\\ `;
  return unit.repeat(Math.ceil(bytes / Buffer.byteLength(unit)));
};

/** Documents and site content through their real write paths: rows, passages, revisions, audit, version counters. */
async function seedFeatures(db: ReturnType<typeof openTestDb>) {
  await seedDocuments(db, 'me', 1);
  const doc = await createDoc(db, { title: 'notes', text: 'I keep a quokka in the lab.\n\nIt reads papers.' }, 'me', 2);
  await updateDoc(db, doc.id, 1, { text: 'The quokka now writes papers.' }, 'me', 3);
  const off = await createDoc(db, { title: 'off', text: 'A switched off narwhal.' }, 'me', 4);
  await updateDoc(db, off.id, 1, { enabled: false }, 'me', 5);
  const gone = await createDoc(db, { title: 'gone', text: 'A deleted ibex.' }, 'me', 6); // highest id: must not be reused
  await deleteDoc(db, gone.id, 1, 'me', 7);
  const about = { id: 2, kind: 'about', slug: null } as const;
  await saveContent(db, about, 0, { data: ['About "me"; it\'s here'], markdown: null, html: null }, 'update', 'me', 8);
  const skills = { id: 4, kind: 'skills', slug: null } as const;
  await saveContent(db, skills, 0, { data: { groups: [] }, markdown: null, html: null }, 'update', 'me', 9);
  await saveContent(db, skills, 1, null, 'reset', 'me', 10); // a reset row: data NULL
  const project = { id: projectId('big-one'), kind: 'project', slug: 'big-one' } as const;
  await saveContent(db, project, 0, { data: { title: 'Big' }, markdown: nasty(60_000, 'k'), html: `<p>${nasty(120_000, 'c')}</p>` }, 'update', 'me', 11);
}

/** A comment with its reply (self foreign key), per-post state, the site switch off, and a deleted highest id. */
function seedComments(db: ReturnType<typeof openTestDb>) {
  const run = (sql: string) => db.raw.exec(sql);
  run("INSERT INTO comments (post_id,author_kind,name,body,status,created_at) VALUES (2,'reader','Ann','it''s; --\nfine','approved',1)");
  run("INSERT INTO comments (post_id,parent_id,author_kind,name,body,status,created_at,decided_at) VALUES (2,1,'owner','Me','reply','approved',2,2)");
  run("INSERT INTO comments (post_id,author_kind,name,body,status,created_at) VALUES (3,'reader','B','held','pending',3),(3,'reader','C','gone','trash',4)");
  run('DELETE FROM comments WHERE id=4');
  run('INSERT INTO post_comment_state (post_id,version,closed) VALUES (2,3,0),(3,0,1)');
  run("UPDATE site_meta SET value='0' WHERE key='comments_enabled'");
}

async function seed(db: ReturnType<typeof openTestDb>) {
  db.raw.exec(EXTRA);
  const run = (sql: string, ...p: unknown[]) => db.raw.prepare(sql).run(...(p as never[]));
  for (let i = 1; i <= 3; i++) run('INSERT INTO assets (r2_key,mime,bytes,width,height,alt,created_at) VALUES (?,?,?,?,?,?,?)', `posts/a/${i}.webp`, 'image/webp', 10, 1, 1, "o'clock", i);
  for (let i = 1; i <= 400; i++) {
    run('INSERT INTO posts (slug,title,html,markdown,plain,tags,cover_asset_id,og_asset_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)', `p-${i}`, `Post ${i}`, `<p>${nasty(500)}</p>`, 'm', `zebra ${i}`, '["a"]', (i % 3) + 1, null, i, i);
  }
  // Two large rows: together far over one step's budget.
  run('UPDATE posts SET html=?, markdown=?, plain=? WHERE id=2', nasty(1_200_000, 'h'), nasty(500_000, 'm'), 'walrus ' + nasty(200_000, 'p'));
  run('UPDATE assets SET post_id=2 WHERE id=1');
  run("INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) VALUES ('post',2,1,'create',?,1)", JSON.stringify({ html: nasty(900_000, 'r') }));
  seedComments(db);
  await seedFeatures(db); // before the insert-and-delete below, which tests the revisions high-water mark
  run("INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) VALUES ('post',9,1,'create','{}',1)");
  run('DELETE FROM revisions WHERE entity_id=9'); // sequence stays at 2
  run("INSERT INTO authors (name,avatar_asset_id,created_at) VALUES ('A',3,1)");
  run('INSERT INTO post_authors (post_id,author_id,position) VALUES (2,1,0),(3,1,0)');
  run("INSERT INTO audit (action,entity,summary,actor,at) VALUES ('x','post','s','me',1)");
  run("INSERT INTO gizmos VALUES (1,'resume okapi',1,X'00ff10'),(2,?,0,NULL)", 'nul\u0000inside');
  for (let i = 0; i < 450; i++) run('INSERT INTO pairs VALUES (?,?,?)', i % 7, `k${i}`, i % 2 ? null : '');
  run("INSERT INTO usage_salt VALUES (1,'SECRET-SALT')");
  run("INSERT INTO usage_visitors VALUES (1,'VISITOR-HASH',3)");
  run('INSERT INTO usage_daily (day,checks,model) VALUES (1,3,3)');
}

export const DUMP_TABLES = ['assets', 'posts', 'revisions', 'audit', 'site_meta', 'authors', 'post_authors', 'docs', 'doc_passages', 'site_content', 'comments', 'post_comment_state', 'gizmos', 'pairs', 'usage_daily', 'sqlite_sequence'];
const hang = { bind: () => hang, first: () => new Promise(() => {}), all: () => new Promise(() => {}), run: () => new Promise(() => {}) };
const dump = (db: ReturnType<typeof openTestDb>, t: string) =>
  db.raw.prepare(`SELECT * FROM ${t}${t === 'sqlite_sequence' ? " WHERE name<>'backup_runs'" : ''}`).all().map((r) => JSON.stringify(r)).sort();

async function full(db: D1Like, bucket: R2Like, now: number, onStep?: (n: number) => void) {
  let run = await startRun(db, 'manual', now);
  let steps = 0;
  for (;;) {
    const r = await backupStep(db, bucket, run.id, now + ++steps);
    run = r.run;
    assert.equal(run.error, null);
    if (r.done) return { run, steps };
    onStep?.(steps);
    assert.ok(steps < 500, 'backup does not finish');
  }
}

// ---- round trip ----
const src = openTestDb();
await seed(src);
const r2 = memoryR2();
const found = await discover(src);
const names = found.tables.map((t) => t.name);
for (const skipped of ['usage_salt', 'usage_visitors', 'backup_runs', 'posts_fts', 'posts_fts_data', 'gizmos_fts', 'gizmos_fts_idx', 'doc_passages_fts', 'doc_passages_fts_idx', 'sqlite_sequence']) assert.ok(!names.includes(skipped), skipped);
for (const t of ['posts', 'docs', 'doc_passages', 'site_content', 'gizmos', 'pairs', 'usage_daily', 'site_meta']) assert.ok(names.includes(t), t);
assert.deepEqual(found.fts.sort(), ['doc_passages_fts', 'gizmos_fts', 'posts_fts']);

const { run, steps } = await full(src, r2.bucket, Date.UTC(2027, 0, 1));
assert.equal(run.status, 'ok');
assert.equal(run.consistent, 1);
assert.ok(run.parts > 5, 'large rows must be spread over several parts');
const parts = Array.from({ length: run.parts }, (_, i) => r2.store.get(partKey(run.name, i + 1))!);
const biggest = Math.max(...parts.map((p) => p.length));
assert.ok(biggest < 3 * STEP_BYTES, `part of ${biggest} bytes`);
const file = r2.text(manifestKey(run.name)) + Array.from({ length: run.parts }, (_, i) => r2.text(partKey(run.name, i + 1))).join('');
assert.ok(!file.includes('SECRET-SALT') && !file.includes('VISITOR-HASH'), 'salt or visitor data in a backup');

const restored = restoreSql(file);
assert.deepEqual(restored.warnings, []);
const longest = Math.max(...restored.statements.map((s) => Buffer.byteLength(s)));
assert.ok(longest <= MAX_STATEMENT, `statement of ${longest} bytes`);
const dst = openTestDb();
dst.raw.exec(EXTRA);
// Statement by statement with foreign keys on and no surrounding transaction, like the worst case on D1.
for (const s of restored.statements) dst.raw.exec(s);
for (const t of DUMP_TABLES) assert.deepEqual(dump(dst, t), dump(src, t), `table ${t} differs`);
assert.deepEqual(dst.raw.prepare('PRAGMA foreign_key_check').all(), []);
const hit = (q: string, fts: string) => dst.raw.prepare(`SELECT rowid FROM ${fts} WHERE ${fts} MATCH ?`).all(q).length;
assert.equal(hit('walrus', 'posts_fts'), 1);
assert.equal(hit('zebra', 'posts_fts'), 399);
assert.equal(hit('okapi', 'gizmos_fts'), 1);
// Documents: search works on the rebuilt index, the rows the migrations seed were replaced, not duplicated.
assert.equal(hit('quokka', 'doc_passages_fts'), 1);
assert.equal(hit('narwhal', 'doc_passages_fts'), 1);
assert.equal(hit('ibex', 'doc_passages_fts'), 0);
assert.deepEqual((await listDocs(dst, 'quokka')).map((d) => d.title), ['notes']);
dst.raw.exec("INSERT INTO doc_passages_fts(doc_passages_fts, rank) VALUES('integrity-check', 1)");
const meta = Object.fromEntries(dst.raw.prepare('SELECT key, value FROM site_meta').all().map((r) => [r.key, r.value]));
assert.equal(meta.docs_seeded, '1');
assert.ok(Number(meta.docs_version) > 1 && Number(meta.site_version) > 1, JSON.stringify(meta));
assert.equal(await seedDocuments(dst, 'me', 99), 0, 'a restored database is not seeded again');
assert.deepEqual(dst.raw.prepare("SELECT DISTINCT entity FROM revisions ORDER BY entity").all().map((r) => r.entity), ['content', 'doc', 'post']);
assert.ok((await createDoc(dst, { title: 'new', text: 'After the restore.' }, 'me', 100)).id > Math.max(...dst.raw.prepare("SELECT entity_id FROM revisions WHERE entity='doc' AND action='delete'").all().map((r) => Number(r.entity_id))));
dst.raw.exec("INSERT INTO posts_fts(posts_fts) VALUES('integrity-check')");
assert.throws(() => restoreSql(file.slice(0, file.lastIndexOf('\n', file.length - 2) + 1)), /missing or damaged/);
console.log(`round trip: ${restored.rows} rows, ${run.parts} parts (largest ${biggest} B), ${steps} steps, ${restored.statements.length} statements (longest ${longest} B)`);

// ---- an edit during the run makes it start again, and the result is consistent ----
{
  const db = openTestDb();
  await seed(db);
  const m = memoryR2();
  const r = await full(db, m.bucket, Date.UTC(2027, 0, 2), (n) => {
    if (n === 2) db.raw.prepare("INSERT INTO audit (action,entity,summary,actor,at) VALUES ('edit','post','s','me',2)").run();
  });
  assert.equal(r.run.status, 'ok');
  assert.equal(r.run.consistent, 1);
  assert.equal(m.store.size, r.run.parts + 1, 'parts of the abandoned pass must be gone');
  const text = m.text(manifestKey(r.run.name)) + Array.from({ length: r.run.parts }, (_, i) => m.text(partKey(r.run.name, i + 1))).join('');
  assert.equal(restoreSql(text).rows, restored.rows + 1);
}

// ---- a reader posting during the run does not start it again ----
{
  const db = openTestDb();
  await seed(db);
  const m = memoryR2();
  const quiet = await full(db, m.bucket, Date.UTC(2027, 0, 3));
  const r = await full(db, m.bucket, Date.UTC(2027, 0, 4), (n) => {
    if (n === 2) db.raw.exec("INSERT INTO comments (post_id,author_kind,name,body,status,created_at) VALUES (2,'reader','Late','x','pending',9)");
  });
  assert.equal(r.run.consistent, 1);
  assert.equal(r.steps, quiet.steps, 'the run must not restart');
}

// ---- a large row copied again as a small one: the later copy wins ----
{
  const table = { name: 'posts', cols: ['id', 'title', 'html'], key: ['rowid'], pk: ['id'], notNull: [], fks: [] };
  const body = [{ t: 'posts', big: [7], v: [7, 'old', null] }, { c: 2, s: 'long' }, { t: 'posts', v: [7, 'new', 'short'] }].map((l) => JSON.stringify(l) + '\n').join('');
  const manifest = { v: 1, run: 'x', consistent: false, parts: 1, rows: 2, bytes: Buffer.byteLength(body), migrations: [], fts: [], sequences: [], tables: [table] };
  const made = restoreSql(JSON.stringify(manifest) + '\n' + body);
  assert.equal(made.rows, 1);
  assert.equal(made.statements.filter((s) => s.startsWith('INSERT INTO "posts"')).length, 1);
}

// ---- lease, failure, retention, cron ----
{
  const db = openTestDb();
  const m = memoryR2();
  const t0 = Date.UTC(2027, 0, 1, 20);
  const a = await startRun(db, 'manual', t0);
  await db.prepare('UPDATE backup_runs SET lease_until=? WHERE id=?').bind(t0 + 1000, a.id).run();
  assert.equal((await backupStep(db, m.bucket, a.id, t0)).busy, true);
  assert.equal(m.store.size, 0);
  await db.prepare("UPDATE backup_runs SET status='failed', lease_until=0").run();

  // 20 nights of cron, two ticks each: the second tick of a night does nothing. 14 are kept.
  for (let d = 0; d < 20; d++) {
    const now = t0 + d * 86_400_000;
    let r = await cronTick(db, m.bucket, now);
    while (r && !r.done) r = await cronTick(db, m.bucket, now + 60_000);
    assert.equal(r?.run.status, 'ok');
    assert.equal(await cronTick(db, m.bucket, now + 120_000), null);
  }
  const kept = () => [...m.store.keys()].filter((k) => k.endsWith('manifest.json')).sort();
  assert.equal(kept().length, 14);
  assert.ok(kept()[0].includes('2027-01-07'));

  // A failing bucket: the run fails after 5 tries and no older backup is touched.
  const before = kept();
  const broken = { ...m.bucket, put: async () => Promise.reject(new Error('r2 down')) } as R2Like;
  const now = t0 + 30 * 86_400_000;
  const b = await startRun(db, 'manual', now);
  const error = console.error;
  console.error = () => {};
  for (let i = 1; i <= 5; i++) await backupStep(db, broken, b.id, now + i);
  console.error = error;
  assert.equal((await getRun(db, b.id))!.status, 'failed');
  assert.deepEqual(kept(), before);
  assert.equal(await prune(db, m.bucket, now), 0);

  // The platform stops a step: it is claimed and never finishes, not even in its catch.
  const k = await startRun(db, 'manual', now + 100_000);
  const dead: D1Like = { prepare: (sql) => (/^SELECT/.test(sql) && !sql.includes('FROM backup_runs') ? (hang as never) : db.prepare(sql)), batch: db.batch };
  console.error = () => {};
  let last;
  for (let i = 1; i <= 6; i++) {
    const at = now + 100_000 + i * 60_000;
    const step = backupStep(dead, m.bucket, k.id, at);
    if (i <= 5) await Promise.race([step, new Promise((ok) => setTimeout(ok, 10))]);
    else last = await step;
  }
  console.error = error;
  assert.equal(last?.done, true);
  assert.equal(last?.run.status, 'failed');
  assert.match(last!.run.error!, /platform limits/);
  assert.deepEqual(kept(), before);
}
// ---- manual and automatic backups are kept independently ----
{
  const DAY = 86_400_000;
  const t0 = Date.UTC(2027, 0, 1, 2);
  const setup = () => {
    const db = openTestDb();
    const m = memoryR2();
    const finish = async (r: Run, at: number) => {
      let s = await backupStep(db, m.bucket, r.id, at);
      while (!s.done) s = await backupStep(db, m.bucket, r.id, at);
      assert.equal(s.run.status, 'ok');
      return s.run;
    };
    const manual = async (at: number) => finish(await startRun(db, 'manual', at), at);
    const cron = async (at: number) => {
      let r = await cronTick(db, m.bucket, at);
      while (r && !r.done) r = await cronTick(db, m.bucket, at);
      assert.equal(r?.run.status, 'ok');
      return r!.run;
    };
    const stored = async () => (await db.prepare("SELECT id FROM backup_runs WHERE status='ok' ORDER BY id").all<{ id: number }>()).results.map((r) => r.id);
    const has = (r: Run) => m.store.has(manifestKey(r.name)) && m.store.has(partKey(r.name, 1));
    return { manual, cron, stored, has };
  };

  // manual, then the same day's automatic one
  {
    const { manual, cron, stored, has } = setup();
    const a = await manual(t0);
    const b = await cron(t0 + 3600_000);
    assert.deepEqual(await stored(), [a.id, b.id]);
    assert.ok(has(a) && has(b), 'the manual backup survives the automatic one');
  }
  // automatic, then a manual one the same day
  {
    const { manual, cron, stored, has } = setup();
    const a = await cron(t0);
    const b = await manual(t0 + 3600_000);
    assert.deepEqual(await stored(), [a.id, b.id]);
    assert.ok(has(a) && has(b), 'the automatic backup survives the manual one');
  }
  // the newest 5 manual ones are kept, also when all are from one day or older than 14 days
  {
    const { manual, cron, stored, has } = setup();
    const made: Run[] = [];
    for (let i = 0; i < 7; i++) made.push(await manual(t0 + i * 1000));
    assert.deepEqual(await stored(), made.slice(2).map((r) => r.id));
    assert.ok(!has(made[0]) && !has(made[1]) && has(made[2]));
    const nights: Run[] = [];
    for (let d = 1; d <= 16; d++) nights.push(await cron(t0 + d * DAY));
    assert.deepEqual(await stored(), [...made.slice(2), ...nights.slice(2)].map((r) => r.id), '5 manual + 14 automatic');
    assert.ok(has(made[2]), 'a manual backup older than 14 days is still there');
  }
}
console.log('backup.check: ok');
