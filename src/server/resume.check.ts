// Résumé uploads over node:sqlite and an in-memory R2: the admin API, /resume.pdf, privacy of old versions, backup.
// node src/server/resume.check.ts
import assert from 'node:assert/strict';
import { handleMedia } from '../public/handlers.ts';
import { handleResume } from '../public/resume.ts';
import { handleAdmin } from './admin.ts';
import { restoreSql } from './backup-restore.ts';
import { backupStep, discover, manifestKey, partKey, startRun } from './backup.ts';
import { MAX_RESUME } from './resume.ts';
import { openTestDb } from './testdb.ts';
import type { D1Like, Env } from './types.ts';

const O = 'http://localhost:1';
(globalThis as unknown as { caches: unknown }).caches = { default: { match: async () => undefined, put: async () => {} } };

function bucket() {
  const store = new Map<string, Uint8Array>();
  const slice = (b: Uint8Array, r?: { offset: number; length: number }) => (r ? b.slice(r.offset, r.offset + r.length) : b);
  return {
    store,
    async put(k: string, v: ArrayBuffer | string) { store.set(k, typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v.slice(0))); },
    async get(k: string, o?: { range?: { offset: number; length: number } }) { const b = store.get(k); return b ? { size: b.length, body: new Response(slice(b, o?.range) as BodyInit).body!, text: async () => new TextDecoder().decode(b) } : null; },
    async head(k: string) { const b = store.get(k); return b ? { size: b.length } : null; },
    async delete(k: string | string[]) { for (const x of [k].flat()) store.delete(x); },
  };
}
const BUNDLED = '%PDF-1.4 bundled';
const ASSETS = { fetch: async (u: string) => (u === `${O}/resume.pdf` ? new Response(BUNDLED, { headers: { 'Content-Type': 'application/pdf', ETag: '"static"' } }) : new Response('no', { status: 404 })) };
const pdf = (text: string, size = 0) => new File(['%PDF-1.7 ', text, new Uint8Array(size)], 'my cv.pdf', { type: 'application/pdf' });

function site(o: { upTo?: number; db?: D1Like | null; r2?: ReturnType<typeof bucket> | null } = {}) {
  const db = o.db === undefined ? openTestDb(o.upTo) : o.db;
  const r2 = o.r2 === undefined ? bucket() : o.r2;
  const env = { ...(db ? { DB: db } : {}), ...(r2 ? { ASSETS_BUCKET: r2 } : {}), ASSETS, ADMIN_DEV: '1' } as unknown as Env;
  const req = async (path: string, init: RequestInit) => {
    const r = await handleAdmin(new Request(`${O}/api/admin/resume${path}`, { ...init, headers: { Origin: O, ...init.headers } }), env);
    return { status: r.status, headers: r.headers, body: (r.headers.get('Content-Type') ?? '').includes('json') ? ((await r.json()) as any) : await r.text() };
  };
  const post = (path: string, body: unknown = {}) => req(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const upload = (file: File | string | null) => {
    const f = new FormData();
    if (file) f.set('file', file);
    return req('', { method: 'POST', body: f });
  };
  const open = async (headers: Record<string, string> = {}, method = 'GET', query = '', budget?: number) => {
    const r = await handleResume({ request: new Request(`${O}/resume.pdf${query}`, { method, headers }), env }, budget);
    return { status: r.status, headers: r.headers, text: await r.text() };
  };
  return { db: db as ReturnType<typeof openTestDb>, r2: r2!, env, req, post, upload, get: () => req('', {}), open };
}

// ---- nothing uploaded: the bundled file ----
{
  const s = site();
  assert.deepEqual((await s.get()).body, { ready: true, r2: true, max_bytes: 5 * 1024 * 1024, current: null, versions: [] });
  const r = await s.open({}, 'GET', '?v=1');
  assert.deepEqual([r.status, r.text, r.headers.get('ETag'), r.headers.get('Cache-Control')], [200, BUNDLED, '"static"', 'no-cache']);
  assert.equal(r.headers.get('Content-Security-Policy'), "frame-ancestors 'self'");
  assert.deepEqual(await s.open({ 'If-None-Match': 'W/"static"' }).then((x) => [x.status, x.text]), [304, '']);
  assert.deepEqual(await s.open({}, 'HEAD').then((x) => [x.status, x.text]), [200, '']);
  assert.equal((await s.open({}, 'POST')).status, 405);
}

// ---- upload, second upload, restore, reset ----
{
  const s = site();
  let r = await s.upload(pdf('one'));
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.current, r.body.versions.length, r.body.versions[0].original_name, r.body.versions[0].bytes, r.body.versions[0].uploaded_by], [1, 1, 'my cv.pdf', 12, 'dev@localhost']);
  assert.deepEqual(Object.keys(r.body.versions[0]).sort(), ['bytes', 'id', 'original_name', 'uploaded_at', 'uploaded_by'], 'no storage key');
  let o = await s.open({ 'If-None-Match': '"static"' });
  assert.deepEqual([o.status, o.text], [200, '%PDF-1.7 one'], 'no 304 from the tag of the bundled file');
  const first = o.headers.get('ETag')!;
  assert.equal((await s.open({ 'If-None-Match': first })).status, 304);
  assert.deepEqual(await s.open({}, 'HEAD').then((x) => [x.status, x.text, x.headers.get('Content-Length')]), [200, '', '12']);

  r = await s.upload(pdf('two!'));
  assert.deepEqual([r.body.current, r.body.versions.map((v: any) => v.id)], [2, [2, 1]]);
  o = await s.open({ 'If-None-Match': first });
  assert.deepEqual([o.status, o.text], [200, '%PDF-1.7 two!'], 'no 304 from the tag of the earlier upload');
  const second = o.headers.get('ETag')!;

  // ranges
  const part = async (range: string, more = {}) => { const x = await s.open({ Range: range, ...more }); return [x.status, x.text, x.headers.get('Content-Range')]; };
  assert.deepEqual(await part('bytes=0-3'), [206, '%PDF', 'bytes 0-3/13']);
  assert.deepEqual(await part('bytes=-4'), [206, 'two!', 'bytes 9-12/13']);
  assert.deepEqual(await part('bytes=99-'), [416, '', 'bytes */13']);
  assert.deepEqual(await part('bytes=0-3', { 'If-Range': second }), [206, '%PDF', 'bytes 0-3/13']);
  assert.deepEqual(await part('bytes=0-3', { 'If-Range': first }), [200, '%PDF-1.7 two!', null], 'a range of an older version becomes the whole new one');

  // one version, for the owner
  const f = await s.req('/1/file', {});
  assert.deepEqual([f.status, f.body, f.headers.get('Cache-Control'), f.headers.get('Content-Type')], [200, '%PDF-1.7 one', 'no-store', 'application/pdf']);
  assert.equal((await s.req('/9/file', {})).status, 404);

  r = await s.post('/1/restore');
  assert.deepEqual([r.status, r.body.current, r.body.versions.length], [200, 1, 2]);
  assert.equal((await s.open({ 'If-None-Match': second })).text, '%PDF-1.7 one');
  assert.equal((await s.post('/9/restore')).status, 404);
  r = await s.post('/reset');
  assert.deepEqual([r.status, r.body.current, r.body.versions.length], [200, null, 2]);
  assert.equal((await s.open({ 'If-None-Match': first })).text, BUNDLED);
  assert.deepEqual(s.db.raw.prepare("SELECT action,entity_id FROM audit WHERE entity='resume' ORDER BY id").all().map((x) => ({ ...x })), [{ action: 'upload', entity_id: 1 }, { action: 'upload', entity_id: 2 }, { action: 'restore', entity_id: 1 }, { action: 'reset', entity_id: null }]);

  // old versions cannot be reached without signing in
  const keys = [...s.r2.store.keys()];
  assert.equal(keys.length, 2);
  const tries = keys.flatMap((k) => [k, `posts/../${k}`, `posts/x/${k}`, `${k}?x=1.webp`, encodeURIComponent(k), `/${k}`]);
  for (const t of tries) {
    for (const path of [t, t.split('/')]) {
      const m = await handleMedia({ request: new Request(`${O}/media/x`), env: s.env, params: { path }, waitUntil: () => {} } as never);
      assert.equal(m.status, 404, t);
    }
  }
  const { ADMIN_DEV: _, ...closed } = s.env;
  for (const env of [closed, { ...closed, ACCESS_TEAM_DOMAIN: 't', ACCESS_AUD: 'a' }] as Env[]) {
    for (const p of ['', '/1/file', '/1/restore', '/reset']) for (const method of ['GET', 'POST']) {
      const a = await handleAdmin(new Request(`${O}/api/admin/resume${p}`, { method, headers: { Origin: O, 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined }), env);
      assert.ok([401, 403].includes(a.status), `${method} ${p} ${a.status}`);
      assert.doesNotMatch(await a.text(), /PDF|cv/);
    }
  }
}

// ---- refused uploads store nothing ----
{
  const s = site();
  const refused = async (r: ReturnType<typeof s.upload>, status: number, error: string) => { const x = await r; assert.deepEqual([x.status, x.body.error], [status, error]); };
  await refused(s.upload(new File(['<html>%PDF-'], 'a.pdf', { type: 'application/pdf' })), 422, 'not_pdf');
  await refused(s.upload(new File([''], 'a.pdf')), 422, 'not_pdf');
  await refused(s.upload(pdf('', MAX_RESUME)), 413, 'too_large');
  await refused(s.upload(null), 422, 'invalid');
  await refused(s.upload('text'), 422, 'invalid');
  await refused(s.post('', {}), 415, 'unsupported_media_type');
  await refused(s.req('/reset', { method: 'POST', body: new FormData() }), 415, 'unsupported_media_type');
  const f = new FormData();
  f.set('file', pdf('x'));
  await refused(s.req('', { method: 'POST', body: f, headers: { Origin: 'https://evil.example' } }), 403, 'bad_origin');
  assert.equal(s.r2.store.size, 0);
  assert.equal((await s.get()).body.versions.length, 0);
  assert.equal((await s.upload(pdf('', MAX_RESUME - 9))).status, 201, 'exactly 5 MB');
  const named = await s.upload(new File(['%PDF-1'], 'C:\\x\\..\\a\u202Efdp.exe\n.pdf'));
  assert.equal(named.body.versions[0].original_name, 'afdp.exe.pdf');
}

// ---- before migration 0010, and with anything missing or broken ----
{
  const old = site({ upTo: 9 });
  assert.deepEqual((await old.get()).body, { ready: false, r2: true, max_bytes: MAX_RESUME, current: null, versions: [] });
  for (const r of [await old.upload(pdf('x')), await old.post('/reset'), await old.post('/1/restore'), await old.req('/1/file', {})]) assert.deepEqual([r.status, r.body.error], [503, 'not_ready']);
  assert.equal(old.r2.store.size, 0);
  assert.equal((await old.open()).text, BUNDLED);

  const noR2 = site({ r2: null });
  assert.equal((await noR2.get()).body.r2, false);
  const u = await noR2.upload(pdf('x'));
  assert.deepEqual([u.status, u.body.error], [503, 'r2_unavailable']);
  assert.equal((await noR2.open()).text, BUNDLED);
  assert.equal((await site({ db: null }).open()).text, BUNDLED);

  const s = site();
  await s.upload(pdf('one'));
  const key = [...s.r2.store.keys()][0];
  const get = s.r2.get;
  s.r2.get = async () => { throw new Error('R2 down'); };
  assert.equal((await s.open()).text, BUNDLED, 'R2 fails');
  s.r2.get = () => new Promise(() => {});
  assert.equal((await s.open({}, 'GET', '', 30)).text, BUNDLED, 'R2 hangs');
  s.r2.get = get;
  const batch = s.db.batch;
  s.db.batch = async () => { throw new Error('D1_ERROR: down'); };
  const failed = await s.upload(pdf('two'));
  assert.deepEqual([failed.status, failed.body.error], [503, 'db_unavailable']);
  assert.deepEqual([...s.r2.store.keys()], [key], 'the file of a failed upload is removed');
  s.db.batch = batch;
  const prepare = s.db.prepare;
  s.db.prepare = () => { throw new Error('D1_ERROR: down'); };
  assert.equal((await s.open()).text, BUNDLED, 'D1 fails');
  assert.deepEqual([(await s.get()).status, (await s.get()).body.error], [503, 'db_unavailable']);
  s.db.prepare = (sql) => ({ ...prepare(sql), first: () => new Promise(() => {}) }) as never;
  assert.equal((await s.open({}, 'GET', '', 30)).text, BUNDLED, 'D1 hangs');
  s.db.prepare = prepare;
  assert.equal((await s.open()).text, '%PDF-1.7 one', 'and back');
  s.r2.store.clear();
  assert.equal((await s.open()).text, BUNDLED, 'the file is gone');
  assert.equal((await s.post('/1/restore')).status, 404);
}

// ---- backup and restore carry the versions and the choice ----
{
  const s = site();
  await s.upload(pdf('one'));
  await s.upload(pdf('two'));
  await s.post('/1/restore');
  assert.ok((await discover(s.db)).tables.some((t) => t.name === 'resume_versions'), 'found by the backup');
  const files = bucket();
  let now = Date.now();
  const { id, name } = await startRun(s.db, 'manual', now);
  let done = false;
  while (!done) done = (await backupStep(s.db, files as never, id, (now += 60_000))).done;
  const text = (k: string) => new TextDecoder().decode(files.store.get(k));
  let dump = text(manifestKey(name));
  for (let i = 1; files.store.has(partKey(name, i)); i++) dump += text(partKey(name, i));
  const copy = openTestDb();
  for (const q of restoreSql(dump).statements) copy.raw.exec(q);
  const back = site({ db: copy, r2: s.r2 });
  assert.deepEqual((await back.get()).body, (await s.get()).body);
  assert.equal((await back.open()).text, '%PDF-1.7 one');
  assert.equal((await back.upload(pdf('three'))).body.current, 3, 'ids go on');
}
console.log('resume.check ok');
