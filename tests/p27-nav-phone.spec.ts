// Phones: the section links stay on screen while scrolling, and the section being read is marked.
import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

for (const theme of ['dark', 'light']) {
  test(`section links stay at the top, mark the section and never cover its heading (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.goto('/');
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

test('wider screens keep the plain row that scrolls away', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('nav.topnav')!).position)).toBe('static');
});
