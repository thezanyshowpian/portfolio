import { test, expect, type Page } from '@playwright/test';
import { record, getStarts, buildOrder, buildDone, phoneFlow } from './helpers/hero';

// Phone hero (p2-7, p2-9): compact top-to-bottom diagram below 760px, wide diagram from 760px up.
const heroOverflow = (page: Page) => page.evaluate(() => {
  const h = document.getElementById('hero')!;
  const vw = document.documentElement.clientWidth;
  const right = Math.max(...[...h.querySelectorAll('*')].filter(e => !e.closest('.scroller') || getComputedStyle(e.closest('.scroller')!).display !== 'none')
    .map(e => e.getBoundingClientRect()).filter(r => r.width > 0).map(r => r.right));
  return { sw: h.scrollWidth, cw: h.clientWidth, vw, right };
});

for (const [w, h] of [[375, 812], [412, 915]] as const) {
  test.describe(`phone hero ${w}x${h} @hero`, () => {
    test.use({ viewport: { width: w, height: h } });

    test('#tf is the compact svg; wide diagram removed; no horizontal overflow', async ({ page }) => {
      await record(page);
      await page.goto('/');
      const tf = page.locator('#tf');
      await expect(tf).toBeVisible();
      await expect(tf).toHaveClass(/\bcp\b/);
      await expect(tf).toHaveAttribute('viewBox', /^0 0 340 /);
      await expect(page.locator('#tfm')).toHaveCount(0);
      await expect(page.locator('#hero .scroller')).toBeHidden();
      await expect(page.locator('#hero svg#tf')).toHaveCount(1);
      const o = await heroOverflow(page);
      expect(o.sw, JSON.stringify(o)).toBeLessThanOrEqual(o.cw);
      expect(o.right, JSON.stringify(o)).toBeLessThanOrEqual(o.vw + 0.5);
      const box = (await tf.boundingBox())!;
      expect(box.width).toBeLessThanOrEqual(w);
      expect(box.height, 'compact diagram is tall, not a wide strip').toBeGreaterThan(box.width);
    });

    test('prompt change builds in top to bottom (y-order), not left to right; probabilities shown', async ({ page }) => {
      test.setTimeout(60000);
      await page.route('**/api/predict', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"v":1,"ok":false,"error":"disabled"}' }));
      await record(page);
      await page.goto('/');
      await expect(page.locator('#tf')).toBeVisible();
      await buildDone(page, 1); // first load now builds in too (run 1)
      await page.locator('#inp').fill('I build small tools');
      await page.locator('#inp').press('Enter');
      await buildDone(page, 2);
      const s = await getStarts(page, 2);
      expect(s.length).toBeGreaterThan(40);
      const y = buildOrder(s, 'yc');
      expect(y.stages).toBeGreaterThan(8);
      expect(y.timeVsDelay).toBeGreaterThan(0.95);
      expect(y.posVsDelay, 'later stages sit lower').toBeGreaterThan(0.9);
      expect(y.lastMed - y.firstMed).toBeGreaterThan(300);
      expect(buildOrder(s, 'xc').posVsDelay, 'negative: not an x-ordered build').toBeLessThan(0.85);
      await expect.poll(() => page.locator('#tf [data-role="pct"]').first().textContent(), { timeout: 20000 }).toMatch(/^\d+(\.\d+)?%$/);
      const pcts = await page.locator('#tf [data-role="pct"]').allTextContents();
      expect(pcts.filter(t => /^\d+(\.\d+)?%$/.test(t)).length).toBeGreaterThanOrEqual(5);
      await expect(page.locator('#tf [data-role="opct"]')).toHaveText(/%$/);
      await expect(page.locator('#tf [data-role="cand"]').first()).not.toHaveText('');
    });

    // SUSPECTED PRODUCT BUG (owner: P2 hero): Hero.astro renders #tf with class="assemble" but #tfm (compact) without it,
    // so on first load the phone hero has no build-in at all (only a prompt change builds in). Remove .fail() once fixed.
    test('first load plays the build-in (SSR frame carries the assemble class)', async ({ page }) => {
      await record(page);
      await page.goto('/');
      await expect(page.locator('#tf')).toBeVisible();
      await expect.poll(() => page.evaluate(() => (window as any).__R.runs), { timeout: 5000 }).toBeGreaterThanOrEqual(1);
    });

    test('default run ends at "learn fast" (two generated words, no third)', async ({ page }) => {
      test.setTimeout(90000);
      await record(page);
      await page.goto('/');
      await expect.poll(() => page.evaluate(() => (window as any).__R.gens.includes('learn fast')), { timeout: 60000 }).toBe(true);
      const r = await page.evaluate(() => ({ max: (window as any).__R.genMax, gens: (window as any).__R.gens }));
      expect(r.max).toBe(2);
      expect(r.gens.slice(0, 2)).toEqual(['learn', 'learn fast']);
    });
  });
}

// p2-9: the phone diagram is ONE connected top-to-bottom flow (no reserved empty bands), at every common phone width.
type Flow = Awaited<ReturnType<typeof phoneFlow>>;
const assertFlow = (f: Flow) => {
  const msg = JSON.stringify(f.stages);
  for (let k = 1; k < f.stages.length; k++) {
    const a = f.stages[k - 1], b = f.stages[k];
    expect(a.n, `${a.name} present`).toBeGreaterThan(0);
    expect(b.top - a.bottom, `gap ${a.name} -> ${b.name} (SVG units) ${msg}`).toBeLessThanOrEqual(40);
    expect(b.top, `${b.name} sits below ${a.name}`).toBeGreaterThan(a.top);
  }
  const S = Object.fromEntries(f.stages.map(s => [s.name, s]));
  // horizontal: everything inside the 340-wide viewBox
  for (const s of f.stages) { expect(s.left, s.name).toBeGreaterThanOrEqual(0); expect(s.right, s.name).toBeLessThanOrEqual(340); }
  // ribbons attention -> out: one per column, starting inside the attention band, ending at the out line
  expect(f.ribOut.length).toBe(S.out.n);
  for (const r of f.ribOut) {
    expect(r.top).toBeGreaterThanOrEqual(S.attention.top);
    expect(r.top).toBeLessThanOrEqual(S.attention.bottom);
    expect(Math.abs(r.bottom - S.out.top), 'attention->out ribbon reaches the out line').toBeLessThanOrEqual(4);
  }
  // out -> mlp ribbons
  expect(f.ribMlp.some(r => Math.abs(r.top - S.out.bottom) <= 4 && Math.abs(r.bottom - S.mlp.top) <= 2), 'out->mlp ribbon').toBe(true);
  // mlp -> softmax: every visible fan path starts at the MLP bottom and ends on a softmax row
  expect(f.logits.length).toBeGreaterThanOrEqual(4);
  for (const r of f.logits) {
    expect(Math.abs(r.top - S.mlp.bottom), 'fan starts at the MLP').toBeLessThanOrEqual(2);
    expect(r.bottom).toBeGreaterThanOrEqual(S.softmax.top);
    expect(r.bottom).toBeLessThanOrEqual(S.softmax.bottom);
  }
  // no empty band before "other": it sits one row below the last filled candidate
  if (f.candY.length) expect(f.otherY - Math.max(...f.candY), 'other follows the last candidate').toBeLessThanOrEqual(23);
  // no empty band at the bottom: the viewBox ends right under the softmax block
  const vbH = Number((f.vb || '').split(' ')[3]);
  expect(vbH - S.softmax.bottom).toBeLessThanOrEqual(16);
};

for (const [w, h] of [[320, 640], [375, 812], [390, 844], [412, 915]] as const) {
  test.describe(`phone flow ${w}x${h} @hero`, () => {
    test.use({ viewport: { width: w, height: h }, hasTouch: true });

    test('one connected top-to-bottom flow; fixed height through build-in and prompt change; tap + keys focus a token', async ({ page }) => {
      test.setTimeout(60000);
      await page.route('**/api/predict', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"v":1,"ok":false,"error":"disabled"}' }));
      await record(page);
      await page.goto('/');
      const tf = page.locator('#tf');
      await expect(tf).toHaveClass(/\bcp\b/);
      const o = await heroOverflow(page);
      expect(o.sw, JSON.stringify(o)).toBeLessThanOrEqual(o.cw);
      expect(o.right, JSON.stringify(o)).toBeLessThanOrEqual(o.vw + 0.5);
      const ssr = await phoneFlow(page);
      assertFlow(ssr);
      const h0 = (await tf.boundingBox())!.height;
      await buildDone(page, 1);
      expect((await tf.boundingBox())!.height).toBe(h0);
      // after the first predictions land (packed "other"), and after a prompt change + rebuild: same box, still one flow
      await expect.poll(() => page.locator('#tf [data-role="pct"]').first().textContent(), { timeout: 20000 }).toMatch(/\d\.\d\d%$/);
      assertFlow(await phoneFlow(page));
      await page.locator('#inp').fill('I build small tools');
      await page.locator('#inp').press('Enter');
      await buildDone(page, 2);
      const f2 = await phoneFlow(page);
      expect(f2.vb).toBe(ssr.vb);
      expect((await tf.boundingBox())!.height).toBe(h0);
      assertFlow(f2);
      // tap a token: its attention row lights up; tap again: off
      const lbl = page.locator('#tf [data-g="tok"]').nth(2);
      await lbl.tap();
      await expect(tf).toHaveClass(/\bfocus\b/);
      expect(await page.locator('#tf .dot.dhl[data-i="2"]').count()).toBe(3);
      await lbl.tap();
      await expect(tf).not.toHaveClass(/\bfocus\b/);
      // keyboard: focus the first token, arrow down moves to the next one
      await page.locator('#tf [data-g="tok"]').first().focus();
      await page.keyboard.press('ArrowDown');
      await expect(page.locator('#tf [data-g="tok"]').nth(1)).toBeFocused();
      await expect(page.locator('#tf [data-g="tok"]').nth(1)).toHaveAttribute('aria-label', /^token 2: .+, show its attention$/);
    });
  });
}

test.describe('phone hero reduced motion @hero', () => {
  test.use({ viewport: { width: 375, height: 812 }, reducedMotion: 'reduce' });
  test('static frame: no running animations, filled diagram, no autoplay progress', async ({ page }) => {
    await record(page);
    await page.goto('/');
    await expect(page.locator('#tf')).toHaveClass(/\bcp\b/);
    await expect(page.locator('#tf [data-role="pct"]').first()).toHaveText(/%$/, { timeout: 15000 });
    await expect(page.locator('#tf')).not.toHaveClass(/assemble/);
    const running = await page.evaluate(() => document.getElementById('hero')!.getAnimations({ subtree: true }).filter(a => a.playState === 'running').map(a => (a as CSSAnimation).animationName || a.constructor.name));
    expect(running).toEqual([]);
    await expect(page.locator('#sent .gen')).toHaveText('learn');
    await page.waitForTimeout(2500); // negative: a looping run would have added a word / rebuilt by now
    await expect(page.locator('#sent .gen')).toHaveText('learn');
    expect(await page.evaluate(() => (window as any).__R.runs)).toBeLessThanOrEqual(1);
  });
});

test.describe('hero layout switch @hero', () => {
  const mode = async (page: Page) => ({
    cp: await page.locator('#tf').evaluate(e => e.classList.contains('cp')),
    vb: await page.locator('#tf').getAttribute('viewBox'),
    tfm: await page.locator('#tfm').count(),
  });
  test('desktop 1512 still shows the wide diagram', async ({ page }) => {
    await page.setViewportSize({ width: 1512, height: 900 });
    await page.goto('/');
    await expect(page.locator('#tf')).toBeVisible();
    expect(await mode(page)).toEqual({ cp: false, vb: expect.stringMatching(/^0 0 1240 /), tfm: 0 });
    await expect(page.locator('#hero .scroller')).toBeVisible();
    await expect(page.locator('#hero .cmp')).toBeHidden();
  });
  for (const [w, compact] of [[759, true], [760, false]] as const) {
    test(`boundary ${w}px -> ${compact ? 'compact' : 'wide'}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: 900 });
      await page.goto('/');
      await expect(page.locator('#tf')).toBeVisible();
      const m = await mode(page);
      expect(m.cp).toBe(compact);
      expect(m.vb).toMatch(compact ? /^0 0 340 / : /^0 0 1240 /);
      expect(m.tfm).toBe(0);
    });
  }
  test('crossing the boundary live reloads into the other layout', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    await page.goto('/');
    await expect(page.locator('#tf')).not.toHaveClass(/\bcp\b/);
    await page.setViewportSize({ width: 700, height: 900 });
    await expect(page.locator('#tf')).toHaveClass(/\bcp\b/, { timeout: 15000 });
    await page.setViewportSize({ width: 900, height: 900 });
    await expect(page.locator('#tf')).not.toHaveClass(/\bcp\b/, { timeout: 15000 });
  });
});

test.describe('320px viewport @hero', () => {
  test.use({ viewport: { width: 320, height: 640 } });
  test('hero itself has no horizontal overflow', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#tf')).toBeVisible();
    const o = await heroOverflow(page);
    expect(o.sw, JSON.stringify(o)).toBeLessThanOrEqual(o.cw);
    expect(o.right, JSON.stringify(o)).toBeLessThanOrEqual(o.vw + 0.5);
  });
  test('whole document has no horizontal overflow at 320px (Skills terminal)', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(500);
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    expect(m.sw, JSON.stringify(m)).toBeLessThanOrEqual(m.cw);
  });
});
