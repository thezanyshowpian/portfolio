import { test, expect, type Page } from '@playwright/test';

// The scroll-driven fit backdrop must not jump when a project card opens or closes.
// Sample the rendered curve + band + point count + opacity every animation frame and compare the largest
// frame-to-frame change across open/close with the largest one seen while scrolling normally.
const SLUGS = ['inter-iit', 'systematic-alpha-engine'];
const VIEWS = [[1440, 900], [390, 844]] as const;

type Sample = { t: number; y: number; sh: number; c: number[]; b: number[]; n: number; op: number; co: number };

const startSampling = (page: Page) => page.evaluate(() => {
  const w = window as any;
  w.__s = [] as any[];
  w.__run = true;
  const num = (d: string | null) => (d ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const tick = (t: number) => {
    if (!w.__run) return;
    const fit = document.getElementById('fit')!;
    w.__s.push({
      t, y: scrollY, sh: document.documentElement.scrollHeight,
      c: num(document.getElementById('curve')!.getAttribute('d')),
      b: num(document.getElementById('band')!.getAttribute('d')),
      n: document.querySelectorAll('#pts circle:not([visibility])').length,
      op: parseFloat(fit.style.opacity || '0'),
      co: parseFloat(document.getElementById('curve')!.style.opacity || '0'),
    });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
const stopSampling = (page: Page): Promise<Sample[]> => page.evaluate(() => { (window as any).__run = false; return (window as any).__s; });

// largest per-frame change of the drawn curve (px, max over vertices), band and opacities (x1000 -> px-like)
const maxDelta = (s: Sample[]) => {
  let m = 0;
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1], b = s[i];
    const dv = (p: number[], q: number[]) => (p.length === q.length ? Math.max(0, ...p.map((v, k) => Math.abs(v - q[k]))) : p.length || q.length ? 1e4 : 0);
    m = Math.max(m, dv(a.c, b.c), dv(a.b, b.b), Math.abs(a.op - b.op) * 1000, Math.abs(a.co - b.co) * 1000);
  }
  return m;
};

const settle = (page: Page) => page.waitForTimeout(900);

for (const [w, h] of VIEWS) {
  test(`fit curve does not jump when a card opens or closes at ${w}x${h}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: w, height: h });
    await page.goto('/');
    await page.waitForLoadState('load');
    // all four MLP fits trained (the stage count rescales progress, so wait until it stops changing)
    await page.evaluate(() => scrollTo(0, document.getElementById('projects')!.getBoundingClientRect().top + scrollY));
    await page.waitForFunction(() => {
      const c = document.getElementById('mlpC')?.textContent ?? '';
      return c.includes('train MSE') && !c.includes('training');
    }, null, { timeout: 30_000 });
    await page.waitForTimeout(500);

    // reference: ordinary fast scrolling (40 px every frame, ~2400 px/s) through and past the Projects section
    const top = await page.evaluate(() => document.getElementById('projects')!.getBoundingClientRect().top + scrollY);
    await page.evaluate((y) => scrollTo(0, y), top - 300);
    await page.waitForTimeout(400);
    await startSampling(page);
    await page.evaluate(() => new Promise<void>((done) => {
      let i = 0;
      const step = () => { scrollBy(0, 40); if (++i < 40) requestAnimationFrame(step); else done(); };
      requestAnimationFrame(step);
    }));
    await page.waitForTimeout(300);
    const normal = maxDelta(await stopSampling(page));
    expect(normal, 'ordinary scrolling must move the curve (sanity)').toBeGreaterThan(0);

    const report: string[] = [];
    for (const slug of SLUGS) {
      for (const off of [-40, 200]) {
        await page.evaluate(() => scrollTo(0, 0));
        await page.waitForTimeout(100);
        await page.evaluate(([y, o]) => scrollTo(0, (document.getElementById('projects')!.getBoundingClientRect().top + scrollY) + (o as number)), [0, off]);
        await page.waitForTimeout(500);
        const btn = page.locator(`#projects .pcard[data-slug="${slug}"] .pexp`);
        await btn.scrollIntoViewIfNeeded();
        await page.waitForTimeout(400);
        await startSampling(page);
        await page.waitForTimeout(200);
        await btn.click();
        await expect(page.locator('#ppanel')).toBeVisible();
        await settle(page); await page.waitForTimeout(400);
        const open = await stopSampling(page);
        await startSampling(page);
        await page.waitForTimeout(100);
        await page.keyboard.press('Escape');
        await expect(page.locator('#ppanel')).toBeHidden();
        await settle(page); await page.waitForTimeout(400);
        const close = await stopSampling(page);
        const dOpen = maxDelta(open), dClose = maxDelta(close);
        const inputs = (s: Sample[]) => `y ${Math.min(...s.map((x) => x.y)).toFixed(0)}-${Math.max(...s.map((x) => x.y)).toFixed(0)} sh ${Math.min(...s.map((x) => x.sh))}-${Math.max(...s.map((x) => x.sh))}`;
        report.push(`${slug}@${off}: open ${dOpen.toFixed(1)} (${inputs(open)}) close ${dClose.toFixed(1)} (${inputs(close)}) normal ${normal.toFixed(1)}`);
        expect.soft(dOpen, `open ${slug}@${off} (${inputs(open)})`).toBeLessThanOrEqual(normal + 0.01);
        expect.soft(dClose, `close ${slug}@${off} (${inputs(close)})`).toBeLessThanOrEqual(normal + 0.01);
      }
    }
    console.log(`fit-jump ${w}x${h}\n` + report.join('\n'));
  });
}
