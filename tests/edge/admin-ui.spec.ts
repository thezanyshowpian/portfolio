import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { base, call, createPost, peek, uid } from './helpers.ts';
import { NO_R2, P, answer, caret, confirmImage, fillAndSave, makePng, md, noHorizontalOverflow, openAdmin, openFromList, status } from './editor-helpers.ts';

/** The public /blog routes are built in parallel; without them every unknown path falls back to the home page. */
async function hasBlogRoutes(request: APIRequestContext): Promise<boolean> {
  const r = await request.get(`${base(P)}/api/blog/posts`, { failOnStatusCode: false });
  return r.status() === 200 && (r.headers()['content-type'] ?? '').includes('json');
}
const open = (page: Page, port: number = P) => openAdmin(page, port);

test.describe('admin UI', () => {
  test('loads in dev mode, noindex, no console errors, no link from the site', async ({ page, request }) => {
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    await open(page);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Admin');
    expect(errors).toEqual([]);
    const home = await (await request.get(`${base(P)}/`)).text();
    expect(home).not.toMatch(/href="\/admin/);
  });

  // amended (blog spec 5): `# x` now renders as an h2 with an anchor (one h1 per page); preview is the pipeline output in .post-body
  test('create draft: slug auto-suggest, markdown preview is sanitised, save writes markdown and html', async ({ page }) => {
    await open(page);
    const t = `Hello World ${uid('t')}`;
    await page.getByLabel('Title').fill(t);
    const slug = await page.getByLabel('Slug').inputValue();
    expect(slug).toMatch(/^hello-world-t[a-z0-9]+$/);
    await md(page).fill('# Big heading\n\nSome **bold** and a [link](https://example.com).\n\n<script>window.__pwn=1</script><img src=x onerror="window.__pwn=2">\n');
    await expect(page.locator('#preview h2')).toContainText('Big heading');
    await expect(page.locator('#preview')).toHaveClass(/post-body/);
    await expect(page.locator('#preview strong')).toHaveText('bold');
    await expect(page.locator('#preview a[href="https://example.com"]')).toHaveAttribute('rel', /noopener/);
    expect(await page.locator('#preview script').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __pwn?: number }).__pwn)).toBeUndefined();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const row = peek<{ status: string; markdown: string; html: string; version: number }>(P, 'SELECT status,markdown,html,version FROM posts WHERE slug=?', slug)[0];
    expect(row.status).toBe('draft');
    expect(row.markdown).toContain('# Big heading');
    expect(row.html).toContain('Big heading</h2>');
    expect(row.html).not.toMatch(/<script|onerror/i);
    expect(row.version).toBe(1);
  });

  test('publish: post becomes published, shows in the admin list, and on /blog when that route exists', async ({ page, request }) => {
    await open(page);
    const t = `Pub ${uid('t')}`;
    await page.getByLabel('Title').fill(t);
    await md(page).fill('Body text for publishing.');
    const slug = await page.getByLabel('Slug').inputValue();
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(status(page)).toContainText('Published');
    const list = await (await call(request, P, 'GET', '/api/admin/posts?status=published')).json();
    expect(list.some((x: { slug: string }) => x.slug === slug)).toBe(true);
    await expect(page.locator('#postList li', { hasText: t }).locator('.chip')).toHaveText('published');
    await expect(page.getByLabel('Status', { exact: true })).toHaveValue('published');
    if (await hasBlogRoutes(request)) {
      const r = await request.get(`${base(P)}/blog/${slug}`);
      expect(r.status()).toBe(200);
      expect(await r.text()).toContain(t);
    } else {
      test.info().annotations.push({ type: 'note', description: '/blog routes not present on this build; verified through the admin API list' });
    }
    // unpublish brings it back to draft
    await page.getByRole('button', { name: 'Unpublish' }).click();
    await expect(status(page)).toContainText('Unpublished');
    expect(peek<{ status: string }>(P, 'SELECT status FROM posts WHERE slug=?', slug)[0].status).toBe('draft');
  });

  // amended: scheduling moved into the settings panel (Status = scheduled + "Schedule for")
  test('schedule needs a future time, then sets status scheduled', async ({ page }) => {
    await open(page);
    await page.getByLabel('Title').fill(`Sched ${uid('t')}`);
    const slug = await page.getByLabel('Slug').inputValue();
    await page.getByLabel('Status', { exact: true }).selectOption('scheduled');
    await page.getByRole('button', { name: 'Schedule', exact: true }).click();
    await expect(status(page)).toContainText('future');
    const d = new Date(Date.now() + 3 * 86400_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    await page.getByLabel('Schedule for').fill(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T10:00`);
    await page.getByRole('button', { name: 'Schedule', exact: true }).click();
    await expect(status(page)).toContainText('Scheduled');
    const row = peek<{ status: string; publish_at: number }>(P, 'SELECT status,publish_at FROM posts WHERE slug=?', slug)[0];
    expect(row.status).toBe('scheduled');
    expect(row.publish_at).toBeGreaterThan(Date.now());
  });

  test('reference post requires the link and saves ref fields', async ({ page }) => {
    await open(page);
    await expect(page.locator('#refFields')).toBeHidden();
    await expect(page.locator('#linkRow')).toBeHidden();
    await page.getByLabel('Title').fill(`Ref ${uid('t')}`);
    const slug = await page.getByLabel('Slug').inputValue();
    await page.getByLabel('Kind').selectOption('reference');
    await expect(page.locator('#refFields')).toBeVisible();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Link to the original is needed'); // p27: plain words, not the field's code name
    await page.getByLabel('Link to the original').fill('https://codingclub.in/post');
    await page.getByLabel('Source name').fill('codingclub.in');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const row = peek<{ kind: string; ref_url: string; ref_source: string }>(P, 'SELECT kind,ref_url,ref_source FROM posts WHERE slug=?', slug)[0];
    expect(row).toEqual({ kind: 'reference', ref_url: 'https://codingclub.in/post', ref_source: 'codingclub.in' });
  });

  // amended: upload starts from the toolbar "Upload image" button and asks alt/caption/size in a dialog; cover has its own button
  test('image upload: resized to WebP (long edge 1600), dimensions recorded, inserted with width/height', async ({ page }) => {
    await open(page);
    const t = `Img ${uid('t')}`;
    await page.getByLabel('Title').fill(t);
    const slug = await page.getByLabel('Slug').inputValue();
    const png = await makePng(page, 2400, 1200);
    await caret(page, 0);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload image' }).click();
    await (await chooser).setFiles({ name: 'big.png', mimeType: 'image/png', buffer: png });
    await confirmImage(page, 'A red to blue gradient');
    await expect(status(page)).toContainText('Uploaded 1600 x 800 WebP');
    const text = await md(page).inputValue();
    const m = text.match(/!\[A red to blue gradient\]\((\/media\/posts\/[^)]+\.webp)\)/);
    expect(m).toBeTruthy();
    await expect(page.locator('#preview img')).toHaveAttribute('width', '1600');
    await expect(page.locator('#preview img')).toHaveAttribute('height', '800');
    // cover upload (small image stays as is)
    const small = await makePng(page, 300, 200);
    const c2 = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload cover' }).click();
    await (await c2).setFiles({ name: 'small.png', mimeType: 'image/png', buffer: small });
    await confirmImage(page, 'Cover art');
    await expect(status(page)).toContainText('Uploaded 300 x 200 WebP');
    await expect(page.locator('#coverInfo')).toContainText('Cover image');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const row = peek<{ html: string; cover_asset_id: number }>(P, 'SELECT html,cover_asset_id FROM posts WHERE slug=?', slug)[0];
    expect(row.html).toContain('width="1600" height="800"');
    expect(row.cover_asset_id).toBeGreaterThan(0);
    const assets = peek<{ r2_key: string; mime: string; width: number; height: number; alt: string; bytes: number }>(P, 'SELECT r2_key,mime,width,height,alt,bytes FROM assets WHERE r2_key LIKE ? ORDER BY id', `posts/${slug}/%`);
    expect(assets.map((a) => [a.width, a.height, a.mime])).toEqual([[1600, 800, 'image/webp'], [300, 200, 'image/webp']]);
    expect(assets[0].alt).toBe('A red to blue gradient');
    expect(assets[0].bytes).toBeLessThan(1_500_000);
    expect(`/media/${assets[0].r2_key}`).toBe(m![1]);
  });

  test('upload needs alt text', async ({ page }) => {
    await open(page);
    await page.getByLabel('Title').fill(`Alt ${uid('t')}`);
    const png = await makePng(page, 100, 100);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload image' }).click();
    await (await chooser).setFiles({ name: 'a.png', mimeType: 'image/png', buffer: png });
    await page.locator('#imgOk').click();
    await expect(page.locator('#imgDlgMsg')).toContainText('alt text is required');
    await expect(status(page)).toContainText('alt text is required');
    await page.locator('#imgCancel').click();
    await expect(page.locator('#imgDlg')).toBeHidden();
    expect(await md(page).inputValue()).toBe('');
  });

  // amended: without R2 every upload entry point is disabled and a paste explains why; the server's 503 still maps to the same words
  test('no R2: pages work and the upload explains why it is off', async ({ page, request }) => {
    await open(page, NO_R2);
    await expect(page.locator('#r2Note')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload image' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Upload cover' })).toBeDisabled();
    await page.getByLabel('Title').fill(`NoR2 ${uid('t')}`);
    await page.locator('#fMd').evaluate(async (ta) => {
      const dt = new DataTransfer();
      dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'a.png', { type: 'image/png' }));
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await expect(status(page)).toContainText('Image storage (R2) is not set up');
    await expect(page.locator('#imgDlg')).toBeHidden();
    const fd = await request.fetch(`${base(NO_R2)}/api/admin/assets`, { method: 'POST', headers: { Origin: base(NO_R2) }, multipart: { slug: 'x', alt: 'x', width: '1', height: '1', file: { name: 'a.webp', mimeType: 'image/webp', buffer: Buffer.from('RIFF0000WEBPVP8 ') } }, failOnStatusCode: false });
    expect(fd.status()).toBe(503);
    // saving text still works without R2
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
  });

  // amended: "View" shows a line diff against the editor text plus the full old text
  test('revisions: list, view, restore an earlier version as a new version', async ({ page }) => {
    await open(page);
    const t = `Rev ${uid('t')}`;
    await fillAndSave(page, t, 'first text');
    const slug = await page.getByLabel('Slug').inputValue();
    await md(page).fill('second text');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('version 2');
    await expect(page.locator('#revList li')).toHaveCount(2);
    await page.getByRole('button', { name: 'View version 1' }).click();
    await expect(page.locator('#revPre')).toHaveText('first text');
    await expect(page.locator('#revDiff .d-del')).toHaveText('-first text');
    await expect(page.locator('#revDiff .d-add')).toHaveText('+second text');
    await page.getByRole('button', { name: 'Restore version 1' }).click();
    await expect(status(page)).toContainText('Restored version 1 as the new version 3');
    await expect(md(page)).toHaveValue('first text');
    await expect(page.locator('#revList li')).toHaveCount(3);
    const row = peek<{ version: number; markdown: string }>(P, 'SELECT version,markdown FROM posts WHERE slug=?', slug)[0];
    expect(row).toEqual({ version: 3, markdown: 'first text' });
  });

  test('stale save shows the friendly 409 message and Load latest recovers', async ({ page, request }) => {
    const c = await createPost(request, P, { title: `Conf ${uid('t')}` });
    await open(page);
    await openFromList(page, c.slug);
    await expect(page.getByLabel('Title')).toHaveValue(c.title as string);
    const bump = await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: 1, markdown: 'changed elsewhere' } });
    expect(bump.status()).toBe(200);
    await md(page).fill('my stale edit');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('changed somewhere else');
    await expect(status(page)).toContainText('version 2');
    await expect(md(page)).toHaveValue('my stale edit');
    await page.getByRole('button', { name: 'Load latest version' }).click();
    await expect(md(page)).toHaveValue('changed elsewhere');
    await md(page).fill('after reload');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('version 3');
  });

  test('duplicate slug gets a plain message', async ({ page, request }) => {
    const c = await createPost(request, P);
    await open(page);
    await page.getByLabel('Title').fill(`Dup ${uid('t')}`);
    await page.getByLabel('Slug').fill(c.slug);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('slug is already used');
  });

  // amended (blog spec 3/6): "Delete" is now Move to trash -> trash view -> Delete forever; undo after a purge still restores from history
  test('delete asks for confirmation and can be undone', async ({ page }) => {
    await open(page);
    const t = `Del ${uid('t')}`;
    await fillAndSave(page, t, 'to be deleted');
    const slug = await page.getByLabel('Slug').inputValue();
    await page.getByRole('button', { name: 'Move to trash' }).click();
    await answer(page, false);
    expect(peek<{ deleted_at: number | null }>(P, 'SELECT deleted_at FROM posts WHERE slug=?', slug)[0].deleted_at).toBeNull();
    await page.getByRole('button', { name: 'Move to trash' }).click();
    await answer(page, true);
    await expect(status(page)).toContainText('Moved');
    expect(peek<{ deleted_at: number | null }>(P, 'SELECT deleted_at FROM posts WHERE slug=?', slug)[0].deleted_at).toBeGreaterThan(0);
    await page.getByLabel('Show').selectOption('trash');
    await openFromList(page, slug);
    await expect(page.locator('#trashBar')).toBeVisible();
    await page.getByRole('button', { name: 'Delete forever' }).click();
    await answer(page, true);
    await expect(status(page)).toContainText('Deleted');
    expect(peek(P, 'SELECT 1 FROM posts WHERE slug=?', slug).length).toBe(0);
    await page.getByRole('button', { name: 'Undo delete' }).click();
    await expect(status(page)).toContainText('Restored');
    await expect(md(page)).toHaveValue('to be deleted');
    expect(peek(P, 'SELECT 1 FROM posts WHERE slug=?', slug).length).toBe(1);
  });

  test('preview link is generated and works for a draft', async ({ page, request }) => {
    await open(page);
    await fillAndSave(page, `Prev ${uid('t')}`, 'draft body');
    await page.getByRole('button', { name: 'Preview link' }).click();
    await expect(page.locator('#linkRow')).toBeVisible();
    const link = await page.locator('#linkOut').inputValue();
    expect(link).toMatch(/\/blog\/[a-z0-9-]+\?preview=/);
    if (await hasBlogRoutes(request)) {
      const r = await request.get(link);
      expect(r.status()).toBe(200);
    }
  });

  test('audit tab lists recent actions', async ({ page }) => {
    await open(page);
    await fillAndSave(page, `Aud ${uid('t')}`, 'x');
    await page.getByRole('button', { name: 'Audit' }).click();
    await expect(page.locator('#auditList li').first()).toContainText('dev@localhost');
    expect(await page.locator('#auditList li').count()).toBeGreaterThan(0);
  });

  test('keyboard: a post can be created and saved without a pointer', async ({ page }) => {
    await open(page);
    await page.getByLabel('Title').focus();
    await page.keyboard.type(`Keys ${uid('t')}`);
    await page.getByRole('button', { name: 'Save draft' }).focus();
    await page.keyboard.press('Enter');
    await expect(status(page)).toContainText('Saved');
  });
});

const busyBody = `# Heading\n\n${'verylongunbrokenword'.repeat(20)}\n\n| a | b | c | d | e | f | g | h |\n|---|---|---|---|---|---|---|---|\n| 1111111111 | 2222222222 | 3333333333 | 4444444444 | 5555555555 | 6666666666 | 7777777777 | 8888888888 |\n\n\`\`\`\n${'x'.repeat(200)}\n\`\`\`\n\n$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2} + \\int_0^1 x^2 \\, dx + \\prod_{k=1}^{m} k$$\n\n> [!NOTE]\n> A callout.\n\n[a very long link](https://example.com/${'a'.repeat(150)})\n`;

for (const theme of ['dark', 'light'] as const) {
  test.describe(`admin UI (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    });

    test(`axe: 0 serious/critical on the editor (${theme})`, async ({ page, request }) => {
      const c = await createPost(request, P, { title: `Axe ${uid('t')}`, markdown: busyBody, status: 'published' });
      await open(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await openFromList(page, c.slug);
      await expect(page.locator('#preview h2').first()).toContainText('Heading');
      await page.getByRole('button', { name: 'Preview link' }).click();
      await expect(page.locator('#linkRow')).toBeVisible();
      await page.getByRole('button', { name: /^View version/ }).first().click();
      await expect(page.locator('#revView')).toBeVisible();
      await page.waitForTimeout(100); // scrollable regions get their tabindex after layout
      const r = await new AxeBuilder({ page }).analyze();
      const bad = r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
      await page.getByRole('button', { name: 'Audit' }).click();
      await expect(page.locator('#auditList li').first()).toBeVisible();
      const r2 = await new AxeBuilder({ page }).analyze();
      expect(r2.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id)).toEqual([]);
    });

    test(`320 px: no horizontal overflow (${theme})`, async ({ page, request }) => {
      await page.setViewportSize({ width: 320, height: 700 });
      const c = await createPost(request, P, { title: `Narrow ${uid('t')}`, markdown: busyBody });
      await open(page);
      await openFromList(page, c.slug);
      await expect(page.locator('#preview h2').first()).toContainText('Heading');
      await page.getByRole('button', { name: 'Preview link' }).click();
      await page.getByRole('button', { name: /^View version/ }).first().click();
      await expect(page.locator('#revView')).toBeVisible();
      await noHorizontalOverflow(page);
      await page.getByRole('button', { name: 'Fullscreen' }).click();
      await noHorizontalOverflow(page);
    });
  });
}
