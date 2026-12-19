import { test, expect, type Page } from '@playwright/test';

// Nav polish: smooth in-page scroll, pointer-origin underline, résumé fill + scale. Desktop 1512 (links hidden below 760px).
test.use({ viewport: { width: 1512, height: 900 } });

const LINKS = ['about', 'projects', 'blog', 'contact'];
const link = (page: Page, name: string) => page.locator('nav .links > a', { hasText: new RegExp(`^${name}$`) });

async function startSampler(page: Page) {
  await page.evaluate(() => {
    const w = window as any; w.__ys = []; w.__stop = false;
    const f = () => { w.__ys.push(scrollY); if (!w.__stop) requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });
}
/** resolves once scrollY has been identical for 25 frames after at least one frame at the start value */
const settle = (page: Page) => page.evaluate(() => new Promise<number[]>((res, rej) => {
  const w = window as any; const t0 = performance.now();
  const chk = () => {
    const a: number[] = w.__ys;
    if (a.length > 40 && a.slice(-25).every(v => v === a[a.length - 1]) && (a.some(v => v !== a[0]) || performance.now() - t0 > 1500)) { w.__stop = true; res(a); }
    else if (performance.now() - t0 > 8000) rej(new Error('scroll never settled'));
    else requestAnimationFrame(chk);
  };
  chk();
}));

for (const name of LINKS) {
  test.describe(`scroll to #${name}`, () => {
    test('smooth: scrollY moves through intermediate values, lands on the section, hash updated', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#tf')).toBeVisible();
      await page.waitForTimeout(300);
      await startSampler(page);
      await link(page, name).click();
      const ys = await settle(page);
      const end = ys[ys.length - 1];
      const start = ys[0];
      expect(end).toBeGreaterThan(start + 100);
      const mid = new Set(ys.filter(y => y > start + 2 && y < end - 2));
      expect(mid.size, `intermediate scroll positions ${[...mid].slice(0, 5)}`).toBeGreaterThanOrEqual(4);
      for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeGreaterThanOrEqual(ys[i - 1] - 1); // monotonic downwards
      const land = await page.evaluate((id) => ({
        top: document.getElementById(id)!.getBoundingClientRect().top,
        y: scrollY, max: document.documentElement.scrollHeight - innerHeight, hash: location.hash,
      }), name);
      if (name === 'contact') expect(land.top < 4 || land.y >= land.max - 2, JSON.stringify(land)).toBe(true); // may bottom out
      else expect(Math.abs(land.top), JSON.stringify(land)).toBeLessThanOrEqual(4);
      expect(land.hash).toBe('#' + name);
    });
  });
}

test.describe('reduced motion scroll', () => {
  test.use({ reducedMotion: 'reduce' });
  test('instant jump: no intermediate scroll positions, hash updated', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#tf')).toBeVisible();
    await startSampler(page);
    await link(page, 'projects').click();
    const ys = await settle(page);
    const distinct = [...new Set(ys)];
    expect(distinct.length, `positions ${distinct}`).toBe(2); // start, then the target; nothing in between
    expect(Math.abs(await page.evaluate(() => document.getElementById('projects')!.getBoundingClientRect().top))).toBeLessThanOrEqual(4);
    expect(await page.evaluate(() => location.hash)).toBe('#projects');
  });
});

test('negative: the disabled kwazy link neither scrolls nor changes the hash', async ({ page }) => {
  await page.goto('/');
  await page.locator('nav a.kwazy').click({ force: true });
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => ({ y: scrollY, h: location.hash }))).toEqual({ y: 0, h: '' });
});

for (const theme of ['dark', 'light'] as const) {
  test.describe(`hover effects (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('#tf')).toBeVisible();
    });

    const underline = (page: Page, name: string) => page.evaluate((n) => {
      const a = [...document.querySelectorAll<HTMLElement>('nav .links > a')].find(e => e.textContent === n)!;
      const cs = getComputedStyle(a, '::after');
      const m = /matrix\(([^,]+),/.exec(cs.transform);
      return { s: m ? parseFloat(m[1]) : (cs.transform === 'none' ? 1 : NaN), ox: parseFloat(cs.transformOrigin), w: a.getBoundingClientRect().width, op: parseFloat(cs.opacity) };
    }, name);

    test('underline: starts collapsed, grows to full width from the pointer x, collapses on leave', async ({ page }) => {
      const a = link(page, 'projects');
      const box = (await a.boundingBox())!;
      await page.mouse.move(2, 2);
      const idle = await underline(page, 'projects');
      expect(idle.s).toBeCloseTo(0, 2);
      await page.evaluate(() => { // sample the grow
        const w = window as any; w.__u = []; w.__stop = false;
        const el = [...document.querySelectorAll<HTMLElement>('nav .links > a')].find(e => e.textContent === 'projects')!;
        const f = () => { const m = /matrix\(([^,]+),/.exec(getComputedStyle(el, '::after').transform); w.__u.push(m ? parseFloat(m[1]) : 1); if (!w.__stop) requestAnimationFrame(f); };
        requestAnimationFrame(f);
      });
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
      await expect.poll(async () => (await underline(page, 'projects')).s, { timeout: 3000 }).toBeCloseTo(1, 2);
      const u = await underline(page, 'projects');
      expect(u.ox).toBeGreaterThan(u.w * 0.2 - 5);
      expect(u.ox).toBeLessThan(u.w * 0.2 + 5);
      const samples: number[] = await page.evaluate(() => { (window as any).__stop = true; return (window as any).__u; });
      expect(samples.filter(v => v > 0.02 && v < 0.98).length, 'animated, not a jump').toBeGreaterThanOrEqual(1);
      for (let i = 1; i < samples.length; i++) expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1] - 0.001);
      // leave and re-enter from the right: origin follows the pointer
      await page.mouse.move(2, 2);
      await expect.poll(async () => (await underline(page, 'projects')).s, { timeout: 3000 }).toBeCloseTo(0, 2);
      await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
      await expect.poll(async () => (await underline(page, 'projects')).s, { timeout: 3000 }).toBeCloseTo(1, 2);
      const r = await underline(page, 'projects');
      expect(r.ox).toBeGreaterThan(r.w * 0.8 - 5);
      expect(r.ox).toBeLessThan(r.w * 0.8 + 5);
    });

    test('underline: hovering one link leaves the others collapsed', async ({ page }) => {
      const box = (await link(page, 'about').boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await expect.poll(async () => (await underline(page, 'about')).s, { timeout: 3000 }).toBeCloseTo(1, 2);
      for (const n of ['projects', 'blog', 'contact']) expect((await underline(page, n)).s).toBeCloseTo(0, 2);
    });

    const cv = (page: Page) => page.evaluate(() => {
      const b = document.getElementById('cvBtn')!;
      const cs = getComputedStyle(b), pe = getComputedStyle(b, '::before');
      const m = /matrix\(([^,]+),/.exec(cs.transform);
      const r = /circle\(\s*([\d.]+)(px|%)/.exec(pe.clipPath);
      return { scale: m ? parseFloat(m[1]) : 1, color: cs.color, radius: r ? parseFloat(r[1]) : -1, x: b.style.getPropertyValue('--ux'), fill: pe.backgroundColor };
    });

    test('résumé: fill grows from the pointer, scales ~1.05, text colour flips, click still opens the dialog', async ({ page }) => {
      const b = page.locator('#cvBtn');
      const box = (await b.boundingBox())!;
      await page.mouse.move(2, 2);
      const idle = await cv(page);
      expect(idle.radius).toBe(0);
      expect(idle.scale).toBeCloseTo(1, 2);
      await page.mouse.move(box.x + box.width * 0.15, box.y + box.height / 2);
      await expect.poll(async () => (await cv(page)).scale, { timeout: 3000 }).toBeCloseTo(1.05, 2);
      await expect.poll(async () => (await cv(page)).radius, { timeout: 3000 }).toBeGreaterThan(50);
      const on = await cv(page);
      expect(on.color).not.toBe(idle.color);
      expect(parseFloat(on.x)).toBeGreaterThan(5);
      expect(parseFloat(on.x)).toBeLessThan(30); // fill origin follows the pointer (15% of the button)
      expect(on.fill).not.toBe('rgba(0, 0, 0, 0)');
      await page.mouse.move(2, 2);
      await expect.poll(async () => (await cv(page)).radius, { timeout: 3000 }).toBe(0);
      await expect.poll(async () => (await cv(page)).scale, { timeout: 3000 }).toBeCloseTo(1, 2);
      await b.click();
      await expect(page.locator('#cvModal')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('#cvModal')).toBeHidden();
    });
  });
}

test.describe('résumé hover under reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });
  test('no scale pop-up (fill/colour only); dialog still opens', async ({ page }) => {
    await page.goto('/');
    const b = page.locator('#cvBtn');
    const box = (await b.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(() => b.evaluate(e => getComputedStyle(e).color)).not.toBe('rgb(236, 232, 223)'); // moved off the idle text colour
    expect(await b.evaluate(e => getComputedStyle(e).transform)).toBe('none');
    const w = (await b.boundingBox())!.width;
    expect(w).toBeCloseTo(box.width, 0);
    await b.click();
    await expect(page.locator('#cvModal')).toBeVisible();
  });
});
