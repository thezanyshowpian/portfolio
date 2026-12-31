// Backups: one server holding a post, a document and a content edit. "Back up now" holds all of them and not the
// usage secrets; the backup restores; /media serves none of it. Then all five tabs with unsaved edits in three.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { retrieveScored } from '../../src/lm/bm25.ts';
import { loadDocs } from '../../src/lm/predict-docs.ts';
import { sanitise } from '../../src/lm/guard.ts';
import { parseBackup, restoreSql } from '../../src/server/backup-restore.ts';
import { openTestDb } from '../../src/server/testdb.ts';
import { openSection, sec } from './content-helpers.ts';
import { adminUrl, md, noHorizontalOverflow, openAdmin, status } from './editor-helpers.ts';
import { base, call, createPost, peek, rawRequest, uid } from './helpers.ts';
import { startServer, type Server } from './qa2-server.ts';

test.describe.configure({ mode: 'serial' });
let s: Server;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  s = await startServer();
});
test.afterAll(() => s?.stop());

const tab = (page: Page, name: string) => page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name, exact: true });
const wouldAsk = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
async function openAll(page: Page) {
  await openAdmin(page, s.port);
  await page.goto(`${adminUrl(s.port)}?tabs=all`);
  await expect(page.locator('#who')).toContainText('Signed in');
}

test('"Back up now" holds posts, documents and content edits, restores, and /media serves none of it', async ({ page, request }) => {
  const mark = uid('qa2mark');
  await createPost(request, s.port, { title: `post ${mark}` });
  expect((await call(request, s.port, 'POST', '/api/admin/docs/seed', { json: {} })).status()).toBe(200);
  expect((await call(request, s.port, 'POST', '/api/admin/docs', { json: { title: `doc ${mark}`, text: `I fly ${mark} zeppelins.` } })).status()).toBe(201);
  expect((await call(request, s.port, 'PUT', '/api/admin/content/1', { json: { expected_version: 0, data: { subtitle: `content ${mark}` } } })).status()).toBe(200);
  const day = Math.floor(Date.now() / 86_400_000);
  s.sql(`INSERT OR REPLACE INTO usage_salt (day,salt) VALUES (${day},'SALT-SENTINEL'); INSERT INTO usage_visitors (day,visitor,n) VALUES (${day},'VISITOR-SENTINEL',1)`);

  await openAll(page);
  await tab(page, 'Dashboard').click();
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.locator('#dashboard-progress')).toContainText('Backup finished', { timeout: 60_000 });
  const [run] = peek<{ id: number; name: string; parts: number }>(s.port, "SELECT id,name,parts FROM backup_runs WHERE status='ok'");
  const get = async (p: string) => (await call(request, s.port, 'GET', `/api/admin/dashboard/backups/${run.id}/${p}`)).text();
  let text = await get('manifest');
  for (let i = 1; i <= run.parts; i++) text += await get(`parts/${i}`);
  const { manifest, rows } = parseBackup(text);
  for (const t of ['posts', 'docs', 'doc_passages', 'site_content', 'revisions', 'audit', 'site_meta']) expect(rows.get(t)?.length, t).toBeGreaterThan(0);
  for (const t of ['posts', 'docs', 'site_content', 'revisions']) expect(JSON.stringify(rows.get(t)), t).toContain(mark);
  for (const t of ['usage_salt', 'usage_visitors']) expect(manifest.tables.map((x) => x.name)).not.toContain(t);
  expect(text).not.toContain('SENTINEL');

  // the restored database ranks documents exactly like the live server
  const db = openTestDb();
  for (const sql of restoreSql(text).statements) db.raw.exec(sql);
  const restored = (await loadDocs(db)).corpus!;
  for (const tagline of ['I fly zeppelins', 'Mechanical engineer who', 'I trade markets with']) {
    const live = await (await call(request, s.port, 'POST', '/api/admin/docs/test', { json: { tagline } })).json();
    const t = sanitise(tagline);
    expect(live.source).toBe('documents');
    expect(retrieveScored(restored.index, t.ok ? t.text : '').hits.map((h) => [h.chunk.text, h.score]), tagline).toEqual(live.hits.map((h: { text: string; score: number }) => [h.text, h.score]));
  }

  const keys = [`backups/${run.name}/manifest.json`, ...Array.from({ length: run.parts }, (_, i) => `backups/${run.name}/part-${String(i + 1).padStart(5, '0')}.jsonl`)];
  for (const key of keys) {
    for (const p of [`/media/${key}`, `/media/${encodeURIComponent(key)}`, `/media/posts/..%2F..%2F${key}`]) {
      const r = await rawRequest(s.port, p, `localhost:${s.port}`);
      expect(r.status, p).toBe(404);
      expect(r.body, p).not.toContain(mark);
    }
  }
});

test('unsaved edits in Posts, Documents and Site content survive all five tabs, and leaving asks', async ({ page }) => {
  await openAll(page);
  await expect(page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button')).toHaveText(['Posts', 'Documents', 'Site content', /^Comments( \(\d+\))?$/, 'Dashboard', 'Audit']);
  expect(await wouldAsk(page)).toBe(false);
  await page.locator('#fTitle').fill('Unsaved post');
  await md(page).fill('unsaved post body');
  await tab(page, 'Documents').click();
  const docs = page.locator('#view-docs');
  await docs.getByLabel('Document name').fill('Unsaved doc');
  await docs.getByLabel('Document text').fill('unsaved doc text');
  await tab(page, 'Site content').click();
  await openSection(page, 'subtitle');
  await sec(page).getByLabel('Subtitle').fill('Unsaved subtitle');
  await openSection(page, 'inter-iit');
  await sec(page).getByLabel('Case study (Markdown)').fill('## Unsaved case study');

  for (const name of ['Dashboard', 'Audit', 'Posts', 'Audit', 'Documents', 'Dashboard', 'Site content', 'Posts']) {
    await tab(page, name).click();
    await expect(tab(page, name)).toHaveAttribute('aria-pressed', 'true');
    expect(await wouldAsk(page), `on ${name}`).toBe(true);
  }
  await expect(page.locator('#fTitle')).toHaveValue('Unsaved post');
  await expect(md(page)).toHaveValue('unsaved post body');
  await tab(page, 'Documents').click();
  await expect(docs.getByLabel('Document name')).toHaveValue('Unsaved doc');
  await expect(docs.getByLabel('Document text')).toHaveValue('unsaved doc text');
  await tab(page, 'Site content').click();
  await expect(sec(page).getByLabel('Case study (Markdown)')).toHaveValue('## Unsaved case study');
  await openSection(page, 'subtitle');
  await expect(sec(page).getByLabel('Subtitle')).toHaveValue('Unsaved subtitle');

  // the browser really asks
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  expect(page.isClosed()).toBe(false);

  // save one tab at a time: the others keep guarding the page until the last is saved
  await sec(page).locator('.cnt-bar').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(status(page)).toContainText('Saved.');
  await openSection(page, 'inter-iit');
  await sec(page).locator('.cnt-bar').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#content-nav-inter-iit')).not.toContainText('not saved');
  expect(await wouldAsk(page), 'post and doc still unsaved').toBe(true);
  await tab(page, 'Posts').click();
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(status(page)).toContainText('Saved');
  expect(await wouldAsk(page), 'doc still unsaved').toBe(true);
  await tab(page, 'Documents').click();
  await docs.getByRole('button', { name: 'Save document' }).click();
  await expect(status(page)).toContainText('Saved');
  await expect.poll(() => wouldAsk(page)).toBe(false);
});

for (const theme of ['dark', 'light'] as const) {
  test(`Documents at 320 px (${theme}) with the five-tab header: axe 0 serious, no sideways scroll`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.setViewportSize({ width: 320, height: 720 });
    await openAdmin(page, s.port, { settings: false });
    await page.goto(`${adminUrl(s.port)}?tabs=all`);
    await tab(page, 'Documents').click();
    await expect(page.locator('#docs-totals')).toContainText('Switched on');
    await page.locator('#view-docs').getByRole('button', { name: /^History of / }).first().click();
    await page.locator('#view-docs').getByRole('button', { name: /^View version/ }).first().click();
    await page.locator('#view-docs').getByLabel('Tagline').fill('I fly zeppelins');
    await page.locator('#view-docs').getByLabel('Tagline').press('Enter');
    await expect(page.locator('#docs-results li').first()).toBeVisible();
    await noHorizontalOverflow(page);
    const r = await new AxeBuilder({ page }).analyze();
    expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  });
}
