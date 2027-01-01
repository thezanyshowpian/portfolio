// Restoring an old version, undoing a deletion and preview links, through the admin API.  node src/server/post-restore.check.ts
import assert from 'node:assert/strict';
import { handlePost } from '../public/handlers.ts';
import { handleAdmin } from './admin.ts';
import { openTestDb } from './testdb.ts';
import type { Env } from './types.ts';

const O = 'http://localhost:1';
const shell = '<html><head><meta name="build-id" content="b1"></head><body><!--POST--></body></html>';
(globalThis as unknown as { caches: unknown }).caches = { default: { match: async () => undefined, put: async () => {} } };

function site(upTo?: number) {
  const db = openTestDb(upTo);
  const env = { DB: db, ADMIN_DEV: '1', PREVIEW_SECRET: 's', ASSETS: { fetch: async () => new Response(shell) } } as unknown as Env;
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await handleAdmin(new Request(`${O}/api/admin${path}`, { method, headers: { Origin: O, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }), env);
    return { status: r.status, body: (await r.json()) as any };
  };
  const ok = async (method: string, path: string, body?: unknown) => {
    const r = await api(method, path, body);
    assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const revisions = (id: number) => ok('GET', `/posts/${id}/revisions`) as Promise<{ id: number; version: number; action: string }[]>;
  const open = async (url: string) => {
    const u = new URL(url);
    return handlePost({ request: new Request(url), env, params: { slug: u.pathname.split('/').pop()! }, waitUntil: () => {} } as never);
  };
  const closed = (id: number) => db.raw.prepare('SELECT closed FROM post_comment_state WHERE post_id=?').get(id)?.closed;
  return { api, ok, revisions, open, closed };
}
const post = (slug: string, over = {}) => ({ title: `T ${slug}`, slug, markdown: 'one', html: '<p>one</p>', ...over });

// ---- restoring a version keeps the post's state ----
{
  const s = site();
  let p = await s.ok('POST', '/posts', post('a'));
  p = await s.ok('PUT', `/posts/${p.id}`, { expected_version: p.version, markdown: 'two', html: '<p>two</p>' });
  p = await s.ok('POST', `/posts/${p.id}/publish`);
  const revs = await s.revisions(p.id);
  const draft = revs.find((r) => r.action === 'create')!;
  const live = revs.find((r) => r.action === 'publish')!;
  let r = await s.ok('POST', `/revisions/${draft.id}/restore`);
  assert.deepEqual([r.status, r.publish_at, r.markdown], ['published', p.publish_at, 'one'], 'a draft version does not take a live post offline');
  await s.ok('POST', `/posts/${p.id}/unpublish`);
  r = await s.ok('POST', `/revisions/${live.id}/restore`);
  assert.deepEqual([r.status, r.publish_at, r.markdown], ['draft', null, 'two'], 'a published version does not publish a draft');
  const at = Date.now() + 3_600_000;
  await s.ok('POST', `/posts/${p.id}/publish`, { publish_at: at });
  r = await s.ok('POST', `/revisions/${live.id}/restore`);
  assert.deepEqual([r.status, r.publish_at], ['scheduled', at], 'a schedule is kept');
  await s.ok('POST', `/posts/${p.id}/trash`);
  r = await s.ok('POST', `/revisions/${live.id}/restore`);
  assert.equal(r.status, 'draft');
  assert.ok(r.deleted_at, 'stays in the trash');
  // deleted for good: the state at deletion counts, not the one of the chosen version
  await s.ok('DELETE', `/posts/${p.id}?expected_version=${r.version}`);
  r = await s.ok('POST', `/revisions/${live.id}/restore`);
  assert.equal(r.status, 'draft');
  assert.ok(r.deleted_at);
}

// ---- delete, then undo: comments stay as they were ----
{
  const s = site();
  for (const close of [true, false]) {
    const p = await s.ok('POST', '/posts', post(`c-${close}`, { status: 'published' }));
    await s.ok('PUT', `/comments/posts/${p.id}`, { closed: true });
    if (!close) await s.ok('PUT', `/comments/posts/${p.id}`, { closed: false });
    await s.ok('DELETE', `/posts/${p.id}?expected_version=${p.version}`);
    assert.equal(s.closed(p.id), undefined);
    const revs = await s.revisions(p.id);
    // once from the delete version, once from the first one
    const back = await s.ok('POST', `/revisions/${revs[0].id}/restore`);
    assert.equal(back.status, 'published');
    assert.equal(s.closed(p.id), close ? 1 : undefined);
    await s.ok('DELETE', `/posts/${p.id}?expected_version=${back.version}`);
    await s.ok('POST', `/revisions/${revs.at(-1)!.id}/restore`);
    assert.equal(s.closed(p.id), close ? 1 : undefined);
  }
  // before the comment tables exist
  const old = site(8);
  const p = await old.ok('POST', '/posts', post('old'));
  await old.ok('DELETE', `/posts/${p.id}?expected_version=1`);
  assert.equal((await old.ok('POST', `/revisions/${(await old.revisions(p.id))[0].id}/restore`)).id, p.id);
}

// ---- a preview link belongs to the post, not to its address ----
{
  const s = site();
  const a = await s.ok('POST', '/posts', post('plan', { html: '<p>draft A</p>' }));
  const { url } = await s.ok('POST', `/posts/${a.id}/preview-link`);
  let r = await s.open(url);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /draft A/);
  await s.ok('PUT', `/posts/${a.id}`, { expected_version: 1, slug: 'plan-old' });
  const b = await s.ok('POST', '/posts', post('plan', { html: '<p>draft B</p>' }));
  r = await s.open(url);
  assert.equal(r.status, 404, 'another post at the same address');
  assert.equal((await s.open(url.replace('/plan?', '/plan-old?'))).status, 200, 'the post at its new address');
  assert.equal((await s.open((await s.ok('POST', `/posts/${b.id}/preview-link`)).url)).status, 200);
  await s.ok('POST', `/posts/${b.id}/trash`);
  assert.equal((await s.open(url)).status, 404);
}
console.log('post-restore.check ok');
