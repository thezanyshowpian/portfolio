import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// Figure lightbox: tap an image in an expanded project story to read it. Mounted on body, outside #projects.
const SIZES = [{ w: 390, h: 844 }, { w: 1440, h: 900 }];
// figure/img boxes measured on main (5d7190c) before the lightbox: [figure w, figure h, img w, img h]
const BASE: Record<number, number[][]> = {
  390: [[326, 282.25, 326, 184.25], [326, 246.25, 326, 184.25], [326, 300.25, 326, 184.25], [326, 121.23, 326, 59.23], [326, 157.86, 326, 77.86], [326, 126.23, 326, 64.23], [326, 169.33, 326, 89.33]],
  1440: [[720, 449.88, 720, 405.88], [720, 449.88, 720, 405.88], [720, 467.88, 720, 405.88], [720, 154.84, 720, 128.84], [720, 214.13, 720, 170.13], [720, 165.91, 720, 139.91], [720, 239.53, 720, 195.53]],
};
const openPanel = async (page: Page) => {
  await page.goto('/');
  await page.locator('.pcard[data-slug="inter-iit"] .pexp').click();
  await expect(page.locator('#ppanel')).toBeVisible();
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).map((a) => a.finished.catch(() => {})));
  });
};
// the judge-strip figure (2400 x 424 source)
const strip = (page: Page) => page.locator('#ppbody .fzoom:has(img[src*="arch-judge-naturalness"])');
const dlg = (page: Page) => page.locator('.lb[role=dialog]');

for (const { w, h } of SIZES) {
  test.describe(`lightbox @${w}x${h}`, () => {
    test.use({ viewport: { width: w, height: h } });

    test('figure wrappers are real buttons named "Enlarge image: <alt>" and leave the figure boxes unchanged', async ({ page }) => {
      await openPanel(page);
      await page.evaluate(() => document.querySelectorAll('#ppbody img').forEach((i) => ((i as HTMLImageElement).loading = 'eager')));
      const boxes = await page.evaluate(() => [...document.querySelectorAll('#ppbody figure')].map((f) => {
        const b = f.querySelector('button.fzoom')!.getBoundingClientRect();
        const i = f.querySelector('img')!.getBoundingClientRect();
        const r = f.getBoundingClientRect();
        return { fig: [r.width, r.height, i.width, i.height], btn: [b.width, b.height], img: [i.width, i.height], name: f.querySelector('button')!.getAttribute('aria-label'), alt: f.querySelector('img')!.alt, cursor: getComputedStyle(f.querySelector('button')!).cursor };
      }));
      expect(boxes.length).toBe(BASE[w].length);
      boxes.forEach((b, k) => {
        BASE[w][k].forEach((v, j) => expect(Math.abs(b.fig[j] - v)).toBeLessThan(1.2));
        expect(Math.abs(b.btn[0] - b.img[0])).toBeLessThan(0.5); // the wrapper is the image box: nothing shifts
        expect(Math.abs(b.btn[1] - b.img[1])).toBeLessThan(0.5);
        expect(b.name).toBe(`Enlarge image: ${b.alt}`);
        expect(b.cursor).toBe('zoom-in');
      });
      expect(await page.locator('#ppbody .fzoom').first().evaluate((e) => getComputedStyle(e).outlineStyle)).toBe('none'); // no ring until keyboard focus
    });

    test('opens a modal dialog at a readable width; focus goes to the close button; page scroll is locked', async ({ page }) => {
      await openPanel(page);
      const y0 = await page.evaluate(() => scrollY);
      await strip(page).click();
      const d = dlg(page);
      await expect(d).toBeVisible();
      await expect(d).toHaveAttribute('aria-modal', 'true');
      await expect(d).toHaveAttribute('aria-labelledby', 'lb-cap');
      await expect(page.locator('#lb-cap')).toContainText('judge');
      await expect(page.locator('.lb-x')).toHaveAttribute('aria-label', 'Close image');
      await expect(page.locator('.lb-x')).toBeFocused();
      expect(await page.locator('#projects .lb, #projects [role=dialog]').count()).toBe(0); // mounted outside the section
      const im = await d.locator('img').boundingBox();
      expect(im!.width).toBeGreaterThanOrEqual(w - 48);
      if (w < 760) expect(im!.width).toBeGreaterThan(w * 2); // phone: wide strips open at (half) natural width, pan to read
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).toBe('hidden');
      expect(await page.evaluate(() => scrollY)).toBe(y0);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('.lb-sc')!).touchAction)).toMatch(/^(manipulation|pan-x pan-y pinch-zoom)$/); // Chrome reports the pan+pinch set as "manipulation"
    });

    test('Esc closes only the lightbox; focus returns to the figure; a second Esc closes the panel', async ({ page }) => {
      await openPanel(page);
      await strip(page).click(); // (Playwright first scrolls the figure into view inside the panel body)
      await expect(dlg(page)).toBeVisible();
      const bt = await page.locator('#ppbody').evaluate((e) => e.scrollTop);
      const y1 = await page.evaluate(() => scrollY);
      await page.keyboard.press('Escape');
      await expect(dlg(page)).toHaveCount(0);
      await expect(page.locator('#ppanel')).toBeVisible();
      await expect(page.locator('#pstage')).toBeVisible();
      await expect(strip(page)).toBeFocused();
      await expect(page).toHaveURL(/#project-inter-iit$/);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).not.toBe('hidden'); // lock released
      expect(await page.evaluate(() => scrollY)).toBe(y1); // no scroll jump
      expect(Math.abs((await page.locator('#ppbody').evaluate((e) => e.scrollTop)) - bt)).toBeLessThan(2);
      await page.keyboard.press('Escape'); // the panel still owns Esc afterwards
      await expect(page.locator('#pstage')).toBeHidden();
      await expect(page).not.toHaveURL(/#project/);
    });

    test('Esc twice in a row (no wait) closes the lightbox, then the panel, and leaves the page', async ({ page }) => {
      await openPanel(page);
      await strip(page).click();
      await expect(dlg(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(page.locator('#pstage')).toBeHidden();
      await expect(dlg(page)).toHaveCount(0);
      await expect(page).not.toHaveURL(/#project/);
      expect(new URL(page.url()).pathname).toBe('/');
    });

    test('close button and backdrop tap close it', async ({ page }) => {
      await openPanel(page);
      await strip(page).click();
      await dlg(page).locator('.lb-x').click();
      await expect(dlg(page)).toHaveCount(0);
      await expect(page.locator('#ppanel')).toBeVisible();
      await expect(strip(page)).toBeFocused();
      await strip(page).click();
      await expect(dlg(page)).toBeVisible();
      await page.locator('.lb-sc').click({ position: { x: 4, y: 20 } }); // outside the image (padding)
      await expect(dlg(page)).toHaveCount(0);
      await expect(page.locator('#ppanel')).toBeVisible();
      await expect(page).toHaveURL(/#project-inter-iit$/);
      // a tap on the image itself does not close
      await strip(page).click();
      await dlg(page).locator('img').click({ position: { x: 20, y: 20 } });
      await expect(dlg(page)).toBeVisible();
      await page.keyboard.press('Escape');
    });

    test('Back closes the lightbox first, without leaving the page or closing the panel', async ({ page }) => {
      await openPanel(page);
      await strip(page).click();
      await expect(dlg(page)).toBeVisible();
      await page.goBack();
      await expect(dlg(page)).toHaveCount(0);
      await expect(page.locator('#ppanel')).toBeVisible();
      await expect(page).toHaveURL(/#project-inter-iit$/);
      await expect(strip(page)).toBeFocused();
      await page.goBack(); // next Back is the panel's
      await expect(page.locator('#pstage')).toBeHidden();
      expect(new URL(page.url()).pathname).toBe('/');
    });

    test('focus is trapped inside the dialog (Tab and Shift+Tab cycle)', async ({ page }) => {
      await openPanel(page);
      await strip(page).click();
      await expect(page.locator('.lb-x')).toBeFocused();
      const inside = () => page.evaluate(() => !!document.activeElement?.closest('.lb'));
      const seen = new Set<string>();
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        expect(await inside()).toBe(true);
        seen.add(await page.evaluate(() => document.activeElement!.className));
      }
      expect(seen.size).toBe(2);
      for (let i = 0; i < 3; i++) { await page.keyboard.press('Shift+Tab'); expect(await inside()).toBe(true); }
      await page.keyboard.press('Escape');
    });

    test('closing leaves no lock: page and panel behave as before (scroll, Esc, keyboard Enter/Space reopen)', async ({ page }) => {
      await openPanel(page);
      await strip(page).focus();
      await page.keyboard.press('Enter');
      await expect(dlg(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(strip(page)).toBeFocused();
      await expect(strip(page)).toHaveCSS('outline-style', 'solid'); // keyboard focus: ring visible
      await page.keyboard.press('Space');
      await expect(dlg(page)).toBeVisible();
      await page.locator('.lb-x').click();
      await expect(dlg(page)).toHaveCount(0);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflow)).not.toBe('hidden');
      expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe('hidden');
      const y = await page.evaluate(() => scrollY);
      await page.mouse.move(w / 2, h / 2);
      await page.mouse.wheel(0, 200);
      await page.waitForTimeout(250);
      const moved = await page.evaluate(() => scrollY + document.querySelector('#ppbody')!.scrollTop);
      expect(moved).toBeGreaterThan(y); // page or panel body scrolls again
      await page.keyboard.press('Escape');
      await expect(page.locator('#pstage')).toBeHidden();
    });

    for (const scheme of ['dark', 'light'] as const) {
      test(`axe with the lightbox open: 0 serious/critical (${scheme})`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await openPanel(page);
        await strip(page).click();
        await expect(dlg(page)).toBeVisible();
        const r = await new AxeBuilder({ page }).include('.lb').analyze();
        expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
        await page.keyboard.press('Escape');
      });
    }

    test('reduced motion: nothing animates on open or close', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openPanel(page);
      await strip(page).click();
      await expect(dlg(page)).toBeVisible();
      expect(await page.evaluate(() => document.querySelector('.lb')!.getAnimations({ subtree: true }).length)).toBe(0);
      await page.keyboard.press('Escape');
    });
  });
}
