// Comments, hostile cases over node:sqlite: forged Turnstile answers, lying bodies, changes made while the challenge is
// being checked, the moderation matrix, backup and restore, and a database without the comment tables.
//   node src/server/comments-qa3.check.ts
import assert from 'node:assert/strict';
import { backupStep, manifestKey, partKey, startRun } from './backup.ts';
import { restoreSql } from './backup-restore.ts';
import { LIMITS, STATUSES, type Action, type CommentStatus } from './comments.ts';
import { ACTIONS, editReply, moderate, pendingCount, reply, setClosed, setEnabled } from './comments-admin.ts';
import { listPublicComments } from './comments-public.ts';
import { SITEVERIFY, handleComment } from './comments-submit.ts';
import { openTestDb } from './testdb.ts';
import { checkVisitor, recordPredict } from './usage.ts';
import type { D1Like, Env, R2Like } from './types.ts';

type Db = ReturnType<typeof openTestDb>;
const NOW = Date.UTC(2027, 0, 10, 12);
const HOUR = 3_600_000;

const q = (db: Db, sql: string) => db.raw.prepare(sql).all().map((r) => ({ ...r })) as Record<string, unknown>[];
const one = (db: Db, sql: string) => Object.values(q(db, sql)[0])[0];
/** Everything a submission could write (the day's salt excepted). */
const state = (db: Db) => JSON.stringify(['comments', 'usage_visitors', 'audit', 'post_comment_state', 'site_meta'].map((t) => q(db, `SELECT * FROM ${t}`)));

function addPost(db: Db, id: number, slug: string, extra: Record<string, unknown> = {}) {
  const row = { id, slug, title: `Title ${slug}`, status: 'published', publish_at: NOW - HOUR, html: '<p>body</p>', created_at: NOW, updated_at: NOW, ...extra };
  const cols = Object.keys(row);
  db.raw.prepare(`INSERT INTO posts (${cols}) VALUES (${cols.map(() => '?')})`).run(...(Object.values(row) as never[]));
}
function fresh(): Db {
  const db = openTestDb();
  addPost(db, 1, 'hello');
  return db;
}

let calls: string[] = [];
let n = 0;
const answer = (o: unknown, status = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status });
const fake = (result: () => Response | Promise<Response>): typeof fetch => (async (url: string) => {
  calls.push(String(url));
  return result();
}) as typeof fetch;
const passing = (host = 'x.test') => fake(() => answer({ success: true, hostname: host, action: 'comment' }));

type Send = { over?: Record<string, unknown>; raw?: string; stream?: ReadableStream; headers?: Record<string, string>; env?: Partial<Env>; fetch?: typeof fetch; url?: string; now?: number; ip?: string };
async function send(db: D1Like, o: Send = {}) {
  const url = o.url ?? 'https://x.test/api/comments';
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Origin: new URL(url).origin, 'CF-Connecting-IP': o.ip ?? '203.0.113.7', ...o.headers };
  const body = o.stream ?? o.raw ?? JSON.stringify({ slug: 'hello', name: 'Reader', body: `Nice ${++n}`, token: `t${n}`, website: '', elapsed_ms: 9000, ...o.over });
  const req = new Request(url, { method: 'POST', headers, body, ...(o.stream ? { duplex: 'half' } : {}) } as RequestInit);
  const res = await handleComment(req, { DB: db, TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET: 'sec', ...o.env }, { now: o.now ?? NOW, fetch: o.fetch ?? passing(new URL(url).hostname) });
  return { status: res.status, headers: [...res.headers].join('|'), text: await res.text() };
}
const error = (r: { text: string }) => (JSON.parse(r.text) as { error?: string }).error;

// ---- forged and malformed verifier answers ----
{
  const db = fresh();
  await send(db);
  const before = state(db);
  const cases: [unknown, number][] = [
    [{ success: 'true', hostname: 'x.test', action: 'comment' }, 403],
    [{ success: 1, hostname: 'x.test', action: 'comment' }, 403],
    [{ success: true, hostname: 'X.TEST.evil', action: 'comment' }, 403],
    [{ success: true, hostname: 'sub.x.test', action: 'comment' }, 403],
    [{ success: true, hostname: 'x.test', action: 'comment ' }, 403],
    [{ success: true, hostname: ['x.test'], action: 'comment' }, 403],
    [{}, 403],
    [[], 403],
    ['null', 503],
    ['', 503],
    [{ success: false, 'error-codes': 'nope' }, 403],
    [{ success: false, 'error-codes': ['internal-error'] }, 503],
  ];
  for (const [o, status] of cases) assert.equal((await send(db, { fetch: fake(() => answer(o)) })).status, status, JSON.stringify(o));
  for (const status of [301, 400, 403, 429, 502]) assert.equal((await send(db, { fetch: fake(() => answer({ success: true, hostname: 'x.test', action: 'comment' }, status)) })).status, 503, String(status));
  assert.equal(state(db), before, 'nothing written');
  // Oversize tokens never reach the verifier; the largest allowed one does.
  calls = [];
  assert.equal((await send(db, { over: { token: 't'.repeat(LIMITS.token + 1) } })).status, 422);
  for (const token of [null, ['a'], { a: 1 }, true]) assert.equal((await send(db, { over: { token } })).status, 422);
  assert.equal(calls.length, 0);
  assert.equal((await send(db, { over: { token: 't'.repeat(LIMITS.token) } })).status, 202);
}

// ---- the verifier override is for local hosts only ----
{
  const db = fresh();
  const env = { TURNSTILE_VERIFY_URL: 'http://127.0.0.1:1/fake' };
  for (const host of ['evil.test', 'localhost.evil.test', '127.0.0.1.evil.test', '127.0.0.2', '0.0.0.0', '[::1]', 'localhost.', 'site.pages.dev']) {
    calls = [];
    await send(db, { env, url: `https://${host}/api/comments`, fetch: fake(() => answer({ success: false })) });
    assert.deepEqual(calls, [SITEVERIFY], host);
  }
}

// ---- extra and smuggled fields ----
{
  const db = fresh();
  const base = '"slug":"hello","name":"R","body":"b","token":"t","elapsed_ms":9000';
  for (const extra of ['"__proto__":{"status":"approved"}', '"constructor":1', '"id":1', '"version":9', '"created_at":0', '"post_id":1', '"Status":"approved"']) {
    assert.equal((await send(db, { raw: `{${base},${extra}}` })).status, 422, extra);
  }
  for (const raw of ['', 'null', '1', '"x"', `{${base}}x`, `{"slug":"hello","name":"R","body":"b","token":"t","elapsed_ms":1e999}`]) assert.equal((await send(db, { raw })).status, 422, raw);
  assert.equal(one(db, 'SELECT COUNT(*) FROM comments'), 0);
}

// ---- the size cap does not trust Content-Length ----
for (const headers of [{}, { 'Content-Length': '10' }, { 'Content-Length': 'abc' }, { 'Content-Length': '-5' }] as Record<string, string>[]) {
  const db = fresh();
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(c) {
      pulled++;
      if (pulled > 1000) return c.close();
      c.enqueue(new Uint8Array(1024).fill(32));
    },
    cancel() {
      cancelled = true;
    },
  });
  calls = [];
  assert.equal((await send(db, { stream, headers })).status, 413, JSON.stringify(headers));
  assert.ok(pulled < 30 && cancelled, `read ${pulled} KB`);
  assert.equal(calls.length, 0);
}

// ---- held, filtered and repeated submissions cannot be told apart ----
{
  const db = fresh();
  const held = await send(db, { over: { name: 'A', body: 'same' } });
  assert.equal(held.status, 202);
  const others: Record<string, unknown>[] = [{ name: 'A', body: 'same' }, { website: 'x' }, { elapsed_ms: 0 }, { elapsed_ms: 2999 }, { body: 'http://a http://b http://c' }, { body: 'HTTPS://a www.b Www.c' }, { name: 'www.a.example www.b.example www.c.example' }];
  for (const [i, over] of others.entries()) assert.deepEqual(await send(db, { over, ip: `198.51.100.${i}` }), held, JSON.stringify(over));
  assert.deepEqual(q(db, 'SELECT status, COUNT(*) AS n FROM comments GROUP BY status ORDER BY status'), [{ status: 'pending', n: 1 }, { status: 'spam', n: 6 }]);
  // A repeat of a rejected comment is not queued again.
  db.raw.exec("UPDATE comments SET status='trash' WHERE body='same'");
  assert.deepEqual(await send(db, { over: { name: 'A', body: 'same' }, ip: '198.51.100.99' }), held);
  assert.equal(one(db, "SELECT COUNT(*) FROM comments WHERE body='same'"), 1);
}

// ---- things change while the challenge is being checked ----
{
  const during: [string, number, string][] = [
    ["UPDATE posts SET status='draft' WHERE id=1", 404, 'not_found'],
    [`UPDATE posts SET deleted_at=${NOW}, status='draft' WHERE id=1`, 404, 'not_found'],
    [`UPDATE posts SET status='scheduled', publish_at=${NOW + HOUR} WHERE id=1`, 404, 'not_found'],
    ["UPDATE posts SET kind='reference', ref_url='https://example.org' WHERE id=1", 404, 'not_found'],
    ['DELETE FROM posts WHERE id=1', 404, 'not_found'],
    ['INSERT INTO post_comment_state (post_id,version,closed) VALUES (1,1,1)', 403, 'comments_closed'],
    ["UPDATE site_meta SET value='0' WHERE key='comments_enabled'", 403, 'comments_closed'],
    ["DELETE FROM site_meta WHERE key='comments_enabled'", 403, 'comments_closed'],
  ];
  for (const [sql, status, code] of during) {
    const db = fresh();
    const r = await send(db, { fetch: fake(() => (db.raw.exec(sql), answer({ success: true, hostname: 'x.test', action: 'comment' }))) });
    assert.deepEqual([r.status, error(r)], [status, code], sql);
    assert.deepEqual([one(db, 'SELECT COUNT(*) FROM comments'), one(db, 'SELECT COUNT(*) FROM usage_visitors')], [0, 0], sql);
  }
}

// ---- the same network is one visitor ----
{
  const db = fresh();
  let ok = 0;
  for (let i = 1; i <= 8; i++) if ((await send(db, { ip: `2001:db8:1:2::${i}` })).status === 202) ok++;
  assert.equal(ok, LIMITS.perHour, 'rotating inside an IPv6 /64');
}

// ---- moderation: every action from every status ----
const ALLOWED: Record<Action, CommentStatus[]> = { approve: ['pending', 'spam'], spam: ['pending', 'approved', 'trash'], trash: ['pending', 'approved', 'spam'], restore: ['spam', 'trash'], delete: ['spam', 'trash'] };
const insert = (db: Db, status: string, body: string, parent: number | null = null, kind = 'reader', post = 1) =>
  Number(db.raw.prepare('INSERT INTO comments (post_id,parent_id,author_kind,name,body,status,created_at) VALUES (?,?,?,?,?,?,?)').run(post, parent, kind, 'n', body, status, NOW).lastInsertRowid);
for (const action of ACTIONS) {
  for (const status of STATUSES) {
    const db = fresh();
    const id = insert(db, status, 'x');
    const stale = await moderate(db, action, [{ id, expected_version: 2 }], 'me', NOW);
    assert.deepEqual(stale.failed, [{ id, error: 'version_conflict' }]);
    const r = await moderate(db, action, [{ id, expected_version: 1 }], 'me', NOW);
    const allowed = ALLOWED[action].includes(status);
    assert.equal(r.done.length, allowed ? 1 : 0, `${action} from ${status}`);
    if (!allowed) assert.deepEqual([r.failed[0].error, q(db, 'SELECT status,version FROM comments')], ['not_allowed', [{ status, version: 1 }]]);
    assert.equal(one(db, 'SELECT COUNT(*) FROM audit'), allowed ? 1 : 0);
    assert.deepEqual((await moderate(db, action, [{ id: 999, expected_version: 1 }], 'me', NOW)).failed, [{ id: 999, error: 'not_found' }]);
  }
}
// replies: only to a top-level reader comment that is pending or approved; only owner replies can be edited
{
  const db = fresh();
  const top = insert(db, 'approved', 'top');
  const owner = await reply(db, top, 1, 'mine', 'me', NOW);
  const refused = async (p: Promise<unknown>, code: string) => assert.equal(await p.then(() => 'done', (e) => (e as { code: string }).code), code);
  await refused(reply(db, owner, 1, 'nested', 'me', NOW), 'not_allowed');
  for (const status of ['spam', 'trash']) await refused(reply(db, insert(db, status, status), 1, 'r', 'me', NOW), 'not_allowed');
  await refused(editReply(db, top, 2, 'rewrite a reader', 'me', NOW), 'not_allowed');
  await refused(editReply(db, owner, 7, 'stale', 'me', NOW), 'version_conflict');
  await refused(reply(db, top, 1, 'stale', 'me', NOW), 'version_conflict');
  for (const bad of ['', '\u200B', 'x'.repeat(LIMITS.body + 1), 5, null]) await refused(reply(db, top, 2, bad, 'me', NOW), 'invalid');
  for (const off of ['spam', 'trash'] as const) {
    const before = (await listPublicComments(db, 1)).items.map((c) => c.id);
    assert.deepEqual(before, [top, owner]);
    await moderate(db, off, [{ id: top, expected_version: Number(one(db, `SELECT version FROM comments WHERE id=${top}`)) }], 'me', NOW);
    assert.deepEqual((await listPublicComments(db, 1)).items, [], `a reply under a ${off} parent is hidden`);
    const v = () => Number(one(db, `SELECT version FROM comments WHERE id=${top}`));
    await moderate(db, 'restore', [{ id: top, expected_version: v() }], 'me', NOW);
    assert.deepEqual((await listPublicComments(db, 1)).items, [], 'pending parent');
    await moderate(db, 'approve', [{ id: top, expected_version: v() }], 'me', NOW);
  }
  // delete forever takes the reply with it, and the audit trail never holds comment text
  await moderate(db, 'trash', [{ id: top, expected_version: Number(one(db, `SELECT version FROM comments WHERE id=${top}`)) }], 'me', NOW);
  await moderate(db, 'delete', [{ id: top, expected_version: Number(one(db, `SELECT version FROM comments WHERE id=${top}`)) }], 'me', NOW);
  assert.equal(one(db, `SELECT COUNT(*) FROM comments WHERE id IN (${top},${owner})`), 0);
  for (const a of q(db, 'SELECT summary FROM audit')) assert.match(String(a.summary), /^[a-z]+( reply)?( to)?( comment)?( reply)? #\d+ on \/blog\/hello$/);
}

// ---- backup, then restore into a fresh database ----
{
  const src = fresh();
  addPost(src, 2, 'second', { html: '<p>two</p>' });
  const top = new Map(STATUSES.map((s) => [s, insert(src, s, `MARK-${s} it's; -- <!--POST--> $& \u0645\u062d\u0645\u062f \u{1F600}\nline`)]));
  for (const s of STATUSES) insert(src, 'approved', `reply under ${s}`, top.get(s)!, 'owner');
  for (const s of STATUSES) insert(src, s, `second ${s}`, null, 'reader', 2);
  insert(src, 'approved', 'n'.repeat(LIMITS.body), null, 'reader', 2);
  const gone = insert(src, 'trash', 'deleted forever', null, 'reader', 2);
  await moderate(src, 'delete', [{ id: gone, expected_version: 1 }], 'me', NOW);
  await setClosed(src, 2, true, 'me', NOW);
  await setEnabled(src, false, 'me', NOW);
  src.raw.exec("INSERT INTO usage_salt (day,salt) VALUES (1,'SECRET-SALT'); INSERT INTO usage_visitors (day,visitor,n) VALUES (1,'c:VISITOR-HASH',3)");

  const store = new Map<string, Uint8Array>();
  const bucket = {
    put: async (k: string, v: ArrayBuffer | string) => void store.set(k, typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v.slice(0))),
    delete: async (k: string | string[]) => void [k].flat().forEach((x) => store.delete(x)),
  } as unknown as R2Like;
  let run = await startRun(src, 'manual', NOW);
  for (let i = 1; ; i++) {
    const r = await backupStep(src, bucket, run.id, NOW + i);
    run = r.run;
    assert.equal(run.error, null);
    if (r.done) break;
    assert.ok(i < 500);
  }
  const read = (k: string) => new TextDecoder().decode(store.get(k));
  const file = read(manifestKey(run.name)) + Array.from({ length: run.parts }, (_, i) => read(partKey(run.name, i + 1))).join('');
  for (const secret of ['SECRET-SALT', 'VISITOR-HASH', 'deleted forever']) assert.ok(!file.includes(secret), secret);

  const dst = openTestDb();
  const restored = restoreSql(file);
  assert.deepEqual(restored.warnings, []);
  for (const s of restored.statements) dst.raw.exec(s);
  for (const sql of ['SELECT * FROM comments ORDER BY id', 'SELECT * FROM post_comment_state ORDER BY post_id', "SELECT value FROM site_meta WHERE key='comments_enabled'"]) assert.deepEqual(q(dst, sql), q(src, sql), sql);
  assert.deepEqual(q(dst, 'PRAGMA foreign_key_check'), []);
  for (const post of [1, 2]) assert.deepEqual(await listPublicComments(dst, post), await listPublicComments(src, post));
  const shown = JSON.stringify(await listPublicComments(dst, 1));
  for (const s of ['MARK-pending', 'MARK-spam', 'MARK-trash', 'reply under pending', 'reply under spam', 'reply under trash']) assert.ok(!shown.includes(s), s);
  assert.equal(await pendingCount(dst), 2);
  assert.equal(one(dst, 'SELECT COUNT(*) FROM usage_visitors'), 0);
  assert.equal(one(dst, 'SELECT COUNT(*) FROM usage_salt'), 0);
  assert.equal(error(await send(dst, { over: { slug: 'second' } })), 'comments_closed');
  assert.ok(insert(dst, 'pending', 'after restore') > gone, 'a deleted id is not handed out again');
}

// ---- only migrations up to 0008: the predict visitor check still works and comments refuse ----
{
  const db = openTestDb(8);
  addPost(db, 1, 'hello');
  const req = new Request('https://x.test/api/predict', { headers: { 'CF-Connecting-IP': '203.0.113.7' } });
  // Real numbers, not the fail-open answer (remaining: null).
  assert.deepEqual(await checkVisitor(db, req, NOW), { allowed: true, remaining: 119 });
  assert.deepEqual(await checkVisitor(db, req, NOW), { allowed: true, remaining: 118 });
  await recordPredict(db, 'model', NOW);
  assert.deepEqual(q(db, 'SELECT checks, model FROM usage_daily'), [{ checks: 2, model: 1 }]);
  assert.equal(one(db, 'SELECT n FROM usage_visitors'), 2);
  assert.equal(await pendingCount(db), null);
  calls = [];
  assert.equal((await send(db)).status, 503);
  assert.equal(calls.length, 0);
}

console.log('comments-qa3.check: ok');
