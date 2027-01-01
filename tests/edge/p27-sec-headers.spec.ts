// Security headers on every route of the site as wrangler serves it, and the pages working under them in a browser.
import { expect, test, type Page } from '@playwright/test';
import { withDb } from './blog-helpers.ts';
import { PORTS, base, call, createPost, rawRequest } from './helpers.ts';

const P = PORTS.devR2;
const O = base(P);

const PAGE = /^default-src 'self'; script-src 'self' (?:'sha256-[\w+/=]+' )+https:\/\/challenges\.cloudflare\.com; .*frame-ancestors 'self'$/;
const ADMIN = /^default-src 'self'; script-src 'self' (?:'sha256-[\w+/=]+' )+https:\/\/challenges\.cloudflare\.com; .*blob:.*frame-ancestors 'none'$/;
const DATA = /^default-src 'none'; .*frame-ancestors 'none'$/;
const PDF = /^frame-ancestors 'self'$/;

test('every route has exactly one fitting policy, nosniff and Permissions-Policy', async ({ request }) => {
  const live = await createPost(request, P, { status: 'published' });
  const draft = await createPost(request, P);
  const link = new URL((await (await call(request, P, 'POST', `/api/admin/posts/${draft.id}/preview-link`, { json: {} })).json()).url);
  const routes: [string, RegExp, number?][] = [
    ['/', PAGE, 200], ['/blog', PAGE, 200], ['/blog?q=post', PAGE, 200], [`/blog/${live.slug}`, PAGE, 200], [`/blog/${live.slug}`, PAGE, 200], ['/blog/no-such-post', PAGE, 404],
    [link.pathname + link.search, PAGE, 200], ['/blog-shell/', PAGE, 200], ['/nope', PAGE], ['/nope.js', PAGE], ['/_astro/nope.js', PAGE], ['/api/nope', PAGE],
    ['/blog/NOT%20A%20SLUG', DATA, 404], ['/api/blog/posts', DATA, 200], ['/api/admin/me', DATA, 200], ['/api/predict', DATA], ['/api/comments', DATA, 405], ['/media/nope', DATA, 404],
    ['/rss.xml', DATA, 200], ['/sitemap.xml', DATA, 200], ['/resume.pdf', PDF, 200], ['/projects/inter-iit/report.pdf', PDF, 200], ['/admin/', ADMIN, 200], ['/favicon.svg', PAGE, 200],
  ];
  for (const [p, want, status] of routes) {
    const r = await request.get(O + p, { failOnStatusCode: false, maxRedirects: 0 });
    const csp = r.headersArray().filter((h) => h.name.toLowerCase() === 'content-security-policy').map((h) => h.value);
    expect(csp.length, p).toBe(1);
    expect(csp[0], p).toMatch(want);
    expect(csp[0], `${p}: two policies joined`).not.toMatch(/frame-ancestors.*frame-ancestors/);
    expect(r.headers()['x-content-type-options'], p).toBe('nosniff');
    expect(r.headers()['permissions-policy'], p).toContain('geolocation=()');
    if (status) expect(r.status(), p).toBe(status);
  }
});

/** Collects every violation the browser reports, in the page and in frames that share its policy. */
async function watch(page: Page): Promise<string[]> {
  const seen: string[] = [];
  page.on('console', (m) => void (/Content.Security.Policy|Refused to/i.test(m.text()) && seen.push(m.text())));
  page.on('pageerror', (e) => seen.push(String(e)));
  await page.exposeFunction('cspSeen', (s: string) => void seen.push(s));
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => (window as never as { cspSeen(s: string): void }).cspSeen(`${e.violatedDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`)));
  return seen;
}
async function scroll(page: Page) {
  await page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 500) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
  });
}

test('home: no violation while scrolling, switching theme and opening the résumé', async ({ page }) => {
  const seen = await watch(page);
  await page.goto(`${O}/`);
  await scroll(page);
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('#cvBtn').click();
  const frame = page.locator('iframe[src*="resume.pdf"]');
  await expect(frame).toBeVisible();
  await page.waitForTimeout(1000);
  await page.keyboard.press('Escape');
  for (const b of await page.getByRole('button', { name: /theme|light|dark/i }).all()) if (await b.isVisible()) await b.click();
  await page.waitForTimeout(500);
  expect(seen).toEqual([]);
});

test('blog: list, search, a post with math, outside picture, YouTube and the comment form', async ({ page, request }) => {
  const seen = await watch(page);
  const web = (url: string) => !url.startsWith(O);
  await page.route((u) => web(u.href), (r) => {
    const u = r.request().url();
    if (/\.(png|jpg)/.test(u)) return r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    if (u.includes('challenges.cloudflare.com')) return r.fulfill({ contentType: 'text/javascript', body: 'window.turnstileStub=1' });
    return r.fulfill({ contentType: 'text/html', body: 'embedded' });
  });
  const html = '<p>text <span class="katex"><span class="katex-strut" style="height:1em"></span></span></p><img src="https://pictures.example/a.png" alt="a"><div class="embed embed-youtube" data-youtube="dQw4w9WgXcQ"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ">Watch</a></div>';
  const p = await createPost(request, P, { status: 'published', html });
  await page.goto(`${O}/blog`);
  await page.goto(`${O}/blog?q=text`);
  await page.goto(`${O}/blog/${p.slug}`);
  await scroll(page);
  const field = page.locator('.cm textarea, .cm input').first();
  if (await field.isVisible()) await field.focus();
  await page.waitForTimeout(500);
  // the frames and the Turnstile script, whatever the markup of the day
  expect(
    await page.evaluate(async () => {
      for (const src of ['https://www.youtube-nocookie.com/embed/x', 'https://player.vimeo.com/video/1', 'https://challenges.cloudflare.com/x']) document.body.append(Object.assign(document.createElement('iframe'), { src }));
      await new Promise((ok, no) => document.head.append(Object.assign(document.createElement('script'), { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js', onload: ok, onerror: no })));
      return (window as never as { turnstileStub: number }).turnstileStub;
    }),
  ).toBe(1);
  await page.waitForTimeout(300);
  expect(seen).toEqual([]);
});

test('admin: every tab opens without a violation', async ({ page }) => {
  const seen = await watch(page);
  await page.goto(`${O}/admin/`);
  const tabs = page.locator('[id^="tab-"]');
  await expect(tabs.first()).toBeVisible();
  for (const t of await tabs.all()) {
    await t.click();
    await page.waitForTimeout(600);
  }
  // a local picture, as the editor previews one
  expect(await page.evaluate(() => new Promise((ok) => {
    const c = document.createElement('canvas');
    c.toBlob((b) => document.body.append(Object.assign(new Image(), { onload: () => ok(true), onerror: () => ok(false), src: URL.createObjectURL(b!) })));
  }))).toBe(true);
  expect(seen).toEqual([]);
});

test('script that got into a stored post does not run', async ({ page, request }) => {
  const bad = ['<!--"--><img src=x onerror="window.ran=1"><!--"-->', '</p "><img src=x onerror="window.ran=1">">', '<p a=b"><img src=x onerror="window.ran=1">">'];
  for (const html of bad) expect((await call(request, P, 'POST', '/api/admin/posts', { json: { title: 'x', html } })).status()).toBe(422);
  const p = await createPost(request, P, { status: 'published' });
  withDb(P, (db) => db.prepare('UPDATE posts SET html=? WHERE id=?').run(`${bad[0]}<script>window.ran=1</script><a id="go" href="javascript:window.ran=1">go</a>`, p.id));
  const seen = await watch(page);
  await page.goto(`${O}/blog/${p.slug}`);
  await page.locator('#go').click();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as never as { ran?: number }).ran)).toBeUndefined();
  expect(seen.length).toBeGreaterThan(1);
});

test('another site cannot frame the pages', async ({ page, request }) => {
  const p = await createPost(request, P, { status: 'published' });
  const other = `http://127.0.0.1:${P}/frame-test`;
  await page.route(other, (r) => r.fulfill({ contentType: 'text/html', body: `${['/', `/blog/${p.slug}`, '/admin/', '/blog'].map((u) => `<iframe src="${O}${u}"></iframe>`).join('')}<iframe id="ok" src="http://127.0.0.1:${P}/favicon.svg"></iframe>` }));
  await page.goto(other);
  await page.waitForTimeout(1500);
  const urls = page.frames().slice(1).map((f) => f.url());
  expect(urls.length).toBe(5);
  expect(urls.filter((u) => u.startsWith(O))).toEqual([]);
  expect(urls.filter((u) => u.endsWith('/favicon.svg')).length, 'a frame that is allowed loads').toBe(1);
});

test('old copies: Functions refuse, the static page still shows', async () => {
  const host = '3a663c18.adnankhalid.pages.dev';
  for (const p of ['/blog', '/blog/x', '/rss.xml', '/sitemap.xml', '/media/posts/x/1.webp', '/api/blog/posts', '/api/admin/me', '/api/admin/posts', '/api/admin/resume']) {
    const r = await rawRequest(P, p, host);
    expect(r.status, p).toBe(404);
    expect(r.body, p).toMatch(/wrong_host|old copy of the site/);
  }
  for (const p of ['/api/predict', '/api/comments', '/api/admin/posts']) expect((await rawRequest(P, p, host, 'POST')).body, p).toContain('wrong_host');
  const home = await rawRequest(P, '/', host);
  expect(home.status).toBe(200);
  expect(home.body).toContain('<section class="s" id="about"');
  expect((await rawRequest(P, '/resume.pdf', host)).body.slice(0, 5)).toBe('%PDF-');
  expect((await rawRequest(P, '/blog', 'adnankhalid.pages.dev')).status).toBe(200);
});
