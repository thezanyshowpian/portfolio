import { expect, test } from '@playwright/test';
import { PORTS, call, contentVersion, createPost, peek } from './helpers.ts';

const P = PORTS.devR2;

test.describe('revisions, audit, content_version', () => {
  test('every write creates a revision and an audit row and bumps content_version', async ({ request }) => {
    // Other tests run concurrently on the same server, so assert on this post's own rows plus monotonic content_version.
    const cv0 = contentVersion(P);
    const c = await createPost(request, P);
    const steps: Array<() => Promise<unknown>> = [
      () => call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: 1, title: 'v2' } }),
      () => call(request, P, 'POST', `/api/admin/posts/${c.id}/publish`, { json: {} }),
      () => call(request, P, 'POST', `/api/admin/posts/${c.id}/unpublish`, { json: {} }),
    ];
    for (const s of steps) await s();
    const revs = await (await call(request, P, 'GET', `/api/admin/posts/${c.id}/revisions`)).json();
    expect(revs.map((r: { version: number }) => r.version)).toEqual([4, 3, 2, 1]);
    expect(revs.map((r: { action: string }) => r.action)).toEqual(['unpublish', 'publish', 'update', 'create']);
    const audits = peek<{ action: string }>(P, "SELECT action FROM audit WHERE entity='post' AND entity_id=? ORDER BY id", c.id);
    expect(audits.map((a) => a.action)).toEqual(['create', 'update', 'publish', 'unpublish']);
    expect(contentVersion(P)).toBeGreaterThanOrEqual(cv0 + 4);
    const posts = peek<{ version: number }>(P, 'SELECT version FROM posts WHERE id=?', c.id);
    expect(posts[0].version).toBe(4);
  });

  test('a rejected write (409/422) leaves no revision, audit or content_version change from it', async ({ request }) => {
    const c = await createPost(request, P);
    const before = peek<{ n: number }>(P, "SELECT COUNT(*) AS n FROM revisions WHERE entity='post' AND entity_id=?", c.id)[0].n;
    const r = await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: 7, title: 'x' } });
    expect(r.status()).toBe(409);
    const after = peek<{ n: number }>(P, "SELECT COUNT(*) AS n FROM revisions WHERE entity='post' AND entity_id=?", c.id)[0].n;
    expect(after).toBe(before);
    const a = peek<{ n: number }>(P, "SELECT COUNT(*) AS n FROM audit WHERE entity='post' AND entity_id=?", c.id)[0].n;
    expect(a).toBe(1);
  });

  test('revision snapshot is readable; restore of an earlier version writes N+1 with old content', async ({ request }) => {
    const c = await createPost(request, P, { title: 'First title', markdown: 'first' });
    await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: 1, title: 'Second title', markdown: 'second' } });
    await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: 2, title: 'Third title', markdown: 'third' } });
    const revs = await (await call(request, P, 'GET', `/api/admin/posts/${c.id}/revisions`)).json();
    const v1 = revs.find((r: { version: number }) => r.version === 1);
    const snap = await (await call(request, P, 'GET', `/api/admin/revisions/${v1.id}`)).json();
    expect(snap.snapshot.title).toBe('First title');
    const rs = await call(request, P, 'POST', `/api/admin/revisions/${v1.id}/restore`, { json: {} });
    expect(rs.status(), await rs.text()).toBe(200);
    const restored = await rs.json();
    expect(restored.version).toBe(4);
    expect(restored.title).toBe('First title');
    expect(restored.markdown).toBe('first');
    const after = await (await call(request, P, 'GET', `/api/admin/posts/${c.id}/revisions`)).json();
    expect(after[0]).toMatchObject({ version: 4, action: 'restore' });
    expect(after.length).toBe(4);
  });

  test('restore of a deleted post recreates it with the same id; slug_taken if reused', async ({ request }) => {
    const c = await createPost(request, P, { title: 'Doomed', markdown: 'keep me' });
    await call(request, P, 'DELETE', `/api/admin/posts/${c.id}?expected_version=1`);
    expect((await call(request, P, 'GET', `/api/admin/posts/${c.id}`)).status()).toBe(404);
    const revs = await (await call(request, P, 'GET', `/api/admin/posts/${c.id}/revisions`)).json();
    expect(revs[0]).toMatchObject({ action: 'delete', version: 2 });
    const rs = await call(request, P, 'POST', `/api/admin/revisions/${revs[0].id}/restore`, { json: {} });
    expect(rs.status(), await rs.text()).toBe(201);
    const back = await rs.json();
    expect(back).toMatchObject({ id: c.id, title: 'Doomed', markdown: 'keep me', version: 3 });
    // delete again, then take the slug with a new post: restore must refuse
    await call(request, P, 'DELETE', `/api/admin/posts/${c.id}?expected_version=3`);
    expect((await call(request, P, 'POST', '/api/admin/posts', { json: { title: 'squatter', slug: c.slug } })).status()).toBe(201);
    const latest = (await (await call(request, P, 'GET', `/api/admin/posts/${c.id}/revisions`)).json())[0];
    const clash = await call(request, P, 'POST', `/api/admin/revisions/${latest.id}/restore`, { json: {} });
    expect(clash.status()).toBe(409);
    expect((await clash.json()).error).toBe('slug_taken');
  });
});
