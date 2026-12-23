import { test, expect, type Page } from '@playwright/test';

// Long-task / frame-gap probe for the four expandable cards. Mode: OLD (pre-v2 selectors) via PERF_OLD=1.
const OLD = !!process.env.PERF_OLD;
const slugs = ['inter-iit', 'systematic-alpha-engine', 'neural-world-model', 'this-portfolio'];

const probe = () => {
  const w = window as any;
  w.__lt = [];
  w.__gap = { max: 0, last: 0 };
  w.__loaf = [];
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries() as any[]) { w.__loaf.push(Math.round(e.duration)); const sc = (e.scripts || []).reduce((a: number, x: any) => a + x.duration, 0); w.__loafd = `dur=${Math.round(e.duration)} script=${Math.round(sc)} render=${Math.round(e.startTime + e.duration - e.renderStart)} styleLayout=${Math.round(e.startTime + e.duration - (e.styleAndLayoutStart || e.renderStart))} inv=${(e.scripts || []).map((x: any) => x.invoker).join(',')}`; if (e.duration >= (w.__loafmax || 0)) { w.__loafmax = e.duration; w.__loafbest = w.__loafd; } } }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lt.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true });
  } catch {}
  const tick = (t: number) => {
    if (w.__gap.last) w.__gap.max = Math.max(w.__gap.max, t - w.__gap.last);
    w.__gap.last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
const reset = (page: Page) => page.evaluate(() => { const w = window as any; w.__lt.length = 0; w.__loaf.length = 0; w.__loafmax = 0; w.__loafbest = ''; w.__gap.max = 0; w.__gap.last = 0; });
const read = (page: Page) => page.evaluate(() => { const w = window as any; return { lt: [...w.__lt] as number[], gap: Math.round(w.__gap.max), loaf: Math.max(0, ...w.__loaf) as number, why: (w.__loafbest || '') as string }; });
const settled = (page: Page) => page.evaluate(async () => {
  const t0 = performance.now();
  while (performance.now() - t0 < 3000) {
    if (!document.getAnimations().some((a) => a.playState === 'running' || a.playState === 'pending')) break;
    await new Promise((r) => setTimeout(r, 50));
  }
});

for (const slug of slugs) {
  test(`panel perf: ${slug} (1440x900)`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(probe);
    await page.goto('/');
    await page.locator('#projects').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500); // lazy panel chunk loads on idle
    if (slug === 'this-portfolio') await page.locator('#pmore-toggle').click();
    await page.waitForTimeout(800);
    const exp = page.locator(`#projects .pcard[data-slug="${slug}"] .pexp`);
    await exp.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await reset(page);
    await exp.click();
    await expect(page.locator('#ppanel')).toBeVisible();
    await settled(page);
    await page.waitForTimeout(500);
    const open = await read(page);
    await reset(page);
    await page.keyboard.press('Escape');
    await expect(page.locator(OLD ? '#ppanel' : '#pstage')).toBeHidden({ timeout: 3000 });
    await settled(page);
    await page.waitForTimeout(500);
    const close = await read(page);
    console.log(`PERF ${slug} open: n=${open.lt.length} max=${Math.max(0, ...open.lt)}ms gap=${open.gap}ms loaf=${open.loaf}ms | close: n=${close.lt.length} max=${Math.max(0, ...close.lt)}ms gap=${close.gap}ms loaf=${close.loaf}ms`);
    if (open.loaf) console.log(`LOAF ${slug} ${open.why}`);
    expect(open.lt.filter((d) => d > 50)).toEqual([]);
    expect(close.lt.filter((d) => d > 50)).toEqual([]);
  });
}

test('probe self-check: a 120 ms busy loop registers as a long task', async ({ page }) => {
  await page.addInitScript(probe);
  await page.goto('/');
  await reset(page);
  await page.evaluate(() => { setTimeout(() => { const t = performance.now(); while (performance.now() - t < 120); }, 0); });
  await page.waitForTimeout(300);
  expect((await read(page)).lt.some((d) => d >= 100)).toBe(true);
});
