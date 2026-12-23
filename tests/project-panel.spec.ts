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
// every finite animation finished (CSS + WAAPI), then two frames: no timing windows
const done = (page: Page) => page.evaluate(async () => {
  await Promise.all(document.getAnimations().filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished.catch(() => {})));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
});
// records every Element.animate() call (target, keyframes, timing) so assertions never race the animation clock
const recordAnimate = () => {
  const w = window as any;
  w.__anim = [];
  const orig = Element.prototype.animate;
  Element.prototype.animate = function (this: Element, kf: any, o: any) {
    const a = orig.call(this, kf, o);
    w.__anim.push({ el: this.id || (this as HTMLElement).className, kf: JSON.stringify(kf), duration: o?.duration ?? 0, delay: o?.delay ?? 0, easing: o?.easing ?? '', a });
    return a;
  };
};
type Rec = { el: string; kf: string; duration: number; delay: number; easing: string };
const anims = (page: Page): Promise<Rec[]> => page.evaluate(() => (window as any).__anim.map(({ a, ...r }: any) => r));
const clearAnims = (page: Page) => page.evaluate(() => { (window as any).__anim.length = 0; });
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
  await expect(p).toHaveAttribute('aria-label', 'Voice for How India Talks case study');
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
  // load-proof: assert on the recorded WAAPI calls and their finished promises, never on wall-clock windows
  await page.addInitScript(recordAnimate);
  await page.goto('/');
  await cardOf(page, 'inter-iit').locator('.pexp').click();
  await expect(page.locator('#pstage')).toBeVisible();
  await expect.poll(async () => (await anims(page)).filter((r) => r.el === 'pframe').length).toBeGreaterThan(0);
  const fo = (await anims(page)).find((r) => r.el === 'pframe')!;
  expect(fo.kf).toContain('"transform":"none"');
  expect(fo.duration).toBe(480);
  await done(page);
  expect(await stageAnims(page)).toBe(0);
  expect(await page.evaluate(() => document.getElementById('pgrid')!.getAttribute('style') ?? '')).toBe('');
  expect(await page.evaluate(() => (document.querySelector('.pframe') as HTMLElement).style.willChange)).toBe('');
  await clearAnims(page);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await anims(page)).filter((r) => r.el === 'pframe').length).toBeGreaterThan(0);
  await done(page);
  await expect(page.locator('#pstage')).toBeHidden();
  expect(await stageAnims(page)).toBe(0);
  expect(await page.evaluate(() => document.getElementById('pstage')!.getAttribute('style') ?? '')).toBe('');
  expect(await page.evaluate(() => (document.querySelector('.pframe') as HTMLElement).style.willChange)).toBe('');
});

test('close mirrors open: content fades out before the frame shrinks (480 ms, same easing), grid and toggles fade in', async ({ page }) => {
  await page.addInitScript(recordAnimate);
  await page.goto('/');
  await cardOf(page, 'neural-world-model').locator('.pexp').click();
  await expect.poll(async () => (await anims(page)).filter((r) => r.el === 'pframe').length).toBeGreaterThan(0);
  const open = (await anims(page)).find((r) => r.el === 'pframe')!;
  await done(page);
  await clearAnims(page);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await anims(page)).filter((r) => r.el === 'pframe').length).toBe(2);
  const rec = await anims(page);
  const shrink = rec.find((r) => r.el === 'pframe' && r.kf.includes('transform'))!;
  const fade = rec.find((r) => r.el === 'pinner')!;
  expect(shrink.duration).toBe(open.duration);
  expect(shrink.easing).toBe(open.easing);
  expect(fade.delay + fade.duration).toBeLessThanOrEqual(shrink.delay + 0.1 * shrink.duration); // content gone before the frame visibly moves
  expect(fade.delay + fade.duration).toBeLessThanOrEqual(0.35 * (shrink.delay + shrink.duration));
  for (const id of ['pgrid', 'pmore-toggle']) expect(rec.some((r) => r.el === id && r.kf.startsWith('[{"opacity":0'))).toBe(true);
  expect(rec.some((r) => r.el === 'pall' && r.kf.startsWith('[{"opacity":0'))).toBe(true);
  // only transform/opacity are ever animated
  for (const r of rec) for (const k of Object.keys(Object.assign({}, ...JSON.parse(r.kf)))) expect(['transform', 'opacity', 'offset', 'easing', 'composite']).toContain(k);
  await done(page);
  await expect(page.locator('#pstage')).toBeHidden();
});

test('closing does not move the stage at t=0 and lands the frame on the card', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.locator('#projects').scrollIntoViewIfNeeded();
  await openFirst(page);
  await done(page);
  const before = await page.evaluate(() => { const r = document.getElementById('ppanel')!.getBoundingClientRect(); const s = document.getElementById('pstage')!.getBoundingClientRect(); return { pl: r.left, pt: r.top, pw: r.width, sw: s.width }; });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('pstage')!.style.position === 'fixed');
  const at0 = await page.evaluate(() => {
    document.getAnimations().forEach((a) => { a.pause(); a.currentTime = 0; });
    const r = document.getElementById('ppanel')!.getBoundingClientRect(); const s = document.getElementById('pstage')!.getBoundingClientRect();
    return { pl: r.left, pt: r.top, pw: r.width, sw: s.width };
  });
  expect(Math.abs(at0.pl - before.pl)).toBeLessThan(1);
  expect(Math.abs(at0.pt - before.pt)).toBeLessThan(1);
  expect(Math.abs(at0.pw - before.pw)).toBeLessThan(1);
  expect(Math.abs(at0.sw - before.sw)).toBeLessThan(1);
  const land = await page.evaluate(() => {
    const fin = document.getAnimations().filter((a) => Number.isFinite(Number(a.effect!.getComputedTiming().endTime)));
    const t = Math.max(...fin.map((a) => Number(a.effect!.getComputedTiming().endTime)));
    fin.forEach((a) => (a.currentTime = t - 1));
    const f = document.querySelector('.pframe')!.getBoundingClientRect();
    const c = document.querySelector('.pcard[data-slug="inter-iit"]')!.getBoundingClientRect();
    document.getAnimations().forEach((a) => a.play());
    return { dx: Math.abs(f.left - c.left), dy: Math.abs(f.top - c.top), dw: Math.abs(f.width - c.width), dh: Math.abs(f.height - c.height) };
  });
  for (const v of Object.values(land)) expect(v).toBeLessThan(2);
  await expect(page.locator('#pstage')).toBeHidden();
});

test('Projects heading keeps its viewport y when the card closes (no browser scroll restoration)', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1300 });
  await page.goto('/');
  await page.locator('#projects h2').scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollBy(0, document.querySelector('#projects h2')!.getBoundingClientRect().top - 100));
  await cardOf(page, 'neural-world-model').locator('.pexp').click();
  await done(page);
  await page.evaluate(() => scrollBy(0, -20)); // the user moved the page while reading
  const y0 = await page.evaluate(() => document.querySelector('#projects h2')!.getBoundingClientRect().top);
  await page.keyboard.press('Escape');
  await expect(page.locator('#pstage')).toBeHidden();
  await done(page);
  const y1 = await page.evaluate(() => document.querySelector('#projects h2')!.getBoundingClientRect().top);
  expect(Math.abs(y1 - y0)).toBeLessThan(2);
  expect(await page.evaluate(() => history.scrollRestoration)).toBe('auto');
});

test('live status sits outside the stage and announces after the stage is shown', async ({ page }) => {
  await page.goto('/');
  const st = page.locator('#pstatus');
  await expect(st).toHaveCount(1);
  await expect(st).toHaveAttribute('aria-live', 'polite');
  expect(await st.evaluate((e) => e.closest('#pstage') === null)).toBe(true);
  await openFirst(page);
  await expect(st).toHaveText('Showing Voice for How India Talks');
  expect(await st.evaluate((e) => e.closest('[hidden]') === null && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility !== 'hidden')).toBe(true);
  await page.locator('#pstage .ptab[data-slug="neural-world-model"]').click();
  await expect(st).toHaveText('Showing Neural World Model');
  await page.keyboard.press('Escape');
  await expect(page.locator('#pstage')).toBeHidden();
  await expect(st).toHaveText('');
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
  await expect(page.locator('#ptitle')).toContainText('Voice for How India Talks');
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

const rowInfo = (page: Page) => page.evaluate(() => {
  const p = document.getElementById('ppanel')!.getBoundingClientRect();
  return [...document.querySelectorAll<HTMLElement>('#pstage .prow')].filter((r) => !r.hidden && r.getClientRects().length).map((r) => {
    const b = r.getBoundingClientRect();
    return { slug: r.dataset.slug!, y: b.top, h: b.height, w: b.width, above: b.bottom <= p.top + 1, below: b.top >= p.bottom - 1 };
  });
});
const order = ['inter-iit', 'systematic-alpha-engine', 'neural-world-model', 'cvm-plus-plus', 'this-portfolio'];

test.describe('mobile rows', () => {
  for (const w of [320, 375, 390, 412]) {
    test(`${w}: every other project stays as a slim row around the card, in order, no overflow`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: 844 });
      await page.goto('/');
      await expect(page.locator('#pmore-toggle')).toHaveAttribute('aria-expanded', 'false'); // collapsed: 4 and 5 hidden in the grid
      await cardOf(page, 'neural-world-model').locator('.pexp').click();
      await expect(panel(page)).toBeVisible();
      await done(page);
      await expect(page.locator('#pstage .prail')).toBeHidden(); // no pill strip on mobile
      const rows = await rowInfo(page);
      expect(rows.map((r) => r.slug)).toEqual(order.filter((x) => x !== 'neural-world-model'));
      expect(rows.filter((r) => r.above).map((r) => r.slug)).toEqual(['inter-iit', 'systematic-alpha-engine']);
      expect(rows.filter((r) => r.below).map((r) => r.slug)).toEqual(['cvm-plus-plus', 'this-portfolio']);
      const b = await panel(page).boundingBox();
      for (const r of rows) {
        expect(r.h).toBeGreaterThanOrEqual(34);
        expect(r.h).toBeLessThanOrEqual(40);
        expect(Math.abs(r.w - b!.width)).toBeLessThan(2); // full width
      }
      expect(b!.x + b!.width).toBeLessThanOrEqual(w);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      expect(await page.evaluate(() => { const e = document.querySelector('.pbody')!; return e.scrollWidth - e.clientWidth; })).toBeLessThanOrEqual(0);
      // tapping a panel project switches in place; rows re-split around it
      await page.locator('#pstage .prow[data-slug="this-portfolio"]').click();
      await expect(page.locator('#ptitle')).toHaveText('This portfolio');
      await expect(page).toHaveURL(/#project-this-portfolio$/);
      const rows2 = await rowInfo(page);
      expect(rows2.map((r) => r.slug)).toEqual(order.filter((x) => x !== 'this-portfolio'));
      expect(rows2.every((r) => r.above)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(page.locator('#pstage')).toBeHidden();
    });
  }

  test('390: CVM++ row closes the panel and lands on its card; FLIP runs on open and close', async ({ page }) => {
    await page.addInitScript(recordAnimate);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await cardOf(page, 'inter-iit').locator('.pexp').click();
    await expect.poll(async () => (await anims(page)).filter((r) => r.el === 'pframe').length).toBe(1);
    await done(page);
    await clearAnims(page);
    const row = page.locator('#pstage .prow[data-slug="cvm-plus-plus"]');
    await row.focus();
    await expect(row).toBeFocused();
    await row.click();
    await expect.poll(async () => (await anims(page)).filter((r) => r.el === 'pframe' && r.kf.includes('transform')).length).toBe(1);
    await expect(page.locator('#pstage')).toBeHidden();
    await expect(page).not.toHaveURL(/#project-/);
    const cvm = cardOf(page, 'cvm-plus-plus');
    await expect(cvm).toBeVisible();
    await expect(page.locator('#pmore-toggle')).toHaveAttribute('aria-expanded', 'true');
    await expect(cvm.locator('.pexp')).toBeFocused();
    await done(page);
    const r = await cvm.boundingBox();
    expect(r!.y).toBeGreaterThanOrEqual(0);
    expect(r!.y + r!.height).toBeLessThanOrEqual(844);
  });
});

for (const theme of ['dark', 'light'] as const) {
  test(`axe at 390 with slim rows open: 0 serious/critical (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await cardOf(page, 'neural-world-model').locator('.pexp').click();
    await done(page);
    await expect(page.locator('#pstage .prow:visible')).toHaveCount(4);
    const r = await new AxeBuilder({ page }).analyze();
    expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  });
}

test('desktop keeps the pill rail and never shows mobile rows', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto('/');
  await openFirst(page);
  await expect(page.locator('#pstage .prail')).toBeVisible();
  await expect(page.locator('#pstage .prow:visible')).toHaveCount(0);
});

test('revealed cards do not replay their rise animation when the grid comes back', async ({ page }) => {
  await page.goto('/');
  await expandAll(page);
  await done(page);
  await cardOf(page, 'this-portfolio').locator('.pexp').click();
  await done(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#pstage')).toBeHidden();
  expect(await page.evaluate(() => document.querySelectorAll('.pcard.more').length)).toBe(0);
  expect(await page.evaluate(() => [...document.querySelectorAll('.pcard')].flatMap((c) => c.getAnimations()).filter((a) => a instanceof CSSAnimation).length)).toBe(0);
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

// p1-11: opening a card on a phone keeps the top of the expanded region (first slim row, else the card) inside the
// viewport, with ONE instant scroll at most (the old rule kept the h2 still and could leave rows cut off above).
const PHONES = [{ w: 390, h: 844 }, { w: 375, h: 667 }, { w: 320, h: 568 }, { w: 412, h: 915 }];
for (const { w, h } of PHONES) {
  for (const slug of slugs) {
    test(`${w}x${h}: opening ${slug} keeps the first slim row fully in view, one scroll correction at most, close lands on the card`, async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: w, height: h });
      await page.goto('/');
      for (const all of [false, true]) {
        if (!all && slug === 'this-portfolio') continue; // card 5 only exists in the expanded grid
        for (const off of ['h2', 'card-top', 'card-bottom']) {
          await page.evaluate(() => { history.replaceState(null, '', '/'); });
          if (all) await expandAll(page);
          const card = cardOf(page, slug);
          await page.evaluate(([s, o]) => {
            const c = document.querySelector(`#projects .pcard[data-slug="${s}"]`)!;
            if (o === 'h2') document.querySelector('#projects h2')!.scrollIntoView({ block: 'start' });
            else c.scrollIntoView({ block: o === 'card-top' ? 'start' : 'end' });
          }, [slug, off]);
          await page.waitForTimeout(150);
          // sample scrollY every frame from the click on (page.click would pre-scroll inside the recorder)
          await card.locator('.pexp').evaluate((b) => {
            const w = window as any;
            w.__ys = [scrollY];
            const t = () => { w.__ys.push(scrollY); w.__raf = requestAnimationFrame(t); };
            t();
            (b as HTMLElement).click();
          });
          await expect(panel(page)).toBeVisible();
          await done(page);
          await page.waitForTimeout(100);
          const r = await page.evaluate(() => {
            cancelAnimationFrame((window as any).__raf);
            const ys: number[] = (window as any).__ys;
            const moves = ys.slice(1).filter((y, i) => Math.abs(y - ys[i]) > 0.5).length;
            const pre = [...document.querySelectorAll<HTMLElement>('#prows-pre .prow')].filter((x) => !x.hidden);
            const first = (pre[0] ?? document.getElementById('ppanel')!).getBoundingClientRect();
            const p = document.getElementById('ppanel')!.getBoundingClientRect();
            return { moves, firstTop: first.top, panelTop: p.top, panelBottom: p.bottom, rows: pre.length, ih: innerHeight, x: document.documentElement.scrollWidth - document.documentElement.clientWidth };
          });
          const tag = `${all ? 'all' : '3'} ${off}`;
          expect(r.firstTop, `${tag} first row top`).toBeGreaterThanOrEqual(11.5);
          expect(r.firstTop, `${tag} first row top`).toBeLessThan(r.ih - 80);
          if (r.panelBottom - r.firstTop <= r.ih - 12) expect(r.panelBottom, `${tag} panel bottom`).toBeLessThanOrEqual(r.ih + 1); // fits: all of it is in view
          expect(r.moves, `${tag} scroll changes after the click`).toBeLessThanOrEqual(1);
          expect(r.x).toBeLessThanOrEqual(0);
          // close: the card comes back into view (p1-10 behaviour)
          await page.keyboard.press('Escape');
          await expect(page.locator('#pstage')).toBeHidden();
          await done(page);
          const cb = await card.boundingBox();
          expect(cb!.y, `${tag} card after close`).toBeGreaterThanOrEqual(-1);
          expect(cb!.y + cb!.height, `${tag} card after close`).toBeLessThanOrEqual(h + 1);
        }
      }
    });
  }
}
