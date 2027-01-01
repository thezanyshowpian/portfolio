// p27: plain errors on the field, focus after actions, spam count, text-only documents, video warning, intro line,
// backup wording, and axe on every admin tab in both themes. On a private server: it saves site content.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { makePng } from './editor-helpers.ts';
import { call, createPost, uid } from './helpers.ts';
import { startServer, type Server } from './qa2-server.ts';

let server: Server;
const at = () => `http://localhost:${server.port}`;
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  test.setTimeout(240_000);
  server = await startServer();
});
test.afterAll(async () => server?.stop());

const status = (page: Page) => page.locator('#status');
const sec = (page: Page) => page.locator('#view-content .cnt-section:visible');
const bar = (page: Page, name: string) => sec(page).locator('.cnt-bar').getByRole('button', { name, exact: true });
const confirm = (page: Page, name: string) => page.locator('#askDlg').getByRole('button', { name, exact: true }).click();
const home = async (page: Page) => (await page.request.get(`${at()}/`)).text();

async function admin(page: Page, tab?: 'Documents' | 'Site content' | 'Comments' | 'Dashboard' | 'Audit') {
  await page.goto(`${at()}/admin`);
  await expect(page.locator('#who')).toContainText('Signed in');
  if (tab) await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: new RegExp(`^${tab}`) }).click();
}
/** The field is focused, marked, and its description includes the message. */
async function marked(field: Locator, message: string | RegExp) {
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(message);
}
/** Focus is on a real control (not <body>), and stays there after the follow-up reloads. */
async function kept(page: Page, target: Locator) {
  await page.waitForLoadState('networkidle');
  await expect(target).toBeFocused();
}
const press = async (page: Page, target: Locator) => {
  await target.focus();
  await page.keyboard.press('Enter');
};

test('intro line: empty by default, saved as typed, and saving it empty leaves the page unchanged', async ({ page }) => {
  const before = await home(page);
  await admin(page, 'Site content');
  const intro = sec(page).getByLabel('Intro line');
  await expect(intro).toHaveValue('');
  await expect(intro).toHaveAttribute('maxlength', '120');
  await expect(intro).toHaveAccessibleDescription(/Leave it empty/);
  await press(page, bar(page, 'Save'));
  await expect(status(page)).toContainText('Saved.');
  await kept(page, bar(page, 'Save'));
  expect(await home(page)).toBe(before);

  await intro.fill('Open to internships');
  await bar(page, 'Save').click();
  await expect(status(page)).toContainText('Saved.');
  const saved = async () => (await (await call(page.request, server.port, 'GET', '/api/admin/content')).json()).find((r: { id: number }) => r.id === 1);
  expect((await saved()).data.intro).toBe('Open to internships');

  await intro.fill('   ');
  await bar(page, 'Save').click();
  await expect(sec(page).locator('.cnt-msg')).toContainText('Saved.');
  await expect.poll(async () => 'intro' in (await saved()).data).toBe(false);
  expect(await home(page)).toBe(before);

  await press(page, bar(page, 'Reset to original'));
  await confirm(page, 'Reset');
  await expect(status(page)).toContainText('original text again');
  await kept(page, page.locator('#content-nav-subtitle'));
});

test('site content errors name the field and mark it; editing clears the mark', async ({ page }) => {
  await admin(page, 'Site content');
  const sub = sec(page).getByLabel('Subtitle');
  const original = await sub.inputValue();
  await sub.fill('');
  await bar(page, 'Save').click();
  await marked(sub, /Subtitle is empty\. Fill it in\./);
  await expect(status(page)).toHaveText('Subtitle is empty. Fill it in.');
  await expect(sub).toHaveAccessibleDescription(/Under your name/); // the hint is still there
  await sub.fill(original);
  await expect(sub).not.toHaveAttribute('aria-invalid', 'true');
  await expect(sec(page).locator('.field-error')).toHaveCount(0);

  await page.locator('#content-nav-handles').click();
  const link2 = sec(page).getByRole('group', { name: 'link 2', exact: true });
  await link2.getByLabel('Address').fill('ftp://nowhere');
  await bar(page, 'Save').click();
  await marked(link2.getByLabel('Address'), /Address \(link 2\) must start with https:\/\//);

  await page.locator('#content-nav-skills').click();
  const folder = sec(page).getByRole('group', { name: 'folder 2', exact: true }).getByLabel('Folder name');
  await folder.fill('two words');
  await bar(page, 'Save').click();
  await marked(folder, /with no spaces/);

  await page.locator('#content-nav-this-portfolio').click();
  await expect(sec(page).getByLabel('Number')).toHaveCount(0);
  const repo = sec(page).getByLabel('GitHub repo');
  await repo.fill('not a link');
  await bar(page, 'Preview').click();
  await marked(repo, /GitHub repo must be a full web address/);
  await expect(sec(page).locator('.field-error')).toHaveCount(1);
});

test('posts: errors mark the field (opening Settings), and focus survives save, publish, trash and undo', async ({ page }) => {
  const taken = await createPost(page.request, server.port);
  await admin(page);
  const save = page.locator('#saveBtn');
  await press(page, save);
  await marked(page.locator('#fTitle'), /Title is empty/);

  const title = `Focus ${uid('f')}`;
  await page.locator('#fTitle').fill(title);
  await page.locator('#fMd').fill('Some words.');
  await page.locator('#settingsBtn').click();
  await page.locator('#fSlug').fill(taken.slug);
  await page.locator('#settingsBtn').click(); // closed again
  await save.click();
  await marked(page.locator('#fSlug'), /slug is already used/);
  await page.locator('#fSlug').fill(uid('s'));
  await page.locator('#fSeries').fill('A series');
  await page.locator('#fPart').fill('0');
  await save.click();
  await marked(page.locator('#fPart'), /Part must be a whole number/);
  await page.locator('#fSeries').fill('');
  await page.locator('#fPart').fill('');

  await press(page, save);
  await expect(status(page)).toContainText('Saved');
  await kept(page, save);

  await press(page, page.locator('#pubBtn'));
  await expect(status(page)).toContainText('Published');
  await kept(page, save); // Publish is hidden once published

  await press(page, page.locator('#trashBtn'));
  await confirm(page, 'Move to trash');
  await expect(status(page)).toContainText('to the trash');
  await kept(page, page.locator('#undoBtn'));
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('from the trash');
  await kept(page, page.locator('#editH'));

  const row = page.locator('#postList button', { hasText: title });
  await press(page, row);
  await expect(status(page)).toContainText('Opened');
  await kept(page, row);

  await press(page, page.getByRole('button', { name: 'View version 1', exact: true }));
  await expect(page.locator('#revView')).toBeVisible();
  await expect(page.getByRole('button', { name: 'View version 1', exact: true })).toBeFocused();
  await press(page, page.getByRole('button', { name: 'Restore version 1', exact: true }));
  await expect(status(page)).toContainText('Restored version 1');
  await kept(page, page.getByRole('button', { name: 'Restore version 1', exact: true }));
});

test('documents: non-text files are refused (tab and server), fields are marked, focus kept', async ({ page }) => {
  await admin(page, 'Documents');
  await expect(page.locator('#docs-totals')).toContainText('Switched on');
  const file = page.locator('#docs-file');
  const text = page.getByLabel('Document text');
  const png = await makePng(page, 40, 30);
  for (const [name, mimeType, buffer] of [
    ['photo.png', 'image/png', png],
    ['photo.txt', 'text/plain', png],
    ['noext', '', Buffer.from([0x50, 0x4b, 3, 4, 20, 0, 0, 0])],
    ['latin.txt', 'text/plain', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x61])],
  ] as const) {
    await file.setInputFiles({ name, mimeType, buffer });
    await marked(file, /is not a text file|save it as UTF-8/);
    await expect(text).toHaveValue('');
    await expect(page.getByLabel('Document name')).toHaveValue('');
  }
  const refused = await call(page.request, server.port, 'POST', '/api/admin/docs', { json: { title: 'bin', text: png.toString('utf8') } });
  expect(refused.status()).toBe(422);
  expect((await refused.json()).detail).toBe('this is not a text file');

  await file.setInputFiles({ name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('﻿I keep a café.\r\n') });
  await expect(text).toHaveValue('I keep a café.\n');
  await expect(page.locator('#view-docs .field-error')).toHaveCount(0);

  const name = page.getByLabel('Document name');
  await name.fill('');
  const saveDoc = page.getByRole('button', { name: 'Save document' });
  await press(page, saveDoc);
  await marked(name, /Document name is required/);

  const title = `doc ${uid('d')}`;
  await name.fill(title);
  await press(page, saveDoc);
  await expect(status(page)).toContainText('Saved');
  await kept(page, saveDoc);

  await press(page, page.getByRole('button', { name: `History of ${title}` }));
  await press(page, page.getByRole('button', { name: 'Close history' }));
  await kept(page, page.getByRole('button', { name: `History of ${title}` }));

  await press(page, page.getByRole('button', { name: `Delete ${title}` }));
  await confirm(page, 'Delete');
  await expect(status(page)).toContainText('Deleted');
  await page.waitForLoadState('networkidle');
  expect(await page.evaluate(() => document.activeElement?.tagName)).not.toBe('BODY');
  await page.getByText(/^Deleted documents/).click();
  await press(page, page.getByRole('button', { name: `Restore ${title}` }));
  await expect(status(page)).toContainText('Restored');
  await kept(page, page.getByRole('button', { name: `Edit ${title}` }));
});

test('comments: spam is counted on the tab; reply errors and actions keep focus', async ({ page }) => {
  const post = await createPost(page.request, server.port, { status: 'published' });
  const add = (name: string, state: string) => server.sql(`INSERT INTO comments (post_id,author_kind,name,body,status,created_at) VALUES (${post.id},'reader','${name}','hello','${state}',${Date.now()})`);
  add('Ann', 'pending');
  add('Bob', 'spam');
  add('Cat', 'spam');
  await admin(page);
  const tab = page.locator('#tab-comments');
  await expect(tab).toHaveText('Comments (1, 2 spam)');
  await tab.click();
  const item = page.locator('#comments-list li', { hasText: 'Ann' });
  await press(page, item.getByRole('button', { name: /^Reply to/ }));
  await press(page, item.getByRole('button', { name: 'Cancel' }));
  await expect(item.getByRole('button', { name: /^Reply to/ })).toBeFocused();
  await page.keyboard.press('Enter');
  const box = page.getByLabel('Your reply to Ann');
  await press(page, page.getByRole('button', { name: 'Publish reply' }));
  await marked(box, /Your reply needs 1 to 2000 characters/);
  await press(page, item.getByRole('button', { name: /^Spam comment/ }));
  await expect(tab).toHaveText('Comments (3 spam)');
  await kept(page, page.locator('#comments-list'));
});

test('dashboard: says what backups are kept; focus stays on Back up now', async ({ page }) => {
  await admin(page, 'Dashboard');
  await expect(page.locator('#dashboard-backup-about')).toContainText('last 14 days');
  await expect(page.locator('#dashboard-backup-about')).toContainText('newest 5');
  const now = page.getByRole('button', { name: 'Back up now' });
  for (let i = 0; i < 2; i++) {
    await press(page, now);
    await expect(status(page)).toContainText('Backup finished', { timeout: 60_000 });
    await kept(page, now);
  }
  await expect(page.getByRole('list', { name: 'Stored backups' }).locator('li')).toHaveCount(2);
  await press(page, page.getByRole('button', { name: 'Refresh' }));
  await kept(page, page.getByRole('button', { name: 'Refresh' }));
});

test('video upload warns about hidden details; its label error marks the field', async ({ page }) => {
  await admin(page);
  await page.getByRole('button', { name: 'Embed' }).click();
  await page.getByRole('menuitem', { name: 'Video', exact: false }).first().click();
  const dlg = page.locator('#embedDlg');
  if (!(await dlg.locator('#embedFile').isVisible())) {
    await dlg.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Embed' }).click();
    await page.locator('[data-embed="video"]').click();
  }
  await expect(dlg.locator('#embedMetaWarn')).toContainText('GPS location');
  await expect(dlg.locator('#embedFile')).toHaveAccessibleDescription(/GPS location/);
  await dlg.locator('#embedFile').setInputFiles({ name: '.mp4', mimeType: 'video/mp4', buffer: Buffer.alloc(64) });
  await dlg.locator('#embedAlt').fill('');
  await dlg.locator('#embedOk').click();
  await marked(dlg.locator('#embedAlt'), /Give the video a label/);
});

test('axe: no serious problem on any admin tab, with a marked error, in both themes', async ({ page }) => {
  const scan = async (where: string) => {
    for (const theme of ['dark', 'light']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      const r = await new AxeBuilder({ page }).analyze();
      expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} ${v.nodes[0]?.target}`), `${where} ${theme}`).toEqual([]);
    }
  };
  await admin(page);
  await page.locator('#saveBtn').click();
  await expect(page.locator('.field-error')).toBeVisible();
  await page.locator('#settingsBtn').click();
  await scan('posts');
  await admin(page, 'Documents');
  await expect(page.locator('#docs-totals')).toContainText('Switched on');
  await page.getByRole('button', { name: 'Save document' }).click();
  await expect(page.locator('#view-docs .field-error')).toBeVisible();
  await scan('documents');
  await admin(page, 'Site content');
  await sec(page).getByLabel('Subtitle').fill('');
  await bar(page, 'Save').click();
  await expect(sec(page).locator('.field-error')).toBeVisible();
  await scan('site content');
  await admin(page, 'Comments');
  await expect(page.locator('#comments-list')).toBeVisible();
  await page.waitForLoadState('networkidle');
  await scan('comments');
  await admin(page, 'Dashboard');
  await expect(page.locator('#dashboard-backup')).toBeVisible();
  await scan('dashboard');
  await admin(page, 'Audit');
  await expect(page.locator('#auditList li').first()).toBeVisible();
  await scan('audit');
});
