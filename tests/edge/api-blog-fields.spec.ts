import { expect, test } from '@playwright/test';
import { PORTS, base, call, contentVersion, createPost, peek, uid } from './helpers.ts';

const P = PORTS.devR2;
const put = (request: Parameters<typeof call>[0], id: number, json: Record<string, unknown>) => call(request, P, 'PUT', `/api/admin/posts/${id}`, { json });

test.describe('derived fields, toc, series', () => {
  test('plain, word_count and reading_min are derived server-side from html; client values are ignored', async ({ request }) => {
    const words = 'word '.repeat(450);
    const c = await createPost(request, P, { html: `<h2 id="a"><a class="anchor" href="#a">#</a>Heading</h2><p>${words}</p>`, word_count: 9999, reading_min: 77, plain: 'forged' });
    expect(c.word_count).toBe(451);
    expect(c.reading_min).toBe(3);
    expect('plain' in c).toBe(false);
    const row = peek<{ plain: string; word_count: number; reading_min: number }>(P, 'SELECT plain,word_count,reading_min FROM posts WHERE id=?', c.id)[0];
    expect(row.plain.startsWith('Heading word word')).toBe(true);
    expect(row.word_count).toBe(451);
    const up = await (await put(request, c.id, { expected_version: 1, html: '<p>just three words</p>', word_count: 1 })).json();
    expect([up.word_count, up.reading_min]).toEqual([3, 1]);
    expect(peek<{ plain: string }>(P, 'SELECT plain FROM posts WHERE id=?', c.id)[0].plain).toBe('just three words');
    // revision snapshot carries the derived text
    const revs = await (await call(request, P, 'GET', `/api/admin/posts/${c.id}/revisions`)).json();
    const snap = await (await call(request, P, 'GET', `/api/admin/revisions/${revs[0].id}`)).json();
    expect(snap.snapshot).toMatchObject({ plain: 'just three words', word_count: 3, reading_min: 1, toc: [], authors: [] });
  });

  test('toc round-trips and is validated', async ({ request }) => {
    const toc = [{ id: 'intro', text: 'Intro', level: 2 }, { id: 'deep-dive', text: 'Deep dive', level: 3 }];
    const c = await createPost(request, P, { toc });
    expect(c.toc).toEqual(toc);
    expect((await (await call(request, P, 'GET', `/api/admin/posts/${c.id}`)).json()).toc).toEqual(toc);
    for (const bad of ['x', [{ id: 'a b', text: 't', level: 2 }], [{ id: 'a', text: 't', level: 0 }], [{ id: 'a', text: 5, level: 2 }], new Array(101).fill({ id: 'a', text: 't', level: 2 })]) {
      expect((await put(request, c.id, { expected_version: 1, toc: bad })).status(), JSON.stringify(bad).slice(0, 40)).toBe(422);
    }
  });

  test('series: part needs a name, published posts need both, part >= 1; og_asset_id accepted', async ({ request }) => {
    const c = await createPost(request, P, {});
    expect((await put(request, c.id, { expected_version: 1, series_part: 2 })).status()).toBe(422);
    expect((await put(request, c.id, { expected_version: 1, series_name: 'S', series_part: 0 })).status()).toBe(422);
    expect((await put(request, c.id, { expected_version: 1, series_name: 'S', series_part: 1.5 })).status()).toBe(422);
    expect((await put(request, c.id, { expected_version: 1, series_name: 'S', status: 'published' })).status()).toBe(422);
    const ok = await put(request, c.id, { expected_version: 1, series_name: 'Series A', series_part: 2, status: 'published' });
    expect(ok.status(), await ok.text()).toBe(200);
    expect(await ok.json()).toMatchObject({ series_name: 'Series A', series_part: 2, status: 'published', og_asset_id: null });
    const og = await put(request, c.id, { expected_version: 2, og_asset_id: 987654 });
    expect((await og.json()).og_asset_id, 'unknown asset ids collapse to null like cover_asset_id').toBeNull();
  });
});

test.describe('trash, untrash, purge, duplicate', () => {
  test('trash hides a published post publicly, keeps its slug, untrash restores as draft', async ({ request }) => {
    const c = await createPost(request, P, { status: 'published' });
    expect((await request.get(`${base(P)}/blog/${c.slug}`)).status()).toBe(200);
    const cv0 = contentVersion(P);
    const t = await call(request, P, 'POST', `/api/admin/posts/${c.id}/trash`, { json: {} });
    expect(t.status(), await t.text()).toBe(200);
    const tj = await t.json();
    expect(tj).toMatchObject({ status: 'draft', version: 2 });
    expect(typeof tj.deleted_at).toBe('number');
    expect(contentVersion(P)).toBeGreaterThan(cv0);
    expect((await request.get(`${base(P)}/blog/${c.slug}`)).status()).toBe(404);
    const pub = await (await request.get(`${base(P)}/api/blog/posts`)).json();
    expect(pub.some((p: { slug: string }) => p.slug === c.slug)).toBe(false);
    // lists
    const live = await (await call(request, P, 'GET', '/api/admin/posts')).json();
    expect(live.some((p: { id: number }) => p.id === c.id)).toBe(false);
    const trashed = await (await call(request, P, 'GET', '/api/admin/posts?trashed=1')).json();
    expect(trashed.find((p: { id: number }) => p.id === c.id)).toMatchObject({ slug: c.slug, status: 'draft' });
    // slug reserved, double trash and publish-while-trashed are refused, revisions/audit written
    expect((await call(request, P, 'POST', '/api/admin/posts', { json: { title: 'again', slug: c.slug } })).status()).toBe(409);
    expect((await call(request, P, 'POST', `/api/admin/posts/${c.id}/trash`, { json: {} })).status()).toBe(409);
    expect((await call(request, P, 'POST', `/api/admin/posts/${c.id}/publish`, { json: {} })).status()).toBe(409);
    expect((await put(request, c.id, { expected_version: 2, status: 'published' })).status()).toBe(422);
    const u = await call(request, P, 'POST', `/api/admin/posts/${c.id}/untrash`, { json: {} });
    expect(u.status()).toBe(200);
    expect(await u.json()).toMatchObject({ status: 'draft', deleted_at: null, version: 3 });
    expect((await call(request, P, 'POST', `/api/admin/posts/${c.id}/untrash`, { json: {} })).status()).toBe(409);
    expect((await request.get(`${base(P)}/blog/${c.slug}`)).status(), 'untrashed posts come back as drafts').toBe(404);
    const audits = peek<{ action: string }>(P, "SELECT action FROM audit WHERE entity='post' AND entity_id=? ORDER BY id", c.id).map((a) => a.action);
    expect(audits).toEqual(['create', 'trash', 'untrash']);
  });

  test('DELETE stays an unconditional purge, also on a trashed post, and the revision survives', async ({ request }) => {
    const c = await createPost(request, P, {});
    await call(request, P, 'POST', `/api/admin/posts/${c.id}/trash`, { json: {} });
    const d = await call(request, P, 'DELETE', `/api/admin/posts/${c.id}?expected_version=2`);
    expect(d.status()).toBe(200);
    expect((await call(request, P, 'GET', `/api/admin/posts/${c.id}`)).status()).toBe(404);
    const revs = await (await call(request, P, 'GET', `/api/admin/posts/${c.id}/revisions`)).json();
    expect(revs[0]).toMatchObject({ action: 'delete', version: 3 });
    const snap = await (await call(request, P, 'GET', `/api/admin/revisions/${revs[0].id}`)).json();
    expect(typeof snap.snapshot.deleted_at, 'the trash flag is in the snapshot').toBe('number');
    const live = await createPost(request, P, {});
    expect((await call(request, P, 'DELETE', `/api/admin/posts/${live.id}?expected_version=1`)).status(), 'purge of a live post').toBe(200);
  });

  test('duplicate makes an unpublished copy with unique slugs and the same authors/tags/content', async ({ request }) => {
    const au = await (await call(request, P, 'POST', '/api/admin/authors', { json: { name: uid('Dup') } })).json();
    const src = await createPost(request, P, { title: 'Original', status: 'published', tags: ['x', 'y'], authors: [au.id], series_name: 'Ser', series_part: 3, html: '<p>same body</p>', markdown: 'same body', toc: [{ id: 'a', text: 'A', level: 2 }] });
    const d1 = await call(request, P, 'POST', `/api/admin/posts/${src.id}/duplicate`, { json: {} });
    expect(d1.status(), await d1.text()).toBe(201);
    const c1 = await d1.json();
    expect(c1).toMatchObject({ title: 'Original (copy)', slug: `${src.slug}-copy`, status: 'draft', publish_at: null, tags: ['x', 'y'], authors: [au.id], series_name: 'Ser', series_part: null, html: '<p>same body</p>', markdown: 'same body', version: 1, deleted_at: null });
    expect(c1.toc).toEqual([{ id: 'a', text: 'A', level: 2 }]);
    expect(c1.id).not.toBe(src.id);
    const c2 = await (await call(request, P, 'POST', `/api/admin/posts/${src.id}/duplicate`, { json: {} })).json();
    expect(c2.slug).toBe(`${src.slug}-copy-2`);
    const c3 = await (await call(request, P, 'POST', `/api/admin/posts/${c1.id}/duplicate`, { json: {} })).json();
    expect(c3.slug).toBe(`${src.slug}-copy-copy`);
    expect((await request.get(`${base(P)}/blog/${c1.slug}`)).status()).toBe(404);
    expect((await call(request, P, 'POST', '/api/admin/posts/999999/duplicate', { json: {} })).status()).toBe(404);
    // a long slug is truncated to stay valid
    const long = await createPost(request, P, { slug: `l${'a'.repeat(78)}` });
    const dl = await call(request, P, 'POST', `/api/admin/posts/${long.id}/duplicate`, { json: {} });
    expect(dl.status()).toBe(201);
    const s = (await dl.json()).slug as string;
    expect(s.length).toBeLessThanOrEqual(80);
    expect(s.endsWith('-copy')).toBe(true);
  });
});

test.describe('reindex', () => {
  test('POST /api/admin/reindex pages through all posts, is audited and rebuilds the index on the last chunk', async ({ request }) => {
    const c = await createPost(request, P, { html: '<p>reindexable zebra stripes</p>' });
    let after = 0;
    let processed = 0;
    let last: { done: boolean; fts: string } | undefined;
    for (let i = 0; i < 200; i++) {
      const r = await call(request, P, 'POST', '/api/admin/reindex', { json: { after, limit: 3 } });
      expect(r.status(), await r.text()).toBe(200);
      const j = await r.json();
      expect(Object.keys(j).sort()).toEqual(['done', 'fts', 'next_after', 'processed']);
      processed += j.processed;
      if (j.done) {
        last = j;
        expect(j.next_after).toBeNull();
        break;
      }
      expect(j.next_after).toBeGreaterThan(after);
      after = j.next_after;
    }
    expect(last).toMatchObject({ done: true, fts: 'rebuilt' });
    expect(processed).toBeGreaterThanOrEqual(1);
    expect(peek<{ plain: string }>(P, 'SELECT plain FROM posts WHERE id=?', c.id)[0].plain).toBe('reindexable zebra stripes');
    // the FTS index written by workerd's SQLite answers MATCH, follows updates and purges
    const hit = (term: string) => peek<{ rowid: number }>(P, 'SELECT rowid FROM posts_fts WHERE posts_fts MATCH ?', term).map((r) => r.rowid);
    expect(hit('zebra')).toContain(c.id);
    await put(request, c.id, { expected_version: 1, html: '<p>quokka only</p>' });
    expect(hit('zebra')).not.toContain(c.id);
    expect(hit('quokka')).toContain(c.id);
    await call(request, P, 'DELETE', `/api/admin/posts/${c.id}?expected_version=2`);
    expect(hit('quokka')).not.toContain(c.id);
    expect(peek<{ n: number }>(P, "SELECT COUNT(*) AS n FROM audit WHERE action='reindex'")[0].n).toBeGreaterThanOrEqual(1);
    // defaults: no body at all is accepted
    expect((await call(request, P, 'POST', '/api/admin/reindex', { json: {} })).status()).toBe(200);
    expect((await call(request, P, 'GET', '/api/admin/reindex')).status()).toBe(404);
  });
});
