// Comments over node:sqlite: text clean-up, the public POST, moderation and the post page.  node src/server/comments.check.ts
import assert from 'node:assert/strict';
import { LIMITS } from './comments.ts';
import { countLinks, looksReserved, normalizeBody, normalizeName } from './comments-text.ts';
import { ACCEPTED, SITEVERIFY, handleComment } from './comments-submit.ts';
import { editReply, listComments, moderate, pendingCount, reply, setClosed, setEnabled, settings } from './comments-admin.ts';
import { listPublicComments } from './comments-public.ts';
import { handlePost } from '../public/handlers.ts';
import { openTestDb } from './testdb.ts';
import type { D1Like, Env } from './types.ts';

type Db = ReturnType<typeof openTestDb>;
const NOW = Date.UTC(2027, 0, 10, 12);
const HOUR = 3_600_000;

const q = (db: Db, sql: string) => db.raw.prepare(sql).all().map((r) => ({ ...r })) as Record<string, unknown>[];
const one = (db: Db, sql: string) => Object.values(q(db, sql)[0])[0];
const changes = (db: Db) => Number(one(db, 'SELECT total_changes()'));
const version = (db: Db, post = 1) => Number(q(db, `SELECT version FROM post_comment_state WHERE post_id=${post}`)[0]?.version ?? 0);

function addPost(db: Db, id: number, slug: string, extra: Record<string, unknown> = {}) {
  const row = { id, slug, title: `Title ${slug}`, status: 'published', publish_at: NOW - HOUR, html: '<p>body</p>', created_at: NOW, updated_at: NOW, ...extra };
  const cols = Object.keys(row);
  db.raw.prepare(`INSERT INTO posts (${cols}) VALUES (${cols.map(() => '?')})`).run(...(Object.values(row) as never[]));
}
function fresh(upTo?: number): Db {
  const db = openTestDb(upTo);
  addPost(db, 1, 'hello');
  return db;
}

// ---- the fake verifier ----
let asked: { url: string; secret: string; token: string }[] = [];
let tokens = 0;
const answer = (o: unknown, status = 200) => new Response(typeof o === 'string' ? o : JSON.stringify(o), { status });
const fakeFetch = (result: (token: string) => Response | Promise<Response>): typeof fetch => (async (url: string, init: RequestInit) => {
  const form = init.body as URLSearchParams;
  asked.push({ url: String(url), secret: form.get('secret')!, token: form.get('response')! });
  return result(form.get('response')!);
}) as typeof fetch;
const good = fakeFetch(() => answer({ success: true, hostname: 'x.test', action: 'comment' }));

type Send = { body?: unknown; raw?: string; ip?: string | null; origin?: string | null; type?: string; method?: string; env?: Partial<Env>; now?: number; fetch?: typeof fetch; url?: string; timeoutMs?: number };
const envFor = (db: D1Like, over: Partial<Env> = {}): Env => ({ DB: db, TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET: 'sec', ...over });
const submission = (over: Record<string, unknown> = {}) => ({ slug: 'hello', name: 'Reader', body: `Nice post ${++tokens}`, token: `t${tokens}`, website: '', elapsed_ms: 9000, ...over });

async function send(db: D1Like, o: Send = {}): Promise<{ status: number; body: Record<string, string> }> {
  const url = o.url ?? 'https://x.test/api/comments';
  const headers: Record<string, string> = { 'Content-Type': o.type ?? 'application/json' };
  if (o.origin !== null) headers.Origin = o.origin ?? new URL(url).origin;
  if (o.ip !== null) headers['CF-Connecting-IP'] = o.ip ?? '203.0.113.7';
  const method = o.method ?? 'POST';
  const req = new Request(url, { method, headers, body: method === 'GET' ? undefined : (o.raw ?? JSON.stringify(o.body ?? submission())) });
  const res = await handleComment(req, envFor(db, o.env), { now: o.now ?? NOW, fetch: o.fetch ?? good, timeoutMs: o.timeoutMs });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

// ---- text ----
assert.equal(normalizeBody('  a\r\nb\rc\u2028d  '), 'a\nb\nc\nd');
assert.equal(normalizeBody('a\n\n\n\n\nb'), 'a\n\nb');
assert.equal(normalizeBody('x\u0000\u0007\u200B\u2060\uFEFF\u202E\u2066\u200F\u061C\u00AD\u{E0041}y'), 'xy');
assert.equal(normalizeBody('👩\u200D💻 می\u200Cخواهم क्\u200Dष ❤\uFE0F'), '👩\u200D💻 می\u200Cخواهم क्\u200Dष ❤\uFE0F');
assert.equal(normalizeBody('e\u0301'), 'é');
assert.equal(normalizeBody('a\uD800b'), 'ab');
for (const blank of ['', '   ', '\n\n', '\u200B\u200D\u200C', '\u3164\u2800', '\u0301']) assert.equal(normalizeBody(blank), '', JSON.stringify(blank));
assert.equal(normalizeName(' Ann\u200Die\n\t Q\u202E '), 'Annie Q');
for (const name of ['Author', 'the OWNER', 'Admin', 'adm1n', 'M0derator', 'Аdmin' /* Cyrillic A */, 'ａｄｍｉｎ', 'a.d.m.i.n', 'Adnan', 'ADNAN', 'Md. Adnan', 'md adnan khalid', 'Adnan_Khalid', 'Αdnаn', 'Adrnin', 'ovvner', 'Adnan (Author)', 'AdmIn', 'Admln']) assert.ok(looksReserved(name), name);
for (const name of ['Reader', 'Adnana', 'Khalid', 'Ada', 'Дмитрий', 'محمد', '王伟', 'Aditya']) assert.ok(!looksReserved(name), name);
assert.equal(countLinks('http://a.b https://www.c.d www.e.f plain.com'), 3);

// ---- accepted, held and filtered look the same ----
{
  const db = fresh();
  asked = [];
  const ok = await send(db, { body: submission({ name: 'Ann', body: 'First!' }) });
  assert.deepEqual(ok, { status: 202, body: { ok: true, message: ACCEPTED } as never });
  assert.equal(asked[0].url, SITEVERIFY);
  assert.equal(asked[0].secret, 'sec');
  assert.equal(version(db), 0, 'a pending comment does not bump the version');
  assert.deepEqual(q(db, 'SELECT name,body,status,author_kind,parent_id FROM comments'), [{ name: 'Ann', body: 'First!', status: 'pending', author_kind: 'reader', parent_id: null }]);
  const keys = q(db, 'SELECT visitor,n FROM usage_visitors');
  assert.equal(keys.length, 2);
  for (const k of keys) assert.match(String(k.visitor), /^c:[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(q(db, 'SELECT * FROM usage_visitors')).includes('203.0.113'));
  assert.equal(q(db, 'SELECT * FROM usage_daily').length, 0, 'the AI counters are untouched');

  const duplicate = await send(db, { body: submission({ name: 'Ann', body: 'First!' }) });
  assert.deepEqual(duplicate, ok);
  assert.equal(one(db, 'SELECT COUNT(*) FROM comments'), 1);
  assert.equal(one(db, 'SELECT MAX(n) FROM usage_visitors'), 2, 'a duplicate still counts');
  for (const over of [{ website: 'http://spam' }, { elapsed_ms: 2999 }, { body: 'http://a.io http://b.io www.c.io' }]) {
    assert.deepEqual(await send(db, { body: submission(over) }), ok);
  }
  assert.equal(one(db, "SELECT COUNT(*) FROM comments WHERE status='spam'"), 3);
  assert.equal(one(db, "SELECT COUNT(*) FROM comments WHERE status='pending'"), 1);
}

// ---- refusals, and nothing written before the challenge passes ----
{
  const db = fresh();
  await send(db); // creates today's salt
  addPost(db, 2, 'draft', { status: 'draft' });
  addPost(db, 3, 'later', { status: 'scheduled', publish_at: NOW + HOUR });
  addPost(db, 4, 'trashed', { status: 'draft', deleted_at: NOW });
  addPost(db, 5, 'ref', { kind: 'reference', ref_url: 'https://example.org' });
  addPost(db, 6, 'shut');
  await setClosed(db, 6, true, 'me', NOW);
  const before = changes(db);
  const expect = async (status: number, error: string, o: Send) => {
    const r = await send(db, o);
    assert.deepEqual([r.status, r.body.error], [status, error], JSON.stringify(o).slice(0, 200));
  };
  asked = [];
  await expect(405, 'method_not_allowed', { method: 'GET' });
  await expect(403, 'bad_origin', { origin: 'https://evil.test' });
  await expect(403, 'bad_origin', { origin: null });
  await expect(415, 'unsupported_media_type', { type: 'text/plain' });
  await expect(413, 'too_large', { raw: JSON.stringify(submission({ body: 'x'.repeat(LIMITS.requestBytes) })) });
  await expect(422, 'invalid', { raw: '{' });
  await expect(422, 'invalid', { raw: '[]' });
  for (const over of [
    { parent_id: 1 }, { author_kind: 'owner' }, { status: 'approved' }, { extra: 1 },
    { slug: '../x' }, { name: 5 }, { name: '  ' }, { name: 'n'.repeat(61) }, { name: 'Admin' }, { body: '' }, { body: '\u200B' }, { body: 'b'.repeat(2001) },
    { token: 9 }, { token: 't'.repeat(2049) }, { elapsed_ms: 'soon' }, { elapsed_ms: undefined }, { website: 1 },
  ]) await expect(422, 'invalid', { body: submission(over) });
  for (const slug of ['nope', 'draft', 'later', 'trashed', 'ref']) await expect(404, 'not_found', { body: submission({ slug }) });
  await expect(403, 'comments_closed', { body: submission({ slug: 'shut' }) });
  await expect(503, 'unavailable', { env: { TURNSTILE_SECRET: undefined } });
  await expect(503, 'unavailable', { env: { TURNSTILE_SITE_KEY: '' } });
  await expect(503, 'unavailable', { env: { DB: undefined } });
  await expect(503, 'unavailable', { ip: null });
  assert.equal(asked.length, 0, 'the verifier is not asked about refused requests');

  await expect(403, 'challenge_failed', { body: submission({ token: '' }) });
  await expect(403, 'challenge_failed', { fetch: fakeFetch(() => answer({ success: false, 'error-codes': ['timeout-or-duplicate'] })) });
  await expect(403, 'challenge_failed', { fetch: fakeFetch(() => answer({ success: true, hostname: 'evil.test', action: 'comment' })) });
  await expect(403, 'challenge_failed', { fetch: fakeFetch(() => answer({ success: true, hostname: 'x.test', action: 'login' })) });
  await expect(403, 'challenge_failed', { fetch: fakeFetch(() => answer({ success: true, hostname: 'x.test' })) });
  await expect(503, 'unavailable', { fetch: fakeFetch(() => answer({ success: false, 'error-codes': ['invalid-input-secret'] })) });
  await expect(503, 'unavailable', { fetch: fakeFetch(() => answer('no', 500)) });
  await expect(503, 'unavailable', { fetch: fakeFetch(() => answer('<html>')) });
  await expect(503, 'unavailable', { fetch: fakeFetch(() => Promise.reject(new Error('down'))) });
  const hang = (async (_: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)))) as unknown as typeof fetch;
  const keep = setTimeout(() => {}, 2000); // AbortSignal.timeout does not keep node alive
  await expect(503, 'unavailable', { fetch: hang, timeoutMs: 50 });
  clearTimeout(keep);
  assert.equal(changes(db), before, 'nothing may be written without a passed challenge');

  // The override of the verifier's address works on localhost only.
  const env = { TURNSTILE_VERIFY_URL: 'http://127.0.0.1:1/fake' };
  asked = [];
  await send(db, { env });
  await send(db, { env, url: 'http://localhost:8788/api/comments', fetch: fakeFetch(() => answer({ success: false })) });
  await send(db, { env, url: 'http://127.0.0.1:8788/api/comments', fetch: fakeFetch(() => answer({ success: false })) });
  await send(db, { env, url: 'http://localhost.evil.test/api/comments', fetch: fakeFetch(() => answer({ success: false })) });
  assert.deepEqual(asked.map((a) => a.url), [SITEVERIFY, env.TURNSTILE_VERIFY_URL, env.TURNSTILE_VERIFY_URL, SITEVERIFY]);

  // A database error refuses.
  const broken: D1Like = { prepare: db.prepare, batch: async () => Promise.reject(new Error('d1 down')) };
  const log = console.error;
  console.error = () => {};
  await expect(503, 'unavailable', { env: { DB: broken } });
  console.error = log;
}

// ---- one IPv6 /48 cannot fill the review queue by rotating its /64s ----
{
  const db = fresh();
  const from = (i: number, site = '2001:db8:1') => send(db, { ip: `${site}:${i.toString(16)}::1`, now: NOW + (i % 3) * HOUR });
  const all = await Promise.all(Array.from({ length: 100 }, (_, i) => from(i)));
  assert.equal(all.filter((r) => r.status === 202).length, LIMITS.perWideDay);
  assert.ok(all.every((r) => r.status === 202 || r.status === 429), 'refused as rate_limited');
  assert.equal(one(db, 'SELECT COUNT(*) FROM comments'), LIMITS.perWideDay, 'every accepted comment is stored');
  asked = [];
  assert.equal((await from(200)).status, 429);
  assert.equal(asked.length, 0, 'refused before asking Turnstile');
  assert.equal((await from(1, '2001:db8:2')).status, 202, 'another /48');
  assert.equal((await send(db, { ip: '198.51.100.9' })).status, 202, 'IPv4');
  assert.equal((await send(db, { ip: '2001:db8:1:1::1', now: NOW + 24 * HOUR })).status, 202, 'the next day');
  const stored = q(db, 'SELECT visitor FROM usage_visitors').map((r) => String(r.visitor));
  assert.ok(stored.length && stored.every((v) => /^c:[0-9a-f]{32}$/.test(v)), 'only salted hashes are stored');
}

// ---- limits, also under concurrency ----
{
  const db = fresh();
  const burst = await Promise.all(Array.from({ length: 12 }, () => send(db)));
  assert.equal(burst.filter((r) => r.status === 202).length, LIMITS.perHour);
  assert.ok(burst.every((r) => r.status === 202 || r.body.error === 'rate_limited'), JSON.stringify(burst.map((r) => r.body)));
  assert.equal(one(db, 'SELECT COUNT(*) FROM comments'), LIMITS.perHour);
  asked = [];
  const c = changes(db);
  assert.equal((await send(db)).status, 429);
  assert.equal(asked.length, 0);
  assert.equal(changes(db), c);
  assert.equal((await send(db, { ip: '203.0.113.8' })).status, 202, 'another visitor');
  assert.equal((await send(db, { now: NOW + HOUR })).status, 202, 'the next hour');
  let accepted = LIMITS.perHour + 1;
  for (let h = 2; h < 8; h++) for (let i = 0; i < LIMITS.perHour; i++) if ((await send(db, { now: NOW + h * HOUR })).status === 202) accepted++;
  assert.equal(accepted, LIMITS.perDay, 'the daily limit');
  assert.equal((await send(db, { now: NOW + 24 * HOUR })).status, 202, 'the next day');
  assert.equal(one(db, 'SELECT COUNT(DISTINCT day) FROM usage_visitors'), 1, 'making the new salt purged the old rows');
  assert.equal(one(db, 'SELECT COUNT(*) FROM usage_salt'), 1);
}

// ---- the queue and spam caps ----
const fill = (db: Db, status: string, n: number) => {
  const ins = db.raw.prepare("INSERT INTO comments (post_id,author_kind,name,body,status,created_at) VALUES (1,'reader','n',?,?,?)");
  for (let i = 0; i < n; i++) ins.run(`${status} ${i}`, status, NOW);
};
{
  const db = fresh();
  fill(db, 'pending', LIMITS.pending - 1);
  const [a, b] = await Promise.all([send(db), send(db, { ip: '198.51.100.1' })]);
  assert.deepEqual([a.status, b.status].sort(), [202, 503]);
  assert.equal(one(db, "SELECT COUNT(*) FROM comments WHERE status='pending'"), LIMITS.pending);
  // A full queue pauses everything, spam and repeats included, so the answer says nothing about the filter.
  for (const over of [{}, { website: 'x' }, { name: 'n', body: 'pending 1' }]) assert.equal((await send(db, { body: submission(over), ip: '198.51.100.2' })).body.error, 'paused');
}
{
  const db = fresh();
  fill(db, 'spam', LIMITS.spam);
  assert.equal((await send(db, { body: submission({ website: 'x' }) })).status, 202);
  assert.equal(one(db, "SELECT COUNT(*) FROM comments WHERE status='spam'"), LIMITS.spam, 'dropped');
  assert.equal((await send(db)).status, 202);
  assert.equal(one(db, "SELECT COUNT(*) FROM comments WHERE status='pending'"), 1);
}

// ---- moderation ----
{
  const db = fresh();
  for (const n of ['one', 'two', 'three']) await send(db, { body: submission({ name: `Secret ${n}`, body: `words ${n}` }) });
  const audit = () => Number(one(db, 'SELECT COUNT(*) FROM audit'));
  const row = (id: number) => q(db, `SELECT status,version,body FROM comments WHERE id=${id}`)[0];

  assert.deepEqual(await moderate(db, 'spam', [{ id: 3, expected_version: 1 }], 'me', NOW), { done: [3], failed: [] });
  assert.equal(version(db), 0, 'pending to spam shows nothing new');
  assert.deepEqual(await moderate(db, 'restore', [{ id: 3, expected_version: 2 }], 'me', NOW), { done: [3], failed: [] });
  assert.equal(row(3).status, 'pending');
  assert.equal(version(db), 0);

  assert.deepEqual(await moderate(db, 'approve', [{ id: 1, expected_version: 1 }], 'me', NOW), { done: [1], failed: [] });
  assert.equal(version(db), 1);
  let a = audit();
  assert.deepEqual(await moderate(db, 'approve', [{ id: 1, expected_version: 1 }], 'me', NOW), { done: [], failed: [{ id: 1, error: 'version_conflict' }] });
  assert.deepEqual((await moderate(db, 'delete', [{ id: 1, expected_version: 2 }], 'me', NOW)).failed, [{ id: 1, error: 'not_allowed' }], 'only spam or trash can be deleted');
  assert.deepEqual((await moderate(db, 'approve', [{ id: 99, expected_version: 1 }], 'me', NOW)).failed, [{ id: 99, error: 'not_found' }]);
  assert.equal(audit(), a);
  assert.equal(version(db), 1);

  // A change between the read and the write: nothing happens, no audit, no bump.
  const racing: D1Like = { prepare: db.prepare, batch: async (s) => { db.raw.exec('UPDATE comments SET version=version+1 WHERE id=3'); return db.batch(s); } };
  const r = await moderate(racing, 'approve', [{ id: 2, expected_version: 1 }, { id: 3, expected_version: 3 }], 'me', NOW);
  assert.deepEqual(r.failed.map((f) => f.error), ['version_conflict', 'version_conflict']);
  assert.deepEqual([row(2).status, row(3).status, audit(), version(db)], ['pending', 'pending', a, 1]);

  // Reply: publishes and approves at once.
  await assert.rejects(reply(db, 2, 7, 'hi', 'me', NOW), { code: 'version_conflict' });
  await assert.rejects(reply(db, 2, 1, '  ', 'me', NOW), { code: 'invalid' });
  const rid = await reply(db, 2, 1, 'Thanks!\nhttps://a.io https://b.io https://c.io', 'me', NOW + 1);
  assert.equal(row(2).status, 'approved');
  assert.equal(version(db), 2);
  assert.deepEqual(q(db, `SELECT author_kind,name,parent_id,status FROM comments WHERE id=${rid}`), [{ author_kind: 'owner', name: 'Md Adnan Khalid', parent_id: 2, status: 'approved' }]);
  await assert.rejects(reply(db, rid, 1, 'deeper', 'me', NOW), { code: 'not_allowed' });
  await assert.rejects(editReply(db, 2, 2, 'x', 'me', NOW), { code: 'not_allowed' });
  await assert.rejects(editReply(db, rid, 9, 'x', 'me', NOW), { code: 'version_conflict' });
  await editReply(db, rid, 1, 'Edited', 'me', NOW);
  assert.equal(row(rid).body, 'Edited');
  assert.equal(version(db), 3);

  // The reply is public only while its comment is.
  const ids = async () => (await listPublicComments(db, 1)).items.map((c) => c.id);
  assert.deepEqual(await ids(), [1, 2, rid]);
  await moderate(db, 'trash', [{ id: 2, expected_version: 2 }], 'me', NOW);
  assert.equal(version(db), 4);
  assert.deepEqual(await ids(), [1]);
  assert.equal((await listPublicComments(db, 1)).total, 1);
  assert.equal(await pendingCount(db), 1);
  const listed = await listComments(db, 'approved', 1);
  assert.deepEqual(listed.counts, { pending: 1, approved: 2, spam: 0, trash: 1 });
  assert.equal(listed.items[0].parent_name, 'Secret two');

  // Deleting a comment for ever takes its replies, and no audit line ever held a name or text.
  await moderate(db, 'delete', [{ id: 2, expected_version: 3 }], 'me', NOW);
  assert.equal(version(db), 4, 'deleting hidden comments changes nothing public');
  assert.equal(one(db, `SELECT COUNT(*) FROM comments WHERE id IN (2,${rid})`), 0);
  assert.ok(!/Secret|words|Edited|Thanks/.test(JSON.stringify(q(db, 'SELECT * FROM audit'))));
  assert.ok(audit() > a);

  // Bulk, with one stale item.
  const bulk = await moderate(db, 'trash', [{ id: 1, expected_version: 2 }, { id: 3, expected_version: 1 }], 'me', NOW);
  assert.deepEqual(bulk, { done: [1], failed: [{ id: 3, error: 'version_conflict' }] });
  assert.equal(version(db), 5);

  // Switches.
  await setClosed(db, 1, true, 'me', NOW);
  await setClosed(db, 1, true, 'me', NOW);
  assert.equal(version(db), 6);
  assert.equal((await settings(db)).posts[0].closed, true);
  assert.deepEqual(q(db, 'SELECT action,entity,entity_id FROM audit ORDER BY id DESC LIMIT 1'), [{ action: 'close', entity: 'post', entity_id: 1 }]);
  await setClosed(db, 1, false, 'me', NOW);
  assert.equal(version(db), 7);
  await assert.rejects(setClosed(db, 42, true, 'me', NOW), { code: 'not_found' });
  a = audit();
  await setEnabled(db, false, 'me', NOW);
  await setEnabled(db, false, 'me', NOW);
  assert.equal(audit(), a + 1);
  assert.equal((await settings(db)).enabled, false);
  assert.equal((await send(db)).body.error, 'comments_closed');
  assert.equal(one(db, "SELECT value FROM site_meta WHERE key='content_version'"), '1', 'comments never bump content_version');
}

// ---- the post page ----
const store = new Map<string, Response>();
(globalThis as unknown as { caches: unknown }).caches = {
  default: { match: async (r: Request) => store.get(r.url)?.clone(), put: async (r: Request, res: Response) => void store.set(r.url, res) },
};
const SHELL = '<html><head><meta name="build-id" content="b1"><title>%%TITLE%%</title>%%HEAD%%</head><body><main><!--POST--></main></body></html>';
const assets = { fetch: async () => new Response(SHELL) };
async function view(db: D1Like, slug = 'hello', over: Partial<Env> = {}) {
  const res = await handlePost({ request: new Request(`https://x.test/blog/${slug}`), env: envFor(db, { ASSETS: assets, ...over }), params: { slug }, waitUntil: () => {} });
  return { status: res.status, cache: res.headers.get('x-cache'), cc: res.headers.get('cache-control'), html: await res.text() };
}
{
  const db = fresh();
  const hostile = ['$& $` $\' $1', '%%HEAD%% %%TITLE%% <!--POST-->', '<script>alert(1)</script> "&\' <img src=x onerror=alert(1)>', 'http://example.org\nnext line'];
  const ins = db.raw.prepare("INSERT INTO comments (post_id,author_kind,name,body,status,created_at) VALUES (1,'reader',?,?,'approved',?)");
  hostile.forEach((h, i) => ins.run(h.slice(0, 60), h, NOW + i));
  const a = await view(db);
  assert.equal(a.cache, 'MISS');
  assert.ok(a.html.includes(`Comments (${hostile.length})`));
  assert.ok(a.html.includes('$&amp; $` $&#39; $1'));
  assert.ok(a.html.includes('%%HEAD%% %%TITLE%% &lt;!--POST--&gt;'));
  assert.ok(!a.html.includes('<script>alert') && !a.html.includes('<img src=x'));
  assert.ok(!a.html.includes('href="http://example.org'), 'links are not clickable');
  assert.ok(a.html.includes('data-sitekey="site"') && a.html.includes('.cm-form{'));
  assert.equal(a.html.split('<!--POST-->').length, 1);
  assert.equal((await view(db)).cache, 'HIT');

  // Approving, closing and the site switch show at once; a pending comment does not disturb the cache.
  await send(db);
  assert.equal((await view(db)).cache, 'HIT');
  await moderate(db, 'approve', [{ id: Number(one(db, "SELECT id FROM comments WHERE status='pending'")), expected_version: 1 }], 'me', NOW);
  const b = await view(db);
  assert.deepEqual([b.cache, b.html.includes('Comments (5)')], ['MISS', true]);
  await setClosed(db, 1, true, 'me', NOW);
  const c = await view(db);
  assert.ok(c.html.includes('Comments are closed.') && !c.html.includes('<form class="cm-form"') && c.html.includes('Comments (5)'));
  await setClosed(db, 1, false, 'me', NOW);
  await setEnabled(db, false, 'me', NOW);
  assert.ok((await view(db)).html.includes('Comments are closed.'));
  await setEnabled(db, true, 'me', NOW);

  // Without the key or the secret: comments show, no form. With no comments either, no section at all.
  for (const over of [{ TURNSTILE_SITE_KEY: '' }, { TURNSTILE_SECRET: undefined }]) {
    const d = await view(db, 'hello', over);
    assert.ok(d.html.includes('Comments (5)') && !d.html.includes('cm-form"'));
  }
  addPost(db, 2, 'quiet');
  addPost(db, 3, 'ref', { kind: 'reference', ref_url: 'https://example.org' });
  assert.ok(!(await view(db, 'quiet', { TURNSTILE_SITE_KEY: '' })).html.includes('class="cm"'));
  assert.ok((await view(db, 'quiet')).html.includes('No comments yet.'));
  assert.ok(!(await view(db, 'ref')).html.includes('class="cm"'));

  // Only so many are rendered.
  fill(db, 'approved', LIMITS.shown);
  await setClosed(db, 1, true, 'me', NOW);
  const many = await view(db);
  assert.ok(many.html.includes(`Showing the first ${LIMITS.shown} of ${LIMITS.shown + 5} comments.`));
  assert.equal(many.html.split('<li class="cm-item"').length - 1, LIMITS.shown);
}
{
  // The comment list cannot be read: the post is served without the section, and that copy is not kept.
  store.clear();
  const db = fresh();
  const flaky: D1Like = { batch: db.batch, prepare: (sql) => { if (sql.includes('COUNT(*) OVER')) throw new Error('boom'); return db.prepare(sql); } };
  const a = await view(flaky);
  assert.deepEqual([a.status, a.cc, a.html.includes('class="cm"'), a.html.includes('<p>body</p>'), store.size], [200, 'no-store', false, true, 0]);
}
{
  // A database that has not had the comment migration yet.
  store.clear();
  const db = fresh(8);
  const a = await view(db);
  assert.deepEqual([a.status, a.cache, a.html.includes('<p>body</p>'), a.html.includes('class="cm'), a.html.includes('.cm-')], [200, 'MISS', true, false, false]);
  assert.equal((await view(db)).cache, 'HIT');
  const log = console.error;
  console.error = () => {};
  assert.equal((await send(db)).status, 503);
  console.error = log;
  assert.equal(await pendingCount(db), null);
}
console.log('comments.check: ok');
