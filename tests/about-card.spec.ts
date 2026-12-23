import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const btn = (p: Page) => p.locator('#abx-btn');
const root = (p: Page) => p.locator('#abx');
const r = (p: Page, sel: string) => p.evaluate((s) => { const b = document.querySelector(s)!.getBoundingClientRect(); return { l: b.left, t: b.top, w: b.width, h: b.height, r: b.right, b: b.bottom }; }, sel);
const done = (page: Page) => page.evaluate(async () => {
  await Promise.all(document.getAnimations().filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished.catch(() => {})));
  await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
});
const go = async (page: Page, w = 1440, h = 900) => {
  await page.setViewportSize({ width: w, height: h });
  await page.goto('/');
  await page.locator('#about').scrollIntoViewIfNeeded();
  await expect(page.locator('.abx-ph img')).toBeVisible();
  await done(page);
};
const open = async (page: Page) => { await btn(page).click(); await expect(root(page)).toHaveAttribute('data-open', 'true'); await done(page); };
const close = async (page: Page) => { await btn(page).click(); await expect(root(page)).toHaveAttribute('data-open', 'false'); await done(page); };

test('facts are gone', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.facts')).toHaveCount(0);
  const t = await page.locator('#about').innerText();
  expect(t).not.toMatch(/^study$/m);
  expect(t).not.toMatch(/^minor$/m);
  expect(t).not.toMatch(/^clubs$/m);
});

test('collapsed: text block no taller than the photo figure, clipped, whole text still in the DOM', async ({ page }) => {
  await go(page);
  const fig = await r(page, '.abx-ph');
  const t = await page.evaluate(() => { const b = document.querySelector('.abx-body')!; const ti = document.querySelector('.abx-ti')!.getBoundingClientRect(); return { sh: b.scrollHeight, ch: b.clientHeight, ti: ti.height }; });
  console.log(`ABOUT collapsed 1440: photo figure=${fig.h.toFixed(1)} text col=${t.ti.toFixed(1)} body clip=${t.ch} full=${t.sh}`);
  expect(t.ti).toBeLessThanOrEqual(fig.h + 1);
  expect(t.sh).toBeGreaterThan(t.ch);
  await expect(page.locator('.abx-p')).toHaveCount(3);
  expect(await page.evaluate(() => [...document.querySelectorAll('.abx-body, .abx-body *')].some((e) => (e as HTMLElement).hidden || e.hasAttribute('inert') || e.getAttribute('aria-hidden') === 'true' || getComputedStyle(e).display === 'none'))).toBe(false);
  await expect(btn(page)).toHaveText('read more');
  await expect(btn(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(btn(page)).toHaveAttribute('aria-controls', 'abx-body');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.abx-ph img')!).rotate)).toBe('-1.5deg');
});

test('phone collapsed: stacked, text clamped to a fixed height', async ({ page }) => {
  await go(page, 390, 844);
  const m = await page.evaluate(() => { const b = document.querySelector('.abx-body')!; return { ch: b.clientHeight, sh: b.scrollHeight, lh: parseFloat(getComputedStyle(b.firstElementChild!).lineHeight) }; });
  console.log(`ABOUT phone clamp: ${m.ch}px of ${m.sh}px (${(m.ch / m.lh).toFixed(1)} lines)`);
  expect(m.sh).toBeGreaterThan(m.ch);
  expect(m.ch / m.lh).toBeGreaterThan(8);
  expect(m.ch / m.lh).toBeLessThan(11);
  const ph = await r(page, '.abx-ph'), tx = await r(page, '.abx-t');
  expect(tx.t).toBeGreaterThanOrEqual(ph.b - 1);
  expect(ph.w).toBeLessThanOrEqual(221);
});

for (const vp of [{ w: 1440, h: 900 }, { w: 390, h: 844 }]) {
  test(`open ${vp.w}: photo shrinks to top-left, text wraps right then below; read less restores the rect`, async ({ page }) => {
    await go(page, vp.w, vp.h);
    const before = await r(page, '.abx-ph');
    await open(page);
    const ph = await r(page, '.abx-ph'), card = await r(page, '.abx');
    expect(ph.w).toBeLessThan(before.w * 0.7);
    expect(ph.l - card.l).toBeLessThan(40);
    expect(ph.t - card.t).toBeLessThan(40);
    const lines = await page.evaluate(() => {
      const p = document.querySelector('.abx-ph')!.getBoundingClientRect();
      const first = document.querySelector('.abx-p')!;
      const rg = document.createRange();
      rg.selectNodeContents(first);
      const firstLeft = [...rg.getClientRects()][0].left;
      let laterLeft = Infinity;
      for (const q of document.querySelectorAll('.abx-p')) { rg.selectNodeContents(q); for (const x of rg.getClientRects()) if (x.top >= p.bottom + 2) laterLeft = Math.min(laterLeft, x.left); }
      return { firstLeft, laterLeft, photoRight: p.right };
    });
    expect(lines.firstLeft).toBeGreaterThanOrEqual(lines.photoRight - 1);
    expect(lines.laterLeft).toBeLessThan(lines.photoRight);
    await expect(btn(page)).toHaveText('read less');
    await expect(btn(page)).toHaveAttribute('aria-expanded', 'true');
    expect(await page.evaluate(() => { const b = document.querySelector('.abx-body')!; return b.scrollHeight <= b.clientHeight + 1; })).toBe(true);
    await close(page);
    const after = await r(page, '.abx-ph');
    expect(Math.abs(after.w - before.w)).toBeLessThan(1);
    expect(Math.abs(after.h - before.h)).toBeLessThan(1);
    expect(Math.abs(after.l - before.l)).toBeLessThan(1.5);
    await expect(btn(page)).toHaveText('read more');
  });
}

test('FLIP animates only translate/scale on the photo wrapper (+ opacity fades); nothing animates layout', async ({ page }) => {
  await go(page);
  await page.evaluate(() => {
    const w = window as any; w.__a = [];
    const o = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, kf: any, opt: any) {
      const a = o.call(this, kf, opt);
      w.__a.push({ cls: (this as HTMLElement).className, props: [...new Set((a.effect as KeyframeEffect).getKeyframes().flatMap((k) => Object.keys(k)))].filter((k) => !['offset', 'easing', 'composite', 'computedOffset'].includes(k)) });
      return a;
    };
  });
  await open(page);
  await close(page);
  const rec: { cls: string; props: string[] }[] = await page.evaluate(() => (window as any).__a);
  const ph = rec.filter((x) => x.cls.includes('abx-ph'));
  expect(ph.length).toBe(2);
  for (const x of ph) expect([...x.props].sort()).toEqual(['scale', 'translate']);
  const all = new Set(rec.flatMap((x) => x.props));
  for (const bad of ['width', 'height', 'top', 'left', 'margin', 'rotate']) expect(all.has(bad)).toBe(false);
});

test('reduced motion: instant swap, no WAAPI animation started', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await go(page);
  await page.evaluate(() => {
    const w = window as any; w.__n = 0;
    const o = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, ...a: any[]) { w.__n++; return (o as any).apply(this, a); };
  });
  await btn(page).click();
  await expect(root(page)).toHaveAttribute('data-open', 'true');
  await btn(page).click();
  await expect(root(page)).toHaveAttribute('data-open', 'false');
  expect(await page.evaluate(() => (window as any).__n)).toBe(0);
});

test('double click (interruption) ends in a consistent state', async ({ page }) => {
  await go(page);
  const before = await r(page, '.abx-ph');
  await btn(page).dblclick();
  await done(page);
  const st = await root(page).getAttribute('data-open');
  await expect(btn(page)).toHaveAttribute('aria-expanded', st!);
  await expect(btn(page)).toHaveText(st === 'true' ? 'read less' : 'read more');
  expect(await page.evaluate(() => document.querySelector('.abx-ph')!.getAnimations().length)).toBe(0);
  if (st === 'true') await close(page);
  const after = await r(page, '.abx-ph');
  expect(Math.abs(after.w - before.w)).toBeLessThan(1);
  expect(Math.abs(after.l - before.l)).toBeLessThan(1.5);
});

test('focus: moves to the heading on open, back to the button on close; Esc is not bound', async ({ page }) => {
  await go(page);
  await btn(page).focus();
  await page.keyboard.press('Enter');
  await expect(root(page)).toHaveAttribute('data-open', 'true');
  await done(page);
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('abx-h');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('abx-btn');
  await page.keyboard.press('Escape');
  await expect(root(page)).toHaveAttribute('data-open', 'true');
  await page.keyboard.press('Enter');
  await expect(root(page)).toHaveAttribute('data-open', 'false');
  await done(page);
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('abx-btn');
});

test('page works with the About card left open; nothing global is locked', async ({ page }) => {
  const errs: string[] = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await go(page);
  await open(page);
  const glob = await page.evaluate(() => ({
    inert: [...document.querySelectorAll('[inert]')].filter((e) => !e.closest('.pdetail, [id^="pd-"], #cvModal') && (e.contains(document.getElementById('about')) || document.getElementById('about')!.contains(e) || e.matches('nav, nav *, main, body, html'))).length,
    htmlOv: getComputedStyle(document.documentElement).overflow, bodyOv: getComputedStyle(document.body).overflow,
    hidAttr: document.documentElement.hasAttribute('aria-hidden') || document.body.hasAttribute('aria-hidden'),
  }));
  expect(glob.inert).toBe(0);
  expect(glob.hidAttr).toBe(false);
  expect(glob.htmlOv).not.toBe('hidden');
  expect(glob.bodyOv).not.toBe('hidden');
  await page.locator('nav .links a[href="#projects"]').click();
  await expect.poll(() => page.evaluate(() => document.getElementById('projects')!.getBoundingClientRect().top)).toBeLessThan(200);
  await page.locator('nav .links a[href="#contact"]').click();
  await expect.poll(() => page.evaluate(() => document.getElementById('contact')!.getBoundingClientRect().top)).toBeLessThan(300);
  const th = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await page.locator('#themeBtn').click();
  expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).not.toBe(th);
  await page.locator('#cvBtn').click();
  await expect(page.locator('#cvModal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#cvModal')).toBeHidden();
  await page.locator('#projects').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200); // the panel chunk loads on idle
  await page.locator('#projects .pcard[data-slug="inter-iit"] .pexp').click();
  await expect(page.locator('#ppanel')).toBeVisible();
  await page.locator('.pclose').click();
  await expect(page.locator('#pstage')).toBeHidden();
  await expect(root(page)).toHaveAttribute('data-open', 'true');
  await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
  await page.mouse.wheel(0, 400);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  expect(errs).toEqual([]);
});

for (const theme of ['dark', 'light']) {
  for (const state of ['closed', 'open']) {
    test(`axe: ${theme} ${state}`, async ({ page }) => {
      await go(page);
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      if (state === 'open') await open(page);
      const res = await new AxeBuilder({ page }).include('#about').analyze();
      expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    });
  }
}

for (const w of [320, 390, 1440]) {
  test(`no horizontal overflow at ${w} (closed + open)`, async ({ page }) => {
    await go(page, w, 800);
    const ov = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await ov()).toBeLessThanOrEqual(0);
    await open(page);
    expect(await ov()).toBeLessThanOrEqual(0);
    await close(page);
    expect(await ov()).toBeLessThanOrEqual(0);
  });
}

const probe = () => {
  const w = window as any; w.__lt = []; w.__loaf = [];
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lt.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__loaf.push(Math.round(e.duration)); }).observe({ type: 'long-animation-frame', buffered: true }); } catch {}
};
for (const vp of [{ w: 1440, h: 900 }, { w: 390, h: 844 }]) {
  test(`perf ${vp.w}: zero long tasks on open and close`, async ({ page }) => {
    await page.addInitScript(probe);
    await go(page, vp.w, vp.h);
    await page.waitForTimeout(800);
    await page.evaluate(() => { (window as any).__lt.length = 0; (window as any).__loaf.length = 0; });
    await open(page);
    const o = await page.evaluate(() => ({ lt: [...(window as any).__lt], loaf: [...(window as any).__loaf] }));
    await page.evaluate(() => { (window as any).__lt.length = 0; (window as any).__loaf.length = 0; });
    await close(page);
    const c = await page.evaluate(() => ({ lt: [...(window as any).__lt], loaf: [...(window as any).__loaf] }));
    console.log(`ABOUT PERF ${vp.w} open lt=${JSON.stringify(o.lt)} loaf=${JSON.stringify(o.loaf)} | close lt=${JSON.stringify(c.lt)} loaf=${JSON.stringify(c.loaf)}`);
    expect(o.lt.filter((d) => d > 50)).toEqual([]);
    expect(c.lt.filter((d) => d > 50)).toEqual([]);
  });
}
