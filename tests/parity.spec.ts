import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const profile = JSON.parse(fs.readFileSync(path.resolve('src/content/profile/profile.json'), 'utf8'));
const skills = JSON.parse(fs.readFileSync(path.resolve('src/content/skills/skills.json'), 'utf8')).groups as { folder: string; items: string[] }[];

test.describe('nav', () => {
  test('theme toggle sets data-theme, persists, fires themechange', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.evaluate(() => {
      (window as any).__tc = [];
      document.addEventListener('themechange', (e: any) => (window as any).__tc.push(e.detail?.theme));
    });
    await page.click('#themeBtn');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    expect(await page.evaluate(() => (window as any).__tc)).toEqual(['light']);
    expect(await page.evaluate(() => localStorage.getItem('theme'))).toBe('light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.click('#themeBtn');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test('resume modal open/close/Escape and download link', async ({ page }) => {
    await page.goto('/');
    const modal = page.locator('#cvModal');
    await expect(modal).toBeHidden();
    await page.click('#cvBtn');
    await expect(modal).toBeVisible();
    const dl = modal.locator('a[download]');
    await expect(dl).toHaveAttribute('href', '/resume.pdf');
    await page.click('#cvClose');
    await expect(modal).toBeHidden();
    await page.click('#cvBtn');
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    const res = await page.request.get('/resume.pdf');
    expect(res.status()).toBe(200);
  });
});

test('projects show more / less toggles aria-expanded', async ({ page }) => {
  await page.goto('/');
  const b = page.locator('#pmore');
  const more = page.locator('.pcard.more');
  expect(await more.count()).toBeGreaterThan(0);
  await expect(b).toHaveAttribute('aria-expanded', 'false');
  await expect(more.first()).toBeHidden();
  await b.click();
  await expect(b).toHaveAttribute('aria-expanded', 'true');
  await expect(more.first()).toBeVisible();
  await expect(b).toContainText('show less');
  await b.click();
  await expect(b).toHaveAttribute('aria-expanded', 'false');
  await expect(more.first()).toBeHidden();
});

test('blog card links out', async ({ page }) => {
  await page.goto('/');
  const a = page.locator('#blog a.bcard');
  await expect(a).toHaveCount(1);
  expect(await a.getAttribute('href')).toMatch(/^https?:\/\//);
  await expect(a).toHaveAttribute('target', '_blank');
});

test.describe('terminal', () => {
  test('every chip executes', async ({ page }) => {
    await page.goto('/');
    const chips = page.locator('#chips .chip');
    expect(await chips.count()).toBeGreaterThanOrEqual(3);
    await chips.first().click();
    await expect(page.locator('#tout .cmd').first()).toHaveText('ls skills', { timeout: 5000 });
    for (const q of ['ls skills/ml-data', 'cat skills/maths', 'help']) {
      await page.locator('#chips .chip', { hasText: q }).first().click();
      await expect(page.locator('#tout .cmd').last()).toHaveText(q, { timeout: 5000 });
    }
  });

  test('ls skills prints full tree from content', async ({ page }) => {
    await page.goto('/');
    await page.fill('#tin', 'ls skills');
    await page.press('#tin', 'Enter');
    const out = page.locator('#tout');
    await expect(out).toContainText('skills/');
    const text = (await out.innerText()).replace(/\s+/g, ' ');
    for (const g of skills) {
      expect(text, `folder ${g.folder}`).toContain(g.folder + '/');
      expect(text, `items of ${g.folder}`).toContain(g.items.join(' · '));
    }
  });

  test('unknown command errors; clear empties', async ({ page }) => {
    await page.goto('/');
    await page.fill('#tin', 'frobnicate');
    await page.press('#tin', 'Enter');
    await expect(page.locator('#tout .err')).toContainText('command not found');
    await page.fill('#tin', 'clear');
    await page.press('#tin', 'Enter');
    await expect(page.locator('#tout > *')).toHaveCount(0);
  });
});

test('contact: all handles reachable by keyboard', async ({ page }) => {
  await page.goto('/');
  const links = page.locator('.contact-list a');
  await expect(links).toHaveCount(profile.handles.length);
  expect(profile.handles.length).toBe(4);
  const wanted = profile.handles.map((h: any) => h.href);
  const seen = new Set<string>();
  await links.first().focus();
  for (let i = 0; i < profile.handles.length; i++) {
    const href = await page.evaluate(() => (document.activeElement as HTMLAnchorElement)?.href ?? '');
    seen.add(href);
    if (i < profile.handles.length - 1) await page.keyboard.press('Tab');
  }
  for (const w of wanted) expect([...seen].some((s) => s === w || s === w + '/'), `reached ${w}`).toBe(true);
  // focused link must be visible while focused (not clipped to 1px)
  const box = await page.evaluate(() => { const r = (document.activeElement as HTMLElement).getBoundingClientRect(); return { w: r.width, h: r.height }; });
  expect(box.w).toBeGreaterThan(20);
  expect(box.h).toBeGreaterThan(8);
});

test.describe('fit backdrop', () => {
  test('#fit svg and #mlp exist; band appears after scroll', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    await expect(page.locator('svg#fit')).toBeAttached();
    await expect(page.locator('#mlp')).toBeAttached();
    expect(await page.locator('#fit').evaluate((e) => getComputedStyle(e).opacity)).toBe('0');
    await page.waitForTimeout(1500); // let worker finish 4 fits
    const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    let sawBand = false;
    for (let f = 0.1; f <= 1.0; f += 0.05) {
      await page.evaluate((y) => window.scrollTo(0, y), Math.round(max * f));
      await page.waitForTimeout(120);
      const d = await page.locator('#band').getAttribute('d');
      if (d && d.length > 5) { sawBand = true; break; }
    }
    expect(sawBand, 'band path d populated during scroll').toBe(true);
    await expect(page.locator('#mlpC')).toContainText(/train MSE \d+\.\d{4} · 95% band ±/);
  });
});

// ---- Hero: P2 builds this concurrently. Run with --grep @hero once it lands; exclude with --grep-invert @hero.
test.describe('hero @hero', () => {
  test('header#hero[data-hero] exists with h1', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('header#hero[data-hero]')).toHaveCount(1);
    await expect(page.locator('header#hero h1')).toContainText(profile.name);
  });

  test('#fit becomes visible (0 < opacity <= .85) once scrolled past hero', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    expect(await page.locator('#fit').evaluate((e) => getComputedStyle(e).opacity)).toBe('0');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight / 2));
    await page.waitForTimeout(400);
    const op = await page.locator('#fit').evaluate((e) => parseFloat(getComputedStyle(e).opacity));
    expect(op).toBeGreaterThan(0);
    expect(op).toBeLessThanOrEqual(0.85 + 1e-6);
  });

  test('custom tagline on Enter re-runs and announces', async ({ page }) => {
    test.setTimeout(60000); // spec 6.6/D7: announce after 3rd appended token (~37 s)
    await page.goto('/');
    const inp = page.locator('#inp');
    await expect(inp).toHaveValue(profile.tagline);
    await expect(inp).toHaveAttribute('maxlength', '40');
    const before = await page.locator('#tf').getAttribute('aria-label');
    await inp.fill('hello world');
    await inp.press('Enter');
    await expect(inp).not.toBeFocused();
    await expect(page.locator('#tf')).not.toHaveAttribute('aria-label', before!, { timeout: 5000 });
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', /hello/i);
    await expect(page.locator('#hlive')).toContainText('Model continues', { timeout: 45000 });
  });

  test('dial keyboard', async ({ page }) => {
    await page.goto('/');
    const dial = page.locator('#dial');
    await expect(dial).toHaveAttribute('role', 'slider');
    await dial.focus();
    const v = async () => [await dial.getAttribute('aria-valuenow'), await dial.getAttribute('aria-valuetext'), (await page.locator('#hlab').innerText()).trim()];
    expect(await v()).toEqual(['1', 'head 1 of 4', 'head 1']);
    await page.keyboard.press('ArrowRight');
    expect(await v()).toEqual(['2', 'head 2 of 4', 'head 2']);
    await page.keyboard.press('ArrowUp');
    expect((await v())[0]).toBe('3');
    await page.keyboard.press('ArrowLeft');
    expect((await v())[0]).toBe('2');
    await page.keyboard.press('End');
    expect((await v())[0]).toBe('4');
    await page.keyboard.press('ArrowRight'); // wrap
    expect((await v())[0]).toBe('1');
    await page.keyboard.press('ArrowLeft'); // wrap back
    expect((await v())[0]).toBe('4');
    await page.keyboard.press('Home');
    expect((await v())[0]).toBe('1');
  });

  test('hover on a token freezes (focus class + .hl), leave releases', async ({ page }) => {
    await page.goto('/');
    const tf = page.locator('#tf');
    await expect(tf).toBeVisible();
    const tok = page.locator('#tf [role="button"][aria-label^="token"]').first();
    await expect(tok).toBeAttached();
    await tok.hover();
    await expect(tf).toHaveClass(/\bfocus\b/);
    expect(await page.locator('#tf .hl').count()).toBeGreaterThan(0);
    await page.mouse.move(5, 5);
    await expect(tf).not.toHaveClass(/\bfocus\b/);
    expect(await page.locator('#tf .hl').count()).toBe(0);
  });
});
