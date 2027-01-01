// Phase 2.7, public page: contact links, hero up to 980px, phone section links, skills without JS, intro line,
// project numbers, blog card cover, hero contrast and label overlap.
import { test, expect, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { spliceHome, type Override } from '../src/server/content-render.ts';
import { PREVIEW_PORT } from '../scripts/dev/ports.mjs';

const root = path.resolve(import.meta.dirname, '..');
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
const profile = json('src/content/profile/profile.json');
const skills: { folder: string; items: string[] }[] = json('src/content/skills/skills.json').groups;
const url = `http://localhost:${PREVIEW_PORT}`;

const noJs = async (browser: Browser, width: number) => (await browser.newContext({ javaScriptEnabled: false, viewport: { width, height: 844 } })).newPage();
const size = (page: Page, width: number) => page.setViewportSize({ width, height: 844 });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** The list is "shown" when it is a normal box, "hidden" when it is the 1px clipped box that stays reachable. */
const listBox = (page: Page) => page.locator('.contact-list').evaluate((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 ? 'shown' : 'hidden'; });
async function linksShown(page: Page) {
  const a = page.locator('.contact-list a');
  await expect(a).toHaveCount(profile.handles.length);
  expect(await listBox(page)).toBe('shown');
  for (let i = 0; i < profile.handles.length; i++) {
    await expect(a.nth(i)).toBeVisible();
    await expect(a.nth(i)).toContainText(profile.handles[i].display);
    expect((await a.nth(i).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
}

test.describe('contact links', () => {
  for (const w of [320, 390, 760]) test(`shown under the drawing at ${w}px`, async ({ page }) => {
    await size(page, w);
    await page.goto('/');
    await page.locator('#contact').scrollIntoViewIfNeeded();
    await expect(page.locator('#cmlp [role=button]')).toHaveCount(profile.handles.length, { timeout: 15_000 });
    await linksShown(page);
    const [svg, list] = await Promise.all([page.locator('#cmlp').boundingBox(), page.locator('.contact-list').boundingBox()]);
    expect(list!.y).toBeGreaterThanOrEqual(svg!.y + svg!.height - 1);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  for (const w of [761, 1440]) test(`at ${w}px the drawing replaces them, and they stay keyboard reachable`, async ({ page }) => {
    await size(page, w);
    await page.goto('/');
    await expect(page.locator('#cmlp')).toHaveClass(/netok/);
    expect(await listBox(page)).toBe('hidden');
    await page.locator('.contact-list a').first().focus();
    expect(await listBox(page)).toBe('shown');
  });

  for (const w of [390, 1440]) {
    test(`shown without JS at ${w}px`, async ({ browser }) => {
      const page = await noJs(browser, w);
      await page.goto(`${url}/`);
      await linksShown(page);
      await expect(page.locator('#cmlp')).toBeHidden();
      await page.context().close();
    });
    test(`shown when the script fails at ${w}px`, async ({ page }) => {
      await size(page, w);
      await page.route('**/_astro/*.js', (r) => r.abort());
      await page.goto('/');
      await page.locator('#contact').scrollIntoViewIfNeeded();
      await linksShown(page);
    });
  }
});

/** Text of the shown hero diagram: anything cut off on the right, and labels lying on each other (ink box, not line box). */
const diagram = (page: Page) => page.evaluate(() => {
  const svg = [...document.querySelectorAll<SVGSVGElement>('#hero svg[aria-roledescription]')].find((s) => s.getBoundingClientRect().width > 0)!;
  const right = Math.min(document.documentElement.clientWidth, svg.getBoundingClientRect().right);
  const ts = [...svg.querySelectorAll('text')].filter((t) => t.textContent && getComputedStyle(t).visibility !== 'hidden').map((t) => { const r = t.getBoundingClientRect(); return { s: t.textContent!, l: r.left, r: r.right, t: r.top + r.height * 0.18, b: r.bottom - r.height * 0.18 }; });
  const overlaps = ts.flatMap((a, i) => ts.slice(i + 1).filter((c) => Math.min(a.r, c.r) - Math.max(a.l, c.l) > 0.5 && Math.min(a.b, c.b) - Math.max(a.t, c.t) > 0.5).map((c) => `${a.s}|${c.s}`));
  return { compact: svg.classList.contains('cp'), cut: ts.filter((t) => t.r > right + 1).map((t) => t.s), overlaps, texts: ts.length };
});

test.describe('hero @hero', () => {
  test.use({ contextOptions: { reducedMotion: 'reduce' } });
  for (const w of [320, 768, 844, 900, 940, 979, 980, 981, 1024, 1440]) test(`nothing cut off or overlapping at ${w}px`, async ({ page }) => {
    await size(page, w);
    await page.route('**/api/predict', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"v":1,"ok":false,"error":"disabled"}' }));
    await page.goto('/');
    await expect(page.locator('#tf')).toBeVisible();
    await expect(page.locator('#sent .gen')).toBeVisible({ timeout: 15_000 });
    const d = await diagram(page);
    expect(d.texts).toBeGreaterThan(20);
    expect(d.compact).toBe(w <= 980);
    expect(d.cut).toEqual([]);
    expect(d.overlaps).toEqual([]);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  for (const theme of ['dark', 'light']) test(`waiting words reach 4.5:1 in the ${theme} theme`, async ({ browser }) => {
    const page = await noJs(browser, 1440); // the built frame: every candidate is waiting
    await page.goto(`${url}/`);
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    const ratios = await page.evaluate(() => {
      const rgb = (c: string) => c.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
      const lum = (c: number[]) => c.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
      const bg = rgb(getComputedStyle(document.body).backgroundColor);
      return [...document.querySelectorAll('#tf .cand.idle, #tf .olab')].map((e) => {
        const st = getComputedStyle(e);
        const a = Number(st.opacity);
        const fg = rgb(st.fill).map((v, i) => v * a + bg[i] * (1 - a));
        const [hi, lo] = [lum(fg), lum(bg)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
      });
    });
    expect(ratios.length).toBeGreaterThan(5);
    for (const r of ratios) expect(r).toBeGreaterThanOrEqual(4.5);
    await page.context().close();
  });
});

test.describe('phone section links', () => {
  for (const w of [320, 390, 760]) for (const p of ['/', '/blog-shell/']) test(`${p} at ${w}px: four 44px targets, no overflow`, async ({ page }) => {
    await size(page, w);
    await page.goto(p);
    const a = page.locator('nav .links > a');
    await expect(a).toHaveText(['about', 'projects', 'blog', 'contact']);
    for (let i = 0; i < 4; i++) {
      await expect(a.nth(i)).toBeVisible();
      const b = (await a.nth(i).boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.width).toBeGreaterThanOrEqual(44);
    }
    expect((await page.locator('nav.topnav').boundingBox())!.height).toBeLessThan(120);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    // Tab follows what is seen: the buttons on the first row, then the links
    await page.locator('#themeBtn').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#cvBtn')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(a.first()).toBeFocused();
  });

  test('no layout shift while loading at 390px', async ({ page }) => {
    await size(page, 390);
    await page.addInitScript(() => {
      (window as any).__cls = 0;
      new PerformanceObserver((l) => { for (const e of l.getEntries() as any) if (!e.hadRecentInput) (window as any).__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.goto('/');
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as any).__cls)).toBeLessThan(0.001);
  });

  test('a link goes to its section', async ({ page }) => {
    await size(page, 390);
    await page.goto('/');
    await page.locator('nav .links > a', { hasText: 'contact' }).click();
    await expect(page.locator('#contact')).toBeInViewport();
  });
});

test.describe('skills terminal', () => {
  test('lists every skill without JS', async ({ browser }) => {
    const page = await noJs(browser, 390);
    await page.goto(`${url}/`);
    for (const g of skills) await expect(page.locator('#tout')).toContainText(`${g.folder}/`);
    await expect(page.locator('#tout')).toContainText(skills[0].items.join(' · '));
    await expect(page.locator('#tout .cmd')).toHaveText('ls skills');
    await page.context().close();
  });
  test('with JS the listing is there once, without a click, and typing still works', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#chips .chip').first()).toBeAttached();
    await expect(page.locator('#tout .cmd')).toHaveCount(1);
    await expect(page.locator('#tout .dir', { hasText: /^skills\/$/ })).toHaveCount(1);
    const listing = await page.locator('#tout > div').allTextContents();
    await page.locator('#tin').fill('ls skills');
    await page.keyboard.press('Enter');
    // the typed command gives the same lines as the built-in ones
    const all = await page.locator('#tout > div').allTextContents();
    expect(all.slice(listing.length + 1)).toEqual(listing.slice(1));
    await page.locator('#tin').fill('clear');
    await page.keyboard.press('Enter');
    await expect(page.locator('#tout > *')).toHaveCount(0);
  });
});

const serveSpliced = async (page: Page, overrides: Override[]) => {
  const html = spliceHome(fs.readFileSync(path.join(root, 'dist/index.html'), 'utf8'), overrides);
  await page.route(`${url}/`, (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
};

test.describe('intro line', () => {
  test('absent by default', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#hero .sub')).toHaveText(profile.subtitle);
    await expect(page.locator('.hero-intro')).toHaveCount(0);
  });
  for (const w of [390, 1440]) test(`shown under the subtitle at ${w}px; descriptions keep the subtitle`, async ({ page }) => {
    const intro = 'Second-year student looking for ML internships <b>"2027"</b>';
    await size(page, w);
    await serveSpliced(page, [{ kind: 'subtitle', data: { subtitle: profile.subtitle, intro } }]);
    await page.goto('/');
    const line = page.locator('#hero .sub .hero-intro');
    await expect(line).toHaveText(intro);
    expect(await line.evaluate((e) => getComputedStyle(e).display)).toBe('block');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', profile.subtitle);
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
});

test('project numbers follow the order, in cards, rows and tabs', async ({ page }) => {
  await serveSpliced(page, [{ kind: 'order', data: { slugs: ['this-portfolio', 'cvm-plus-plus', 'inter-iit', 'neural-world-model', 'systematic-alpha-engine'] } }]);
  await page.goto('/');
  await expect(page.locator('.pcard .pk')).toHaveText(['01', '02', '03', '04', '05']);
  await expect(page.locator('.prow .pk').first()).toHaveText('01');
  await expect(page.locator('.pcard[data-slug="inter-iit"] .pk')).toHaveText('03');
  await expect(page.locator('.ptab[data-slug="inter-iit"] .pk')).toHaveText('03');
});

for (const w of [320, 390, 768, 1024, 1440]) test(`blog card cover is local and whole at ${w}px`, async ({ page }) => {
  const outside: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith(url) && !r.url().startsWith('data:')) outside.push(r.url()); });
  await size(page, w);
  await page.goto('/');
  const img = page.locator('#blog .bcard:not(.dyn) img');
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBe(760);
  const b = (await img.boundingBox())!;
  expect(Math.abs(b.height - (b.width * 428) / 760), 'shown at its own shape').toBeLessThan(1.5);
  const card = (await page.locator('#blog .bcard:not(.dyn) .bimg').boundingBox())!;
  expect(b.width).toBeLessThanOrEqual(card.width + 0.5);
  expect(b.height).toBeLessThanOrEqual(card.height + 0.5);
  expect(outside).toEqual([]);
});
