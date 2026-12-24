// Upload at the caret via the toolbar button, paste and drag-drop, against local R2 on 4398 (blog spec section 6).
import { expect, test, type Page } from '@playwright/test';
import { peek, uid } from './helpers.ts';
import { P, caret, confirmImage, makePng, md, mdValue, openAdmin, pasteOrDropImage, row, status } from './editor-helpers.ts';

const IMG = /!\[([^\]]*)\]\((\/media\/posts\/[a-z0-9-]+\/(\d+)\.webp)(?: "([^"]*)")?\)(\{wide\}|\{full\})?/;

async function start(page: Page) {
  await openAdmin(page);
  const t = `Up ${uid('t')}`;
  await page.getByLabel('Title').fill(t);
  return page.getByLabel('Slug').inputValue();
}

test.describe('editor uploads', () => {
  test('button: resized WebP inserted at the caret as its own paragraph, with caption and size', async ({ page }) => {
    const slug = await start(page);
    await md(page).fill('First paragraph.\nSecond line.');
    await caret(page, 'First paragraph.'.length);
    const png = await makePng(page, 2000, 1000);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload image' }).click();
    await (await chooser).setFiles({ name: 'wide.png', mimeType: 'image/png', buffer: png });
    await expect(page.locator('#imgDlgThumb')).toHaveAttribute('src', /^blob:/);
    await confirmImage(page, 'A [bracketed] gradient', { caption: 'Fig "one"', size: 'wide' });
    await expect(status(page)).toContainText('Uploaded 1600 x 800 WebP and inserted it');
    const v = await mdValue(page);
    const m = v.match(IMG)!;
    expect(m).toBeTruthy();
    expect(v.startsWith('First paragraph.\n\n![')).toBe(true);
    expect(v.endsWith('{wide}\n\nSecond line.')).toBe(true);
    expect(m[1]).toBe('A bracketed gradient'); // brackets removed so the syntax stays valid
    expect(m[4]).toBe('Fig one');
    // caret ends right after the inserted image
    const after = await page.locator('#fMd').evaluate((ta: HTMLTextAreaElement) => ta.value.slice(0, ta.selectionStart));
    expect(after.endsWith('{wide}')).toBe(true);
    const fig = page.locator('#preview figure.fig-wide');
    await expect(fig.locator('img')).toHaveAttribute('width', '1600');
    await expect(fig.locator('img')).toHaveAttribute('height', '800');
    await expect(fig.locator('figcaption')).toHaveText('Fig one');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const r = row<{ html: string; id: number }>(slug, 'html,id');
    expect(r.html).toContain(`<figure class="fig fig-wide"><img src="${m[2]}" alt="A bracketed gradient" width="1600" height="800"`);
    expect(peek<{ post_id: number }>(P, 'SELECT post_id FROM assets WHERE id=?', Number(m[3]))[0].post_id).toBe(r.id);
  });

  test('paste: an image on the clipboard uploads and lands at the caret', async ({ page }) => {
    const slug = await start(page);
    await md(page).fill('before|after');
    await caret(page, 'before'.length, 'before|'.length); // a selection is replaced
    await pasteOrDropImage(page, 'paste', 640, 480);
    await confirmImage(page, 'Pasted shot');
    await expect(status(page)).toContainText('Uploaded 640 x 480 WebP');
    const v = await mdValue(page);
    expect(v).toMatch(/^before\n\n!\[Pasted shot\]\(\/media\/posts\/[a-z0-9-]+\/\d+\.webp\)\n\nafter$/);
    expect(v).toContain(`/media/posts/${slug}/`);
    await expect(page.locator('#preview img[alt="Pasted shot"]')).toHaveAttribute('width', '640');
    // plain-text paste is left to the browser
    await caret(page, 0);
    await page.locator('#fMd').evaluate((ta) => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'x');
      ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await expect(page.locator('#imgDlg')).toBeHidden();
  });

  test('drag and drop: dropped image uploads into the text', async ({ page }) => {
    await start(page);
    await md(page).fill('top text\n\nbottom text');
    await caret(page, 'top text'.length);
    await pasteOrDropImage(page, 'drop', 300, 300);
    await confirmImage(page, 'Dropped square', { size: 'full' });
    await expect(status(page)).toContainText('Uploaded 300 x 300 WebP');
    const v = await mdValue(page);
    const m = v.match(IMG)!;
    expect(m[1]).toBe('Dropped square');
    expect(m[5]).toBe('{full}');
    expect(v.startsWith('top text')).toBe(true);
    expect(v.replace(m[0], '').replace(/\n+/g, '\n').trim()).toBe('top text\nbottom text');
    await expect(page.locator('#preview figure.fig-full img')).toHaveAttribute('height', '300');
  });

  test('cover and social image: uploaded, shown, saved, removable', async ({ page }) => {
    const slug = await start(page);
    const png = await makePng(page, 1200, 630);
    for (const [btn, info] of [['Upload cover', '#coverInfo'], ['Upload social image', '#ogInfo']] as const) {
      const chooser = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: btn }).click();
      await (await chooser).setFiles({ name: 'c.png', mimeType: 'image/png', buffer: png });
      await expect(page.locator('#imgExtra')).toBeHidden(); // no caption/size for these
      await confirmImage(page, `${btn} alt`);
      await expect(status(page)).toContainText('Uploaded 1200 x 630 WebP as the');
      await expect(page.locator(info)).toContainText('asset #');
    }
    await expect(page.locator('#coverThumb')).toBeVisible();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const r = row<{ cover_asset_id: number; og_asset_id: number }>(slug, 'cover_asset_id,og_asset_id');
    expect(r.cover_asset_id).toBeGreaterThan(0);
    expect(r.og_asset_id).toBeGreaterThan(r.cover_asset_id);
    await page.getByRole('button', { name: 'Remove social image' }).click();
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('version 2');
    expect(row<{ og_asset_id: number | null }>(slug, 'og_asset_id').og_asset_id).toBeNull();
  });
});
