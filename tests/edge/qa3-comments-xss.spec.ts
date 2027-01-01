// Hostile comment names, bodies, replies, post titles and query strings, rendered in a real browser on the public post
// page and in the admin Comments tab: nothing runs, no element appears, the text is shown as it was stored.
import { expect, test, type Page } from '@playwright/test';
import { base } from './helpers.ts';
import { admin, body, forgetVisitors, insert, post, startComments, submit, view, type CommentServer } from './qa3-comments-server.ts';

let s: CommentServer;
test.beforeAll(async () => {
  s = await startComments();
});
test.afterAll(async () => {
  await s?.stop();
});

const PAYLOADS = [
  '<script>window.__x=1</script>',
  '<img src=x onerror="window.__x=2">',
  '"><svg/onload=window.__x=3>',
  '</p></li></ol></section><iframe srcdoc="x">',
  '</style><style>body{display:none}</style>',
  '</script><script>window.__x=4</script>',
  '</textarea></title></noscript><b>x</b>',
  "$& $' $` $1 $$",
  '%%HEAD%% %%TITLE%% %%DESC%% <!--POST-->',
  '<!-- <![CDATA[ --!> <plaintext>',
  '&lt;b&gt; &amp;amp; &#x3c;i&#x3e;',
  '{{7*7}} ${window.__x=5} javascript:window.__x=6',
  '\u202Egnp.exe\u2066 \u200Bz\u200Fw\u0000\u0007\uFEFF',
];
const ELEMENTS = ['script', 'style', 'img', 'svg', 'iframe', 'object', 'embed', 'plaintext', 'b', 'i', 'title', 'link', 'meta', 'base', 'form', 'textarea', '.cm a', '.cm-text *', '.cm-name *'];
const census = (page: Page) => page.evaluate((sel) => Object.fromEntries(sel.map((x) => [x, document.querySelectorAll(x).length])), ELEMENTS);

async function guard(page: Page) {
  const bad: string[] = [];
  page.on('dialog', (d) => { bad.push(`dialog ${d.message()}`); void d.dismiss(); });
  page.on('pageerror', (e) => bad.push(e.message));
  await page.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  return bad;
}
const ran = (page: Page) => page.evaluate(() => (window as any).__x ?? null);
const sameOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('public page: payloads are text, sent through the API or written straight to the table', async ({ page, request }) => {
  const clean = await post(request, s);
  insert(s, clean.id, 'approved', 'n', 'b');
  const hostile = await post(request, s);
  for (const [i, p] of PAYLOADS.entries()) {
    forgetVisitors(s);
    const r = await submit(request, s, body(hostile.slug, { name: `n${i} ${p}`.slice(0, 60), body: p }));
    expect(r.status(), p).toBe(202);
    insert(s, hostile.id, 'approved', `raw${i} ${p}`.replace(/\u0000/g, '').slice(0, 60), `raw ${p.replace(/\u0000/g, '')}`);
  }
  s.sql(`UPDATE comments SET status='approved' WHERE post_id=${hostile.id}`);
  s.sql(`UPDATE post_comment_state SET version=version+1 WHERE post_id=${hostile.id}`);
  const rows = s.all<{ id: number; name: string; body: string }>(`SELECT id,name,body FROM comments WHERE post_id=${hostile.id}`);
  expect(rows.length).toBe(PAYLOADS.length * 2);

  const bad = await guard(page);
  await page.goto(`${base(s.port)}/blog/${clean.slug}`);
  const want = await census(page);
  await page.goto(`${base(s.port)}/blog/${hostile.slug}`);
  await expect(page.locator('.cm-item')).toHaveCount(rows.length);
  expect(await census(page)).toEqual(want);
  const shown = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.cm-item')].map((li) => [li.id, [li.querySelector('.cm-name')!.textContent, li.querySelector('.cm-text')!.textContent]])));
  for (const r of rows) {
    // The HTML parser turns CR and NUL into something else; neither can be stored through the API.
    expect(shown[`comment-${r.id}`], JSON.stringify(r)).toEqual([r.name, r.body]);
  }
  await page.waitForTimeout(300);
  expect([await ran(page), bad]).toEqual([null, []]);
  // Invisible and control characters sent through the API never reach the table.
  const api = s.all<{ body: string }>(`SELECT body FROM comments WHERE post_id=${hostile.id} AND body NOT LIKE 'raw %'`);
  for (const r of api) expect(r.body).not.toMatch(/[\u0000-\u0008\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/);
});

test('public page: a hostile owner reply sent through the API is text', async ({ page, request }) => {
  const clean = await post(request, s);
  insert(s, clean.id, 'approved', 'owner', 'b', insert(s, clean.id, 'approved', 'n', 'b'));
  const hostile = await post(request, s);
  const top = insert(s, hostile.id, 'approved', 'n', 'b');
  const sent = PAYLOADS.join('\n').replace(/\u0000/g, '');
  expect((await admin(request, s, 'POST', `/${top}/reply`, { body: sent, expected_version: 1 })).status()).toBe(201);
  const [row] = s.all<{ id: number; body: string }>(`SELECT id,body FROM comments WHERE parent_id=${top}`);
  expect(row.body).toContain('<script>window.__x=1</script>');

  const bad = await guard(page);
  await page.goto(`${base(s.port)}/blog/${clean.slug}`);
  const want = await census(page);
  await page.goto(`${base(s.port)}/blog/${hostile.slug}`);
  await expect(page.locator('.cm-replies .cm-item')).toHaveCount(1);
  expect(await census(page)).toEqual(want);
  expect(await page.locator(`#comment-${row.id} .cm-text`).textContent()).toBe(row.body);
  await page.waitForTimeout(300);
  expect([await ran(page), bad]).toEqual([null, []]);
});

test('public page: hostile query strings, fragments, preview tokens and slugs', async ({ page, request }) => {
  const p = await post(request, s);
  insert(s, p.id, 'approved', 'n', 'visible comment');
  const bad = await guard(page);
  const x = encodeURIComponent('"><script>window.__x=1</script><img src=x onerror=window.__x=2>');
  for (const path of [`/blog/${p.slug}?q=${x}&c=${x}#comments`, `/blog/${p.slug}?preview=${x}`, `/blog/${p.slug}#${x}`, `/blog/${x}`, `/blog?q=${x}`, `/blog?tag=${x}&page=${x}`]) {
    await page.goto(`${base(s.port)}${path}`);
    await page.waitForLoadState('load');
    expect(await ran(page), path).toBeNull();
    expect(await page.locator('img[src=x]').count(), path).toBe(0);
  }
  expect(bad).toEqual([]);
  for (const slug of ['<script>', '../x', `${p.slug}'--`, `${p.slug} `, p.slug.toUpperCase(), '%00']) {
    const r = await submit(request, s, body(slug));
    expect([r.status(), (await r.json()).error], slug).toEqual([422, 'invalid']);
  }
});

test('320 px: unbroken text, joined marks and right-to-left text do not widen the public page', async ({ page, request }) => {
  const p = await post(request, s);
  insert(s, p.id, 'approved', 'W'.repeat(60), 'M'.repeat(2000));
  const top = insert(s, p.id, 'approved', '\u0645'.repeat(60), `\u202E${'\u05D0'.repeat(1900)}`);
  insert(s, p.id, 'approved', 'owner', `https://x.example/${'a'.repeat(1900)}`, top);
  insert(s, p.id, 'approved', 'z' + '\u0301'.repeat(59), 'z' + '\u0301\u0327'.repeat(999));
  insert(s, p.id, 'approved', '\u{1F468}\u200D\u{1F469}'.repeat(15), '\uFDFD'.repeat(2000));
  await guard(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`${base(s.port)}/blog/${p.slug}`);
  await expect(page.locator('.cm-item')).toHaveCount(5);
  expect(await sameOverflow(page)).toBeLessThanOrEqual(0);
  // The items clip their overflow, so look inside them too.
  const clipped = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.cm-item, .cm-text, .cm-name')]
      .filter((n) =>
        n.classList.contains('cm-name')
          ? n.getBoundingClientRect().right > n.parentElement!.getBoundingClientRect().right + 1 || n.getBoundingClientRect().left < n.parentElement!.getBoundingClientRect().left - 1
          : n.scrollWidth > n.clientWidth + 1,
      )
      .map((n) => `${n.className} ${n.closest('.cm-item')!.id} ${n.scrollWidth}/${n.clientWidth}`),
  );
  expect(clipped).toEqual([]);
});

test('admin tab: hostile names, bodies, replies and post titles are text in every list', async ({ page, request }) => {
  s.sql('DELETE FROM comments');
  const title = '</title></script><img src=x onerror=window.__x=7> %%HEAD%% $& $\'';
  const p = await post(request, s, { title });
  const view0 = await view(request, s, `/blog/${p.slug}`);
  expect(view0.text).not.toContain('<img src=x');
  const statuses = ['pending', 'approved', 'spam', 'trash'];
  for (const [i, pay] of PAYLOADS.entries()) {
    const text = pay.replace(/\u0000/g, '');
    insert(s, p.id, statuses[i % 4], `n${i} ${text}`.slice(0, 60), text);
  }
  const top = insert(s, p.id, 'approved', '<img src=x onerror=1>', 'top');
  const reply = await admin(request, s, 'POST', `/${top}/reply`, { body: PAYLOADS.join('\n').replace(/\u0000/g, ''), expected_version: 1 });
  expect(reply.status()).toBe(201);
  const rows = s.all<{ id: number; status: string; body: string }>('SELECT id,status,body FROM comments');

  const bad = await guard(page);
  await page.goto(`${base(s.port)}/admin`);
  await page.locator('#tab-comments').click();
  for (const status of statuses) {
    await page.locator(`#comments-filter-${status}`).click();
    const want = rows.filter((r) => r.status === status);
    await expect(page.locator('#comments-list li.citem')).toHaveCount(want.length);
    for (const r of want) expect(await page.locator(`li.citem[data-id="${r.id}"] .cbody`).textContent()).toBe(r.body);
    expect(await page.locator('#view-comments :is(img,script,style,iframe,svg,b,object)').count(), status).toBe(0);
    await expect(page.locator('#comments-list .cmeta a').first()).toHaveText(title);
  }
  await page.locator('#comments-filter-approved').click();
  await page.getByRole('button', { name: /^Reply to comment/ }).first().click();
  await page.getByText('Close comments on single posts').click();
  await page.getByLabel(`Close comments on ${title}`).check();
  await expect.poll(() => s.all(`SELECT closed FROM post_comment_state WHERE post_id=${p.id}`)).toEqual([{ closed: 1 }]);
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.waitForTimeout(500);
  expect(await page.locator('img[src=x]').count()).toBe(0);
  expect([await ran(page), bad]).toEqual([null, []]);
});

test('admin tab at 320 px: unbroken names, bodies and post titles stay inside the page', async ({ page, request }) => {
  s.sql('DELETE FROM comments');
  const p = await post(request, s, { title: 'T'.repeat(150) });
  insert(s, p.id, 'pending', 'W'.repeat(60), 'M'.repeat(2000));
  await guard(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`${base(s.port)}/admin`);
  await page.locator('#tab-comments').click();
  await expect(page.locator('#comments-list li.citem')).toHaveCount(1);
  await page.getByText('Close comments on single posts').click();
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll('#view-comments *')].filter((n) => n.getBoundingClientRect().right > document.documentElement.clientWidth + 1).map((n) => `${n.tagName}.${n.className}`).slice(0, 5),
  );
  expect(wide).toEqual([]);
});
