// Unknown paths on wrangler pages dev: status 404 with the site's own page.
import { expect, test } from '@playwright/test';
import { PORTS, base } from './helpers.ts';

const P = PORTS.homePlain;

for (const p of ['/nope', '/a/b/c', '/_astro/nope-p27.js', '/_astro/nope-p27.css', '/api/nope-p27', '/projects/nope.pdf']) {
  test(`${p} is a 404 with the site's page`, async ({ request }) => {
    const r = await request.get(`${base(P)}${p}`);
    expect(r.status()).toBe(404);
    const body = await r.text();
    expect(body).toContain('Page not found');
    expect(body).toContain('noindex');
    expect(body).not.toContain('rel="canonical"');
  });
}

test('real paths still answer', async ({ request }) => {
  for (const p of ['/', '/blog', '/resume.pdf', '/covers/how-to-train-your-model.webp', '/rss.xml']) expect((await request.get(`${base(P)}${p}`)).status(), p).toBe(200);
});

for (const width of [390, 1440]) test(`the 404 page at ${width}px: home and blog links, theme and résumé buttons`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base(P)}/nope`);
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Home page' })).toHaveAttribute('href', '/');
  await expect(page.getByRole('link', { name: 'Blog', exact: true })).toHaveAttribute('href', '/blog');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.locator('#themeBtn').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  // headless Chromium downloads the PDF instead of showing it, so the request is the proof
  const pdf = page.waitForRequest((r) => r.url() === `${base(P)}/resume.pdf`);
  await page.locator('#cvBtn').click();
  await pdf;
  expect(errors).toEqual([]);
});

test('the blog list has the section links on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base(P)}/blog`);
  await expect(page.locator('nav .links > a')).toHaveText(['about', 'projects', 'blog', 'contact']);
  for (const a of await page.locator('nav .links > a').all()) expect((await a.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});
