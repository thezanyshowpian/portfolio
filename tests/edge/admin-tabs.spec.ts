// The admin tab registry: which tabs show, lazy mounting, and that switching never loses an unsaved edit.
// Independent of what the real tab modules render: they are replaced by a fake chunk where one is needed.
import { expect, test, type Page } from '@playwright/test';
import comments from '../../src/admin/tabs/comments.meta.ts';
import content from '../../src/admin/tabs/content.meta.ts';
import dashboard from '../../src/admin/tabs/dashboard.meta.ts';
import docs from '../../src/admin/tabs/docs.meta.ts';
import { adminUrl, md, openAdmin } from './editor-helpers.ts';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Admin sections' });
const tab = (page: Page, name: string) => nav(page).getByRole('button', { name, exact: true });
/** True when leaving the page would ask first. */
const wouldAsk = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

const FAKE = `export const css = '#view-content textarea{outline:3px solid}';
export function mount(container) {
  window.__mounts = (window.__mounts || 0) + 1;
  const t = document.createElement('textarea');
  t.setAttribute('aria-label', 'fake field');
  container.append(t);
  return { isDirty: () => t.value !== '', onShow: () => { window.__shows = (window.__shows || 0) + 1; } };
}`;
const CHUNK = /\/_astro\/content\.[\w-]+\.js$/;

async function openWithAllTabs(page: Page) {
  await openAdmin(page);
  await page.goto(`${adminUrl()}?tabs=all`);
  await expect(page.locator('#who')).toContainText('Signed in');
}

test('by default only finished tabs are listed, in order', async ({ page }) => {
  await openAdmin(page);
  // The Comments button also carries the number waiting for review.
  const ready = [docs, content, comments, dashboard].filter((m) => m.ready).map((m) => (m === comments ? /^Comments( \(\d+\))?$/ : m.label));
  await expect(nav(page).getByRole('button')).toHaveText(['Posts', ...ready, 'Audit']);
});

test('unsaved post edits survive Posts <-> Audit', async ({ page }) => {
  await openAdmin(page);
  expect(await wouldAsk(page)).toBe(false);
  await page.getByLabel('Title').fill('Unsaved title');
  await md(page).fill('unsaved body');
  await tab(page, 'Audit').click();
  await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
  await expect(md(page)).toBeHidden();
  await tab(page, 'Posts').click();
  await expect(page.getByLabel('Title')).toHaveValue('Unsaved title');
  await expect(md(page)).toHaveValue('unsaved body');
  expect(await wouldAsk(page)).toBe(true);
});

test('?tabs=all: lazy tabs mount once, keep their edits and guard the page', async ({ page }) => {
  await page.route(CHUNK, (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE }));
  const chunks: string[] = [];
  page.on('request', (r) => /\/_astro\/(docs|content|comments|dashboard)[.-]/.test(r.url()) && chunks.push(r.url()));
  await openWithAllTabs(page);
  await expect(nav(page).getByRole('button')).toHaveText(['Posts', 'Documents', 'Site content', /^Comments( \(\d+\))?$/, 'Dashboard', 'Audit']);
  expect(chunks, 'tab code is not fetched before a tab is opened').toEqual([]);

  await page.getByLabel('Title').fill('Kept');
  await tab(page, 'Site content').click();
  const field = page.getByLabel('fake field');
  await expect(field).toBeVisible();
  await expect(page.locator('style#css-content')).toBeAttached();
  await expect(page.getByLabel('Title')).toBeHidden();
  await expect(tab(page, 'Site content')).toHaveAttribute('aria-pressed', 'true');
  await field.fill('tab edit');
  for (const name of ['Documents', 'Dashboard', 'Audit', 'Posts']) await tab(page, name).click();
  await expect(field).toBeHidden();
  await expect(page.getByLabel('Title')).toHaveValue('Kept');
  await tab(page, 'Site content').click();
  await expect(field).toHaveValue('tab edit');
  expect(await page.evaluate(() => [(window as any).__mounts, (window as any).__shows])).toEqual([1, 1]);
});

test('an unsaved edit in another tab alone makes leaving ask', async ({ page }) => {
  await page.route(CHUNK, (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE }));
  await openWithAllTabs(page);
  await tab(page, 'Site content').click();
  await expect(page.getByLabel('fake field')).toBeVisible();
  expect(await wouldAsk(page)).toBe(false);
  await page.getByLabel('fake field').fill('x');
  await tab(page, 'Posts').click();
  expect(await wouldAsk(page)).toBe(true);
});

test('a tab that fails to load says so, and Retry recovers without losing the post editor', async ({ page }) => {
  let fail = true;
  await page.route(CHUNK, (r) => (fail ? r.abort() : r.fulfill({ contentType: 'text/javascript', body: FAKE })));
  await openWithAllTabs(page);
  await page.getByLabel('Title').fill('Still here');
  await tab(page, 'Site content').click();
  await expect(page.getByText('This tab could not be loaded')).toBeVisible();
  fail = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByLabel('fake field')).toBeVisible();
  await tab(page, 'Posts').click();
  await expect(page.getByLabel('Title')).toHaveValue('Still here');
});
