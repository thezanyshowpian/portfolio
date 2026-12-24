// Embed toolbar menu + dialogs against the dev server with R2 (4398). No remote calls (gist API is faked by openAdmin).
import fs from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PORTS, base, uid } from './helpers.ts';
import { caret, md, mdValue, noHorizontalOverflow, openAdmin, status } from './editor-helpers.ts';
import { fixture } from './embed-fixtures.ts';

const serious = (vs: Array<{ id: string; impact?: string | null; nodes: Array<{ target: unknown[] }> }>) =>
  vs.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
async function axe(page: Page) {
  await page.waitForTimeout(150);
  return serious((await new AxeBuilder({ page }).analyze()).violations);
}
async function start(page: Page) {
  await openAdmin(page, undefined, { settings: false });
  await page.getByLabel('Title').fill(`Embed ${uid('t')}`);
}
const btn = (page: Page) => page.locator('#embedBtn');
const menu = (page: Page) => page.locator('#embedMenu');
const item = (page: Page, kind: string) => page.locator(`#embedMenu [data-embed="${kind}"]`);
async function choose(page: Page, kind: string) {
  await btn(page).click();
  await item(page, kind).click();
  await expect(page.locator('#embedDlg')).toBeVisible();
}
const submit = (page: Page) => page.locator('#embedOk').click();
const rovingHolder = (page: Page) => page.locator('#toolbar button').evaluateAll((bs) => bs.findIndex((b) => (b as HTMLButtonElement).tabIndex === 0));

test.describe('embed menu', () => {
  test('markup: Embed button, menu outside the toolbar, roles and order', async ({ page }) => {
    await start(page);
    await expect(btn(page)).toHaveAttribute('aria-haspopup', 'menu');
    await expect(btn(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(btn(page)).toHaveAccessibleName('Embed');
    await expect(page.locator('#toolbar #embedMenu, #toolbar #embedBtn')).toHaveCount(0);
    await expect(menu(page)).toHaveAttribute('role', 'menu');
    await btn(page).click();
    await expect(btn(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#embedMenu [role="menuitem"]')).toHaveText(['YouTube', 'Video (Vimeo or upload)', 'X post', 'GitHub Gist', 'Blog link card', 'Blog excerpt']);
    expect(await page.locator('#embedMenu [data-embed]').evaluateAll((l) => l.map((x) => (x as HTMLElement).dataset.embed))).toEqual(['youtube', 'video', 'x', 'gist', 'card', 'quote']);
    await expect(page.locator('#embedMenu [data-embed="instagram"]')).toHaveCount(0);
    await expect(page.getByText(/instagram/i)).toHaveCount(0);
  });

  test('keyboard: open, arrows wrap, Home/End, Esc returns focus, Tab and outside click close; toolbar focus does not move', async ({ page }) => {
    await start(page);
    const holder = await rovingHolder(page);
    await btn(page).focus();
    await page.keyboard.press('ArrowDown');
    await expect(menu(page)).toBeVisible();
    await expect(item(page, 'youtube')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item(page, 'video')).toBeFocused();
    await page.keyboard.press('End');
    await expect(item(page, 'quote')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(item(page, 'youtube')).toBeFocused(); // wraps
    await page.keyboard.press('ArrowUp');
    await expect(item(page, 'quote')).toBeFocused(); // wraps back
    await page.keyboard.press('Home');
    await expect(item(page, 'youtube')).toBeFocused();
    await page.keyboard.press('ArrowRight'); // would move the toolbar if it leaked
    await expect(item(page, 'youtube')).toBeFocused();
    expect(await rovingHolder(page)).toBe(holder);
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeHidden();
    await expect(btn(page)).toBeFocused();
    await expect(btn(page)).toHaveAttribute('aria-expanded', 'false');
    expect(await rovingHolder(page)).toBe(holder);

    await page.keyboard.press('Enter'); // Enter opens
    await expect(item(page, 'youtube')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(menu(page)).toBeHidden();
    await btn(page).focus();
    await page.keyboard.press('Space');
    await expect(menu(page)).toBeVisible();
    await page.mouse.click(5, 400);
    await expect(menu(page)).toBeHidden();
    // Enter on an item opens the dialog; Esc closes it
    await btn(page).focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('#embedDlg')).toBeVisible();
    await expect(page.locator('#embedLink')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('#embedDlg')).toBeHidden();
    expect(await rovingHolder(page)).toBe(holder);
  });

  test('Embed is its own tab stop after the toolbar; the toolbar still has its twelve tools and End goes to Upload image', async ({ page }) => {
    await start(page);
    await expect(page.getByRole('toolbar', { name: 'Formatting' }).getByRole('button')).toHaveCount(12);
    await page.locator('#toolbar [data-act="bold"]').focus();
    await page.keyboard.press('End');
    await expect(page.getByRole('button', { name: 'Upload image' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(btn(page)).toBeFocused();
    await page.locator('#toolbar [data-act="bold"]').click();
    expect(await mdValue(page)).toContain('**bold text**');
  });

  test('inserts each directive on its own line at the caret; selection replaced (quote keeps it as body)', async ({ page }) => {
    await start(page);
    await md(page).fill('First.\nSecond.');
    await caret(page, 'First.'.length);
    await choose(page, 'youtube');
    await page.locator('#embedLink').fill('https://youtu.be/dQw4w9WgXcQ');
    await submit(page);
    await expect(page.locator('#embedDlg')).toBeHidden();
    expect(await mdValue(page)).toBe('First.\n\n::youtube[https://youtu.be/dQw4w9WgXcQ]\n\nSecond.');

    await md(page).fill('a SEL b');
    await caret(page, 2, 5);
    await choose(page, 'x');
    await page.locator('#embedLink').fill('https://x.com/jack/status/20');
    await submit(page);
    expect(await mdValue(page)).toBe('a \n\n::x[https://x.com/jack/status/20]\n\n b');

    await md(page).fill('Intro\nwords to quote\nOutro');
    await caret(page, 6, 20);
    await choose(page, 'quote');
    await expect(page.locator('#embedDlg label:visible')).toHaveCount(4); // link, title, author, site
    await page.locator('#embedLink').fill('https://other.blog/post');
    await page.locator('#embed-title').fill('A "great" post');
    await page.locator('#embed-author').fill('Ada');
    await submit(page);
    expect(await mdValue(page)).toBe(`Intro\n\n:::quote[https://other.blog/post]{title="A 'great' post" author="Ada"}\nwords to quote\n:::\n\nOutro`);

    await md(page).fill('');
    await choose(page, 'quote');
    await page.locator('#embedLink').fill('https://other.blog/post');
    await submit(page);
    expect(await mdValue(page)).toBe(':::quote[https://other.blog/post]\nQuoted text\n:::\n');

    await md(page).fill('');
    await choose(page, 'card');
    await page.locator('#embedLink').fill('https://example.com/x');
    await page.locator('#embed-title').fill('T');
    await page.locator('#embed-desc').fill('D');
    await submit(page);
    expect(await mdValue(page)).toBe('::card[https://example.com/x]{title="T" desc="D"}\n');

    await md(page).fill('');
    await choose(page, 'gist');
    await page.locator('#embedLink').fill('https://gist.github.com/user/abcdef123456');
    await submit(page);
    expect(await mdValue(page)).toBe('::gist[https://gist.github.com/user/abcdef123456]\n');

    await md(page).fill('');
    await choose(page, 'video');
    await page.locator('#embedLink').fill('https://vimeo.com/123456789/abcdef12');
    await submit(page);
    expect(await mdValue(page)).toBe('::video[https://vimeo.com/123456789/abcdef12]\n');
    await expect(status(page)).toBeVisible();
  });

  test('invalid links show an inline error, mark the field and insert nothing', async ({ page }) => {
    await start(page);
    await md(page).fill('keep');
    const bad: Record<string, string[]> = {
      youtube: ['', 'https://vimeo.com/1', 'javascript:alert(1)', 'https://youtube.com/watch?v=x'],
      video: ['https://youtube.com/watch?v=dQw4w9WgXcQ', 'https://vimeo.com/abc'],
      x: ['https://x.com/jack', 'https://instagram.com/p/abc'],
      gist: ['https://example.com/u/abcdef12', 'https://gist.github.com/abcdef12'],
      card: ['example.com', 'javascript:alert(1)', 'ftp://x.y/z'],
      quote: ['not a link', 'data:text/html,hi'],
    };
    for (const [kind, links] of Object.entries(bad)) {
      await choose(page, kind);
      for (const l of links) {
        await page.locator('#embedLink').fill(l);
        await submit(page);
        await expect(page.locator('#embedDlg')).toBeVisible();
        await expect(page.locator('#embedErr')).not.toBeEmpty();
        await expect(page.locator('#embedLink')).toHaveAttribute('aria-invalid', 'true');
        expect(await mdValue(page)).toBe('keep');
      }
      await page.locator('#embedCancel').click();
      await expect(page.locator('#embedDlg')).toBeHidden();
    }
  });
});

test.describe('video upload dialog', () => {
  test('shows the 50 MB limit; a file over 50 MB is blocked before any request', async ({ page }) => {
    await start(page);
    let hits = 0;
    await page.route('**/api/admin/assets', (r) => {
      hits++;
      return r.abort();
    });
    await choose(page, 'video');
    await expect(page.locator('#embedUp')).toContainText('50 MB');
    await expect(page.locator('#embedFile')).toHaveAttribute('accept', 'video/mp4,video/webm');
    const big = test.info().outputPath('big.mp4');
    fs.writeFileSync(big, fixture('mp4', 52_428_800 + 1));
    await page.locator('#embedFile').setInputFiles(big);
    await expect(page.locator('#embedErr')).toContainText('50 MB');
    await page.locator('#embedAlt').fill('Big');
    await submit(page);
    await expect(page.locator('#embedErr')).toContainText('50 MB');
    expect(hits).toBe(0);
    expect(await mdValue(page)).toBe('');
  });

  test('an unreadable "video" is refused with a plain message and nothing is inserted', async ({ page }) => {
    await start(page);
    await choose(page, 'video');
    await page.locator('#embedFile').setInputFiles({ name: 'x.mp4', mimeType: 'video/mp4', buffer: fixture('mp4', 3000) });
    await page.locator('#embedAlt').fill('Broken');
    await submit(page);
    await expect(page.locator('#embedErr')).toContainText(/could not be read/i, { timeout: 20_000 });
    expect(await mdValue(page)).toBe('');
    await expect(page.locator('#embedOk')).toBeEnabled();
  });

  test('a real WebM is probed, uploaded with progress text, poster added, directive inserted', async ({ page }) => {
    await start(page);
    const b64 = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 90;
      const x = c.getContext('2d')!;
      const stream = c.captureStream(15);
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      const done = new Promise<void>((r) => (rec.onstop = () => r()));
      rec.start();
      for (let i = 0; i < 12; i++) {
        x.fillStyle = `hsl(${i * 25},70%,50%)`;
        x.fillRect(0, 0, 160, 90);
        await new Promise((r) => setTimeout(r, 70));
      }
      rec.stop();
      await done;
      const buf = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
      let s = '';
      for (const b of buf) s += String.fromCharCode(b);
      return btoa(s);
    });
    await choose(page, 'video');
    await page.locator('#embedFile').setInputFiles({ name: 'clip.webm', mimeType: 'video/webm', buffer: Buffer.from(b64, 'base64') });
    await expect(page.locator('#embedAlt')).toHaveValue('clip');
    await page.locator('#embedAlt').fill('Colour clip');
    await submit(page);
    await expect(page.locator('#embedDlg')).toBeHidden({ timeout: 30_000 });
    const v = await mdValue(page);
    expect(v).toMatch(/^::video\[\/media\/posts\/[a-z0-9-]+\/\d+\.webm\]\{poster="\/media\/posts\/[a-z0-9-]+\/\d+\.webp"\}\n$/);
    await expect(status(page)).toContainText('Uploaded 160 x 90 video with a poster');
    const url = v.match(/\[(.+?)\]/)![1];
    const g = await page.request.get(`${base(PORTS.devR2)}${url}`);
    expect(g.headers()['content-type']).toBe('video/webm');
    expect(g.headers()['accept-ranges']).toBe('bytes');
  });
});

for (const theme of ['dark', 'light'] as const) {
  test.describe(`embed menu ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    });

    test(`axe 0 serious with the menu open and with each dialog open (${theme})`, async ({ page }) => {
      await start(page);
      await btn(page).click();
      await expect(menu(page)).toBeVisible();
      expect(await axe(page)).toEqual([]);
      await item(page, 'video').click();
      await expect(page.locator('#embedDlg')).toBeVisible();
      expect(await axe(page)).toEqual([]);
      await page.locator('#embedLink').fill('nope');
      await submit(page);
      await expect(page.locator('#embedErr')).not.toBeEmpty();
      expect(await axe(page)).toEqual([]);
      await page.locator('#embedCancel').click();
      await choose(page, 'quote');
      expect(await axe(page)).toEqual([]);
    });

    test(`320 px: no overflow, menu and dialog inside the viewport, targets >= 44 px (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 720 });
      page.setDefaultTimeout(5000);
      await start(page);
      await noHorizontalOverflow(page);
      await btn(page).click();
      await expect(menu(page)).toBeVisible();
      const box = (await menu(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
      for (const b of await page.locator('#embedMenu [role="menuitem"]').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect((await btn(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await noHorizontalOverflow(page);
      await item(page, 'video').click();
      const d = (await page.locator('#embedDlg').boundingBox())!;
      expect(d.x).toBeGreaterThanOrEqual(0);
      expect(d.x + d.width).toBeLessThanOrEqual(320);
      for (const sel of ['#embedOk', '#embedCancel', '#embedLink', '#embedFile']) expect((await page.locator(sel).boundingBox())!.height, sel).toBeGreaterThanOrEqual(44);
      await noHorizontalOverflow(page);
    });
  });
}
