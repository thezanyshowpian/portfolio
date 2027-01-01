// The home page on wrangler: routing, headers and what an edit does to it. The plain server is never edited here; the
// editing tests use the server without R2 and run one after the other.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { PREVIEW_PORT } from '../../scripts/dev/ports.mjs';
import { spliceHome, CID } from '../../src/server/content-render.ts';
import { projectId } from '../../src/server/content-types.ts';
import { resetAll, rows } from './content-helpers.ts';
import { PORTS, base, call, contentVersion, jwtHeader, peek } from './helpers.ts';

const PLAIN = PORTS.homePlain;
const P = PORTS.devNoR2;
const file = () => fs.readFileSync(path.resolve(import.meta.dirname, '../../dist/index.html'), 'utf8');
const put = async (request: APIRequestContext, id: number, json: Record<string, unknown>) => {
  const cur = (await rows(request, P)).find((r) => r.id === id);
  return call(request, P, 'PUT', `/api/admin/content/${id}`, { json: { expected_version: cur?.version ?? 0, ...json } });
};

test('nothing edited: the body is the static file, byte for byte, with its own ETag', async ({ request }) => {
  const r = await request.get(`${base(PLAIN)}/`);
  expect(r.status()).toBe(200);
  expect(await r.text()).toBe(file());
  expect(r.headers()['x-cache']).toBeUndefined();
  const etag = r.headers().etag;
  expect(etag).toBeTruthy();
  expect((await request.get(`${base(PLAIN)}/`, { headers: { 'If-None-Match': etag } })).status()).toBe(304);
  expect(await (await request.get(`${base(PLAIN)}/?utm_source=x`)).text()).toBe(file());
  const head = await request.head(`${base(PLAIN)}/`);
  expect([head.status(), head.headers().etag]).toEqual([200, etag]);
  for (const id of ['about', 'projects'] as const) expect(file()).toContain(`id="${id}" ${CID[id]}>`);
});

test('routing: static files skip the Functions, every Function still answers', async ({ request }) => {
  const get = (p: string, port: number = PLAIN) => request.get(`${base(port)}${p}`, { maxRedirects: 0 });
  for (const p of ['/about.webp', '/favicon.svg', '/resume.pdf', '/robots.txt', '/lm/default-tagline.json', '/admin/', '/blog-shell/']) expect((await get(p)).status(), p).toBe(200);
  expect((await get('/blog')).headers()['x-render-ms'], '/blog').toBeTruthy();
  expect((await get('/blog/')).status()).toBe(200);
  expect((await get('/blog/none')).status()).toBe(404);
  expect((await get('/media/posts/none/1.webp')).status()).toBe(404);
  expect((await get('/rss.xml')).headers()['content-type']).toContain('rss');
  expect(await (await get('/sitemap.xml')).text()).toContain('<urlset');
  expect(await (await get('/api/blog/posts')).json()).toEqual([]);
  expect((await get('/api/admin/me')).status()).toBe(200);
  expect((await request.post(`${base(PLAIN)}/api/predict`, { data: {} })).headers()['content-type']).toContain('json');
  expect((await get('/no-such-page')).headers()['x-render-ms']).toBeUndefined();
});

test('the API needs a sign-in, and a write needs the right origin', async ({ request }) => {
  for (const [m, p] of [['GET', ''], ['PUT', '/1'], ['POST', '/preview'], ['POST', '/1/reset'], ['GET', '/revisions/1'], ['POST', '/revisions/1/restore']] as const) {
    expect((await call(request, PORTS.prod, m, `/api/admin/content${p}`, { json: m === 'GET' ? undefined : {} })).status(), `${m} ${p}`).toBe(401);
    expect((await call(request, PORTS.prodOff, m, `/api/admin/content${p}`, { json: m === 'GET' ? undefined : {} })).status()).toBe(403);
  }
  expect((await call(request, PORTS.prod, 'GET', '/api/admin/content', { headers: jwtHeader() })).status()).toBe(200);
  expect((await call(request, PORTS.prod, 'PUT', '/api/admin/content/1', { headers: jwtHeader(), origin: 'https://evil.example', json: {} })).status()).toBe(403);
});

test.describe('edited', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeEach(({ request }) => resetAll(request, P));
  test.afterAll(({ request }) => resetAll(request, P));

  test('an edit shows on the next request; old ETags and dates never hide it; reset brings the static bytes back', async ({ request }) => {
    const url = `${base(P)}/`;
    const first = (await request.get(url)).headers();
    const old = first.etag;
    const blogVersion = contentVersion(P);
    expect((await put(request, 1, { data: { subtitle: 'New "subtitle" & more' } })).status()).toBe(200);
    const r = await request.get(url, { headers: { 'If-None-Match': old, 'If-Modified-Since': new Date(Date.now() + 60_000).toUTCString() } });
    expect([r.status(), r.headers()['x-cache'], r.headers()['last-modified']]).toEqual([200, 'MISS', undefined]);
    expect(r.headers()['content-type']).toContain('text/html');
    expect(r.headers()['cache-control']).toContain('max-age=0');
    // nothing else changes: whatever public/_headers or the platform adds to the static page is still there
    const rest = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).filter(([k]) => !['etag', 'last-modified', 'content-length', 'content-encoding', 'transfer-encoding', 'date', 'x-cache', 'x-render-ms'].includes(k)));
    expect(rest(r.headers())).toEqual(rest(first));
    const html = await r.text();
    expect(html).toBe(spliceHome(file(), [{ kind: 'subtitle', data: { subtitle: 'New "subtitle" & more' } }]));
    expect(html.split('New &quot;subtitle&quot; &amp; more').length - 1).toBe(4); // h1 line, description, og, twitter
    const etag = r.headers().etag;
    expect(etag).not.toBe(old);
    expect(['MEM', 'HIT']).toContain((await request.get(`${url}?x=1`)).headers()['x-cache']);
    expect((await request.get(url, { headers: { 'If-None-Match': etag } })).status()).toBe(304);
    const head = await request.head(url);
    expect([head.status(), head.headers().etag, (await head.body()).length]).toEqual([200, etag, 0]);
    expect((await put(request, 1, { data: { subtitle: 'Second' } })).status()).toBe(200);
    expect((await request.get(url, { headers: { 'If-None-Match': etag } })).status()).toBe(200);
    expect(contentVersion(P), 'the blog cache version is not touched').toBe(blogVersion);
    expect(peek<{ entity: string; summary: string }>(P, 'SELECT entity, summary FROM audit ORDER BY id DESC LIMIT 1')[0]).toEqual({ entity: 'content', summary: 'update site content: subtitle' });
    await resetAll(request, P);
    const back = await request.get(url, { headers: { 'If-None-Match': etag } });
    expect([back.status(), await back.text()]).toEqual([200, file()]);
  });

  const X = `"><img src=x onerror="window.__xss=1"><script>window.__xss=1</script></script></template>'`;
  test('hostile text in every field is shown as text and runs nothing', async ({ page, request }) => {
    const project = { num: X.slice(0, 8), meta: X.slice(0, 60), title: X, summary: X, result: X, tags: [X.slice(0, 40)], highlights: [X], gallery: [{ src: '/about.webp', alt: X, width: 10, height: 10 }], live: "https://a.example/?q='onclick=alert(1)" };
    for (const [id, json] of [
      [1, { data: { subtitle: X } }],
      [2, { data: { about: [X, 'b'], photo: { alt: X, caption: X } } }],
      [3, { data: { handles: [{ label: X.slice(0, 14), display: X.slice(0, 80), href: "https://a.example/'x" }] } }],
      [4, { data: { groups: [{ folder: 'evil', items: [X.slice(0, 60), '</script><script>window.__xss=1</script>'] }] } }],
      [projectId('cvm-plus-plus'), { slug: 'cvm-plus-plus', data: project }],
      [projectId('inter-iit'), { slug: 'inter-iit', data: project }],
    ] as const) expect((await put(request, id, json)).status(), await (await put(request, id, json)).text()).toBe(200);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${base(P)}/`);
    await expect(page.locator('#hero .sub')).toHaveText(X);
    await expect(page.locator('.abx-p').first()).toHaveText(X);
    await expect(page.locator('.abx-ph img')).toHaveAttribute('alt', X);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', X);
    await expect(page.locator('.pcard[data-slug="inter-iit"] h3')).toHaveText(X);
    await page.locator('.pcard[data-slug="inter-iit"] .pexp').click();
    await expect(page.locator('#ptitle')).toHaveText(X);
    await expect(page.locator('#ppbody h2').first()).toHaveText('The problem');
    await page.keyboard.press('Escape');
    await page.locator('#pmore-toggle').click();
    await page.locator('.pcard[data-slug="cvm-plus-plus"] .pexp').click();
    await page.locator('.pcard[data-slug="cvm-plus-plus"] .fzoom').click();
    await expect(page.locator('#lb-cap')).toHaveText(X);
    await page.keyboard.press('Escape');
    await page.locator('#tin').fill('cat skills/evil');
    await page.keyboard.press('Enter');
    await expect(page.locator('#tout')).toContainText('</script><script>window.__xss=1</script>');
    await page.locator('#cmlp').scrollIntoViewIfNeeded();
    await expect(page.locator('#cmlp [role=button]').first()).toBeAttached({ timeout: 15_000 });
    expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
    expect(await page.locator('[onerror], [onclick]').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  test('terminal, contact drawing and project cards use the edited content', async ({ page, request }) => {
    expect((await put(request, 4, { data: { groups: [{ folder: 'web', items: ['HTML', 'CSS'] }, { folder: 'quant', items: ['Options'] }] } })).status()).toBe(200);
    expect((await put(request, 3, { data: { handles: [{ label: 'Mail', display: 'me@a.example', href: 'mailto:me@a.example' }] } })).status()).toBe(200);
    expect((await put(request, 5, { data: { slugs: ['this-portfolio', 'cvm-plus-plus', 'inter-iit', 'neural-world-model', 'systematic-alpha-engine'] } })).status()).toBe(200);
    await page.goto(`${base(P)}/`);
    await expect(page.locator('.pcard:visible h3')).toHaveText(['This portfolio', 'CVM++', 'Voice for How India Talks']);
    await expect(page.locator('.pcard:visible').nth(1).locator('.pexp')).toBeVisible();
    // the edited skills are listed before anything is typed or clicked, and the numbers follow the edited order
    await expect(page.locator('#tout .dir')).toHaveText(['skills/', /^web\//, /^quant\//]);
    await expect(page.locator('.pcard .pk')).toHaveText(['01', '02', '03', '04', '05']);
    const chips = await page.locator('#chips .chip').allTextContents();
    expect(chips).toEqual(['$ ls skills', '$ ls skills/web', '$ ls skills/quant', '$ help']);
    for (const c of ['ls skills/web', 'ls skills']) {
      await page.locator('#tin').fill(c);
      await page.keyboard.press('Enter');
    }
    await expect(page.locator('#tout')).toContainText('HTML   CSS');
    await expect(page.locator('#tout')).toContainText('Options');
    await expect(page.locator('#tout')).not.toContainText('languages');
    const a = page.locator('.contact-list a');
    await expect(a).toHaveCount(1);
    await expect(a).toHaveAttribute('href', 'mailto:me@a.example');
    expect(await a.getAttribute('target')).toBeNull();
  });

  for (const n of [1, 5, 8]) test(`the contact drawing shows ${n} edited link${n > 1 ? 's' : ''} without overlap or clipping`, async ({ page, request }) => {
    const handles = Array.from({ length: n }, (_, i) => ({ label: `Longest name ${i}`, display: `someone-with-a-long-name-${i}.example`, href: `https://a.example/${i}` }));
    expect((await put(request, 3, { data: { handles } })).status()).toBe(200);
    for (const width of [390, 1280]) {
      await page.goto('about:blank'); // the home page reloads itself when the width crosses its phone breakpoint
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${base(P)}/`);
      await page.locator('#cmlp').scrollIntoViewIfNeeded();
      const b = page.locator('#cmlp [role=button]');
      await expect(b).toHaveCount(n, { timeout: 15_000 });
      expect(await b.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))).toEqual(handles.map((x) => `contact via ${x.label}`));
      if (process.env.CONTENT_SHOTS) await page.locator('#contact').screenshot({ path: path.join(process.env.CONTENT_SHOTS, `drawing-${n}-${width}.png`) });
      const boxes = await b.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }));
      boxes.forEach((x, i) => {
        expect(x.l, `link ${i} at ${width}`).toBeGreaterThanOrEqual(0);
        expect(x.r, `link ${i} at ${width}`).toBeLessThanOrEqual(width);
        boxes.slice(i + 1).forEach((y) => expect(x.r <= y.l || y.r <= x.l || x.b <= y.t + 1 || y.b <= x.t + 1, `link ${i} overlaps at ${width}`).toBe(true));
      });
    }
  });

  for (const n of [3, 8]) test(`the contact animation replays and answers a click with ${n} links`, async ({ page, request }) => {
    const handles = Array.from({ length: n }, (_, i) => ({ label: `Name ${i}`, display: `site-${i}.example`, href: `https://a.example/${i}` }));
    expect((await put(request, 3, { data: { handles } })).status()).toBe(200);
    await page.goto(`${base(P)}/`);
    const b = page.locator('#cmlp [role=button]');
    for (let round = 0; round < 2; round++) {
      await page.locator('#cmlp').scrollIntoViewIfNeeded();
      await expect(b).toHaveCount(n, { timeout: 15_000 });
      await b.nth(n - 1).click();
      await expect(page.locator('#outLink')).toHaveAttribute('href', `https://a.example/${n - 1}`, { timeout: 10_000 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(b).toHaveCount(0);
      await expect(page.locator('#cmlp circle')).toHaveCount(38);
    }
  });

  const cls = (page: Page) => page.evaluate(() => new Promise<number>((ok) => {
    let sum = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) if (!e.hadRecentInput) sum += e.value; }).observe({ type: 'layout-shift', buffered: true });
    setTimeout(() => ok(sum), 500);
  }));
  test('an edited page shifts no more than the original while loading', async ({ page, request }) => {
    expect((await put(request, 1, { data: { subtitle: 'A much longer subtitle that needs two lines on a phone, so that everything below it starts further down' } })).status()).toBe(200);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${base(P)}/`);
    const edited = await cls(page);
    await page.goto(`http://localhost:${PREVIEW_PORT}/`);
    expect(edited).toBeLessThanOrEqual((await cls(page)) + 0.001);
  });

  test('case study: only the known HTML shapes are stored', async ({ request }) => {
    const slug = 'cvm-plus-plus';
    const data = { num: '04', meta: 'm', title: 'CVM++', summary: 's', result: 'r', tags: [], highlights: [], gallery: [] };
    const send = (html: string) => put(request, projectId(slug), { slug, data, markdown: 'x', html });
    for (const html of ['<p onclick="x">a</p>', '</template><h1>out</h1>', '<p title="', '<a href="javascript:alert(1)">x</a>', '<p style="position:fixed">x</p>', '<iframe src="/"></iframe>']) {
      const r = await send(html);
      expect([r.status(), (await r.json()).error], html).toEqual([422, 'unsafe_html']);
    }
    expect((await send('<h2>Fine</h2><p>x</p>')).status()).toBe(200);
    expect(await (await request.get(`${base(P)}/`)).text()).toContain('<template data-panel="cvm-plus-plus" data-astro-cid-resrq4zz>');
  });
});
