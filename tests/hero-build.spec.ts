import { test, expect, type Page } from '@playwright/test';
import { record, getStarts, buildOrder, buildDone } from './helpers/hero';

// Hero build-in at desktop 1512 (spec hero.md: paths assemble left to right, then stay visible but dim).
test.use({ viewport: { width: 1512, height: 900 } });

const runs = (page: Page) => page.evaluate(() => (window as any).__R.runs as number);
const isOn = (page: Page) => page.evaluate(() => document.getElementById('tf')!.classList.contains('assemble'));

async function firstBuildDone(page: Page) {
  await page.goto('/');
  await expect(page.locator('#tf')).toBeVisible();
  await buildDone(page, 1);
}

test.describe('hero build-in desktop @hero', () => {
  test('wide diagram, builds in left to right (x-order monotonic), not top to bottom', async ({ page }) => {
    await record(page);
    await firstBuildDone(page);
    await expect(page.locator('#tf')).not.toHaveClass(/\bcp\b/);
    const vb = await page.locator('#tf').getAttribute('viewBox');
    expect(vb).toMatch(/^0 0 1240 /);
    const s = await getStarts(page, 1);
    expect(s.length, 'build-in animations sampled').toBeGreaterThan(50);
    const o = buildOrder(s, 'xc');
    expect(o.stages).toBeGreaterThan(8);
    expect(o.timeVsDelay, 'stages start in delay order').toBeGreaterThan(0.95);
    expect(o.posVsDelay, 'later stages sit further right').toBeGreaterThan(0.85);
    expect(o.lastMed - o.firstMed).toBeGreaterThan(600);
    // negative: the same stages are NOT ordered top to bottom on the wide diagram (that is the phone layout)
    expect(buildOrder(s, 'yc').posVsDelay).toBeLessThan(0.85);
  });

  test('paths stay in the DOM and visible but dim after the build completes', async ({ page }) => {
    await record(page);
    await page.goto('/');
    const nDuring = await page.evaluate(() => document.querySelectorAll('#tf .rib:not(.flow)').length);
    expect(nDuring).toBeGreaterThan(10);
    await buildDone(page, 1);
    expect(await isOn(page)).toBe(false);
    const info = await page.evaluate(() => {
      const svg = document.getElementById('tf')!;
      const ribs = [...svg.querySelectorAll<SVGElement>('.rib:not(.flow)')];
      const cs = ribs.map(r => getComputedStyle(r));
      return {
        n: ribs.length,
        opac: cs.map(c => parseFloat(c.strokeOpacity)),
        hidden: cs.filter(c => c.display === 'none' || c.visibility === 'hidden').length,
        sized: ribs.filter(r => { const b = r.getBoundingClientRect(); return b.width > 0 || b.height > 0; }).length,
        dash: cs.filter(c => c.strokeDasharray !== 'none').length,
        svgOpacity: parseFloat(getComputedStyle(svg).opacity),
        hb: svg.getAnimations({ subtree: true }).filter(a => /^hb-/.test((a as CSSAnimation).animationName)).length,
      };
    });
    expect(info.n).toBeGreaterThanOrEqual(nDuring - 2); // not removed (a rebuild may differ by the flow clones only)
    expect(info.hidden).toBe(0);
    expect(info.sized).toBe(info.n);
    expect(info.svgOpacity).toBe(1);
    expect(info.hb, 'no build-in animation left running').toBe(0);
    expect(info.dash, 'dash trick removed once built').toBe(0);
    // "dim": every resting path has a low but non-zero opacity
    const med = [...info.opac].sort((a, b) => a - b)[Math.floor(info.opac.length / 2)];
    expect(med).toBeGreaterThan(0.05);
    expect(med).toBeLessThan(0.5);
    expect(Math.min(...info.opac)).toBeGreaterThan(0);
  });

  test('typing alone does not restart the build; pressing Enter with a new prompt does, then finishes', async ({ page }) => {
    test.setTimeout(90000);
    await page.route('**/api/predict', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"v":1,"ok":false,"error":"disabled"}' }));
    await record(page);
    await firstBuildDone(page);
    const before = await runs(page);
    expect(before).toBe(1);
    const inp = page.locator('#inp');
    await inp.fill('Building quiet little machines');
    await page.waitForTimeout(1500); // negative: no restart without Enter
    expect(await runs(page)).toBe(before);
    expect(await isOn(page)).toBe(false);
    await inp.press('Enter');
    await expect.poll(() => runs(page), { timeout: 15000 }).toBe(before + 1); // build-in state restarts
    await buildDone(page, 2); // then finishes
    const s = await getStarts(page, 2);
    expect(s.length).toBeGreaterThan(50);
    expect(buildOrder(s, 'xc').posVsDelay).toBeGreaterThan(0.85);
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', /quiet little/i);
    expect(await page.locator('#tf .rib:not(.flow)').count()).toBeGreaterThan(10);
  });
});
