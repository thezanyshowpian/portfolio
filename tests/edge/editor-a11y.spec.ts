// Editor accessibility and narrow screens, both themes; optional screenshots (EDITOR_SHOTS=<dir>).
import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createPost, uid } from './helpers.ts';
import { P, knownPostBodyIssue, makePng, md, noHorizontalOverflow, openAdmin, openFromList } from './editor-helpers.ts';

const SITE = path.resolve(import.meta.dirname, '../..');
const kitchen = fs.readFileSync(path.join(SITE, 'tests/pipeline/kitchen-sink.md'), 'utf8');

const serious = (vs: Array<{ id: string; impact?: string | null; nodes: Array<{ target: unknown[] }> }>) =>
  vs.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);

/** Editor chrome must be clean. The kitchen-sink preview content (pipeline HTML + post-body.css, other pillars) is
 *  checked separately and its findings are attached to the report instead of failing here. */
async function axe(page: Page, theme: string) {
  await page.waitForTimeout(150); // scrollable regions get tabindex after layout/fonts
  const chrome = await new AxeBuilder({ page }).exclude('#preview').analyze();
  const pv = await new AxeBuilder({ page }).include('#preview').analyze();
  const found = serious(pv.violations.filter((v) => !knownPostBodyIssue(v, theme)));
  if (found.length) test.info().annotations.push({ type: 'post-body a11y (not editor-owned)', description: found.join(' | ') });
  return serious(chrome.violations);
}

async function loaded(page: Page) {
  const c = await createPost(page.request, P, { title: `A11y ${uid('t')}`, markdown: kitchen, excerpt: 'Kitchen sink' });
  await openAdmin(page);
  await openFromList(page, c.slug);
  await expect(page.locator('#preview .katex').first()).toBeVisible();
  return c;
}

for (const theme of ['dark', 'light'] as const) {
  test.describe(`editor a11y (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    });

    test(`axe 0 serious: split editor + settings, image dialog, confirm dialog, fullscreen (${theme})`, async ({ page }) => {
      await loaded(page);
      expect(await axe(page, theme)).toEqual([]);
      const png = await makePng(page, 200, 100);
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Upload image' }).click();
      await (await chooser).setFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
      await expect(page.locator('#imgDlg')).toBeVisible();
      expect(await axe(page, theme)).toEqual([]);
      await page.locator('#imgCancel').click();
      await page.getByRole('button', { name: 'Move to trash' }).click();
      await expect(page.locator('#askDlg')).toBeVisible();
      expect(await axe(page, theme)).toEqual([]);
      await page.locator('#askNo').click();
      await page.getByRole('button', { name: 'Fullscreen' }).click();
      expect(await axe(page, theme)).toEqual([]);
    });

    test(`320 px: no horizontal overflow with settings, kitchen-sink preview and fullscreen (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      await loaded(page);
      await noHorizontalOverflow(page);
      await page.getByRole('button', { name: 'Fullscreen' }).click();
      await noHorizontalOverflow(page);
      await page.keyboard.press('Escape');
      const png = await makePng(page, 200, 100);
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Upload image' }).click();
      await (await chooser).setFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
      await noHorizontalOverflow(page);
    });
  });
}

// Screenshots for the project record. Off unless EDITOR_SHOTS points at a directory outside the repo.
test.describe('editor screenshots', () => {
  test.skip(!process.env.EDITOR_SHOTS, 'set EDITOR_SHOTS=<dir> to write screenshots');
  test('desktop light/dark, fullscreen, settings, phone', async ({ page }) => {
    const dir = process.env.EDITOR_SHOTS!;
    fs.mkdirSync(dir, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem('admin-settings-open', '0'));
    const c = await createPost(page.request, P, { title: `Kitchen sink ${uid('s')}`, markdown: kitchen, excerpt: 'Every block the pipeline knows' });
    for (const theme of ['light', 'dark'] as const) {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await openAdmin(page, P, { settings: false });
      await openFromList(page, c.slug);
      await expect(page.locator('#preview .katex').first()).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(dir, `editor-${theme}.png`) });
    }
    await page.getByRole('button', { name: 'Fullscreen' }).click();
    await md(page).evaluate((ta: HTMLTextAreaElement) => ta.setSelectionRange(0, 0));
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(dir, 'editor-fullscreen.png') });
    await page.keyboard.press('Escape');
    await page.locator('#settingsBtn').click();
    await page.locator('#settings').scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(dir, 'editor-settings.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, document.getElementById('editor')!.offsetTop));
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(dir, 'editor-phone.png') });
  });
});
