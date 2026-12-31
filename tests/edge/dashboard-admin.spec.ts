// The Dashboard tab and its API on the edge servers, including the proof that /media cannot serve a backup.
import fs from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { PORTS, base, call, createPost, jwtHeader, peek, rawRequest } from './helpers.ts';

const P = PORTS.devR2;
const URL_ = `${base(P)}/admin?tabs=dashboard`;
type Run = { id: number; name: string; status: string; parts: number; rows: number };

async function runBackup(request: APIRequestContext): Promise<Run> {
  let r = (await (await call(request, P, 'POST', '/api/admin/dashboard/backup', { json: {} })).json()) as { run: Run; done: boolean; busy: boolean };
  for (let i = 0; !r.done; i++) {
    expect(i).toBeLessThan(200);
    r = await (await call(request, P, 'POST', '/api/admin/dashboard/backup', { json: { run: r.run.id } })).json();
  }
  expect(r.run.status).toBe('ok');
  return r.run;
}

test.describe.configure({ mode: 'serial' });

test('the API is behind Access, CSRF and method checks', async ({ request }) => {
  for (const [method, p] of [['GET', '/api/admin/dashboard'], ['POST', '/api/admin/dashboard/backup'], ['GET', '/api/admin/dashboard/backups/1/manifest'], ['GET', '/api/admin/dashboard/backups/1/parts/1']] as const) {
    const r = await call(request, PORTS.prod, method, p, { json: method === 'GET' ? undefined : {} });
    expect(r.status(), p).toBe(401);
  }
  expect((await call(request, PORTS.prod, 'GET', '/api/admin/dashboard', { headers: jwtHeader() })).status()).toBe(200);
  expect((await call(request, PORTS.prod, 'POST', '/api/admin/dashboard/backup', { json: {}, headers: jwtHeader(), origin: 'https://evil.example' })).status()).toBe(403);
  expect((await call(request, P, 'POST', '/api/admin/dashboard', { json: {} })).status()).toBe(405);
  expect((await call(request, P, 'GET', '/api/admin/dashboard/backup')).status()).toBe(405);
});

test('without R2 the overview still loads and backups say why they are off', async ({ request, page }) => {
  const d = await (await call(request, PORTS.devNoR2, 'GET', '/api/admin/dashboard')).json();
  expect(d.backup.r2).toBe(false);
  expect((await call(request, PORTS.devNoR2, 'POST', '/api/admin/dashboard/backup', { json: {} })).status()).toBe(503);
  await page.goto(`${base(PORTS.devNoR2)}/admin?tabs=dashboard`);
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(page.locator('#dashboard-backup')).toContainText('File storage (R2) is not connected');
  await expect(page.getByRole('button', { name: 'Back up now' })).toBeDisabled();
});

test('overview numbers, backup now, download', async ({ request }) => {
  const get = async () => (await call(request, P, 'GET', '/api/admin/dashboard')).json();
  const before = await get();
  await createPost(request, P);
  await createPost(request, P, { status: 'published' });
  await createPost(request, P, { status: 'scheduled', publish_at: Date.now() + 86_400_000 });
  const d = await get();
  expect(d.posts.draft).toBeGreaterThanOrEqual(before.posts.draft + 1);
  expect(d.posts.published).toBeGreaterThanOrEqual(before.posts.published + 1);
  expect(d.posts.next.publish_at).toBeGreaterThan(d.now);
  expect(d.ai).toMatchObject({ today: 0, cap: 1100, visitor_limit: 120 });
  expect(d.ai.days).toHaveLength(14);
  expect(d.audit.length).toBeGreaterThan(0);
  // No documents table yet on this branch: a neutral null, not an error.
  if (!peek(P, "SELECT 1 FROM sqlite_master WHERE name='docs'").length) expect(d.documents).toBeNull();

  const run = await runBackup(request);
  const after = await get();
  expect(after.backup.last_ok).toMatchObject({ id: run.id, status: 'ok' });
  expect(after.backup.stale).toBe(false);
  expect(after.storage.backup_bytes).toBeGreaterThan(0);

  const manifest = await call(request, P, 'GET', `/api/admin/dashboard/backups/${run.id}/manifest`);
  expect(manifest.headers()['cache-control']).toBe('no-store');
  const m = await manifest.json();
  expect(m).toMatchObject({ v: 1, run: run.name, parts: run.parts });
  let text = '';
  for (let i = 1; i <= run.parts; i++) text += await (await call(request, P, 'GET', `/api/admin/dashboard/backups/${run.id}/parts/${i}`)).text();
  expect(Buffer.byteLength(text)).toBe(m.bytes);
  for (const bad of [`${run.id}/parts/0`, `${run.id}/parts/${run.parts + 1}`, `${run.id}/parts/..%2Fmanifest`, `999999/manifest`, `x/manifest`, `${run.id}/other`]) {
    expect((await call(request, P, 'GET', `/api/admin/dashboard/backups/${bad}`)).status(), bad).toBe(404);
  }
});

test('/media cannot serve a backup, however the path is written', async ({ request }) => {
  const run = await runBackup(request);
  const dir = `backups/${run.name}`;
  const enc = dir.replaceAll('/', '%2F');
  const paths = [
    `/media/${dir}/manifest.json`,
    `/media/${dir}/part-00001.jsonl`,
    `/media/${enc}%2Fmanifest.json`,
    `/media/%62ackups/${run.name}/manifest.json`,
    `/media/posts/../${dir}/manifest.json`,
    `/media/posts/%2e%2e/${dir}/manifest.json`,
    `/media/posts/x/%2E%2E/%2E%2E/${dir}/manifest.json`,
    `/media/posts%2F..%2F${enc}%2Fmanifest.json`,
    `/media/posts/x/..%2F..%2F${dir}/manifest.json`,
    `/media/posts/%252e%252e/${dir}/manifest.json`,
    `/media/posts%252F..%252F${enc}%252Fmanifest.json`,
    `/media/posts/x/1.webp/../../../${dir}/manifest.json`,
    `/media/posts\\..\\${dir}\\manifest.json`,
    `/media//${dir}/manifest.json`,
    `/${dir}/manifest.json`,
  ];
  for (const p of paths) {
    const r = await rawRequest(P, p, `localhost:${P}`);
    expect(r.body, p).not.toContain('"tables"');
    expect(r.body, p).not.toContain('{"t":');
    if (r.status === 200) expect(r.body, `${p} answered 200`).toContain('<!'); // a site page, never the object
  }
});

const open = async (page: Page) => {
  await page.goto(URL_);
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(page.locator('#dashboard-ai table')).toBeVisible();
};

test('the tab: back up with the keyboard, download one file', async ({ page }) => {
  await open(page);
  await expect(page.locator('style#css-dashboard')).toBeAttached();
  await expect(page.getByText('not set up yet').or(page.getByText(/\(\d+ in use\)/))).toBeVisible();
  await page.getByRole('button', { name: 'Back up now' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#dashboard-progress')).toContainText('Backup finished', { timeout: 30_000 });
  const got = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Download backup of/ }).first().click();
  const file = await got;
  expect(file.suggestedFilename()).toMatch(/^portfolio-backup-.*\.jsonl$/);
  const text = fs.readFileSync(await file.path(), 'utf8');
  const manifest = JSON.parse(text.slice(0, text.indexOf('\n')));
  expect(Buffer.byteLength(text.slice(text.indexOf('\n') + 1))).toBe(manifest.bytes);
});

test('the tab: API errors are shown in plain words', async ({ page }) => {
  await open(page);
  await page.route('**/api/admin/dashboard', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"server_error"}' }));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('The dashboard could not be loaded')).toBeVisible();
  await expect(page.locator('.status.err')).toContainText('migration 0008');
});

test('the tab: the 14-day chart draws bars in proportion', async ({ page }) => {
  const res = await page.request.get(`${base(P)}/api/admin/dashboard`);
  const d = await res.json();
  d.ai.days.forEach((x: { calls: number; answered: number }, i: number) => Object.assign(x, { calls: i * 100, answered: i * 90 }));
  await page.route('**/api/admin/dashboard', (r) => r.fulfill({ json: d }));
  await page.setViewportSize({ width: 320, height: 800 });
  await open(page);
  const widths = await page.locator('#view-dashboard .dbar').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width));
  expect(widths).toHaveLength(14);
  expect(widths[0]).toBe(0);
  expect(widths[13]).toBeGreaterThan(40);
  expect(widths[13]).toBeGreaterThan(widths[7]);
  if (process.env.DASHBOARD_SHOTS) await page.locator('#dashboard-ai').screenshot({ path: path.join(process.env.DASHBOARD_SHOTS, 'chart-320.png') });
});

for (const theme of ['dark', 'light'] as const) {
  test(`the tab at 320px, ${theme}: no sideways scroll, axe 0 serious`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.setViewportSize({ width: 320, height: 800 });
    await open(page);
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const wide = await page.locator('#view-dashboard *').evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().right > 321 && !e.closest('.dsr')).map((e) => e.tagName + '.' + e.className));
    expect(wide).toEqual([]);
    const res = await new AxeBuilder({ page }).analyze();
    expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
    if (process.env.DASHBOARD_SHOTS) await page.screenshot({ path: path.join(process.env.DASHBOARD_SHOTS, `dashboard-320-${theme}.png`), fullPage: true });
    if (process.env.DASHBOARD_SHOTS) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.screenshot({ path: path.join(process.env.DASHBOARD_SHOTS, `dashboard-1280-${theme}.png`), fullPage: true });
    }
  });
}
