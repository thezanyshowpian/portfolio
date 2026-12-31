// Track A owns this file. The Documents tab in the browser.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { uid } from './helpers.ts';
import { adminUrl, openAdmin, status } from './editor-helpers.ts';

test.describe.configure({ mode: 'serial' });

async function openDocs(page: Page) {
  await openAdmin(page);
  await page.goto(`${adminUrl()}?tabs=docs`);
  await page.getByRole('button', { name: 'Documents', exact: true }).click();
  await expect(page.locator('#docs-totals')).toContainText('Switched on');
}
const view = (page: Page) => page.locator('#view-docs');
const row = (page: Page, title: string) => page.locator('#docs-list li', { hasText: title });
const wouldAsk = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

test('seeded documents, a new one, the tester, on/off, history, delete and restore', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await openDocs(page);
  await expect(row(page, 'resume')).toBeVisible();
  await expect(row(page, 'about')).toBeVisible();
  await expect(page.locator('#docs-public')).toContainText('publicly');
  expect(await wouldAsk(page), 'clean on open').toBe(false);

  const name = `ui ${uid('d')}`;
  const word = uid('zx').slice(-8);
  await view(page).getByLabel('Document name').fill(name);
  await view(page).getByLabel('Document text').fill(`I fly ${word} kites.\n\nSecond passage here.`);
  await expect(page.locator('#docs-summary')).toContainText('2 passages, 7 words');
  expect(await wouldAsk(page), 'unsaved text is guarded').toBe(true);
  await page.getByRole('button', { name: 'Audit' }).click();
  await page.getByRole('button', { name: 'Documents', exact: true }).click();
  await expect(view(page).getByLabel('Document name')).toHaveValue(name);
  await view(page).getByLabel('Document text').press('Control+End');
  await view(page).getByRole('button', { name: 'Save document' }).focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('Saved');
  expect(await wouldAsk(page)).toBe(false);
  await expect(row(page, name)).toContainText('2 passages');

  await view(page).getByLabel('Tagline').fill(`I like ${word}`);
  await view(page).getByLabel('Tagline').press('Enter');
  const results = page.locator('#docs-results');
  await expect(results).toContainText(`${name}, passage 1`);
  await expect(results).toContainText(`matched: ${word}`);

  const box = view(page).getByRole('checkbox', { name: `Use "${name}" in predictions` });
  await box.uncheck();
  await expect(status(page)).toContainText('no longer used');
  await box.check();
  await expect(status(page)).toContainText('now used');

  // the toggles kept the editor in step, so saving again does not conflict
  await view(page).getByLabel('Document text').fill('Changed text.');
  await view(page).getByRole('button', { name: 'Save document' }).click();
  await expect(status(page)).toContainText('Saved');

  await view(page).getByRole('button', { name: `History of ${name}` }).click();
  await view(page).getByRole('button', { name: 'Restore version 1' }).click();
  await expect(status(page)).toContainText('Restored');
  await expect(view(page).getByLabel('Document text')).toHaveValue(new RegExp(word));

  // unsaved text survives a refused switch to another document
  await view(page).getByLabel('Document text').fill('half written');
  await view(page).getByRole('button', { name: 'Edit about' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(view(page).getByLabel('Document text')).toHaveValue('half written');
  await view(page).getByRole('button', { name: 'Edit about' }).click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(view(page).getByRole('heading', { name: 'Editing: about' })).toBeVisible();

  await view(page).getByRole('button', { name: `Delete ${name}` }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(row(page, name)).toHaveCount(0);
  await view(page).getByText('Deleted documents').click();
  await view(page).getByRole('button', { name: `Restore ${name}` }).click();
  await expect(status(page)).toContainText('switched off');
  await expect(view(page).getByRole('checkbox', { name: `Use "${name}" in predictions` })).not.toBeChecked();

  // plain words for a refused save
  await view(page).getByRole('button', { name: 'New document' }).click();
  await view(page).getByRole('button', { name: 'Save document' }).click();
  await expect(status(page)).toContainText('name is required');
  expect(errors).toEqual([]);
});

test('axe in both themes and no sideways scroll at 320 px', async ({ page }) => {
  await openDocs(page);
  await view(page).getByRole('button', { name: 'History of about' }).click();
  await view(page).getByRole('button', { name: 'View version 1' }).click();
  await view(page).getByText('Show passages').click();
  await view(page).getByLabel('Document text').fill(`${'unbroken'.repeat(30)}\n\nhttps://example.com/${'a'.repeat(200)}`);
  await view(page).getByLabel('Tagline').fill('I build things');
  await view(page).getByRole('button', { name: 'Test' }).click();
  await expect(page.locator('#docs-results li').first()).toBeVisible();
  const first = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    const r = await new AxeBuilder({ page }).include('#view-docs').analyze();
    expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'), `${theme} (was ${first})`).toEqual([]);
  }
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await page.evaluate(() => [document.documentElement.scrollWidth, document.getElementById('view-docs')!.scrollWidth <= document.getElementById('view-docs')!.clientWidth])).toEqual([320, true]);
});
