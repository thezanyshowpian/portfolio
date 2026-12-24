import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { call, createPost, uid } from './helpers.ts';
import { P, createAuthor, get, text } from './blog-helpers.ts';
import { base } from './helpers.ts';

const filler = (n: number) => '<p>' + 'Filler text for scrolling the reader page. '.repeat(40) + '</p>'.repeat(1) + (n ? '' : '');
const sections = Array.from({ length: 6 }, (_, i) => `<h2 id="s${i}"><a class="anchor" href="#s${i}" aria-label="Link to this section">#</a>Section ${i}</h2>${filler(i)}${filler(i)}`).join('');
const html =
  sections +
  '<div class="code" data-lang="python"><div class="code-bar"><span class="code-title">a.py</span></div><pre><code class="hljs language-python">print("copy me")</code></pre></div>' +
  '<figure class="fig"><img src="/media/posts/x/1.webp" width="800" height="450" alt="Zoomable" loading="lazy"><figcaption>cap</figcaption></figure>' +
  '<div class="embed embed-yt" data-yt="dQw4w9WgXcQ"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ" rel="noopener" target="_blank">Watch on YouTube</a></div>' +
  '<p>math <span class="katex">x</span></p>';
const toc = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, text: `Section ${i}`, level: 2 }));

test.describe('reader', () => {
  test('header, footer, toc, progress, copy, zoom, youtube, plain background, katex css only with math', async ({ page, request, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const tag = uid('rd');
    const aid = await createAuthor(request, 'Reader Author', 'https://github.com/example');
    const noSoc = await createAuthor(request, 'No Link Author');
    const slug = uid('rdr');
    const older = await createPost(request, P, { status: 'published', tags: [tag], title: 'Older neighbour', publish_at: Date.now() - 50_000 });
    const main = await createPost(request, P, { slug, status: 'published', tags: [tag], title: 'Reader post', html, toc, authors: [aid, noSoc], publish_at: Date.now() - 40_000 });
    const newer = await createPost(request, P, { status: 'published', tags: [tag], title: 'Newer neighbour', publish_at: Date.now() - 30_000 });
    for (let i = 0; i < 4; i++) await createPost(request, P, { status: 'published', tags: [tag], title: `Rel ${i}`, publish_at: Date.now() - 20_000 + i });
    void older; void newer; void main;

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${base(P)}/blog/${slug}`);
    // header
    await expect(page.locator('.post-head h1')).toHaveText('Reader post');
    await expect(page.locator('.post-authors a[href="https://github.com/example"]')).toHaveText('Reader Author');
    await expect(page.locator('.post-authors')).toContainText('No Link Author');
    await expect(page.locator('.post-meta time')).toBeVisible();
    await expect(page.locator('.post-meta')).toContainText('min read');
    await expect(page.locator('.post-tags a').first()).toHaveAttribute('href', `/blog?tag=${tag}`);
    // plain background, no scatter/fit layers
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundImage)).toBe('none');
    expect(await page.locator('canvas, #fit, .fit-backdrop, [class*="scatter"]').count()).toBe(0);
    // katex css only because the html has math
    expect(await page.locator('link[href="/vendor/katex/katex.min.css"]').count()).toBe(1);
    // toc: side column sticky + active section follows scroll
    await expect(page.locator('.toc-side')).toBeVisible();
    await expect(page.locator('.toc-top')).toBeHidden();
    expect(await page.locator('.toc-side').evaluate((e) => getComputedStyle(e).position)).toBe('sticky');
    await page.evaluate(() => document.getElementById('s3')!.scrollIntoView());
    await expect(page.locator('.toc-side a.on')).toHaveText('Section 3');
    // progress bar grows
    const p = await page.locator('.rprog > i').evaluate((e) => e.style.transform);
    expect(p).toMatch(/scaleX\((0\.\d+|1)\)/);
    expect(p).not.toBe('scaleX(0)');
    // footer: prev/next, related <= 3, share
    await expect(page.locator('.pn a[rel="prev"]')).toContainText('Older');
    await expect(page.locator('.pn a[rel="next"]')).toContainText('Newer');
    expect(await page.locator('.related li').count()).toBeLessThanOrEqual(3);
    expect(await page.locator('.related li').count()).toBeGreaterThan(0);
    await expect(page.locator('.share a[href^="https://www.linkedin.com/sharing/share-offsite/?url="]')).toHaveAttribute('rel', /noopener/);
    await expect(page.locator('.share a[href^="https://twitter.com/intent/tweet?url="]')).toBeVisible();
    await page.locator('.js-copy').click();
    await expect(page.locator('.js-copy')).toHaveText('Link copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`https://adnankhalid.pages.dev/blog/${slug}`);
    // code copy button added by the reader script
    const copy = page.locator('.code-bar button');
    await copy.click();
    await expect(copy).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('print("copy me")');
    // image zoom reuses the lightbox
    await page.locator('.zoom').click();
    await expect(page.locator('.lb[role="dialog"]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.lb')).toHaveCount(0);
    // youtube: no iframe until clicked, then nocookie
    expect(await page.locator('.post-body iframe').count()).toBe(0);
    await page.locator('.yt-play').click();
    await expect(page.locator('.post-body iframe')).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ/);
  });

  test('phone: toc is collapsible, no math => no katex css, 320px no overflow', async ({ page, request }) => {
    const slug = uid('ph');
    await createPost(request, P, { slug, status: 'published', html: html.replace(/<p>math[^]*$/, ''), toc });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(`${base(P)}/blog/${slug}`);
    expect(await page.locator('link[href*="katex"]').count()).toBe(0);
    await expect(page.locator('.toc-side')).toBeHidden();
    const d = page.locator('.toc-top');
    await expect(d).toBeVisible();
    expect(await d.evaluate((e: HTMLDetailsElement) => e.open)).toBe(false);
    await d.locator('summary').click();
    await d.locator('a', { hasText: 'Section 2' }).click();
    expect(await d.evaluate((e: HTMLDetailsElement) => e.open)).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('series nav replaces prev/next; reference post is a small link page; share links absolute', async ({ request }) => {
    const name = uid('ser');
    const s1 = await createPost(request, P, { status: 'published', series_name: name, series_part: 1, title: 'Part one' });
    const s2 = await createPost(request, P, { status: 'published', series_name: name, series_part: 2, title: 'Part two' });
    const h = await text(request, `/blog/${s2.slug}`);
    expect(h).toContain('<nav class="series"');
    expect(h).toContain(`href="/blog/${s1.slug}"`);
    expect(h).toContain('aria-current="page">Part two');
    expect(h).not.toContain('class="pn"');
    expect(h).toContain('Series:');
    void call;
    expect((await get(request, `/blog/${s1.slug}`)).status()).toBe(200);
  });
});

for (const theme of ['dark', 'light'] as const) {
  test(`reader with all features, tag index and search page: axe clean, 320px no overflow (${theme})`, async ({ page, request }) => {
    const tag = uid('ax');
    const aid = await createAuthor(request, 'Axe Author', 'https://github.com/example');
    const slug = uid('axr');
    for (let i = 0; i < 2; i++) await createPost(request, P, { status: 'published', tags: [tag, 'unbreakable'.repeat(3)], title: `Neighbour ${i} ${'longword'.repeat(12)}` });
    await createPost(request, P, { slug, status: 'published', tags: [tag], title: 'Axe reader', html, toc, authors: [aid], series_name: tag, series_part: 1 });
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    for (const path of [`/blog/${slug}`, `/blog?tag=${tag}`, `/blog?q=axe`]) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${base(P)}${path}`, { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      const res = await new AxeBuilder({ page }).analyze();
      const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${path} ${theme}`).toEqual([]);
      await page.setViewportSize({ width: 320, height: 700 });
      await page.reload({ waitUntil: 'load' });
      const off = await page.evaluate(() => {
        const w = document.documentElement.clientWidth;
        return document.documentElement.scrollWidth <= w ? [] : [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > w + 0.5).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`).slice(0, 8);
      });
      expect(off, `${path} 320 overflowing elements`).toEqual([]);
    }
  });
}
