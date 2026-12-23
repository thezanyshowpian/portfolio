import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const titles = ['Indic voice cloning & TTS (Inter IIT RIME)', 'Systematic Alpha Engine', 'Neural World Model', 'CVM++', 'This portfolio'];
const card = (page: import('@playwright/test').Page, t: string) => page.locator('#projects .pcard', { has: page.locator('h3', { hasText: t }) });

test('five cards in order, no stale text', async ({ page }) => {
  await page.goto('/');
  const h = await page.locator('#projects .pcard h3').allTextContents();
  expect(h).toEqual(titles);
  const txt = (await page.locator('#projects').innerText()).toLowerCase();
  for (const bad of ['placeholder', 'course project', 'hackathon', 'next project']) expect(txt).not.toContain(bad);
  await expect(page.locator('#pmore')).toHaveCount(0);
});

test('expander toggles and reveals repo links', async ({ page }) => {
  await page.goto('/');
  const want: Record<string, string> = {
    'CVM++': 'https://github.com/thezanyshowpian/cvmpp',
    'Neural World Model': 'https://github.com/thezanyshowpian/neural-world-model',
    'This portfolio': 'https://github.com/thezanyshowpian/portfolio',
  };
  for (const [t, href] of Object.entries(want)) {
    const c = card(page, t);
    const b = c.locator('.pexp');
    await expect(b).toHaveAttribute('aria-expanded', 'false');
    await expect(c.locator('.pdetail')).toBeHidden();
    await b.click();
    await expect(b).toHaveAttribute('aria-expanded', 'true');
    const a = c.locator(`.plinks a[href="${href}"]`);
    await expect(a).toBeVisible();
    await expect(a).toHaveAttribute('target', '_blank');
    await expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    await b.click();
    await expect(b).toHaveAttribute('aria-expanded', 'false');
  }
  await expect(card(page, 'This portfolio').locator('a[href="https://adnankhalid.pages.dev"]')).toHaveCount(1);
});

test('keyboard toggles expander', async ({ page }) => {
  await page.goto('/');
  const b = card(page, 'CVM++').locator('.pexp');
  await b.focus();
  await page.keyboard.press('Enter');
  await expect(b).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Space');
  await expect(b).toHaveAttribute('aria-expanded', 'false');
});

test('Inter IIT has repo, local report and lazy gallery', async ({ page }) => {
  await page.goto('/');
  const c = card(page, 'Indic voice cloning & TTS (Inter IIT RIME)');
  await expect(c.locator('.plinks a[href="/projects/inter-iit/report.pdf"]')).toHaveCount(1);
  await expect(c.locator('.plinks a[href*="github.com/hao-re-marde"]')).toHaveCount(1);
  await expect(c.locator('.pgal img')).toHaveCount(5);
  await expect(c.locator('.pgal img:not([loading="lazy"])')).toHaveCount(0);
  await expect(c).toContainText('Gold medal');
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
    for (const b of await page.locator('#projects .pexp').all()) await b.click();
    await page.waitForTimeout(500);
    const o = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(o).toBeLessThanOrEqual(0);
  });
}

test('axe on projects with expanders open', async ({ page }) => {
  await page.goto('/');
  for (const b of await page.locator('#projects .pexp').all()) await b.click();
  await page.waitForTimeout(600);
  const r = await new AxeBuilder({ page }).include('#projects').analyze();
  const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(bad.map((v) => v.id)).toEqual([]);
});
