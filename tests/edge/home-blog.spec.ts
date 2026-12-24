import { expect, test, type Page } from '@playwright/test';
import { PORTS, base, createPost, uid } from './helpers.ts';

const P = PORTS.devR2;
const cardOuter = (page: Page) => page.evaluate(() => document.querySelector('#blog a.bcard:not(.dyn)')!.outerHTML);
const blogHtml = (page: Page) => page.evaluate(() => document.getElementById('blog')!.outerHTML);
const startCls = (page: Page) =>
  page.addInitScript(() => {
    (window as unknown as { __cls: number }).__cls = 0;
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean }>) if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value;
    }).observe({ type: 'layout-shift', buffered: true });
  });
const cls = (page: Page) => page.evaluate(() => (window as unknown as { __cls: number }).__cls);
/** Scroll to where the blog section is ~1200px below the viewport top: inside the IO margin, not yet visible. */
const approach = (page: Page) => page.evaluate(() => scrollTo(0, document.getElementById('blog')!.getBoundingClientRect().top + scrollY - 1200));
const arrive = (page: Page) => page.evaluate(() => document.getElementById('blog')!.scrollIntoView({ block: 'start' }));

test.describe('home blog list', () => {
  test('codingclub card is unchanged; real posts appear below it; no console errors', async ({ page, request }) => {
    await createPost(request, P, { status: 'published', title: `Home ${uid()}` });
    const errs: string[] = [];
    page.on('pageerror', (e) => errs.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await page.goto(`${base(P)}/`);
    const before = await cardOuter(page);
    expect(before).toContain('codingclub');
    await approach(page);
    await expect(page.locator('#blog .blist a.bcard.dyn').first()).toBeAttached();
    await arrive(page);
    await expect(page.locator('#blog .blist a.bcard.dyn').first()).toBeVisible();
    expect(await page.locator('#blog .blist a.bcard.dyn').count()).toBeGreaterThanOrEqual(1);
    expect(await cardOuter(page)).toBe(before);
    expect(await page.locator('#blog .blist a.blist-all').getAttribute('href')).toBe('/blog');
    expect(errs).toEqual([]);
  });

  test('a crafted list renders safely (text only), reference opens out with rel=noopener', async ({ page }) => {
    await page.route('**/api/blog/posts', (r) =>
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify([
          { slug: 'a-b', title: '<img src=x onerror=alert(1)>T1', excerpt: '<b>ex</b>', kind: 'post', ref_url: null, ref_source: null, publish_at: 1798076164324, cover_url: null },
          { slug: 'r', title: 'Ref', excerpt: '', kind: 'reference', ref_url: 'https://example.org/x', ref_source: 'example.org', publish_at: 1798076164324, cover_url: null },
          { slug: 'bad', title: 'Bad ref', excerpt: '', kind: 'reference', ref_url: 'javascript:alert(1)', ref_source: null, publish_at: null, cover_url: null },
        ]),
      }),
    );
    await page.goto(`${base(P)}/`);
    await approach(page);
    await expect(page.locator('#blog .blist a.bcard.dyn').first()).toBeAttached();
    await arrive(page);
    const cards = page.locator('#blog .blist a.bcard.dyn');
    await expect(cards).toHaveCount(3);
    expect(await page.locator('#blog img[onerror]').count()).toBe(0);
    await expect(cards.nth(0).locator('h3')).toHaveText('<img src=x onerror=alert(1)>T1');
    await expect(cards.nth(0)).toHaveAttribute('href', '/blog/a-b');
    await expect(cards.nth(1)).toHaveAttribute('rel', 'noopener');
    await expect(cards.nth(1)).toHaveAttribute('href', 'https://example.org/x');
    await expect(cards.nth(2)).toHaveAttribute('href', '/blog/bad');
  });

  test('empty list, failed fetch and thrown fetch leave the blog section untouched (no DOM change, CLS 0)', async ({ page }) => {
    for (const mode of ['empty', 'fail', 'junk'] as const) {
      await page.unroute('**/api/blog/posts').catch(() => {});
      await page.route('**/api/blog/posts', (r) => (mode === 'empty' ? r.fulfill({ contentType: 'application/json', body: '[]' }) : mode === 'junk' ? r.fulfill({ body: 'not json' }) : r.abort()));
      await startCls(page);
      await page.goto(`${base(P)}/`);
      const before = await blogHtml(page);
      await approach(page);
      await page.waitForTimeout(500);
      await arrive(page);
      await page.waitForTimeout(500);
      expect(await blogHtml(page), mode).toBe(before);
      expect(await page.evaluate(() => document.getElementById('blog')!.getAttribute('style')), mode).toBeNull();
      expect(await cls(page), mode).toBe(0);
    }
  });

  test('landing on /#blog with posts present: CLS stays 0 while the list is added', async ({ page, request }) => {
    await createPost(request, P, { status: 'published' });
    await startCls(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`${base(P)}/#blog`);
    await page.waitForTimeout(1200);
    for (let i = 0; i < 8; i++) {
      await page.evaluate(() => scrollBy(0, 120));
      await page.waitForTimeout(150);
    }
    expect(await cls(page)).toBe(0);
    // the list may wait while blog and contact are both on screen; once scrolled away it arrives (still CLS 0)
    await page.evaluate(() => scrollTo(0, 0));
    await expect(page.locator('#blog .blist a.bcard.dyn').first()).toBeAttached();
    await page.waitForTimeout(500);
    expect(await cls(page)).toBe(0);
  });

  test('static preview server answers the list URL with an empty 200 (no console error on the static home)', async ({ request }) => {
    const r = await request.get(`http://localhost:${process.env.PW_PORT ?? 4399}/api/blog/posts`);
    expect(r.status()).toBe(200);
    expect(await r.json()).toEqual([]);
  });
});
