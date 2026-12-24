import { expect, test } from '@playwright/test';
import { createPost, uid } from './helpers.ts';
import { HOSTILE, P, createAuthor, get, parseXml, text } from './blog-helpers.ts';

test.describe('rss and sitemap', () => {
  test('RSS 2.0 is well-formed with required channel and item fields, absolute links, published only', async ({ request }) => {
    const aid = await createAuthor(request, 'Feed Author');
    const pub = await createPost(request, P, { status: 'published', title: `Pub \u0001 ${HOSTILE}`, tags: ['rssx'], authors: [aid], excerpt: 'Feed excerpt' });
    const draft = await createPost(request, P, { title: 'Hidden draft' });
    const future = await createPost(request, P, { status: 'scheduled', publish_at: Date.now() + 3_600_000 });
    const r = await get(request, '/rss.xml');
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toContain('application/rss+xml');
    const body = await r.text();
    const doc = parseXml(body);
    const rss = doc.documentElement;
    expect(rss.tagName).toBe('rss');
    expect(rss.getAttribute('version')).toBe('2.0');
    const ch = rss.querySelector('channel')!;
    for (const t of ['title', 'link', 'description', 'lastBuildDate']) expect(ch.querySelector(`:scope > ${t}`)?.textContent, t).toBeTruthy();
    expect(ch.querySelector(':scope > link')!.textContent).toMatch(/^https:\/\//);
    const items = [...ch.querySelectorAll('item')];
    expect(items.length).toBeGreaterThan(0);
    for (const it of items) {
      for (const t of ['title', 'link', 'guid', 'pubDate', 'description']) expect(it.querySelector(t)?.textContent, t).toBeTruthy();
      expect(it.querySelector('link')!.textContent).toMatch(/^https:\/\/adnankhalid\.pages\.dev\/blog\/[a-z0-9-]+$/);
      expect(it.querySelector('pubDate')!.textContent).toMatch(/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/);
    }
    const mine = items.find((i) => i.querySelector('link')!.textContent!.endsWith(`/${pub.slug}`))!;
    expect(mine).toBeTruthy();
    expect(mine.querySelector('title')!.textContent).toContain(HOSTILE);
    expect(mine.querySelector('category')!.textContent).toBe('rssx');
    expect(mine.getElementsByTagName('dc:creator')[0].textContent).toBe('Feed Author');
    expect(body).not.toContain(draft.slug);
    expect(body).not.toContain(future.slug);
    expect(body).not.toContain('\u0001');
  });

  test('sitemap lists /, /blog and live posts only; robots.txt points to it', async ({ request }) => {
    const pub = await createPost(request, P, { status: 'published' });
    const draft = await createPost(request, P, {});
    const r = await get(request, '/sitemap.xml');
    expect(r.headers()['content-type']).toContain('xml');
    const body = await r.text();
    const locs = [...parseXml(body).querySelectorAll('loc')].map((l) => l.textContent);
    expect(locs).toContain('https://adnankhalid.pages.dev/');
    expect(locs).toContain('https://adnankhalid.pages.dev/blog');
    expect(locs).toContain(`https://adnankhalid.pages.dev/blog/${pub.slug}`);
    expect(body).not.toContain(draft.slug);
    expect(await text(request, '/robots.txt')).toContain('Sitemap: https://adnankhalid.pages.dev/sitemap.xml');
  });

  test('feed is cached per content/due signature', async ({ request }) => {
    const a = await get(request, '/rss.xml');
    await expect.poll(async () => (await get(request, '/rss.xml')).headers()['x-cache']).toBe('HIT');
    const slug = uid('f');
    await createPost(request, P, { slug, status: 'published' });
    const b = await get(request, '/rss.xml');
    expect(b.headers()['x-cache-key']).not.toBe(a.headers()['x-cache-key']);
    expect(await b.text()).toContain(`/blog/${slug}`);
  });
});
