// p27: the résumé card of Site content, against a stand-in for /api/admin/resume (interface I3; the real route is SEC's).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { PORTS, base } from './helpers.ts';

const P = PORTS.devR2;
type Version = { id: number; original_name: string; bytes: number; uploaded_at: number; uploaded_by: string };
type State = { ready: boolean; r2: boolean; max_bytes: number; current: number | null; versions: Version[] };
const version = (id: number): Version => ({ id, original_name: `cv-${id}.pdf`, bytes: 120_000, uploaded_at: Date.UTC(2027, 0, id), uploaded_by: 'me@example.com' });
const pdf = (name = 'new.pdf', body = '%PDF-1.4\n%%EOF') => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(body) });

/** Answers like the server; `fail` makes the next write answer with that error. */
async function stub(page: Page, start: Partial<State> = {}) {
  const s: State = { ready: true, r2: true, max_bytes: 5 * 1024 * 1024, current: null, versions: [], ...start };
  const ctl = { s, fail: null as null | [number, string], calls: [] as string[] };
  await page.route(/\/api\/admin\/resume(\/.*)?$/, async (route: Route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace('/api/admin/resume', '');
    ctl.calls.push(`${req.method()} ${p}`);
    if (req.method() !== 'GET' && ctl.fail) {
      const [code, error] = ctl.fail;
      ctl.fail = null;
      return route.fulfill({ status: code, json: { error } });
    }
    if (req.method() === 'POST' && p === '') {
      expect(req.headers()['content-type']).toContain('multipart/form-data');
      const id = s.versions.length + 1;
      s.versions.unshift(version(id));
      s.current = id;
      return route.fulfill({ status: 201, json: s });
    }
    const m = p.match(/^\/(\d+)\/restore$/);
    if (m) s.current = Number(m[1]);
    if (p === '/reset') s.current = null;
    if (m || p === '/reset') expect(req.headers()['content-type']).toContain('application/json');
    return route.fulfill({ json: s });
  });
  return ctl;
}
async function open(page: Page) {
  await page.goto(`${base(P)}/admin?tabs=content`);
  await expect(page.locator('#who')).toContainText('Signed in');
  await page.getByRole('button', { name: 'Site content', exact: true }).click();
  await page.locator('#content-nav-resume').click();
  await expect(page.locator('#content-nav-resume')).toHaveAttribute('aria-current', 'true');
}
const card = (page: Page) => page.locator('#content-resume');
const file = (page: Page) => page.getByLabel('New résumé file');
const upload = (page: Page) => page.getByRole('button', { name: 'Upload and make live' });
const ok = (page: Page, name: string) => page.locator('#askDlg').getByRole('button', { name, exact: true }).click();

test('warning, upload, previous versions, view, restore and back to the bundled file', async ({ page }) => {
  await stub(page);
  await open(page);
  await expect(card(page)).toContainText('This file is public');
  await expect(card(page)).toContainText('phone number and roll number');
  await expect(card(page).locator('#content-resume-live')).toHaveText('Live now: the file that came with the site.');
  await expect(card(page)).toContainText('Nothing uploaded yet.');
  await expect(card(page)).toContainText('PDF only, at most 5 MB.');
  await expect(card(page).getByRole('link', { name: 'Open the live résumé' })).toHaveAttribute('href', '/resume.pdf');
  await expect(page.getByRole('button', { name: /came with the site/ })).toBeHidden();

  for (const name of ['first.pdf', 'second.pdf']) {
    await file(page).setInputFiles(pdf(name));
    await upload(page).focus();
    await page.keyboard.press('Enter');
    await ok(page, 'Upload');
    await expect(page.locator('#status')).toHaveText('Uploaded. The new résumé is live.');
    await expect(upload(page)).toBeFocused();
    await expect(file(page)).toHaveValue('');
  }
  await expect(card(page).locator('li[data-version]')).toHaveCount(2);
  await expect(card(page).locator('#content-resume-live')).toContainText('cv-2.pdf');
  await expect(card(page).locator('li[data-version="2"]')).toContainText('live');
  await expect(card(page).locator('li[data-version="1"]').getByRole('link', { name: /^View cv-1\.pdf/ })).toHaveAttribute('href', '/api/admin/resume/1/file');

  await card(page).getByRole('button', { name: /^Restore cv-1\.pdf/ }).click();
  await ok(page, 'Restore');
  await expect(card(page).locator('#content-resume-live')).toContainText('cv-1.pdf');
  await expect(card(page).getByRole('heading', { name: 'Résumé (PDF)' })).toBeFocused();

  await page.getByRole('button', { name: /came with the site/ }).click();
  await ok(page, 'Use it');
  await expect(card(page).locator('#content-resume-live')).toHaveText('Live now: the file that came with the site.');
  await expect(card(page).getByRole('heading', { name: 'Résumé (PDF)' })).toBeFocused();

  // another section and back: one of the two is on screen
  await page.locator('#content-nav-subtitle').click();
  await expect(card(page)).toBeHidden();
  await expect(page.locator('#content-nav-resume')).not.toHaveAttribute('aria-current', 'true');
});

test('the file is checked before it is sent, and every server error has plain words', async ({ page }) => {
  const api = await stub(page, { current: 1, versions: [version(1)], max_bytes: 2 * 1024 * 1024 });
  await open(page);
  const marked = async (message: RegExp) => {
    await expect(file(page)).toBeFocused();
    await expect(file(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(file(page)).toHaveAccessibleDescription(message);
  };
  await upload(page).click();
  await marked(/Choose a PDF file first/);
  await file(page).setInputFiles(pdf('fake.pdf', 'PK not a pdf'));
  await upload(page).click();
  await marked(/not a PDF/);
  await file(page).setInputFiles(pdf('big.pdf', `%PDF-${'x'.repeat(2 * 1024 * 1024)}`));
  await upload(page).click();
  await marked(/at most 2 MB/);
  expect(api.calls).toEqual(['GET ']);

  api.s.current = null; // the list is loaded again after "not ready", now with a Restore button
  for (const [code, error, words, onFile] of [
    [413, 'too_large', 'too large', true],
    [422, 'not_pdf', 'not a PDF', true],
    [503, 'r2_unavailable', 'File storage (R2) is not available', false],
    [503, 'db_unavailable', 'database is not available', false],
    [503, 'not_ready', 'migration 0010', false],
  ] as const) {
    api.fail = [code, error];
    await file(page).setInputFiles(pdf());
    await upload(page).click();
    await ok(page, 'Upload');
    await expect(page.locator('#status')).toContainText(words);
    if (onFile) await marked(new RegExp(words));
    else await expect(upload(page)).toBeFocused();
  }
  api.fail = [404, 'not_found'];
  await card(page).getByRole('button', { name: /^Restore cv-1/ }).click();
  await ok(page, 'Restore');
  await expect(page.locator('#status')).toContainText('does not exist any more');
});

test('not migrated, no storage, and a server that does not answer', async ({ page }) => {
  await stub(page, { ready: false });
  await open(page);
  await expect(card(page)).toContainText('need database migration 0010');
  await expect(upload(page)).toBeHidden();

  await page.unroute(/\/api\/admin\/resume(\/.*)?$/);
  const api = await stub(page, { r2: false, versions: [version(1)] });
  await page.locator('#content-nav-resume').click();
  await expect(card(page)).toContainText('File storage (R2) is not connected');
  await expect(upload(page)).toBeHidden();
  await expect(card(page).getByRole('button', { name: /^Restore/ })).toHaveCount(0);
  expect(api.calls).toEqual(['GET ']);

  await page.unroute(/\/api\/admin\/resume(\/.*)?$/);
  await page.route(/\/api\/admin\/resume$/, (r) => r.fulfill({ status: 500, json: { error: 'server_error' } }));
  await page.locator('#content-nav-resume').click();
  await expect(card(page)).toContainText('could not be loaded');
  await page.unroute(/\/api\/admin\/resume$/);
  await stub(page);
  await card(page).getByRole('button', { name: 'Retry' }).click();
  await expect(upload(page)).toBeVisible();
});

test('axe, both themes', async ({ page }) => {
  await stub(page, { current: 2, versions: [version(2), version(1)] });
  await open(page);
  await expect(card(page).locator('li[data-version]')).toHaveCount(2);
  await upload(page).click(); // with a marked error
  for (const theme of ['dark', 'light']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    const r = await new AxeBuilder({ page }).analyze();
    expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} ${v.nodes[0]?.target}`), theme).toEqual([]);
  }
});
