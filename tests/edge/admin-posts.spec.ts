import { expect, test } from '@playwright/test';
import { PORTS, call, createPost, newPost, uid } from './helpers.ts';

const P = PORTS.devR2;

test.describe('posts API', () => {
  test('create, get, update, list', async ({ request }) => {
    const c = await createPost(request, P, { tags: ['x', 'y'] });
    expect(c.version).toBe(1);
    expect(c.status).toBe('draft');
    const g = await call(request, P, 'GET', `/api/admin/posts/${c.id}`);
    expect(g.status()).toBe(200);
    const gj = await g.json();
    expect(gj.tags).toEqual(['x', 'y']);
    expect(gj.assets).toEqual([]);
    const u = await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: 1, title: 'Renamed', markdown: '# New' } });
    expect(u.status(), await u.text()).toBe(200);
    const uj = await u.json();
    expect(uj.version).toBe(2);
    expect(uj.title).toBe('Renamed');
    expect(uj.html).toBe('<h1>Hello</h1><p>body</p>'); // omitted fields keep their value
    const list = await (await call(request, P, 'GET', '/api/admin/posts?status=draft')).json();
    const row = list.find((x: { id: number }) => x.id === c.id);
    expect(row).toBeTruthy();
    expect(row.html).toBeUndefined();
    expect(row.markdown).toBeUndefined();
    expect((await (await call(request, P, 'GET', '/api/admin/posts?status=published')).json()).some((x: { id: number }) => x.id === c.id)).toBe(false);
  });

  test('stale expected_version => 409 version_conflict with current version', async ({ request }) => {
    const c = await createPost(request, P);
    await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: 1, title: 'one' } });
    const r = await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: 1, title: 'two' } });
    expect(r.status()).toBe(409);
    expect(await r.json()).toEqual({ error: 'version_conflict', current_version: 2 });
    const del = await call(request, P, 'DELETE', `/api/admin/posts/${c.id}?expected_version=1`);
    expect(del.status()).toBe(409);
    expect((await del.json()).current_version).toBe(2);
    expect((await call(request, P, 'GET', `/api/admin/posts/${c.id}`)).status(), 'stale delete must not delete').toBe(200);
    const noVer = await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { title: 'x' } });
    expect(noVer.status()).toBe(422);
  });

  test('delete, 404 afterwards; slug_taken; 404 for unknown id', async ({ request }) => {
    const c = await createPost(request, P);
    const dup = await call(request, P, 'POST', '/api/admin/posts', { json: newPost({ slug: c.slug }) });
    expect(dup.status()).toBe(409);
    expect((await dup.json()).error).toBe('slug_taken');
    const d = await call(request, P, 'DELETE', `/api/admin/posts/${c.id}?expected_version=1`);
    expect(d.status()).toBe(200);
    expect((await call(request, P, 'GET', `/api/admin/posts/${c.id}`)).status()).toBe(404);
    expect((await call(request, P, 'GET', '/api/admin/posts/99999999')).status()).toBe(404);
    // slug is free again
    expect((await call(request, P, 'POST', '/api/admin/posts', { json: newPost({ slug: c.slug }) })).status()).toBe(201);
  });

  test('update that collides with another slug => 409 slug_taken', async ({ request }) => {
    const a = await createPost(request, P);
    const b = await createPost(request, P);
    const r = await call(request, P, 'PUT', `/api/admin/posts/${b.id}`, { json: { expected_version: 1, slug: a.slug } });
    expect(r.status()).toBe(409);
    expect((await r.json()).error).toBe('slug_taken');
  });

  test('422 validation and unsafe_html, 413 caps', async ({ request }) => {
    const bad = async (over: Record<string, unknown>, status: number, error: string) => {
      const r = await call(request, P, 'POST', '/api/admin/posts', { json: newPost(over) });
      expect(r.status(), JSON.stringify(over).slice(0, 80)).toBe(status);
      const j = await r.json();
      expect(j.error).toBe(error);
    };
    await bad({ html: '<p>x</p><script>alert(1)</script>' }, 422, 'unsafe_html');
    await bad({ html: '<img src=x onerror=alert(1)>' }, 422, 'unsafe_html');
    await bad({ html: '<a href="javascript:alert(1)">x</a>' }, 422, 'unsafe_html');
    await bad({ html: '<IFRAME src=x></IFRAME>' }, 422, 'unsafe_html');
    await bad({ title: '' }, 422, 'invalid');
    await bad({ slug: 'Not Valid' }, 422, 'invalid');
    await bad({ kind: 'reference' }, 422, 'invalid');
    await bad({ status: 'scheduled' }, 422, 'invalid');
    await bad({ tags: new Array(13).fill('t') }, 422, 'invalid');
    await bad({ markdown: 'x'.repeat(1_000_001) }, 413, 'too_large');
    await bad({ html: '<p>' + 'x'.repeat(2_000_001) + '</p>' }, 413, 'too_large');
    const notJson = await call(request, P, 'POST', '/api/admin/posts', { raw: '{nope' });
    expect(notJson.status()).toBe(422);
  });

  test('prose like "once = 5" is accepted; raw event-handler tag is rejected', async ({ request }) => {
    const ok = await call(request, P, 'POST', '/api/admin/posts', { json: newPost({ markdown: 'once = 5', html: '<p>once = 5</p>' }) });
    expect(ok.status(), await ok.text()).toBe(201);
    const bad = await call(request, P, 'POST', '/api/admin/posts', { json: newPost({ html: '<img src=x onerror=1>' }) });
    expect(bad.status()).toBe(422);
    expect((await bad.json()).error).toBe('unsafe_html');
  });

  test('reference post requires ref_url and stores ref_source', async ({ request }) => {
    const r = await call(request, P, 'POST', '/api/admin/posts', { json: newPost({ kind: 'reference', ref_url: 'https://codingclub.in/blog/x', ref_source: 'codingclub.in' }) });
    expect(r.status(), await r.text()).toBe(201);
    const j = await r.json();
    expect([j.kind, j.ref_url, j.ref_source]).toEqual(['reference', 'https://codingclub.in/blog/x', 'codingclub.in']);
  });

  test('publish, schedule, unpublish', async ({ request }) => {
    const c = await createPost(request, P);
    const pub = await (await call(request, P, 'POST', `/api/admin/posts/${c.id}/publish`, { json: {} })).json();
    expect(pub.status).toBe('published');
    expect(pub.version).toBe(2);
    expect(pub.publish_at).toBeGreaterThan(0);
    const future = Date.now() + 3_600_000;
    const sch = await (await call(request, P, 'POST', `/api/admin/posts/${c.id}/publish`, { json: { publish_at: future } })).json();
    expect(sch.status).toBe('scheduled');
    expect(sch.publish_at).toBe(future);
    const un = await (await call(request, P, 'POST', `/api/admin/posts/${c.id}/unpublish`, { json: {} })).json();
    expect(un.status).toBe('draft');
    expect(un.version).toBe(4);
  });

  test('preview-link: signed url for the slug, 24h expiry', async ({ request }) => {
    const c = await createPost(request, P);
    const r = await call(request, P, 'POST', `/api/admin/posts/${c.id}/preview-link`, { json: {} });
    expect(r.status(), await r.text()).toBe(200);
    const j = await r.json();
    expect(j.url).toContain(`/blog/${c.slug}?preview=`);
    expect(j.expires_at - Date.now()).toBeGreaterThan(23 * 3_600_000);
    expect(j.expires_at - Date.now()).toBeLessThanOrEqual(24 * 3_600_000);
  });

  test('unknown route => 404 JSON, audit paging', async ({ request }) => {
    expect((await call(request, P, 'GET', '/api/admin/nope')).status()).toBe(404);
    await createPost(request, P);
    const a = await (await call(request, P, 'GET', '/api/admin/audit?limit=2')).json();
    expect(a.length).toBe(2);
    expect(a[0].id).toBeGreaterThan(a[1].id);
    const older = await (await call(request, P, 'GET', `/api/admin/audit?limit=100&before=${a[1].id}`)).json();
    expect(older.every((x: { id: number }) => x.id < a[1].id)).toBe(true);
    expect(uid()).toBeTruthy();
  });
});
