import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Panel projects (CVM++ has no body, so no panel).
const slugs = ['inter-iit', 'systematic-alpha-engine', 'neural-world-model', 'this-portfolio'];
const cardOf = (page: Page, slug: string) => page.locator(`#projects .pcard[data-slug="${slug}"]`);
const panel = (page: Page) => page.locator('#ppanel');
const expandAll = async (page: Page) => {
  const t = page.locator('#pmore-toggle');
  if ((await t.getAttribute('aria-expanded')) !== 'true') await t.click();
};
const openFirst = async (page: Page) => {
  await cardOf(page, 'inter-iit').locator('.pexp').click();
  await expect(panel(page)).toBeVisible();
};
const settle = (page: Page) => page.waitForTimeout(700);
const stageAnims = (page: Page) => page.evaluate(() => document.getElementById('pstage')!.getAnimations({ subtree: true }).length);

test('three cards initially; section toggle reveals all and collapses', async ({ page }) => {
  await page.goto('/');
  const t = page.locator('#pmore-toggle');
  await expect(page.locator('#projects .pcard:visible')).toHaveCount(3);
  await expect(t).toHaveAttribute('aria-expanded', 'false');
  await expect(t).toHaveAttribute('aria-controls', 'pgrid');
  await expect(t).toContainText('show more projects');
  await t.click();
  await expect(t).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#projects .pcard:visible')).toHaveCount(5);
  await expect(t).toContainText('show less');
  await t.click();
  await expect(page.locator('#projects .pcard:visible')).toHaveCount(3);
  await expect(t).toHaveAttribute('aria-expanded', 'false');
});

test('panel is not painted or loaded before open; templates hold the bodies', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#pstage')).toBeHidden();
  await expect(page.locator('#projects template[data-panel]')).toHaveCount(slugs.length);
  await expect(page.locator('#ppbody img')).toHaveCount(0);
});

test('open and close with the close button; region semantics, no scroll lock, in-section bounds', async ({ page }) => {
  await page.goto('/');
  await page.locator('#projects').scrollIntoViewIfNeeded();
  await openFirst(page);
  const p = panel(page);
  await expect(p).toHaveAttribute('role', 'region');
  await expect(p).not.toHaveAttribute('aria-modal', /.*/);
  await expect(p).toHaveAttribute('aria-label', /Inter IIT.* case study/);
  await expect(page.locator('#projects dialog, #projects [role=dialog], #projects [aria-modal]')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveClass(/plock/);
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).not.toBe('hidden');
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe('hidden');
  await expect(page).toHaveURL(/#project-inter-iit$/);
  await expect(page.locator('#pgrid')).toBeHidden();
  await expect(page.locator('#pmore-toggle')).toBeHidden();
  await settle(page);
  const b = await p.boundingBox();
  const sec = await page.locator('#projects').boundingBox();
  const vp = page.viewportSize()!;
  expect(b!.y).toBeGreaterThanOrEqual(sec!.y - 1);
  expect(b!.y + b!.height).toBeLessThanOrEqual(sec!.y + sec!.height + 1);
  expect(b!.x).toBeGreaterThanOrEqual(0);
  expect(b!.x + b!.width).toBeLessThanOrEqual(vp.width);
  expect(b!.width).toBeLessThan(vp.width - 150); // not full-screen: the page shows around it
  expect(await page.evaluate(() => document.getElementById('ppanel')!.parentElement!.closest('.pwrap') !== null)).toBe(true);
  await p.locator('.pclose').click();
  await expect(page.locator('#pstage')).toBeHidden();
  await expect(page.locator('#pgrid')).toBeVisible();
  await expect(page).not.toHaveURL(/#project-/);
  await expect(page.locator('#pmore-toggle')).toBeVisible();
});

test('page backdrop stays painted while open and the card is translucent', async ({ page }) => {
  await page.goto('/');
  await openFirst(page);
  await settle(page);
  const vis = await page.evaluate(() =>
    ['#fit', '#mlp', '#contact svg', '[data-hero] svg'].map((s) => { const e = document.querySelector(s); return e ? getComputedStyle(e).visibility : 'none'; }));
  for (const v of vis) expect(v).not.toBe('hidden');
  const c = await page.evaluate(() => getComputedStyle(document.querySelector('.pframe')!).backgroundColor);
  const m = /rgba?\(([^)]+)\)/.exec(c)!;
  const parts = m[1].split(/[,\s/]+/).filter(Boolean);
  expect(parts.length).toBe(4); // has an alpha channel
  expect(Number(parts[3])).toBeLessThan(1);
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('ppanel')!).backgroundColor)).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
});

test('open FLIP animates the frame, then settles to none', async ({ page }) => {
  await page.goto('/');
  await cardOf(page, 'inter-iit').locator('.pexp').click();
  expect(await stageAnims(page)).toBeGreaterThan(0);
  await settle(page);
  expect(await stageAnims(page)).toBe(0);
  expect(await page.evaluate(() => document.getElementById('pgrid')!.getAttribute('style') ?? '')).toBe('');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(100);
  expect(await stageAnims(page)).toBeGreaterThan(0);
  await settle(page);
  expect(await stageAnims(page)).toBe(0);
  await expect(page.locator('#pstage')).toBeHidden();
  expect(await page.evaluate(() => document.getElementById('pstage')!.getAttribute('style') ?? '')).toBe('');
});

test('Projects heading keeps its viewport y when the card expands', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1300 }); // tall enough that no extra bottom scroll is needed
  await page.goto('/');
  await page.locator('#projects h2').scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollBy(0, document.querySelector('#projects h2')!.getBoundingClientRect().top - 100));
  await page.waitForTimeout(300);
  const y0 = await page.evaluate(() => document.querySelector('#projects h2')!.getBoundingClientRect().top);
  await cardOf(page, 'inter-iit').locator('.pexp').click();
  await settle(page);
  const y1 = await page.evaluate(() => document.querySelector('#projects h2')!.getBoundingClientRect().top);
  expect(Math.abs(y1 - y0)).toBeLessThan(2);
});

test('rail: other projects as pills, current hidden, tablist semantics, arrow keys, switching', async ({ page }) => {
  await page.goto('/');
  await openFirst(page);
  await settle(page);
  const tabs = page.locator('#pstage .ptab[data-slug]');
  await expect(tabs).toHaveCount(slugs.length);
  expect(await tabs.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.slug))).toEqual(slugs);
  await expect(page.locator('#pstage [role=tablist]')).toHaveCount(1);
  await expect(page.locator('#pstage [role=tablist]')).toHaveAttribute('aria-orientation', 'vertical');
  await expect(page.locator('#prail-label')).toHaveText('other projects');
  await expect(page.locator('#pstage [role=tablist]')).toHaveAttribute('aria-labelledby', 'prail-label');
  await expect(page.locator('#pstage .ptab:visible')).toHaveCount(slugs.length - 1);
  await expect(page.locator('#pstage .ptab[data-slug="inter-iit"]')).toBeHidden();
  for (const t of await page.locator('#pstage .ptab').all()) await expect(t).toHaveAttribute('role', 'tab');
  for (const t of await page.locator('#pstage .ptab:visible').all()) { await expect(t).toHaveAttribute('aria-selected', 'false'); expect(await t.evaluate((e) => (e as HTMLElement).tabIndex)).toBe(0); }
  const br = await page.locator('#pstage .ptab:visible').first().evaluate((e) => getComputedStyle(e).borderRadius);
  expect(parseFloat(br)).toBeGreaterThanOrEqual(100);
  // arrow keys move focus only
  await page.locator('#pstage .ptab:visible').first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#pstage .ptab:visible').nth(1)).toBeFocused();
  await expect(page.locator('#ptitle')).toContainText('Inter IIT');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#pstage .ptab:visible').first()).toBeFocused();
  // click switches
  const before = await page.locator('#ppbody').innerText();
  await page.locator('#pstage .ptab[data-slug="systematic-alpha-engine"]').click();
  await expect(page.locator('#ptitle')).toContainText('Systematic Alpha Engine');
  await expect(page.locator('#ptitle')).toBeFocused();
  await expect(page.locator('#pmeta')).not.toBeEmpty();
  await expect(page.locator('#pstage .ptab[data-slug="systematic-alpha-engine"]')).toBeHidden();
  await expect(page.locator('#pstage .ptab[data-slug="inter-iit"]')).toBeVisible();
  await expect(page).toHaveURL(/#project-systematic-alpha-engine$/);
  await expect(panel(page)).toHaveAttribute('aria-label', /Systematic Alpha Engine case study/);
  expect(await page.locator('#ppbody').innerText()).not.toEqual(before);
  expect(await page.evaluate(() => document.getElementById('ppbody')!.scrollTop)).toBe(0);
  await expect(page.locator('#pstatus')).toHaveText(/Showing Systematic Alpha Engine/);
  await page.goBack(); // switching used replaceState: one back closes
  await expect(page.locator('#pstage')).toBeHidden();
});

test('Escape closes (document-level, only while expanded) and focus returns to the opening button', async ({ page }) => {
  await page.goto('/');
  const b = cardOf(page, 'systematic-alpha-engine').locator('.pexp');
  await b.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#ptitle')).toBeFocused();
  await page.locator('body').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Escape');
  await expect(page.locator('#pstage')).toBeHidden();
  await expect(b).toBeFocused();
  await expect(page).not.toHaveURL(/#project-/);
  // not expanded: Escape does nothing harmful and no listener lingers
  await page.keyboard.press('Escape');
  await expect(page.locator('#pgrid')).toBeVisible();
});

test('browser back closes; forward reopens', async ({ page }) => {
  await page.goto('/');
  await openFirst(page);
  await page.goBack();
  await expect(page.locator('#pstage')).toBeHidden();
  await expect(page.locator('#pgrid')).toBeVisible();
  await page.goForward();
  await expect(panel(page)).toBeVisible();
});

test('deep link opens without animation; hidden-extra card deep link expands the section', async ({ page }) => {
  await page.goto('/#project-this-portfolio');
  await expect(panel(page)).toBeVisible();
  await expect(page.locator('#ptitle')).toContainText('This portfolio');
  expect(await stageAnims(page)).toBe(0);
  await expect(page.locator('#pmore-toggle')).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('#pstage')).toBeHidden();
  await expect(page).not.toHaveURL(/#project-/);
  await expect(page.locator('#projects .pcard:visible').first()).toBeVisible();
  await expect(cardOf(page, 'this-portfolio').locator('.pexp')).toBeFocused();
});

test('body scrolls independently of the page', async ({ page }) => {
  await page.setViewportSize({ width: 1512, height: 700 });
  await page.goto('/');
  await openFirst(page);
  await settle(page);
  const m = await page.evaluate(() => { const b = document.querySelector('.pbody')!; return { sh: b.scrollHeight, ch: b.clientHeight }; });
  expect(m.sh).toBeGreaterThan(m.ch);
  const y = await page.evaluate(() => scrollY);
  await page.locator('.pbody').hover();
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.querySelector('.pbody')!.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => scrollY)).toBe(y);
});

test('figures render with lazy, sized images and captions', async ({ page }) => {
  await page.goto('/');
  await openFirst(page);
  const figs = panel(page).locator('.pbody figure');
  const n = await figs.count();
  for (let i = 0; i < n; i++) {
    const img = figs.nth(i).locator('img');
    await expect(img).toHaveAttribute('loading', 'lazy');
    await expect(img).toHaveAttribute('decoding', 'async');
    await expect(img).toHaveAttribute('width', /\d+/);
    await expect(img).toHaveAttribute('height', /\d+/);
    await expect(figs.nth(i).locator('figcaption')).toHaveCount(1);
  }
  await expect(panel(page).locator('.pbody p > img')).toHaveCount(0);
});

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('opens and closes instantly with no animation', async ({ page }) => {
    await page.goto('/');
    await cardOf(page, 'inter-iit').locator('.pexp').click();
    await expect(panel(page)).toBeVisible();
    expect(await stageAnims(page)).toBe(0);
    await page.locator('#pstage .ptab:visible').first().click();
    expect(await stageAnims(page)).toBe(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#pstage')).toBeHidden({ timeout: 300 });
  });
});

test.describe('mobile 390', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('one column: pill strip above a full-width card, no overflow', async ({ page }) => {
    await page.goto('/');
    await openFirst(page);
    await settle(page);
    const tabs = await page.locator('#pstage .ptab:visible').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().y)));
    expect(new Set(tabs).size).toBe(1); // one row
    const strip = await page.locator('#pstage .ptabs').boundingBox();
    const b = await panel(page).boundingBox();
    expect(strip!.y + strip!.height).toBeLessThanOrEqual(b!.y + 1);
    expect(b!.width).toBeGreaterThan(390 - 60);
    expect(b!.x + b!.width).toBeLessThanOrEqual(390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => { const e = document.querySelector('.pbody')!; return e.scrollWidth - e.clientWidth; })).toBeLessThanOrEqual(0);
    await expect(page.locator('#prail-label')).toHaveText('other projects');
  });
});

test('CVM++ has no panel and keeps the inline expander', async ({ page }) => {
  await page.goto('/');
  await expandAll(page);
  await expect(page.locator('.ptab[data-slug="cvm-plus-plus"]')).toHaveCount(0);
  await expect(page.locator('template[data-panel="cvm-plus-plus"]')).toHaveCount(0);
  const b = cardOf(page, 'cvm-plus-plus').locator('.pexp');
  await expect(b).toHaveAttribute('aria-controls', 'pd-cvm-plus-plus');
  await b.click();
  await expect(page.locator('#pstage')).toBeHidden();
  await expect(b).toHaveAttribute('aria-expanded', 'true');
  await page.goto('/#project-cvm-plus-plus');
  await expect(page.locator('#pstage')).toBeHidden();
});

for (const theme of ['dark', 'light'] as const) {
  test(`axe: 0 serious/critical with the panel closed, open and after a switch (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const bad = async () => {
      const r = await new AxeBuilder({ page }).analyze();
      return r.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map((v) => `${v.impact} ${v.id}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(' | ')}`);
    };
    await page.waitForTimeout(800);
    expect(await bad()).toEqual([]);
    await openFirst(page);
    await settle(page);
    expect(await bad()).toEqual([]);
    await page.locator('#pstage .ptab[data-slug="neural-world-model"]').click();
    await settle(page);
    expect(await bad()).toEqual([]);
  });
}
