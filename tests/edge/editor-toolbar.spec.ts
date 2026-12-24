// Editor toolbar, keyboard shortcuts, Ctrl/Cmd+S and fullscreen (blog spec section 6 + 8 EDITOR-2).
import { expect, test, type Page } from '@playwright/test';
import { uid } from './helpers.ts';
import { caret, md, mdValue, openAdmin, row, status } from './editor-helpers.ts';

type Case = { name: string; keys: string; start: string; sel: [number, number]; want: string; selected: string };
// Each action applied to the same selection by button and by shortcut must give the same text and selection.
const CASES: Case[] = [
  { name: 'Bold', keys: 'ControlOrMeta+b', start: 'say hello now', sel: [4, 9], want: 'say **hello** now', selected: 'hello' },
  { name: 'Italic', keys: 'ControlOrMeta+i', start: 'say hello now', sel: [4, 9], want: 'say _hello_ now', selected: 'hello' },
  { name: 'Link', keys: 'ControlOrMeta+k', start: 'see docs', sel: [4, 8], want: 'see [docs](https://)', selected: 'https://' },
  { name: 'Heading', keys: 'ControlOrMeta+Alt+h', start: 'Intro', sel: [0, 0], want: '## Intro', selected: '## Intro' },
  { name: 'Quote', keys: 'ControlOrMeta+Alt+q', start: 'a\nb', sel: [0, 3], want: '> a\n> b', selected: '> a\n> b' },
  { name: 'Code', keys: 'ControlOrMeta+e', start: 'run npm now', sel: [4, 7], want: 'run `npm` now', selected: 'npm' },
  { name: 'List', keys: 'ControlOrMeta+Alt+l', start: 'one\ntwo', sel: [0, 7], want: '- one\n- two', selected: '- one\n- two' },
  { name: 'Math', keys: 'ControlOrMeta+Alt+m', start: 'area pi r^2 ok', sel: [5, 11], want: 'area $pi r^2$ ok', selected: 'pi r^2' },
  { name: 'Callout', keys: 'ControlOrMeta+Alt+c', start: 'Careful', sel: [0, 7], want: '> [!NOTE]\n> Careful\n', selected: 'NOTE' },
  { name: 'Footnote', keys: 'ControlOrMeta+Alt+f', start: 'Claim. More.', sel: [6, 6], want: 'Claim.[^1] More.\n\n[^1]: Footnote text\n', selected: 'Footnote text' },
  { name: 'Table', keys: 'ControlOrMeta+Alt+t', start: 'Data:', sel: [5, 5], want: 'Data:\n\n| Column | Column |\n| --- | --- |\n| Cell | Cell |\n', selected: 'Column' },
];

async function selection(page: Page) {
  return page.locator('#fMd').evaluate((ta: HTMLTextAreaElement) => ta.value.slice(ta.selectionStart, ta.selectionEnd));
}

test.describe('editor toolbar and shortcuts', () => {
  test('every toolbar button and its shortcut give the same result', async ({ page }) => {
    await openAdmin(page);
    const tb = page.getByRole('toolbar', { name: 'Formatting' });
    for (const c of CASES) {
      for (const via of ['button', 'shortcut'] as const) {
        await md(page).fill(c.start);
        await caret(page, ...c.sel);
        if (via === 'button') await tb.getByRole('button', { name: c.name, exact: true }).click();
        else await page.keyboard.press(c.keys);
        expect(await mdValue(page), `${c.name} via ${via}`).toBe(c.want);
        expect(await selection(page), `${c.name} via ${via} selection`).toBe(c.selected);
      }
    }
    // toggles undo themselves: bold twice and heading cycling back to plain
    await md(page).fill('word');
    await caret(page, 0, 4);
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.press('ControlOrMeta+b');
    expect(await mdValue(page)).toBe('word');
    await md(page).fill('T');
    await caret(page, 0);
    for (const want of ['## T', '### T', '#### T', 'T']) {
      await page.keyboard.press('ControlOrMeta+Alt+h');
      expect(await mdValue(page)).toBe(want);
    }
    // native undo still works after a toolbar edit
    await md(page).fill('undo me');
    await caret(page, 0, 4);
    await tb.getByRole('button', { name: 'Bold', exact: true }).click();
    expect(await mdValue(page)).toBe('**undo** me');
    await page.keyboard.press('ControlOrMeta+z');
    expect(await mdValue(page)).toBe('undo me');
  });

  test('toolbar is one tab stop with arrow-key movement and labelled shortcuts', async ({ page }) => {
    await openAdmin(page);
    const tools = page.getByRole('toolbar', { name: 'Formatting' }).getByRole('button');
    expect(await tools.count()).toBe(12);
    await tools.first().focus();
    await page.keyboard.press('ArrowRight');
    await expect(tools.nth(1)).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByRole('button', { name: 'Upload image' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Upload image' })).toHaveAttribute('aria-keyshortcuts', /Control\+Shift\+I/);
    expect(await tools.evaluateAll((b) => b.filter((x) => (x as HTMLButtonElement).tabIndex === 0).length)).toBe(1);
  });

  test('Ctrl/Cmd+S saves from the textarea and from a settings field', async ({ page }) => {
    await openAdmin(page);
    await page.getByLabel('Title').fill(`Keys ${uid('t')}`);
    const slug = await page.getByLabel('Slug').inputValue();
    await md(page).fill('saved by shortcut');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(status(page)).toContainText('Saved');
    expect(row<{ markdown: string; version: number }>(slug, 'markdown,version')).toEqual({ markdown: 'saved by shortcut', version: 1 });
    await page.getByLabel('Summary').fill('summary via shortcut');
    await page.keyboard.press('ControlOrMeta+s');
    await expect(status(page)).toContainText('version 2');
    expect(row<{ excerpt: string }>(slug, 'excerpt').excerpt).toBe('summary via shortcut');
  });

  test('Ctrl/Cmd+Shift+I opens the image picker at the caret', async ({ page }) => {
    await openAdmin(page);
    await md(page).fill('abc');
    await caret(page, 1);
    const chooser = page.waitForEvent('filechooser', { timeout: 5000 });
    await page.keyboard.press('ControlOrMeta+Shift+i');
    expect(await chooser).toBeTruthy();
  });

  test('fullscreen toggles, keeps the split, and Escape leaves it', async ({ page }) => {
    await openAdmin(page);
    const fs = page.getByRole('button', { name: 'Fullscreen' });
    await fs.click();
    await expect(page.locator('#editor')).toHaveClass(/\bfs\b/);
    await expect(page.getByRole('button', { name: 'Exit fullscreen' })).toHaveAttribute('aria-pressed', 'true');
    const box = await page.locator('#editor').boundingBox();
    const vp = page.viewportSize()!;
    expect(Math.round(box!.width)).toBe(vp.width);
    expect(Math.round(box!.height)).toBe(vp.height);
    await expect(md(page)).toBeVisible();
    await expect(page.locator('.pvwrap')).toBeVisible();
    await md(page).fill('typing in fullscreen');
    await expect(page.locator('#preview')).toContainText('typing in fullscreen');
    await page.keyboard.press('Escape');
    await expect(page.locator('#editor')).not.toHaveClass(/\bfs\b/);
    await expect(page.getByRole('button', { name: 'Fullscreen' })).toHaveAttribute('aria-pressed', 'false');
  });
});
