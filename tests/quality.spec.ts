import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { PREVIEW_PORT } from '../scripts/dev/ports.mjs';

for (const theme of ['dark', 'light'] as const) {
  test(`axe: 0 serious/critical (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.waitForTimeout(1000);
    const r = await new AxeBuilder({ page }).analyze();
    const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(
      bad.map((v) => `${v.impact} ${v.id}: ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join(' | ')} (${v.nodes.length} nodes)`),
    ).toEqual([]);
  });
}

for (const w of [375, 768, 1280, 1512, 1920]) {
  test(`no horizontal overflow @${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto('/');
    await page.waitForTimeout(500);
    const m = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, bw: document.body.scrollWidth,
    }));
    expect(Math.max(m.sw, m.bw), JSON.stringify(m)).toBeLessThanOrEqual(m.cw);
  });
}

test('prefers-reduced-motion: no running looping animations', async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${PREVIEW_PORT}/`);
  await page.waitForTimeout(1500);
  const max = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.evaluate((y) => window.scrollTo(0, y), max); // trigger contact intro too
  await page.waitForTimeout(1500);
  const running = await page.evaluate(() =>
    document.getAnimations()
      .filter((a) => a.playState === 'running')
      .map((a) => {
        const t = a.effect?.getTiming();
        const el = (a.effect as KeyframeEffect | null)?.target as Element | null;
        return { el: el ? el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.getAttribute('class') ? '.' + el.getAttribute('class')!.split(' ')[0] : '') : '?', iter: t?.iterations, name: (a as any).animationName ?? (a as any).transitionProperty };
      })
      .filter((a) => a.iter === Infinity),
  );
  expect(running).toEqual([]);
  await ctx.close();
});

test('no long tasks > 100ms over 5s after load', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__lt = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) (window as any).__lt.push({ d: Math.round(e.duration), t: Math.round(e.startTime) });
    }).observe({ type: 'longtask', buffered: true });
  });
  await page.goto('/', { waitUntil: 'load' });
  const loadAt = await page.evaluate(() => Math.round(performance.now()));
  await page.waitForTimeout(5000);
  const lt: { d: number; t: number }[] = await page.evaluate(() => (window as any).__lt);
  const over = lt.filter((e) => e.t >= loadAt - 50 && e.d > 100);
  expect(over, `load at ${loadAt}ms; all longtasks: ${JSON.stringify(lt)}`).toEqual([]);
});
