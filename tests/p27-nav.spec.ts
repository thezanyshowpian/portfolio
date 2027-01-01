// The section links stay on screen while scrolling (the whole bar on wider screens), and the section being read is marked.
import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

for (const theme of ['dark', 'light']) {
  test(`section links stay at the top, mark the section and never cover its heading (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.goto('/');
    await expect(page.locator('nav.topnav')).toHaveCSS('border-image-source', 'none'); // no background or line at rest
    const links = page.locator('nav .links > a[href^="#"]');
    await expect(links).toHaveText(['about', 'projects', 'blog', 'contact']);
    for (const id of ['projects', 'contact', 'about', 'blog']) {
      await page.locator(`nav .links > a[href="#${id}"]`).click();
      await expect(page.locator('nav .links > a[aria-current]')).toHaveText([id]);
      await expect
        .poll(() => page.evaluate((s) => {
          const bar = document.querySelector('nav .links > a[href="#about"]')!.getBoundingClientRect();
          const head = document.querySelector(`#${s} h2`)!.getBoundingClientRect();
          return { inView: bar.top >= -1 && bar.top < 4, clear: head.top >= bar.bottom && head.top < 844 };
        }, id))
        .toEqual({ inView: true, clear: true });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test('at 320px the links fit on one row', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  const tops = await page.locator('nav .links > a[href^="#"]').evaluateAll((as) => as.map((a) => Math.round(a.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
});

for (const [width, height] of [[820, 1180], [1280, 720], [1512, 900]]) {
  test(`wider screens: the whole bar stays and never covers a heading (${width}x${height})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await expect(page.locator('nav.topnav')).toHaveClass(/rest/);
    await expect(page.locator('nav.topnav')).toHaveCSS('border-image-source', 'none');
    for (const id of ['projects', 'contact', 'about', 'skills', 'blog']) {
      if (id === 'skills') await page.evaluate(() => document.getElementById('skills')!.scrollIntoView());
      else await page.locator(`nav .links > a[href="#${id}"]`).click();
      await expect.poll(() => page.evaluate((s) => {
        const bar = document.querySelector('nav.topnav')!.getBoundingClientRect();
        const head = document.querySelector(`#${s} h2`)!.getBoundingClientRect();
        return { stays: Math.abs(bar.top) < 1, clear: head.top >= bar.bottom && head.top < innerHeight };
      }, id), id).toEqual({ stays: true, clear: true });
      await expect(page.locator('nav.topnav')).not.toHaveClass(/rest/);
      await expect(page.locator('nav .links > a[aria-current]')).toHaveCount(id === 'skills' ? 0 : 1);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
}

test('the line under the diagram shows only the added words on a phone, the whole sentence on a laptop', async ({ page }) => {
  test.setTimeout(60_000); // the first added word comes after the whole diagram has played
  await page.goto('/');
  const base = page.locator('#sent .base');
  await expect(page.locator('#sent .gen')).toBeVisible({ timeout: 30_000 });
  await expect(base).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(base).toBeVisible();
});
