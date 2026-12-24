// QA: hostile input typed into the real admin UI -> real pipeline -> save -> every public surface stays inert.
import { expect, test, type Page } from '@playwright/test';
import { HOSTILE_FIELDS as H, HOSTILE_MD, P, assertInert, base, call, peek, trackDialogs, uid, get, textOf } from './qa-helpers.ts';
import { md, openAdmin, status } from './editor-helpers.ts';
import { parseXml } from './blog-helpers.ts';
import { JSDOM } from 'jsdom';

async function fillCommon(page: Page, slug: string, title: string, body: string) {
  await page.getByLabel('Title').fill(title);
  await page.locator('#fSlug').fill(slug);
  await md(page).fill(body);
  await page.locator('#fExcerpt').fill(H.excerpt);
  await page.locator('#fTags').fill(H.tag);
  await page.locator('#fSeries').fill(H.series);
  await page.locator('#fPart').fill('1');
  if (!(await page.locator('#authorNew').getAttribute('open'))) await page.locator('#authorNew summary').click();
  await page.locator('#naName').fill(H.author);
  await page.locator('#naUrl').fill(H.social);
  await page.locator('#naSave').click();
  await expect(status(page)).toContainText('Saved the new author');
}

async function publish(page: Page) {
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(status(page)).toContainText('Published');
}

test.describe('qa: hostile content through the whole chain', () => {
  test('own post: hostile markdown + every metadata field is inert on /blog/<slug>, /blog, ?tag=, ?q=, RSS, sitemap', async ({ page, request }) => {
    const seen = trackDialogs(page);
    const slug = uid('xss');
    await openAdmin(page);
    await fillCommon(page, slug, H.title, HOSTILE_MD);
    await publish(page);
    expect(seen.dialogs, 'admin preview must not pop dialogs').toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __pwn?: unknown }).__pwn)).toBeUndefined();

    // what was stored is clean and passes the server's own check (it was accepted by the API)
    const stored = peek<{ html: string; status: string }>(P, 'SELECT html,status FROM posts WHERE slug=?', slug)[0];
    expect(stored.status).toBe('published');
    expect(stored.html).toContain('QASAFE');
    const dom = new JSDOM(`<body>${stored.html}</body>`).window.document;
    expect(dom.querySelectorAll('script,iframe,object,embed').length).toBe(0);
    for (const el of dom.querySelectorAll('*')) for (const a of el.getAttributeNames()) {
      expect(a, `${el.tagName} attribute`).not.toMatch(/^on/i);
      if (['href', 'src', 'xlink:href', 'action', 'formaction'].includes(a)) expect(el.getAttribute(a)!.replace(/\s/g, ''), `${el.tagName}[${a}]`).not.toMatch(/^(javascript|vbscript|data):/i);
    }

    const pub = await page.context().newPage();
    const seen2 = trackDialogs(pub);
    const tagQ = encodeURIComponent(H.tag.toLowerCase());
    for (const u of [`/blog/${slug}`, `/blog?tag=${encodeURIComponent(H.tag)}`, `/blog?q=${slug.slice(0, 6)}`, `/blog?q=QASAFE`, `/blog?page=1`, `/blog?tag=${tagQ}`]) {
      await expect.poll(async () => (await textOf(request, u)).length).toBeGreaterThan(0);
      const src = await assertInert(pub, `${base(P)}${u}`, seen2);
      // raw source never carries the unescaped payloads
      expect(src, u).not.toContain('<img src=x onerror');
      expect(src, u).not.toContain('<svg onload');
      expect(src, u).not.toContain('<script>window.__pwn');
      expect(src, u).not.toContain('"><script>window');
      expect(src, u).not.toContain('<b onmouseover');
    }
    // the post page really rendered the hostile metadata, as text
    const post = await textOf(request, `/blog/${slug}`);
    expect(post).toContain('&lt;img src=x onerror=window.__pwn=1&gt;');
    expect(post).toContain('QASAFE');
    // author link: href is the hostile https URL, attribute-escaped (no break-out), rel safe if target blank
    await pub.goto(`${base(P)}/blog/${slug}`);
    const hrefs = await pub.$$eval('a[href^="https://evil.example"]', (as) => as.map((a) => ({ href: a.getAttribute('href'), attrs: a.getAttributeNames() })));
    for (const h of hrefs) expect(h.attrs.filter((n) => /^on/i.test(n))).toEqual([]);
    await expect(pub.locator('.post-body, article').first()).toBeVisible();

    // RSS: strict XML, hostile title is data not markup
    const rssTxt = await textOf(request, '/rss.xml');
    const doc = parseXml(rssTxt);
    const item = [...doc.querySelectorAll('item')].find((i) => i.querySelector('link')!.textContent!.endsWith(`/${slug}`))!;
    expect(item, 'post in feed').toBeTruthy();
    expect(item.querySelector('title')!.textContent).toBe(H.title);
    expect(item.getElementsByTagName('dc:creator')[0].textContent).toBe(H.author);
    expect(item.querySelector('category')!.textContent).toBe(H.tag);
    expect(doc.querySelectorAll('script, img, svg, iframe').length).toBe(0);
    for (const it of doc.querySelectorAll('item')) expect(it.querySelector('link')!.textContent).toMatch(/^https:\/\//);
    // sitemap: well formed, slug only
    const sm = parseXml(await textOf(request, '/sitemap.xml'));
    expect([...sm.querySelectorAll('loc')].map((l) => l.textContent)).toContain(`https://adnankhalid.pages.dev/blog/${slug}`);
    await pub.close();
  });

  test('reference post: hostile ref_source/ref_url/title escaped on card, post page, RSS', async ({ page, request }) => {
    const seen = trackDialogs(page);
    const slug = uid('xref');
    await openAdmin(page);
    await fillCommon(page, slug, H.title, 'Reference body QAREF.');
    await page.locator('#fKind').selectOption('reference');
    await page.locator('#fRefUrl').fill(H.refUrl);
    await page.locator('#fRefSource').fill(H.refSource);
    await publish(page);
    const r = peek<{ kind: string; ref_url: string }>(P, 'SELECT kind,ref_url FROM posts WHERE slug=?', slug)[0];
    expect(r.kind).toBe('reference');
    const pub = await page.context().newPage();
    const seen2 = trackDialogs(pub);
    for (const u of [`/blog/${slug}`, `/blog?tag=${encodeURIComponent(H.tag)}`]) {
      await expect.poll(async () => (await textOf(request, u)).includes(slug) || u.includes('tag')).toBe(true);
      const src = await assertInert(pub, `${base(P)}${u}`, seen2);
      for (const needle of ['"><script>window', '"><img src=x']) expect(src.indexOf(needle) < 0 ? '' : src.slice(Math.max(0, src.indexOf(needle) - 120), src.indexOf(needle) + 120), `${u} ${needle}`).toBe('');
    }
    // the card link (if any) points to the ref url with escaped quotes
    await pub.goto(`${base(P)}/blog?tag=${encodeURIComponent(H.tag)}`);
    const out = await pub.$$eval('a[href^="https://example.com/r"]', (as) => as.map((a) => a.getAttribute('href')));
    for (const h of out) expect(h).toBe(H.refUrl);
    const doc = parseXml(await textOf(request, '/rss.xml'));
    expect(doc.documentElement.tagName).toBe('rss');
    expect(seen.dialogs).toEqual([]);
    await pub.close();
  });

  test('negative: markdown that the pipeline cannot make safe never reaches storage (API shows unsafe_html)', async ({ request }) => {
    // the same bytes the browser would otherwise store, sent without the pipeline
    const r = await call(request, P, 'POST', '/api/admin/posts', { json: { title: 't', slug: uid('raw'), markdown: HOSTILE_MD, html: HOSTILE_MD } });
    expect(r.status()).toBe(422);
    expect((await r.json()).error).toBe('unsafe_html');
    expect((await get(request, '/blog')).status()).toBe(200);
  });
});
