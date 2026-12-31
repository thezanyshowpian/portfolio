import { expect, test } from '@playwright/test';
import { PORTS, base, call, createPost, uid } from './helpers.ts';

const P = PORTS.devR2;
const get = (request: import('@playwright/test').APIRequestContext, port: number, p: string) => request.get(`${base(port)}${p}`, { failOnStatusCode: false });
const put = (request: import('@playwright/test').APIRequestContext, id: number, json: Record<string, unknown>) => call(request, P, 'PUT', `/api/admin/posts/${id}`, { json });
const publish = (request: import('@playwright/test').APIRequestContext, id: number) => call(request, P, 'POST', `/api/admin/posts/${id}/publish`, { json: {} });
const unpublish = (request: import('@playwright/test').APIRequestContext, id: number) => call(request, P, 'POST', `/api/admin/posts/${id}/unpublish`, { json: {} });
const buildId = async (request: import('@playwright/test').APIRequestContext, port = P) => (await (await get(request, port, '/blog-shell/')).text()).match(/<meta name="build-id" content="([^"]+)"/)![1];

test.describe('public blog: visibility', () => {
  test('draft => 404 (no-store, no cache header); unknown slug and bad slug => 404', async ({ request }) => {
    const c = await createPost(request, P);
    for (const slug of [c.slug, uid('nope'), 'Bad_Slug', 'a%2Eb']) {
      const r = await get(request, P, `/blog/${slug}`);
      expect(r.status(), slug).toBe(404);
      expect(r.headers()['cache-control']).toBe('no-store');
      expect(r.headers()['x-cache']).toBeUndefined();
    }
  });

  test('published => 200 with real nav hrefs, spliced html, per-page canonical; no noindex leaks from the shell', async ({ request }) => {
    const slug = uid('pub');
    const c = await createPost(request, P, { slug, title: 'Hello <World> "q"', excerpt: 'An "excerpt" & more', html: '<h2>Sub</h2><p>body %%DESC%% $& text</p><pre><code>x</code></pre>', status: 'published', tags: ['ml', 'x<y'] });
    expect(c.status).toBe('published');
    const r = await get(request, P, `/blog/${slug}`);
    expect(r.status()).toBe(200);
    const h = r.headers();
    expect(h['content-type']).toContain('text/html');
    expect(h['cache-control']).toBe('public, max-age=0, s-maxage=86400, stale-while-revalidate=604800');
    expect(h['x-robots-tag']).toBeUndefined();
    const html = await r.text();
    for (const a of ['about', 'projects', 'blog', 'contact']) expect(html).toContain(`href="/#${a}"`);
    expect(html).not.toContain('href="#about"');
    expect(html).toContain('<p>body %%DESC%% $& text</p>');
    expect(html).toContain('<title>Hello &lt;World&gt; &quot;q&quot; · Md Adnan Khalid</title>');
    expect(html).toContain(`<link rel="canonical" href="https://adnankhalid.pages.dev/blog/${slug}">`);
    expect(html).toContain(`<meta property="og:url" content="https://adnankhalid.pages.dev/blog/${slug}">`);
    expect(html).toContain('<meta property="og:description" content="An &quot;excerpt&quot; &amp; more">');
    expect(html).toContain('>#x&lt;y</a>');
    expect(html.replace('<p>body %%DESC%% $& text</p>', '')).not.toMatch(/%%(TITLE|DESC|CANONICAL|OGIMAGE|OGALT|ROBOTS)%%/);
    expect(html).not.toContain('<!--POST-->');
    expect(html).toContain('<meta name="robots" content="index,follow">');
  });

  test('the shell itself is noindex; /blog index lists the post', async ({ request }) => {
    const s = await get(request, P, '/blog-shell/');
    expect(s.headers()['x-robots-tag']).toBe('noindex');
    expect((await get(request, P, '/admin/')).headers()['x-robots-tag']).toContain('noindex');
    expect((await get(request, P, '/admin/')).headers()['cache-control']).toContain('no-store');
    const slug = uid('lst');
    await createPost(request, P, { slug, status: 'published', title: `Listed ${slug}` });
    const r = await get(request, P, '/blog');
    expect(r.status()).toBe(200);
    expect(r.headers()['x-robots-tag']).toBeUndefined();
    const html = await r.text();
    expect(html).toContain('<link rel="canonical" href="https://adnankhalid.pages.dev/blog">');
    // index is cached per content_version; poll until this post's version is visible
    await expect.poll(async () => (await (await get(request, P, '/blog')).text()).includes(`href="/blog/${slug}"`)).toBe(true);
  });

  test('unpublish => 404 immediately, even after a cached view; republish => 200 again', async ({ request }) => {
    const c = await createPost(request, P, { status: 'published' });
    expect((await get(request, P, `/blog/${c.slug}`)).status()).toBe(200);
    expect((await get(request, P, `/blog/${c.slug}`)).status()).toBe(200);
    expect((await unpublish(request, c.id)).status()).toBe(200);
    const r = await get(request, P, `/blog/${c.slug}`);
    expect(r.status()).toBe(404);
    expect((await publish(request, c.id)).status()).toBe(200);
    expect((await get(request, P, `/blog/${c.slug}`)).status()).toBe(200);
  });

  test('scheduled in the future => 404; once publish_at has passed => 200 (index too)', async ({ request }) => {
    const tag = uid('due');
    const c = await createPost(request, P, { status: 'scheduled', publish_at: Date.now() + 3_600_000, tags: [tag] });
    expect(c.status).toBe('scheduled');
    expect((await get(request, P, `/blog/${c.slug}`)).status()).toBe(404);
    const r = await put(request, c.id, { expected_version: c.version, status: 'scheduled', publish_at: Date.now() - 1000 });
    expect(r.status(), await r.text()).toBe(200);
    expect((await get(request, P, `/blog/${c.slug}`)).status()).toBe(200);
    // the index is paginated now: look it up through its own tag
    await expect.poll(async () => (await (await get(request, P, `/blog?tag=${tag}`)).text()).includes(`href="/blog/${c.slug}"`)).toBe(true);
  });

  test('reference post: index links out with rel=noopener; post page is a small link page', async ({ request }) => {
    const slug = uid('ref');
    await createPost(request, P, { slug, kind: 'reference', ref_url: 'https://codingclub.in/some-post', ref_source: 'codingclub.in', title: `Ref ${slug}`, excerpt: 'Written elsewhere', status: 'published' });
    await expect
      .poll(async () => (await (await get(request, P, '/blog')).text()).includes('href="https://codingclub.in/some-post" target="_blank" rel="noopener"'))
      .toBe(true);
    const page = await (await get(request, P, `/blog/${slug}`)).text();
    expect(page).toContain('rel="noopener"');
    expect(page).toContain('Read on codingclub.in');
    expect(page).toContain('Written elsewhere');
    const list = await (await get(request, P, '/api/blog/posts')).json();
    expect(list.find((x: { slug: string }) => x.slug === slug)).toMatchObject({ kind: 'reference', ref_url: 'https://codingclub.in/some-post' });
  });
});

test.describe('public blog: preview', () => {
  test('preview link shows a draft (no-store, noindex, bypasses cache); invalid or foreign token => 404', async ({ request }) => {
    const c = await createPost(request, P, { title: 'Secret draft' });
    const link = await (await call(request, P, 'POST', `/api/admin/posts/${c.id}/preview-link`, { json: {} })).json();
    const r = await request.get(link.url, { failOnStatusCode: false });
    expect(r.status()).toBe(200);
    expect(r.headers()['cache-control']).toBe('no-store');
    expect(r.headers()['x-robots-tag']).toBe('noindex');
    expect(r.headers()['x-cache']).toBe('BYPASS');
    const html = await r.text();
    expect(html).toContain('Secret draft');
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">');
    // a preview never populates the cache: the public URL is still 404
    expect((await get(request, P, `/blog/${c.slug}`)).status()).toBe(404);
    const token = new URL(link.url).searchParams.get('preview')!;
    const [exp, sig] = token.split('.');
    for (const bad of ['garbage', `${exp}.${sig.slice(0, -2)}AA`, `1.${sig}`, `${Date.now() + 1e9}.${sig}`, '']) {
      const b = await get(request, P, `/blog/${c.slug}?preview=${bad}`);
      expect(b.status(), bad).toBe(404);
    }
    // a token for another slug does not work
    const other = await createPost(request, P);
    expect((await get(request, P, `/blog/${other.slug}?preview=${token}`)).status()).toBe(404);
  });

  test('preview of a published post shows current content and is not cached', async ({ request }) => {
    const c = await createPost(request, P, { status: 'published', html: '<p>live text</p>' });
    const link = await (await call(request, P, 'POST', `/api/admin/posts/${c.id}/preview-link`, { json: {} })).json();
    const r = await request.get(link.url);
    expect(r.headers()['x-cache']).toBe('BYPASS');
    expect(r.headers()['cache-control']).toBe('no-store');
  });
});

test.describe('public blog: cache', () => {
  test('MISS then HIT; edit+save busts via version; unchanged stays HIT; key has version and build id', async ({ request }) => {
    const bid = await buildId(request);
    const c = await createPost(request, P, { status: 'published', html: '<p>first text</p>' });
    const first = await get(request, P, `/blog/${c.slug}`);
    expect(first.headers()['x-cache']).toBe('MISS');
    expect(first.headers()['x-cache-key']).toMatch(new RegExp(`^/blog/${c.slug}\\?v=${c.version}&cv=\\d+&dc=\\d+&b=${bid}&cm=[\\d.]+&f=\\w*$`));
    await expect.poll(async () => (await get(request, P, `/blog/${c.slug}`)).headers()['x-cache']).toBe('HIT');
    const hit = await get(request, P, `/blog/${c.slug}`);
    expect(hit.headers()['x-cache-key']).toBe(first.headers()['x-cache-key']);
    expect(await hit.text()).toContain('first text');

    const u = await (await put(request, c.id, { expected_version: c.version, html: '<p>second text</p>' })).json();
    expect(u.version).toBe(c.version + 1);
    const after = await get(request, P, `/blog/${c.slug}`);
    expect(after.headers()['x-cache']).toBe('MISS');
    expect(after.headers()['x-cache-key']).toMatch(new RegExp(`^/blog/${c.slug}\\?v=${u.version}&cv=\\d+&dc=\\d+&b=${bid}&cm=[\\d.]+&f=\\w*$`));
    const body = await after.text();
    expect(body).toContain('second text');
    expect(body).not.toContain('first text');
    await expect.poll(async () => (await get(request, P, `/blog/${c.slug}`)).headers()['x-cache']).toBe('HIT');
    const again = await get(request, P, `/blog/${c.slug}`);
    expect(await again.text()).toContain('second text');
  });

  test('404s are never cached', async ({ request }) => {
    const slug = uid('late');
    for (let i = 0; i < 2; i++) {
      const r = await get(request, P, `/blog/${slug}`);
      expect(r.status()).toBe(404);
      expect(r.headers()['cache-control']).toBe('no-store');
      expect(r.headers()['x-cache']).toBeUndefined();
    }
    // creating it afterwards makes it visible at once: the earlier 404s left nothing behind
    await createPost(request, P, { slug, status: 'published' });
    expect((await get(request, P, `/blog/${slug}`)).status()).toBe(200);
  });

  test('/blog index: key has content_version and build id, HIT then miss after a write', async ({ request }) => {
    const bid = await buildId(request);
    const a = await get(request, P, '/blog');
    const key = a.headers()['x-cache-key'] ?? '';
    expect(key).toMatch(new RegExp(`^/blog\\?page=1&cv=\\d+&dc=\\d+&b=${bid}$`));
    await expect.poll(async () => (await get(request, P, '/blog')).headers()['x-cache']).toBe('HIT');
    const slug = uid('idx');
    await createPost(request, P, { slug, status: 'published' });
    const after = await get(request, P, '/blog');
    expect(after.headers()['x-cache-key']).not.toBe(key);
    expect(await after.text()).toContain(`href="/blog/${slug}"`);
  });
});

test.describe('no R2 bucket (4397)', () => {
  const N = PORTS.devNoR2;
  test('/blog and /blog/<slug> still 200; media 404', async ({ request }) => {
    const slug = uid('nor2');
    const c = await call(request, N, 'POST', '/api/admin/posts', { json: { title: 't', slug, markdown: 'x', html: '<p>no r2 body</p>', status: 'published' } });
    expect(c.status()).toBe(201);
    const p = await get(request, N, `/blog/${slug}`);
    expect(p.status()).toBe(200);
    expect(await p.text()).toContain('no r2 body');
    expect((await get(request, N, '/blog')).status()).toBe(200);
    const m = await get(request, N, `/media/posts/${slug}/1.webp`);
    expect(m.status()).toBe(404);
    expect(m.headers()['cache-control']).toBe('no-store');
  });
});
