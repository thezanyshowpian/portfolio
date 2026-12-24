import { expect, test } from '@playwright/test';
import { PORTS, call, contentVersion, createPost, jwtHeader, uid } from './helpers.ts';

const P = PORTS.devR2;
type Author = { id: number; name: string; social_url: string | null; avatar_url?: string | null; post_count?: number };
const mkAuthor = async (request: Parameters<typeof call>[0], over: Record<string, unknown> = {}) => {
  const r = await call(request, P, 'POST', '/api/admin/authors', { json: { name: uid('Au'), social_url: 'https://example.com/me', ...over } });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()) as Author;
};

test.describe('authors API', () => {
  test('CRUD: create, list shape with post_count, update, delete', async ({ request }) => {
    const cv0 = contentVersion(P);
    const a = await mkAuthor(request, { name: '  Ada Lovelace  ' });
    expect(a).toMatchObject({ name: 'Ada Lovelace', social_url: 'https://example.com/me' });
    const list = (await (await call(request, P, 'GET', '/api/admin/authors')).json()) as Author[];
    const mine = list.find((x) => x.id === a.id)!;
    expect(mine).toEqual({ id: a.id, name: 'Ada Lovelace', social_url: 'https://example.com/me', avatar_url: null, post_count: 0 });
    const put = await call(request, P, 'PUT', `/api/admin/authors/${a.id}`, { json: { name: 'Ada L', social_url: null } });
    expect(put.status()).toBe(200);
    expect(await put.json()).toMatchObject({ id: a.id, name: 'Ada L', social_url: null });
    expect(contentVersion(P)).toBeGreaterThanOrEqual(cv0 + 2);
    expect((await call(request, P, 'DELETE', `/api/admin/authors/${a.id}`)).status()).toBe(200);
    expect((await call(request, P, 'DELETE', `/api/admin/authors/${a.id}`)).status()).toBe(404);
    expect((await call(request, P, 'PUT', `/api/admin/authors/${a.id}`, { json: { name: 'x' } })).status()).toBe(404);
  });

  test('social_url must be http(s); name is required and capped', async ({ request }) => {
    for (const bad of ['javascript:alert(1)', 'ftp://x.example/a', 'data:text/html,x', 'not a url', 'https://', 'mailto:a@b.c']) {
      const r = await call(request, P, 'POST', '/api/admin/authors', { json: { name: 'X', social_url: bad } });
      expect(r.status(), bad).toBe(422);
    }
    expect((await call(request, P, 'POST', '/api/admin/authors', { json: { name: '' } })).status()).toBe(422);
    expect((await call(request, P, 'POST', '/api/admin/authors', { json: { name: 'x'.repeat(101) } })).status()).toBe(422);
    expect((await call(request, P, 'POST', '/api/admin/authors', { json: { name: 'X', avatar_asset_id: 999999 } })).status()).toBe(422);
    const a = await mkAuthor(request);
    expect((await call(request, P, 'PUT', `/api/admin/authors/${a.id}`, { json: { social_url: 'javascript:1' } })).status()).toBe(422);
  });

  test('DELETE is 409 author_in_use while a post references it, 200 after unlinking', async ({ request }) => {
    const a = await mkAuthor(request);
    const post = await createPost(request, P, { authors: [a.id] });
    const r = await call(request, P, 'DELETE', `/api/admin/authors/${a.id}`);
    expect(r.status()).toBe(409);
    expect((await r.json()).error).toBe('author_in_use');
    const list = (await (await call(request, P, 'GET', '/api/admin/authors')).json()) as Author[];
    expect(list.find((x) => x.id === a.id)!.post_count).toBe(1);
    const up = await call(request, P, 'PUT', `/api/admin/posts/${post.id}`, { json: { expected_version: post.version, authors: [] } });
    expect(up.status()).toBe(200);
    expect((await call(request, P, 'DELETE', `/api/admin/authors/${a.id}`)).status()).toBe(200);
  });

  test('post authors keep their order, unknown author is 422, restore re-links only surviving authors', async ({ request }) => {
    const [a, b, c] = [await mkAuthor(request), await mkAuthor(request), await mkAuthor(request)];
    const post = await createPost(request, P, { authors: [c.id, a.id, b.id] });
    expect(post.authors).toEqual([c.id, a.id, b.id]);
    const got = await (await call(request, P, 'GET', `/api/admin/posts/${post.id}`)).json();
    expect(got.authors).toEqual([c.id, a.id, b.id]);
    const re = await call(request, P, 'PUT', `/api/admin/posts/${post.id}`, { json: { expected_version: 1, authors: [b.id, c.id] } });
    expect((await re.json()).authors).toEqual([b.id, c.id]);
    const keep = await call(request, P, 'PUT', `/api/admin/posts/${post.id}`, { json: { expected_version: 2, title: 'renamed' } });
    expect((await keep.json()).authors, 'omitted authors keep their value').toEqual([b.id, c.id]);
    for (const bad of [[999999], [a.id, a.id], ['x']]) {
      const r = await call(request, P, 'PUT', `/api/admin/posts/${post.id}`, { json: { expected_version: 3, authors: bad } });
      expect(r.status(), JSON.stringify(bad)).toBe(422);
    }
    expect((await call(request, P, 'POST', '/api/admin/posts', { json: { title: 'x', authors: [999999] } })).status()).toBe(422);
    // revision v1 has [c,a,b]; unlink a and delete it, then restore v1: only c and b come back, in snapshot order
    await call(request, P, 'PUT', `/api/admin/posts/${post.id}`, { json: { expected_version: 3, authors: [b.id] } });
    expect((await call(request, P, 'DELETE', `/api/admin/authors/${a.id}`)).status()).toBe(200);
    const revs = (await (await call(request, P, 'GET', `/api/admin/posts/${post.id}/revisions`)).json()) as Array<{ id: number; version: number }>;
    const v1 = revs.find((r) => r.version === 1)!;
    const snap = await (await call(request, P, 'GET', `/api/admin/revisions/${v1.id}`)).json();
    expect(snap.snapshot.authors).toEqual([c.id, a.id, b.id]);
    const rs = await call(request, P, 'POST', `/api/admin/revisions/${v1.id}/restore`, { json: {} });
    expect(rs.status(), await rs.text()).toBe(200);
    expect((await rs.json()).authors).toEqual([c.id, b.id]);
  });

  test('auth rules apply: production-like server needs a valid Access JWT, Origin is checked', async ({ request }) => {
    expect((await call(request, PORTS.prod, 'GET', '/api/admin/authors')).status()).toBe(401);
    expect((await call(request, PORTS.prod, 'POST', '/api/admin/authors', { json: { name: 'X' } })).status()).toBe(401);
    expect((await call(request, PORTS.prod, 'POST', '/api/admin/reindex', { json: {} })).status()).toBe(401);
    expect((await call(request, PORTS.prod, 'GET', '/api/admin/authors', { headers: jwtHeader() })).status()).toBe(200);
    expect((await call(request, P, 'POST', '/api/admin/authors', { json: { name: 'X' }, origin: 'https://evil.example' })).status()).toBe(403);
    expect((await call(request, P, 'POST', '/api/admin/posts/1/trash', { json: {}, origin: 'https://evil.example' })).status()).toBe(403);
  });
});
