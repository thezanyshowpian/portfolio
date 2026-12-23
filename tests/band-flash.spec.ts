import { test, expect } from '@playwright/test';

// Regression: on the first scroll after a fresh load the confidence band flashed fully visible, vanished,
// then faded in. Cause: .band had no initial opacity, so its first inline opacity:0 transitioned 1 -> 0.
test('band never shows before its intended fade-in, then fades in monotonically', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1512, height: 982 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    const w = window as unknown as { __s: { c: number; i: number; v: number }[] };
    w.__s = [];
    const tick = () => {
      const b = document.getElementById('band');
      if (b) {
        const i = parseFloat(b.style.opacity);
        const drawn = (b.getAttribute('d') || '').length > 0;
        const fo = parseFloat(getComputedStyle(document.getElementById('fit')!).opacity);
        const c = parseFloat(getComputedStyle(b).opacity);
        // v: effective on-screen opacity (0 while nothing is drawn)
        w.__s.push({ c, i: Number.isNaN(i) ? -1 : i, v: drawn ? c * fo : 0 });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.goto('/');
  await page.waitForLoadState('load');
  await page.waitForTimeout(1500); // let the worker fits arrive, as a real first visit would
  await page.mouse.move(700, 500);
  for (let k = 0; k < 140; k++) {
    await page.mouse.wheel(0, 90);
    await page.waitForTimeout(24);
  }
  await page.waitForTimeout(600);
  const s = await page.evaluate(() => (window as unknown as { __s: { c: number; i: number; v: number }[] }).__s);
  await ctx.close();

  expect(s.length).toBeGreaterThan(100);
  // 1. computed opacity may exceed ~0 only once the script has asked for a visible band
  let wanted = false;
  let early = -1;
  s.forEach((x, n) => {
    if (x.i > 0.02) wanted = true;
    if (!wanted && x.v > 0.01 && early < 0) early = n;
  });
  expect(early, `band visible at sample ${early} before any intended fade-in`).toBe(-1);
  // 2. the intended fade-in actually happens (band reaches full)
  expect(Math.max(...s.map((x) => x.c))).toBeGreaterThan(0.9);
  // 3. no spike-then-vanish: once visible (>0.05) computed opacity never drops back below 0.05 on the way down the page
  const first = s.findIndex((x) => x.v > 0.05);
  expect(first).toBeGreaterThanOrEqual(0);
  const dips = s.slice(first).filter((x) => x.c < 0.02 && x.v === 0 && x.i > 0).length;
  expect(dips, 'band vanished after first appearing').toBe(0);
});
