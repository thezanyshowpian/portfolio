// Helpers for the admin editor specs (editor-*.spec.ts, admin-ui.spec.ts). Never edit helpers.ts from here.
import { expect, type Page } from '@playwright/test';
import { PORTS, base, peek } from './helpers.ts';

export const P = PORTS.devR2;
export const NO_R2 = PORTS.devNoR2;
export const adminUrl = (port: number = P) => `${base(port)}/admin`;
export const status = (page: Page) => page.locator('#status');
export const md = (page: Page) => page.getByLabel('Markdown', { exact: true });

/** Opens /admin (dev bypass), waits for sign-in state and the pipeline's first render. Fakes the GitHub gist API (no network in tests). */
export async function openAdmin(page: Page, port: number = P, o: { settings?: boolean } = {}) {
  await page.route('https://api.github.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ files: { 'demo.py': { filename: 'demo.py', language: 'Python', content: 'print("gist")\n' } } }) }),
  );
  // X oEmbed is proxied by the admin server; never let a test reach the real upstream.
  await page.route('**/api/admin/oembed**', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ url: 'https://x.com/nerd/status/21', author_name: 'Nerd', author_url: 'https://x.com/nerd', html: '<blockquote class="twitter-tweet"><p lang="en" dir="ltr">mocked post text</p>&mdash; Nerd (@nerd) <a href="https://x.com/nerd/status/21?ref_src=twsrc%5Etfw">March 21, 2006</a></blockquote>' }) }),
  );
  await page.goto(adminUrl(port));
  await expect(page.locator('#who')).toContainText('Signed in as dev@localhost');
  await expect(page.locator('#preview')).toHaveAttribute('data-ready', '1');
  if (o.settings !== false) await openSettings(page);
}

export async function openSettings(page: Page) {
  const b = page.locator('#settingsBtn');
  if ((await b.getAttribute('aria-expanded')) !== 'true') await b.click();
  await expect(page.locator('#settings')).toBeVisible();
}

/** Clicks the post in the list and waits until the editor holds it. */
export async function openFromList(page: Page, slug: string) {
  await page.locator('#postList li', { hasText: slug }).getByRole('button').click();
  await expect(page.locator('#fSlug')).toHaveValue(slug);
}

export async function fillAndSave(page: Page, title: string, text: string) {
  await page.getByLabel('Title').fill(title);
  await md(page).fill(text);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(status(page)).toContainText('Saved');
}

export const row = <T = Record<string, unknown>>(slug: string, cols = '*') => peek<T>(P, `SELECT ${cols} FROM posts WHERE slug=?`, slug)[0];

/** A real PNG made by the browser's canvas (width x height). */
export async function makePng(page: Page, width: number, height: number): Promise<Buffer> {
  const b64 = await page.evaluate(
    async ([w, h]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d')!;
      const g = x.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, '#ff0000');
      g.addColorStop(1, '#0000ff');
      x.fillStyle = g;
      x.fillRect(0, 0, w, h);
      const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
      const buf = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (const v of buf) s += String.fromCharCode(v);
      return btoa(s);
    },
    [width, height],
  );
  return Buffer.from(b64, 'base64');
}

/** Dispatches a paste or drop of a canvas PNG on the Markdown textarea. */
export async function pasteOrDropImage(page: Page, how: 'paste' | 'drop', width: number, height: number) {
  await page.locator('#fMd').evaluate(
    async (ta, [kind, w, h]) => {
      const c = document.createElement('canvas');
      c.width = w as number;
      c.height = h as number;
      c.getContext('2d')!.fillRect(0, 0, w as number, h as number);
      const blob: Blob = await new Promise((r) => c.toBlob((b) => r(b!), 'image/png'));
      const dt = new DataTransfer();
      dt.items.add(new File([blob], 'shot.png', { type: 'image/png' }));
      if (kind === 'paste') ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      else {
        const r = ta.getBoundingClientRect();
        ta.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.right - 2, clientY: r.bottom - 2 }));
        ta.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.right - 2, clientY: r.bottom - 2 }));
      }
    },
    [how, width, height] as const,
  );
}

/** Puts the caret at `at` in the Markdown textarea. */
export async function caret(page: Page, at: number, end = at) {
  await page.locator('#fMd').evaluate((ta: HTMLTextAreaElement, [a, b]) => {
    ta.focus();
    ta.setSelectionRange(a, b);
  }, [at, end] as const);
}
export const mdValue = (page: Page) => page.locator('#fMd').inputValue();

/** Fills the image dialog and confirms. */
export async function confirmImage(page: Page, alt: string, o: { caption?: string; size?: 'normal' | 'wide' | 'full' } = {}) {
  const dlg = page.locator('#imgDlg');
  await expect(dlg).toBeVisible();
  await dlg.getByLabel('Alt text (required)').fill(alt);
  if (o.caption !== undefined) await dlg.getByLabel('Caption (optional)').fill(o.caption);
  if (o.size) await dlg.getByLabel('Size').selectOption(o.size);
  await dlg.locator('#imgOk').click();
}

/** Answers the in-page confirmation dialog. */
export async function answer(page: Page, ok: boolean) {
  const dlg = page.locator('#askDlg');
  await expect(dlg).toBeVisible();
  await dlg.locator(ok ? '#askOk' : '#askNo').click();
  await expect(dlg).toBeHidden();
}

/** Asserts no element sticks out horizontally (scroll containers may scroll inside). */
export async function noHorizontalOverflow(page: Page) {
  const o = await page.evaluate(() => {
    const de = document.documentElement;
    const wide: string[] = [];
    const clipped = (n: HTMLElement) => {
      for (let a = n.parentElement; a && a !== document.body; a = a.parentElement) {
        const ox = getComputedStyle(a).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return true;
      }
      return false;
    };
    document.querySelectorAll<HTMLElement>('body *').forEach((n) => {
      const r = n.getBoundingClientRect();
      if (r.width === 0 || n.closest('[hidden]') || n.closest('dialog:not([open])') || n.classList.contains('skip') || clipped(n)) return;
      if (r.right > de.clientWidth + 1 || r.left < -1) wide.push(`${n.tagName}#${n.id}.${n.className} ${Math.round(r.left)}..${Math.round(r.right)}`);
    });
    return { sw: de.scrollWidth, cw: de.clientWidth, bodySw: document.body.scrollWidth, wide: wide.slice(0, 8) };
  });
  expect(o.sw).toBeLessThanOrEqual(o.cw);
  expect(o.bodySw).toBeLessThanOrEqual(o.cw);
  expect(o.wide).toEqual([]);
}

/** Known post-body.css issue (owned by the pipeline pillar, reported): light-theme note callout title (--q on --panel) is 4.4:1 at 12 px.
 *  Ignored only for that exact node so any other contrast problem still fails. */
export function knownPostBodyIssue(v: { id: string; nodes: Array<{ target: unknown[] }> }, theme: string) {
  return theme === 'light' && v.id === 'color-contrast' && v.nodes.every((n) => String(n.target.join(' ')).endsWith('.callout-title'));
}
