// Helpers for the site-content specs.
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { base, call } from './helpers.ts';

export type Row = { id: number; kind: string; slug: string | null; data: any; markdown: string | null; html: string | null; version: number };

/** Opens the Site content tab (hidden until it is switched on) and one of its sections. */
export async function openTab(page: Page, port: number, section?: string) {
  await page.goto(`${base(port)}/admin?tabs=content`);
  await expect(page.locator('#who')).toContainText('Signed in');
  await page.getByRole('button', { name: 'Site content', exact: true }).click();
  await expect(page.locator('#view-content .cnt-section')).toBeVisible();
  if (section) await openSection(page, section);
}
export async function openSection(page: Page, section: string) {
  await page.locator(`#content-nav-${section}`).click();
  await expect(page.locator(`#content-nav-${section}`)).toHaveAttribute('aria-current', 'true');
}
/** The section on screen (the others stay in the page, hidden). */
export const sec = (page: Page) => page.locator('#view-content .cnt-section:visible');
export const act = (page: Page, name: string) => sec(page).locator('.cnt-bar').getByRole('button', { name, exact: true });
export async function save(page: Page) {
  await act(page, 'Save').click();
  await expect(page.locator('#status')).toContainText('Saved.');
}

export const rows = async (request: APIRequestContext, port: number): Promise<Row[]> => (await call(request, port, 'GET', '/api/admin/content')).json();
/** Puts every section back to the original (as new versions). A project made in the admin has none: it is taken off the site. */
export async function resetAll(request: APIRequestContext, port: number) {
  for (const r of await rows(request, port)) if (r.data?.added) {
    if (!r.data.hidden) expect((await call(request, port, 'POST', `/api/admin/content/${r.id}/remove`, { json: { expected_version: r.version } })).status()).toBe(200);
  } else if (r.data) expect((await call(request, port, 'POST', `/api/admin/content/${r.id}/reset`, { json: { expected_version: r.version } })).status()).toBe(200);
}
