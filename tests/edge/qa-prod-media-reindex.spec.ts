// QA: prod-like server (JWT enforced) leaks nothing; /media confinement; reindex repairs emptied plain/FTS.
import { expect, test } from '@playwright/test';
import { PORTS, P, base, call, createPost, get, peek, textOf, uid, withDb, word } from './qa-helpers.ts';
import { jwtHeader, rawRequest } from './helpers.ts';
import { uploadImage } from './blog-helpers.ts';

const PROD = PORTS.prod;

test.describe('qa: prod-like server (4396)', () => {
  test('public pages never leak admin data; draft/trashed absent', async ({ request }) => {
    const secret = `SECRETDRAFT${word()}`;
    const d = await call(request, PROD, 'POST', '/api/admin/posts', { json: { title: secret, slug: uid('pd'), markdown: 'm', html: `<p>${secret}</p>` }, headers: jwtHeader({ email: 'qa-owner@example.com' }) });
    expect(d.status(), await d.text()).toBe(201);
    const live = await call(request, PROD, 'POST', '/api/admin/posts', { json: { title: 'Live prod post', slug: uid('pl'), markdown: 'm', html: '<p>live</p>', status: 'published' }, headers: jwtHeader({ email: 'qa-owner@example.com' }) });
    expect(live.status()).toBe(201);
    const ls = (await live.json()).slug;
    for (const u of ['/blog', '/rss.xml', '/sitemap.xml', `/blog/${ls}`, '/blog?q=live', '/', '/robots.txt', '/blog-shell/']) {
      const r = await get(request, u, PROD);
      expect(r.status(), u).toBeLessThan(500);
      const t = await r.text();
      for (const bad of [secret, 'qa-owner@example.com', 'owner@example.com', 'Cf-Access', 'cloudflareaccess', 'test-aud-tag', 'testteam', 'ACCESS_AUD', 'PREVIEW_SECRET', 'expected_version', 'content_version']) expect(t, `${u} leaks ${bad}`).not.toContain(bad);
      expect(Object.keys(r.headers()).join(',').toLowerCase()).not.toContain('cf-access');
    }
    expect((await get(request, `/blog/${ls}`, PROD)).status()).toBe(200);
    // post json has no admin-only fields in the public html (no plain, no version dump)
    const html = await textOf(request, `/blog/${ls}`, PROD);
    expect(html).not.toMatch(/"plain"|"deleted_at"|"markdown"/);
  });

  const ROUTES: Array<[string, string]> = [
    ['GET', '/api/admin/posts'], ['GET', '/api/admin/posts?trashed=1'], ['POST', '/api/admin/posts'], ['GET', '/api/admin/posts/1'], ['PUT', '/api/admin/posts/1'], ['DELETE', '/api/admin/posts/1'],
    ['POST', '/api/admin/posts/1/trash'], ['POST', '/api/admin/posts/1/untrash'], ['POST', '/api/admin/posts/1/duplicate'], ['POST', '/api/admin/posts/1/publish'], ['POST', '/api/admin/posts/1/preview-link'],
    ['GET', '/api/admin/posts/1/revisions'], ['GET', '/api/admin/authors'], ['POST', '/api/admin/authors'], ['PUT', '/api/admin/authors/1'], ['DELETE', '/api/admin/authors/1'],
    ['POST', '/api/admin/reindex'], ['POST', '/api/admin/assets'], ['GET', '/api/admin/audit'], ['GET', '/api/admin/me'], ['GET', '/api/admin/nonexistent'],
  ];
  for (const [m, p] of ROUTES) {
    test(`${m} ${p} => 401 without a JWT, with a rogue/expired/wrong-aud JWT`, async ({ request }) => {
      const bodyOpt = m === 'GET' ? {} : { json: {} };
      const none = await call(request, PROD, m, p, bodyOpt);
      expect(none.status(), 'no jwt').toBe(401);
      for (const [name, h] of Object.entries({ rogue: jwtHeader({ rogue: true }), expired: jwtHeader({ exp: Math.floor(Date.now() / 1000) - 600 }), wrongAud: jwtHeader({ aud: 'other' }), alg: jwtHeader({ alg: 'none' }) })) {
        const r = await call(request, PROD, m, p, { ...bodyOpt, headers: h });
        expect(r.status(), name).toBe(401);
        expect(await r.text()).not.toMatch(/"id":|title/);
      }
    });
  }
  test('sanity: the same routes answer with a valid JWT (401 is not a dead route)', async ({ request }) => {
    for (const p of ['/api/admin/authors', '/api/admin/posts', '/api/admin/posts?trashed=1']) expect((await call(request, PROD, 'GET', p, { headers: jwtHeader() })).status(), p).toBe(200);
    expect((await call(request, PROD, 'POST', '/api/admin/reindex', { json: { limit: 5 }, headers: jwtHeader() })).status()).toBe(200);
  });
  test('a JWT on a spoofed Host does not unlock the API', async () => {
    expect((await rawRequest(PROD, '/api/admin/authors', 'evil.example')).status).toBeGreaterThanOrEqual(400);
  });
});

test.describe('qa: /media confinement', () => {
  test('an uploaded image is served; keys outside posts/ and traversal are 404', async ({ request }) => {
    const slug = uid('md');
    const up = await uploadImage(request, slug);
    const ok = await request.get(`${base(P)}${up.url}`, { failOnStatusCode: false });
    expect(ok.status()).toBe(200);
    expect(ok.headers()['content-type']).toContain('image/');
    expect(ok.headers()['x-content-type-options']).toBe('nosniff');
    const key = up.url.replace('/media/', '');
    const [, s, file] = key.match(/^posts\/([^/]+)\/(.+)$/)!;
    const bad = [
      '/media/', '/media', '/media/..%2f..%2fetc%2fpasswd', '/media/%2e%2e/%2e%2e/etc/passwd', '/media/posts/../../etc/passwd', '/media/posts/%2e%2e/x.webp',
      `/media/posts/${s}/../${s}/${file}x`, `/media/posts/${s}/${file}%00.html`, `/media/posts/${s}/${file.replace('.webp', '.svg')}`, `/media/posts/${s}/${file.replace('.webp', '.html')}`,
      `/media/posts/${s.toUpperCase()}/${file}`, `/media/posts/${s}/x/${file}`, `/media/posts//${file}`, `/media//posts/${s}/${file}`, `/media/${s}/${file}`, '/media/audit', '/media/exports/all.json', '/media/drafts/1.webp',
      `/media/posts/${s}/${file}%2f..%2f..%2fsecret`, `/media/posts/${s}/..%5c..%5c${file}`, '/media/posts', '/media/posts/', `/media/postsx/${s}/${file}`, `/media/x/posts/${s}/${file}`,
    ];
    // a trailing slash is dropped by the Pages route params and resolves to the same validated key (harmless, not a traversal)
    expect((await rawRequest(P, `/media/posts/${s}/${file}/`, `localhost:${P}`)).status).toBe(200);
    for (const p of bad) {
      const r = await rawRequest(P, p, `localhost:${P}`);
      // wrangler's static layer normalises %2e%2e before routing and may answer with the site's own HTML page (no R2/FS content): (or collapses // and dot segments the same way): a 200 is tolerated only when it is that HTML page, never R2 or file content
      if (r.status === 200) expect(r.body.startsWith('<!DOCTYPE html>'), `${p} 200 must be the site HTML`).toBe(true);
      else expect(r.status, `${p} -> ${r.body.slice(0, 200)}`).toBe(404);
      expect(r.body, p).not.toMatch(/root:|RIFF|WEBP/);
    }
  });
  test('without R2 bound everything under /media is 404', async () => {
    expect((await rawRequest(PORTS.devNoR2, '/media/posts/a/1.webp', 'localhost')).status).toBe(404);
  });
});

test.describe('qa: reindex', () => {
  test('refills plain/word_count/FTS for a post whose plain was emptied directly in the DB', async ({ request }) => {
    const k = word();
    const c = await createPost(request, P, { status: 'published', title: 'Reindex subject', excerpt: 'zz', tags: ['zz'], html: `<p>${k} alpha beta gamma delta</p>` });
    expect(await textOf(request, `/blog?q=${k}`)).toContain(`/blog/${c.slug}`);
    withDb(P, (db) => db.prepare("UPDATE posts SET plain='', word_count=0, reading_min=1 WHERE id=?").run(c.id));
    expect(peek<{ plain: string }>(P, 'SELECT plain FROM posts WHERE id=?', c.id)[0].plain).toBe('');
    expect(await textOf(request, `/blog?q=${k}`), 'FTS dropped it with plain').not.toContain(`/blog/${c.slug}`);
    let after = 0, processed = 0, done = false, fts = '';
    for (let i = 0; i < 200 && !done; i++) {
      const r = await call(request, P, 'POST', '/api/admin/reindex', { json: { after, limit: 100 } });
      expect(r.status(), await r.text()).toBe(200);
      const j = await r.json();
      processed += j.processed;
      done = j.done;
      fts = j.fts;
      if (j.next_after != null) after = j.next_after;
    }
    expect(done).toBe(true);
    expect(processed).toBeGreaterThan(0);
    expect(fts).toBe('rebuilt');
    const row = peek<{ plain: string; word_count: number }>(P, 'SELECT plain,word_count FROM posts WHERE id=?', c.id)[0];
    expect(row.plain).toContain(k);
    expect(row.word_count).toBe(5);
    await expect.poll(async () => (await textOf(request, `/blog?q=${k}`)).includes(`/blog/${c.slug}`)).toBe(true);
  });
  test('reindex input is clamped and malformed bodies never 5xx', async ({ request }) => {
    for (const json of [{ limit: 0 }, { limit: 1e9 }, { after: -5 }, { after: 'x' }, { limit: 'x' }, {}]) {
      const r = await call(request, P, 'POST', '/api/admin/reindex', { json });
      expect(r.status(), JSON.stringify(json)).toBeLessThan(500);
    }
    expect((await call(request, P, 'POST', '/api/admin/reindex', { raw: '{bad' })).status()).toBeLessThan(500);
  });
});
