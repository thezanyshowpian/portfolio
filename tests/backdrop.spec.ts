import { test, expect } from '@playwright/test';

for (const [w, h] of [[1512, 982], [1920, 1080], [2560, 1080], [390, 844]] as const) {
  test(`backdrop spans the full viewport width at ${w}x${h}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/');
    await page.waitForLoadState('load');
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight * 0.5));
    await page.waitForTimeout(800);
    const m = await page.evaluate(() => {
      const r = [...document.querySelectorAll('#pts circle:not([visibility])')].map((c) => c.getBoundingClientRect());
      return {
        n: r.length,
        left: Math.min(...r.map((b) => b.left)),
        right: Math.max(...r.map((b) => b.right)),
        iw: innerWidth,
        sw: document.documentElement.scrollWidth,
        fitOpacity: parseFloat(getComputedStyle(document.getElementById('fit')!).opacity),
      };
    });
    expect(m.n).toBeGreaterThan(100);
    expect(m.fitOpacity).toBeGreaterThan(0.3);
    expect(m.left, 'leftmost point').toBeLessThanOrEqual(m.iw * 0.05);
    expect(m.right, 'rightmost point').toBeGreaterThanOrEqual(m.iw * 0.95);
    expect(m.sw).toBeLessThanOrEqual(m.iw);
  });
}
