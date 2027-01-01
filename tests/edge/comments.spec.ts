// Comments on `wrangler pages dev` with a local D1: the public POST (siteverify is the fake in serve-edge.mjs), the post
// page in a browser (Turnstile's script is stubbed) and the admin tab.
import AxeBuilder from '@axe-core/playwright';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { PORTS, base, call, createPost, jwtHeader, peek, uid } from './helpers.ts';
import { withDb } from './blog-helpers.ts';

const P = PORTS.devR2; // key, secret and fake verifier
const NOKEY = PORTS.devNoR2;
const SHOTS = process.env.SHOTS_DIR;

test.describe.configure({ mode: 'serial' });
// Every test starts with a fresh visitor: the server may or may not keep a client-sent address.
test.beforeEach(() => {
  withDb(P, (db) => db.exec("DELETE FROM usage_visitors WHERE visitor LIKE 'c:%'"));
});

const post = async (request: APIRequestContext, over: Record<string, unknown> = {}, port = P) => {
  const slug = uid('c');
  const p = await createPost(request, port, { slug, title: `Comments ${slug}`, status: 'published', html: '<h2 id="a">One</h2><p>text</p>', ...over });
  return { id: p.id, slug };
};
const comment = (slug: string, over: Record<string, unknown> = {}) => ({ slug, name: 'Reader', body: `hello ${uid('b')}`, token: `ok-${uid('t')}`, website: '', elapsed_ms: 8000, ...over });
const submit = (request: APIRequestContext, json: unknown, port = P, origin?: string | null) => call(request, port, 'POST', '/api/comments', { json, origin });
const admin = async (request: APIRequestContext, method: string, p: string, json?: unknown) => call(request, P, method, `/api/admin/comments${p}`, { json });
const rowsFor = (postId: number) => peek<{ id: number; version: number; status: string; body: string; author_kind: string }>(P, 'SELECT id,version,status,body,author_kind FROM comments WHERE post_id=? ORDER BY id', postId);
const approveAll = async (request: APIRequestContext, postId: number) => {
  const items = rowsFor(postId).filter((r) => r.status === 'pending').map((r) => ({ id: r.id, expected_version: r.version }));
  const r = await admin(request, 'POST', '/bulk', { action: 'approve', items });
  expect(r.status(), await r.text()).toBe(200);
};
const view = async (request: APIRequestContext, slug: string, port = P) => {
  const r = await request.get(`${base(port)}/blog/${slug}`);
  // Whether a view is a cache hit also depends on what other specs write meanwhile, so tests read the comment part of
  // the key: enabled.closed.version.
  const cm = /&cm=([^&]+)/.exec(r.headers()['x-cache-key'] ?? '')?.[1];
  return { status: r.status(), cm, html: await r.text() };
};

test('submit, approve, and the page shows it at once', async ({ request }) => {
  const { id, slug } = await post(request);
  const first = await view(request, slug);
  expect(first.html).toContain('No comments yet.');

  const r = await submit(request, comment(slug, { name: 'Ann', body: 'A <b>bold</b> $& claim\nsecond line' }));
  expect([r.status(), await r.json()]).toEqual([202, { ok: true, message: 'Thanks. Comments appear after Adnan approves them.' }]);
  const held = await view(request, slug);
  expect([held.cm ?? '1.0.0', held.html.includes('Comments (0)')], 'held comments change nothing').toEqual(['1.0.0', true]);
  await approveAll(request, id);
  const after = await view(request, slug);
  expect(after.cm).toBe('1.0.1');
  expect(after.html).toContain('Comments (1)');
  expect(after.html).toContain('A &lt;b&gt;bold&lt;/b&gt; $&amp; claim\nsecond line');

  const row = rowsFor(id)[0];
  const reply = await admin(request, 'POST', `/${row.id}/reply`, { body: 'Thank you', expected_version: row.version });
  expect(reply.status(), await reply.text()).toBe(201);
  expect((await view(request, slug)).html).toMatch(/<ol class="cm-replies"><li[^>]*><div class="cm-head"><bdi class="cm-name">Md Adnan Khalid<\/bdi><span class="cm-badge">Author<\/span>/);
});

test('refusals on the real runtime', async ({ request }) => {
  const { id, slug } = await post(request);
  const expectError = async (status: number, error: string, json: unknown, port = P, origin?: string | null) => {
    const r = await submit(request, json, port, origin);
    expect([r.status(), (await r.json()).error], JSON.stringify(json).slice(0, 120)).toEqual([status, error]);
  };
  await expectError(403, 'bad_origin', comment(slug), P, 'https://evil.example');
  await expectError(403, 'bad_origin', comment(slug), P, null);
  await expectError(422, 'invalid', comment(slug, { status: 'approved' }));
  await expectError(422, 'invalid', comment(slug, { name: 'Adnan' }));
  await expectError(413, 'too_large', comment(slug, { body: 'x'.repeat(17_000) }));
  await expectError(404, 'not_found', comment('no-such-post'));
  const draft = await post(request, { status: 'draft' });
  await expectError(404, 'not_found', comment(draft.slug));
  for (const token of ['fail', 'wronghost', 'wrongaction']) await expectError(403, 'challenge_failed', comment(slug, { token: `${token}-${uid('t')}` }));
  const once = comment(slug);
  expect((await submit(request, once)).status()).toBe(202);
  await expectError(403, 'challenge_failed', { ...once, body: 'again' });
  for (const token of ['http500', 'badjson']) await expectError(503, 'unavailable', comment(slug, { token: `${token}-x` }));
  await expectError(503, 'unavailable', comment(slug, { token: 'timeout-x' }));
  expect((await request.get(`${base(P)}/api/comments`)).status()).toBe(405);
  expect(rowsFor(id)).toHaveLength(1);
  // Nothing is configured on the other server.
  const other = await post(request, {}, NOKEY);
  await expectError(503, 'unavailable', comment(other.slug), NOKEY);
  expect((await view(request, other.slug, NOKEY)).html).not.toContain('class="cm"');
});

test('five an hour, also when they arrive together', async ({ request }) => {
  const { id, slug } = await post(request);
  const all = await Promise.all(Array.from({ length: 9 }, () => submit(request, comment(slug))));
  expect(all.map((r) => r.status()).sort()).toEqual([202, 202, 202, 202, 202, 429, 429, 429, 429]);
  expect(rowsFor(id)).toHaveLength(5);
});

test('admin API needs Access, also for reads', async ({ request }) => {
  for (const p of ['', '/pending', '/settings']) {
    expect((await request.get(`${base(PORTS.prod)}/api/admin/comments${p}`)).status()).toBe(401);
    expect((await request.get(`${base(PORTS.prod)}/api/admin/comments${p}`, { headers: jwtHeader() })).status()).toBe(200);
  }
  const r = await call(request, PORTS.prod, 'POST', '/api/admin/comments/bulk', { json: { action: 'approve', items: [] }, headers: jwtHeader(), origin: 'https://evil.example' });
  expect(r.status()).toBe(403);
});

// ---------------------------------------------------------------- browser

const STUB = `(() => {
  let o, n = 0;
  const give = () => setTimeout(() => o.callback('ok-' + Date.now() + '-' + (++n) + '-' + Math.random()), 150);
  window.turnstile = {
    render(el, opts) { o = opts; window.__ts = { opts, resets: 0 }; const d = document.createElement('div'); d.style.cssText = 'height:' + (opts.size === 'compact' ? 140 : 65) + 'px;border:1px dashed'; d.textContent = 'bot check (test stub)'; el.append(d); give(); return 'w1'; },
    reset() { window.__ts.resets++; give(); },
  };
})();`;

async function watch(page: Page) {
  const third: string[] = [];
  page.on('request', (r) => { if (!/^(http:\/\/localhost[:/]|data:|blob:)/.test(r.url())) third.push(r.url()); });
  await page.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: STUB }));
  await page.addInitScript(() => {
    (window as any).__cls = 0;
    new PerformanceObserver((l) => { for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) (window as any).__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  });
  return third;
}
const axe = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('the form: Turnstile only on touch, text kept on errors, sent and cleared', async ({ page, request }) => {
  const { id, slug } = await post(request);
  const third = await watch(page);
  await page.goto(`${base(P)}/blog/${slug}`);
  const button = page.getByRole('button', { name: 'Post comment' });
  await expect(button).toBeEnabled();
  await page.waitForLoadState('networkidle');
  expect(third, 'nothing from Cloudflare before the form is used').toEqual([]);

  await page.getByLabel('Name').click();
  await expect.poll(() => third).toEqual(['https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit']);
  await page.getByLabel('Name').fill('Admin');
  await page.getByLabel('Comment', { exact: true }).fill('From the browser');
  await button.click();
  const status = page.locator('.cm-status');
  await expect(status).toContainText('that name is reserved');
  await expect(page.getByLabel('Comment', { exact: true })).toHaveValue('From the browser');
  expect(await page.evaluate(() => [(window as any).__ts.resets, (window as any).__ts.opts.action, (window as any).__ts.opts.theme])).toEqual([1, 'comment', 'dark']);

  await page.getByLabel('Name').fill('Browser Reader');
  await button.click(); // possibly before the new token: it waits and sends
  await expect(status).toHaveText('Thanks. Comments appear after Adnan approves them.');
  await expect(page.getByLabel('Comment', { exact: true })).toHaveValue('');
  expect(rowsFor(id).map((r) => r.body)).toEqual(['From the browser']);
  expect(await page.evaluate(() => (window as any).__cls)).toBeLessThan(0.001);
});

for (const theme of ['dark', 'light'] as const) {
  test(`section: axe, 320px, no layout shift, a post without contents (${theme})`, async ({ page, request }) => {
    const { id, slug } = await post(request, theme === 'light' ? { html: '<p>short, no table of contents</p>' } : {});
    for (const [name, body] of [['Ann', 'A first comment.\nOn two lines.'], ['محمد', 'مرحبا بالجميع'], ['x'.repeat(60), `https://example.org/${'y'.repeat(300)}`]]) {
      expect((await submit(request, comment(slug, { name, body }))).status()).toBe(202);
    }
    await approveAll(request, id);
    const row = rowsFor(id)[0];
    await admin(request, 'POST', `/${row.id}/reply`, { body: 'Thanks for reading.', expected_version: row.version });
    await watch(page);
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    for (const [label, width, height] of [['desktop', 1280, 900], ['phone', 390, 844], ['narrow', 320, 700]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`${base(P)}/blog/${slug}#comments`);
      await page.waitForLoadState('networkidle');
      expect(await axe(page), label).toEqual([]);
      expect(await noOverflow(page), label).toBe(true);
      const top = () => page.locator('.cm-note').evaluate((n) => n.getBoundingClientRect().y + scrollY);
      const before = await top();
      await page.getByLabel('Name').focus();
      await expect(page.getByText('bot check (test stub)')).toBeVisible();
      expect(await top(), 'the widget fits its reserved space').toBeCloseTo(before, 0);
      expect(await noOverflow(page), label).toBe(true);
      expect(await page.evaluate(() => (window as any).__cls), label).toBeLessThan(0.001);
      const x = async (sel: string) => (await page.locator(sel).first().boundingBox())!.x;
      expect(await x('#comments'), 'the section sits in the article column').toBeCloseTo(await x('article.post h1'), 0);
      if (SHOTS && label !== 'narrow') await page.locator('#comments').screenshot({ path: path.join(SHOTS, `section-${label}-${theme}.png`) });
    }
  });
}

test('without JavaScript: the comments are readable and nothing can be sent', async ({ playwright, request }) => {
  const { id, slug } = await post(request);
  await submit(request, comment(slug, { body: 'readable without script' }));
  await approveAll(request, id);
  // Scripting off in the engine itself: Playwright's javaScriptEnabled option leaves <noscript> unparsed.
  const browser = await playwright.chromium.launch({ args: ['--blink-settings=scriptEnabled=false'] });
  try {
    const page = await browser.newPage();
    await page.goto(`${base(P)}/blog/${slug}`);
    await expect(page.getByText('readable without script')).toBeVisible();
    await expect(page.locator('noscript p')).toBeVisible();
    expect(await page.locator('noscript p').textContent()).toBe('Commenting needs JavaScript.');
    await expect(page.locator('.cm-form')).toBeHidden();
  } finally {
    await browser.close();
  }
});

test('admin tab: badge, approve, reply, edit, bulk, delete and the switches, by keyboard and axe clean', async ({ page, request }) => {
  withDb(P, (db) => db.exec('DELETE FROM comments'));
  const { slug } = await post(request);
  for (const name of ['One', 'Two', 'Three']) await submit(request, comment(slug, { name, body: `<img src=x onerror=alert(1)> ${name}` }));
  let dialogs = 0;
  page.on('dialog', (d) => { dialogs++; void d.dismiss(); });
  await page.goto(`${base(P)}/admin`);
  const tab = page.locator('#tab-comments');
  await expect(tab).toHaveText('Comments (3)');
  await tab.press('Enter');
  const item = (name: string) => page.locator('#comments-list li').filter({ has: page.locator('strong', { hasText: name }) });
  await expect(item('One')).toContainText('<img src=x onerror=alert(1)> One');
  expect(await page.locator('#view-comments img').count()).toBe(0);
  expect(await axe(page)).toEqual([]);

  await item('One').getByRole('button', { name: /^Reply to/ }).press('Enter');
  await page.getByLabel('Your reply to One').fill('Glad you liked it');
  await page.getByRole('button', { name: 'Publish reply' }).press('Enter');
  await expect(tab).toHaveText('Comments (2)');
  await page.getByRole('button', { name: /^Approved \(2\)/ }).press('Enter');
  await item('Md Adnan Khalid').getByRole('button', { name: /^Edit/ }).click();
  await page.getByLabel('Edit your reply').fill('Glad you liked it!');
  await page.getByRole('button', { name: 'Save reply' }).click();
  await expect(item('Md Adnan Khalid')).toContainText('Glad you liked it!');
  expect((await view(request, slug)).html).toContain('Glad you liked it!');

  await page.getByRole('button', { name: /^Pending \(2\)/ }).click();
  await expect(page.locator('#comments-list li')).toHaveCount(2);
  await page.getByLabel('Select all').press('Space');
  await page.getByRole('button', { name: 'Spam selected' }).click();
  await expect(tab).toHaveText('Comments (2 spam)'); // p27: spam is counted on the tab
  await page.getByRole('button', { name: /^Spam \(2\)/ }).click();
  await item('Two').getByRole('button', { name: /^Delete forever/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete forever' }).click();
  await expect(page.locator('#comments-list li')).toHaveCount(1);
  await item('Three').getByRole('button', { name: /^Restore/ }).click();
  await expect(tab).toHaveText('Comments (1)');

  await page.getByText('Close comments on single posts').click();
  await page.getByLabel(`Close comments on Comments ${slug}`).check();
  await expect.poll(async () => (await view(request, slug)).html.includes('Comments are closed.')).toBe(true);
  await page.getByLabel(`Close comments on Comments ${slug}`).uncheck();
  // The site-wide switch would close comments for every spec sharing this server, so its request is intercepted here
  // (its effect is covered by src/server/comments.check.ts).
  const sent: unknown[] = [];
  await page.route('**/api/admin/comments/settings', (r) => (r.request().method() === 'PUT' ? (sent.push(r.request().postDataJSON()), r.fulfill({ json: { ok: true } })) : r.continue()));
  await page.getByLabel('Accept new comments on the whole site').uncheck();
  await page.getByLabel('Accept new comments on the whole site').check();
  await expect.poll(() => sent).toEqual([{ enabled: false }, { enabled: true }]);
  expect(dialogs).toBe(0);

  await page.getByRole('button', { name: /^Pending \(1\)/ }).click();
  for (const theme of ['dark', 'light'] as const) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    for (const [label, width, height] of [['desktop', 1280, 900], ['phone', 390, 844], ['narrow', 320, 700]] as const) {
      await page.setViewportSize({ width, height });
      expect(await axe(page), `${label} ${theme}`).toEqual([]);
      expect(await page.evaluate(() => document.querySelector('#view-comments')!.scrollWidth <= document.documentElement.clientWidth), label).toBe(true);
      if (SHOTS && label !== 'narrow') await page.screenshot({ path: path.join(SHOTS, `tab-${label}-${theme}.png`), fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await expect(page.locator('#dashboard-comments')).toContainText('1 waiting for your approval');
});
