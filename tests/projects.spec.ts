import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const titles = ['Voice for How India Talks', 'Systematic Alpha Engine', 'Neural World Model', 'CVM++', 'This portfolio'];
const card = (page: import('@playwright/test').Page, t: string) => page.locator('#projects .pcard', { has: page.locator('h3', { hasText: t }) });

const expandAll = async (page: import('@playwright/test').Page) => {
  const t = page.locator('#pmore-toggle');
  if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click();
};

test('five cards in order (three visible first), no stale text', async ({ page }) => {
  await page.goto('/');
  const h = await page.locator('#projects .pcard h3').allTextContents();
  expect(h).toEqual(titles);
  await expect(page.locator('#projects .pcard:visible')).toHaveCount(3);
  const txt = (await page.locator('#projects').innerText()).toLowerCase();
  for (const bad of ['placeholder', 'course project', 'hackathon', 'next project']) expect(txt).not.toContain(bad);
  await expect(page.locator('#pmore')).toHaveCount(0);
});

test('CVM++ keeps the inline expander and reveals its repo link', async ({ page }) => {
  await page.goto('/');
  await expandAll(page);
  const c = card(page, 'CVM++');
  const b = c.locator('.pexp');
  await expect(b).toHaveAttribute('aria-expanded', 'false');
  await expect(c.locator('.pdetail')).toBeHidden();
  await b.click();
  await expect(b).toHaveAttribute('aria-expanded', 'true');
  const a = c.locator('.plinks a[href="https://github.com/thezanyshowpian/cvmpp"]');
  await expect(a).toBeVisible();
  await expect(a).toHaveAttribute('target', '_blank');
  await expect(a).toHaveAttribute('rel', 'noopener noreferrer');
  await b.click();
  await expect(b).toHaveAttribute('aria-expanded', 'false');
});

test('panel projects list their repo links inside the panel', async ({ page }) => {
  await page.goto('/');
  const want: Record<string, string> = {
    'Neural World Model': 'https://github.com/thezanyshowpian/neural-world-model',
    'This portfolio': 'https://github.com/thezanyshowpian/portfolio',
  };
  await expandAll(page);
  for (const [t, href] of Object.entries(want)) {
    await card(page, t).locator('.pexp').click();
    await expect(page.locator(`#ppanel .plinks a[href="${href}"]`)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#pstage')).toBeHidden();
  }
  await card(page, 'This portfolio').locator('.pexp').click();
  await expect(page.locator('#ppanel a[href="https://adnankhalid.pages.dev"]')).toHaveCount(1);
});

test('keyboard toggles expander', async ({ page }) => {
  await page.goto('/');
  await expandAll(page);
  const b = card(page, 'CVM++').locator('.pexp');
  await b.focus();
  await page.keyboard.press('Enter');
  await expect(b).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Space');
  await expect(b).toHaveAttribute('aria-expanded', 'false');
});

test('Inter IIT panel has the local report, no link to the private repo, and lazy figures', async ({ page }) => {
  await page.goto('/');
  const c = card(page, 'Voice for How India Talks');
  await expect(c).toContainText('Gold medal');
  await c.locator('.pexp').click();
  const p = page.locator('#ppanel');
  await expect(p.locator('.plinks a[href="/projects/inter-iit/report.pdf"]')).toHaveCount(1);
  await expect(p.locator('.plinks a[href*="github.com/hao-re-marde"]')).toHaveCount(0);
  await expect(p.locator('.pbody img:not([loading="lazy"])')).toHaveCount(0);
  await expect(p.locator('.pbody img:not([width]):not([height])')).toHaveCount(0);
});

test('Neural World Model makes no credential claims', async ({ page }) => {
  await page.goto('/');
  const t = (await card(page, 'Neural World Model').evaluate((e) => e.textContent ?? '')).toLowerCase();
  expect(t).not.toMatch(/gold|silver|medal|inter iit|kriti/);
});

test('GitHub profile link present', async ({ page }) => {
  await page.goto('/');
  const a = page.locator('#projects a.pall');
  await expect(a).toHaveAttribute('href', 'https://github.com/thezanyshowpian');
  await expect(a).toHaveAttribute('rel', 'noopener noreferrer');
});

for (const w of [390, 1512]) {
  test(`no horizontal overflow at ${w} with all expanded`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/');
    await expandAll(page);
    for (const b of await page.locator('#projects .pexp[aria-controls^="pd-"]').all()) await b.click();
    await page.waitForTimeout(500);
    const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(o).toBeLessThanOrEqual(0);
  });
}

test('axe on projects with expanders open', async ({ page }) => {
  await page.goto('/');
  await expandAll(page);
  for (const b of await page.locator('#projects .pexp[aria-controls^="pd-"]').all()) await b.click();
  await page.waitForTimeout(600);
  const r = await new AxeBuilder({ page }).include('#projects').analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => v.id)).toEqual([]);
});

const boxes = (page: import('@playwright/test').Page) => page.locator('#projects .pcard:visible').evaluateAll((els) =>
  els.map((e) => { const r = e.getBoundingClientRect(); return { slug: (e as HTMLElement).dataset.slug!, x: Math.round(r.left), w: r.width, h: r.height }; }));
for (const w of [1440, 1024, 800]) {
  test(`equal cards at ${w}: same height, same width per column (collapsed and expanded); CVM++ detail stretches no other card`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/');
    for (const state of ['collapsed', 'expanded']) {
      if (state === 'expanded') { await expandAll(page); await page.waitForTimeout(600); }
      const b = await boxes(page);
      expect(b.length).toBe(state === 'collapsed' ? 3 : 5);
      const hs = b.map((x) => x.h);
      expect(Math.max(...hs) - Math.min(...hs)).toBeLessThan(1);
      const ws = b.map((x) => x.w);
      expect(Math.max(...ws) - Math.min(...ws)).toBeLessThan(1); // second row keeps the first row's tracks
      const cols = new Set(b.map((x) => x.x));
      for (const x of cols) expect(b.filter((y) => y.x === x).every((y) => Math.abs(y.w - b[0].w) < 1)).toBe(true);
    }
    // the summary is clamped, the full text stays in the DOM
    const clamp = await page.locator('#projects .pcard .psum').first().evaluate((e) => ({ lc: getComputedStyle(e).webkitLineClamp, full: e.textContent!.length }));
    expect(clamp.lc).toBe('4');
    expect(clamp.full).toBeGreaterThan(150);
    // footer anchored to the bottom: every show-more button sits at the same offset from its card bottom
    const off = await page.locator('#projects .pcard:visible').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().bottom - e.querySelector('.pexp')!.getBoundingClientRect().bottom)));
    expect(new Set(off).size).toBe(1);
    const before = (await boxes(page)).filter((x) => x.slug !== 'cvm-plus-plus');
    const btn = card(page, 'CVM++').locator('.pexp');
    const y0 = (await btn.boundingBox())!.y;
    await btn.click();
    await expect(btn).toHaveAttribute('aria-expanded', 'true');
    expect(Math.abs((await btn.boundingBox())!.y - y0)).toBeLessThan(1); // the button the user clicked stays put
    await page.waitForTimeout(600);
    await expect(card(page, 'CVM++').locator('.phl')).toBeVisible();
    const after = (await boxes(page)).filter((x) => x.slug !== 'cvm-plus-plus');
    for (let i = 0; i < before.length; i++) {
      expect(Math.abs(after[i].h - before[i].h)).toBeLessThan(1);
      expect(Math.abs(after[i].w - before[i].w)).toBeLessThan(1);
    }
    // collapsing again: no card ever grows while the detail closes
    const peak = await page.evaluate(async () => {
      const cs = [...document.querySelectorAll<HTMLElement>('#projects .pcard:not([hidden]):not([data-slug="cvm-plus-plus"])')];
      const h0 = cs.map((c) => c.getBoundingClientRect().height);
      let worst = 0;
      (document.querySelector('.pcard[data-slug="cvm-plus-plus"] .pexp') as HTMLElement).click();
      const t0 = performance.now();
      while (performance.now() - t0 < 600) {
        await new Promise((r) => requestAnimationFrame(r));
        cs.forEach((c, i) => (worst = Math.max(worst, Math.abs(c.getBoundingClientRect().height - h0[i]))));
      }
      return worst;
    });
    expect(peak).toBeLessThan(1);
    await expect(card(page, 'CVM++').locator('.pexp')).toHaveAttribute('aria-expanded', 'false');
  });
}
