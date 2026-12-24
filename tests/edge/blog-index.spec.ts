import { expect, test } from '@playwright/test';
import { createPost, uid } from './helpers.ts';
import { HOSTILE, P, createAuthor, get, text, uploadImage, withDb } from './blog-helpers.ts';
import { call } from './helpers.ts';

test.describe('public index', () => {
  test('uniform cards, no featured card, pagination, tag filter, reference badge', async ({ request }) => {
    const tag = uid('tg');
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const slug = uid('ix');
      ids.push(slug);
      await createPost(request, P, { slug, status: 'published', tags: [tag], title: `Idx ${i} ${slug}`, excerpt: 'Summary text', publish_at: Date.now() - (12 - i) * 1000 });
    }
    const ref = uid('rf');
    await createPost(request, P, { slug: ref, kind: 'reference', ref_url: 'https://example.org/x', ref_source: 'example.org', status: 'published', tags: [tag] });
    const p1 = await text(request, `/blog?tag=${tag}`);
    expect((p1.match(/<article class="bpost"/g) ?? []).length).toBe(10);
    expect(p1).not.toMatch(/featured|hero-card/i);
    expect(p1).toContain('↗ source');
    expect(p1).toContain('rel="next"');
    expect(p1).toContain('<a href="/rss.xml">RSS feed</a>');
    expect(p1).toContain('type="application/rss+xml"');
    const p2 = await text(request, `/blog?tag=${tag}&page=2`);
    expect((p2.match(/<article class="bpost"/g) ?? []).length).toBe(3);
    expect(p2).toContain('rel="prev"');
    // out of range / unknown tag: empty page, never cached, noindex
    for (const u of [`/blog?tag=${tag}&page=9`, `/blog?tag=${uid('none')}`]) {
      const r = await get(request, u);
      expect(r.status()).toBe(200);
      expect(r.headers()['cache-control']).toBe('no-store');
      expect(await r.text()).toContain('<meta name="robots" content="noindex,follow">');
    }
    // garbage page values fall back to page 1
    expect((await text(request, `/blog?tag=${tag}&page=abc`)).match(/<article class="bpost"/g)?.length).toBe(10);
  });

  test('search: ranked, never cached, noindex, hostile query escaped; empty result message', async ({ request }) => {
    const word = uid('zq');
    await createPost(request, P, { status: 'published', title: `Findable ${word}`, html: `<p>body ${word}</p>`, excerpt: 'e' });
    const r = await get(request, `/blog?q=${word}`);
    expect(r.headers()['cache-control']).toBe('no-store');
    expect(r.headers()['x-cache']).toBeUndefined();
    expect(r.headers()['x-robots-tag']).toContain('noindex');
    const h = await r.text();
    expect(h).toContain(`Findable ${word}`);
    expect(h).toContain('1 result');
    const bad = await get(request, `/blog?q=${encodeURIComponent(HOSTILE)}`);
    expect(bad.status()).toBe(200);
    const bh = await bad.text();
    expect(bh).not.toContain('<img src=x');
    expect(bh).toContain('No posts found.');
  });

  test('scheduled post: absent while in the future, appears on /blog, /rss.xml, sitemap once publish_at passes with NO api write', async ({ request }) => {
    const tag = uid('sc');
    const c = await createPost(request, P, { status: 'scheduled', publish_at: Date.now() + 3_600_000, tags: [tag], title: `Sched ${tag}` });
    const seen = async () => ({
      post: (await get(request, `/blog/${c.slug}`)).status(),
      index: (await text(request, `/blog?tag=${tag}`)).includes(`/blog/${c.slug}`),
      rss: (await text(request, '/rss.xml')).includes(`/blog/${c.slug}`),
      map: (await text(request, '/sitemap.xml')).includes(`/blog/${c.slug}`),
    });
    expect(await seen()).toEqual({ post: 404, index: false, rss: false, map: false });
    // warm every cache while it is not yet due
    expect(await seen()).toEqual({ post: 404, index: false, rss: false, map: false });
    const cv = withDb(P, (db) => {
      const before = db.prepare("SELECT value FROM site_meta WHERE key='content_version'").get() as { value: string };
      db.prepare('UPDATE posts SET publish_at=? WHERE id=?').run(Date.now() - 2000, c.id);
      const after = db.prepare("SELECT value FROM site_meta WHERE key='content_version'").get() as { value: string };
      return [before.value, after.value];
    });
    expect(cv[0]).toBe(cv[1]); // the direct UPDATE did not bump content_version: only dueCount changed
    await expect.poll(seen).toEqual({ post: 200, index: true, rss: true, map: true });
  });

  test('trashed and draft posts are absent from index, rss and sitemap', async ({ request }) => {
    const d = await createPost(request, P, { title: 'Draft only', tags: ['dd'] });
    const t = await createPost(request, P, { status: 'published' });
    expect((await call(request, P, 'POST', `/api/admin/posts/${t.id}/trash`, { json: {} })).status()).toBe(200);
    for (const u of ['/blog', '/rss.xml', '/sitemap.xml']) {
      const h = await text(request, u);
      expect(h).not.toContain(d.slug);
      expect(h).not.toContain(t.slug);
    }
    expect((await get(request, `/blog/${t.slug}`)).status()).toBe(404);
  });

  test('hostile title/tag/author/series text is escaped on index, reader, neighbours, RSS', async ({ request }) => {
    const tag = `h${uid('t')}`;
    const slug = uid('hs');
    const aid = await createAuthor(request, HOSTILE, 'https://example.org/a"onmouseover="1');
    const a = await createPost(request, P, {
      slug, status: 'published', title: HOSTILE, excerpt: HOSTILE, tags: [tag, HOSTILE], authors: [aid], series_name: HOSTILE, series_part: 1,
      toc: [{ id: 'ok-id', text: HOSTILE, level: 2 }, { id: 'ok-id2', text: HOSTILE, level: 3 }], html: '<h2 id="ok-id">h</h2><p>b</p>',
    });
    const b = await createPost(request, P, { status: 'published', tags: [tag], series_name: HOSTILE, series_part: 2 });
    expect(a.status).toBe('published');
    const pages = [await text(request, `/blog?tag=${tag}`), await text(request, `/blog/${slug}`), await text(request, `/blog/${b.slug}`)];
    for (const h of pages) {
      expect(h).not.toContain('<img src=x');
      expect(h).not.toContain('<script>1</script>');
      expect(h).not.toContain('onmouseover="1');
    }
    expect(pages[1]).toContain('&lt;img src=x onerror=alert(1)&gt;');
    const rss = await text(request, '/rss.xml');
    expect(rss).not.toContain('<img src=x');
    expect(rss).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  test('cover images carry width and height and the first one is not lazy', async ({ request }) => {
    const tag = uid('cv');
    const slug = uid('cvr');
    const post = await createPost(request, P, { slug, status: 'published', tags: [tag] });
    const img = await uploadImage(request, slug, 'cover alt', 640, 360);
    const r = await call(request, P, 'PUT', `/api/admin/posts/${post.id}`, { json: { expected_version: post.version, cover_asset_id: img.id } });
    expect(r.status(), await r.text()).toBe(200);
    const h = await text(request, `/blog?tag=${tag}`);
    expect(h).toMatch(/<img src="\/media\/posts\/[^"]+" width="640" height="360" alt="" decoding="async" fetchpriority="high">/);
    const p = await text(request, `/blog/${slug}`);
    expect(p).toMatch(/<div class="post-cover"><img [^>]*width="640" height="360" alt="cover alt"/);
  });
});
