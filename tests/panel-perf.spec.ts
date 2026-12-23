import { test, expect, type Page } from '@playwright/test';

// Long-task / frame-gap / LoAF probe for OPEN and CLOSE of the four expandable cards,
// at 1440x900 (gated: no long task > 50 ms) and 390x844 (gated the same way; numbers reported).
const slugs = ['inter-iit', 'systematic-alpha-engine', 'neural-world-model', 'this-portfolio'];
const viewports = [
  { w: 1440, h: 900 },
  { w: 390, h: 844 },
];

const probe = () => {
  const w = window as any;
  w.__lt = [];
  w.__loaf = [];
  w.__gaps = [];
  w.__last = 0;
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries() as any[]) {
        const sc = (e.scripts || []).reduce((a: number, x: any) => a + x.duration, 0);
        const end = e.startTime + e.duration;
        w.__loaf.push({
          d: Math.round(e.duration),
          script: Math.round(sc),
          styleLayout: Math.round(e.styleAndLayoutStart ? end - e.styleAndLayoutStart : 0),
          render: Math.round(e.renderStart ? end - e.renderStart : 0),
          inv: (e.scripts || []).map((x: any) => `${x.invoker}`).join(',').slice(0, 120),
        });
      }
    }).observe({ type: 'long-animation-frame', buffered: true });
  } catch {}
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__lt.push(Math.round(e.duration)); }).observe({ type: 'longtask', buffered: true });
  } catch {}
  const tick = (t: number) => {
    if (w.__last) w.__gaps.push(t - w.__last);
    w.__last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
const reset = (page: Page) => page.evaluate(() => { const w = window as any; w.__lt.length = 0; w.__loaf.length = 0; w.__gaps.length = 0; w.__last = 0; });
const read = (page: Page) => page.evaluate(() => {
  const w = window as any;
  const gaps = w.__gaps as number[];
  const worst = (w.__loaf as any[]).reduce((a, x) => (!a || x.d > a.d ? x : a), null);
  return {
    lt: [...w.__lt] as number[],
    gap: Math.round(Math.max(0, ...gaps)),
    slow: gaps.filter((g) => g > 25).length, // frames that took longer than ~1.5 vsyncs
    frames: gaps.length,
    loaf: worst ? worst.d : 0,
    why: worst ? `script=${worst.script} styleLayout=${worst.styleLayout} render=${worst.render} inv=${worst.inv}` : '',
  };
});
// wait for every running/pending WAAPI/CSS animation to finish (no fixed sleep for the animation itself)
const settled = (page: Page) => page.evaluate(async () => {
  await Promise.all(document.getAnimations().filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished.catch(() => {})));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
});
const fmt = (m: Awaited<ReturnType<typeof read>>) =>
  `lt>50=${m.lt.filter((d) => d > 50).length} maxLT=${Math.max(0, ...m.lt)}ms gap=${m.gap}ms slow=${m.slow}/${m.frames} loaf=${m.loaf}ms`;

for (const vp of viewports) {
  for (const slug of slugs) {
    test(`panel perf: ${slug} (${vp.w}x${vp.h}) open + close`, async ({ page }) => {
      await page.setViewportSize({ width: vp.w, height: vp.h });
      await page.addInitScript(probe);
      await page.goto('/');
      await page.locator('#projects').scrollIntoViewIfNeeded();
      await page.waitForTimeout(1500); // the panel chunk loads on idle
      if (slug === 'this-portfolio') await page.locator('#pmore-toggle').click();
      await settled(page);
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
      await expect(page.locator('#pstage')).toBeHidden({ timeout: 3000 });
      await settled(page);
      await page.waitForTimeout(500);
      const close = await read(page);
      console.log(`PERF ${vp.w} ${slug} OPEN ${fmt(open)} | CLOSE ${fmt(close)}`);
      if (open.loaf) console.log(`LOAF ${vp.w} ${slug} open ${open.why}`);
      if (close.loaf) console.log(`LOAF ${vp.w} ${slug} close ${close.why}`);
      expect(open.lt.filter((d) => d > 50)).toEqual([]);
      expect(close.lt.filter((d) => d > 50)).toEqual([]);
    });
  }
}

test('probe self-check: a 120 ms busy loop registers as a long task', async ({ page }) => {
  await page.addInitScript(probe);
  await page.goto('/');
  await reset(page);
  await page.evaluate(() => { setTimeout(() => { const t = performance.now(); while (performance.now() - t < 120); }, 0); });
  await page.waitForTimeout(300);
  expect((await read(page)).lt.some((d) => d >= 100)).toBe(true);
});
