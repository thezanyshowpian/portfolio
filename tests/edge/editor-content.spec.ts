// Editor behaviours: preview == stored HTML, hostile markdown, autosave, .md import, settings round-trip, authors,
// duplicate, trash (blog spec section 6 + 8 EDITOR-2).
import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { call, peek, uid } from './helpers.ts';
import { P, answer, confirmImage, makePng, md, openAdmin, openFromList, row, status } from './editor-helpers.ts';

const SITE = path.resolve(import.meta.dirname, '../..');
const kitchen = fs.readFileSync(path.join(SITE, 'tests/pipeline/kitchen-sink.md'), 'utf8');

/** Preview HTML minus the tabindex the editor adds to scrollable regions for keyboard users (never part of the stored HTML). */
const previewHtml = (page: Page) =>
  page.locator('#preview').evaluate((n) => {
    const c = n.cloneNode(true) as HTMLElement;
    c.querySelectorAll('pre[tabindex], .katex-display[tabindex], table[tabindex]').forEach((x) => x.removeAttribute('tabindex'));
    return c.innerHTML;
  });

test.describe('editor content', () => {
  test('preview HTML is byte-identical to the saved HTML (kitchen-sink post, math, code, embeds, gist)', async ({ page }) => {
    await openAdmin(page);
    await page.getByLabel('Title').fill(`Sink ${uid('t')}`);
    const slug = await page.getByLabel('Slug').inputValue();
    await md(page).fill(kitchen);
    await expect(page.locator('#preview .katex').first()).toBeVisible();
    await expect(page.locator('#preview .code-title', { hasText: 'demo.py' })).toBeVisible(); // gist (faked GitHub API)
    const sent = page.waitForRequest((r) => r.url().endsWith('/api/admin/posts') && r.method() === 'POST');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const body = (await sent).postDataJSON() as { html: string; toc: Array<{ id: string }> };
    const db = row<{ html: string; toc: string; word_count: number }>(slug, 'html,toc,word_count');
    expect(body.html).toBe(db.html);
    expect(await previewHtml(page)).toBe(db.html);
    for (const c of ['embed-vimeo', 'embed-video', 'embed-x', 'embed-quote']) expect(db.html).toContain(c); // every new embed, preview == saved
    expect(db.html).not.toMatch(/<iframe|<script/);
    expect(db.html).toContain('class="katex"');
    expect(db.html).toMatch(/<span class="katex"[^]*style="/); // KaTeX's own inline styles survive
    expect(JSON.parse(db.toc).map((t: { id: string }) => t.id)).toEqual(body.toc.map((t) => t.id));
    expect(db.word_count).toBeGreaterThan(50);
    // reopening shows the same HTML again
    await page.reload();
    await expect(page.locator('#who')).toContainText('Signed in');
    await openFromList(page, slug);
    await expect(page.locator('#preview .katex').first()).toBeVisible();
    expect(await previewHtml(page)).toBe(db.html);
  });

  test('hostile markdown never executes in the preview and is not saved', async ({ page }) => {
    const fired: string[] = [];
    page.on('dialog', (d) => {
      fired.push(d.message());
      void d.dismiss();
    });
    await openAdmin(page);
    // Lists dangerous elements/attributes in an HTML string (parsed inertly, never inserted into the page).
    await page.evaluate(() => {
      (window as unknown as { __scan: (x: string) => string[] }).__scan = (src: string) => {
        const doc = new DOMParser().parseFromString(`<body>${src}</body>`, 'text/html');
        const out: string[] = [];
        doc.body.querySelectorAll('*').forEach((e) => {
          if (/^(script|iframe|object|embed|form|style|base|meta|link)$/i.test(e.tagName)) out.push(e.tagName);
          for (const a of e.getAttributeNames()) {
            if (/^on/i.test(a)) out.push(`${e.tagName}@${a}`);
            if (/^(href|src|action|formaction|xlink:href|data|srcdoc)$/i.test(a) && /^\s*(javascript|data|vbscript):/i.test(e.getAttribute(a) ?? '')) out.push(`${e.tagName}@${a}=${e.getAttribute(a)}`);
            if (a === 'style' && !e.closest('.katex')) out.push(`${e.tagName}@style`);
          }
        });
        return out;
      };
    });
    await page.getByLabel('Title').fill(`Xss ${uid('t')}`);
    const slug = await page.getByLabel('Slug').inputValue();
    const evil = [
      '<script>window.__pwn="script"</script>',
      '<img src=x onerror="window.__pwn=\'img\'">',
      '<svg onload="window.__pwn=\'svg\'"><circle r=4></circle></svg>',
      '<iframe src="javascript:window.__pwn=\'iframe\'"></iframe>',
      '<a href="jav&#x61;script:window.__pwn=\'ent\'">entity link</a>',
      '[md link](javascript:window.__pwn="md")',
      '<details open ontoggle="window.__pwn=\'toggle\'"><summary>s</summary>x</details>',
      '<math><mtext><table><mglyph><style><img src=x onerror="window.__pwn=\'mxss\'"></style></mglyph></table></mtext></math>',
      '<p style="background:url(javascript:alert(1))">styled</p>',
      '$\\href{javascript:window.__pwn="katex"}{click}$',
      '::card[javascript:alert(1)]{title="bad"}',
      '::youtube[https://youtu.be/"><img src=x onerror=alert(1)>]',
      '<form action="javascript:alert(1)"><button>go</button></form>',
      '<object data="data:text/html,<script>alert(1)</script>"></object>',
    ].join('\n\n');
    await md(page).fill(evil);
    await expect(page.locator('#preview')).toContainText('entity link');
    await page.waitForTimeout(400);
    const bad = await page.locator('#preview').evaluate((n) => (window as unknown as { __scan: (x: string) => string[] }).__scan(n.innerHTML));
    expect(bad).toEqual([]);
    // click every link in the preview: none may run code
    for (const a of await page.locator('#preview a[href]').all()) {
      const href = (await a.getAttribute('href')) ?? '';
      expect(href).toMatch(/^(https?:|#|\/)/);
    }
    expect(await page.evaluate(() => (window as unknown as { __pwn?: string }).__pwn)).toBeUndefined();
    expect(fired).toEqual([]);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const html = row<{ html: string }>(slug, 'html').html;
    expect(await page.evaluate((x) => (window as unknown as { __scan: (x: string) => string[] }).__scan(x), html)).toEqual([]);
    expect(html).not.toMatch(/<script|<iframe|<object|<embed|<form/i);
  });

  test('autosave: unsaved edits survive a reload and can be restored or discarded', async ({ page, request }) => {
    await openAdmin(page);
    const t = `Auto ${uid('t')}`;
    await page.getByLabel('Title').fill(t);
    await md(page).fill('typed but never saved');
    await page.getByLabel('Tags (comma separated)').fill('one, two');
    await page.waitForTimeout(800);
    await page.reload();
    await expect(page.locator('#restoreBar')).toBeVisible();
    await expect(page.locator('#restoreText')).toContainText('Unsaved changes from');
    await page.getByRole('button', { name: 'Restore local changes' }).click();
    await expect(page.getByLabel('Title')).toHaveValue(t);
    await expect(md(page)).toHaveValue('typed but never saved');
    await expect(page.locator('#preview')).toContainText('typed but never saved');
    await expect(page.getByLabel('Tags (comma separated)')).toHaveValue('one, two');
    // saving clears the local copy
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const slug = await page.getByLabel('Slug').inputValue();
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('admin-autosave:')))).toEqual([]);
    // an existing post: edit, reload, reopen -> offered; discard keeps the server text
    await md(page).fill('local edit of a saved post');
    await page.waitForTimeout(800);
    await page.reload();
    await expect(page.locator('#who')).toContainText('Signed in');
    await openFromList(page, slug);
    await expect(page.locator('#restoreBar')).toBeVisible();
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(page.locator('#restoreBar')).toBeHidden();
    await expect(md(page)).toHaveValue('typed but never saved');
    const r = await call(request, P, 'GET', `/api/admin/posts?status=draft`);
    expect(((await r.json()) as Array<{ slug: string }>).some((x) => x.slug === slug)).toBe(true);
  });

  test('.md import: front matter fills the fields and local images are flagged until uploaded', async ({ page }) => {
    await openAdmin(page);
    const name = uid('imp');
    const file = [
      '---',
      `title: "Imported ${name}"`,
      'tags: [ml, notes]',
      'date: 2024-05-01',
      'summary: From my notes folder',
      '---',
      '',
      '## Section',
      '',
      'Text with ![diagram](./img/diagram.png) and ![remote](https://example.com/r.png).',
      '',
      '<img src="figs/plot.png" alt="plot">',
    ].join('\n');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import .md' }).click();
    await (await chooser).setFiles({ name: `${name}.md`, mimeType: 'text/markdown', buffer: Buffer.from(file) });
    await expect(status(page)).toContainText('2 local image(s) need uploading');
    await expect(page.getByLabel('Title')).toHaveValue(`Imported ${name}`);
    await expect(page.getByLabel('Tags (comma separated)')).toHaveValue('ml, notes');
    await expect(page.getByLabel('Summary')).toHaveValue('From my notes folder');
    const local = await page.evaluate(() => {
      const d = new Date(Date.parse('2024-05-01T00:00:00Z'));
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    });
    await expect(page.locator('#fWhen')).toHaveValue(local); // front matter date kept as the publish time (status stays draft)
    await expect(md(page)).toHaveValue(/^## Section/);
    await expect(page.locator('#flagList li')).toHaveCount(2);
    await expect(page.locator('#flagList')).toContainText('./img/diagram.png');
    await expect(page.locator('#flagList')).toContainText('figs/plot.png');
    // upload the flagged one: the alt comes from the markdown, every reference is replaced
    const png = await makePng(page, 400, 200);
    const c2 = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload the image for ./img/diagram.png' }).click();
    await (await c2).setFiles({ name: 'diagram.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByLabel('Alt text (required)')).toHaveValue('diagram');
    await page.locator('#imgOk').click();
    await expect(status(page)).toContainText('in place of ./img/diagram.png');
    await expect(md(page)).not.toHaveValue(/\.\/img\/diagram\.png/);
    await expect(md(page)).toHaveValue(/!\[diagram\]\(\/media\/posts\/[a-z0-9-]+\/\d+\.webp\)/);
    await expect(page.locator('#flagList li')).toHaveCount(1);
    await expect(page.locator('#preview img[alt="diagram"]')).toHaveAttribute('width', '400');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const slug = await page.getByLabel('Slug').inputValue();
    expect(row<{ tags: string; status: string }>(slug, 'tags,status')).toEqual({ tags: '["ml","notes"]', status: 'draft' });
  });

  test('settings round-trip: every field saves and comes back after a reload', async ({ page, request }) => {
    const au = await call(request, P, 'POST', '/api/admin/authors', { json: { name: `Saved ${uid('a')}`, social_url: 'https://github.com/someone' } });
    expect(au.status()).toBe(201);
    const author = (await au.json()) as { id: number; name: string };
    await openAdmin(page);
    const slug = uid('set');
    await page.getByLabel('Title').fill(`Settings ${slug}`);
    await page.getByLabel('Slug').fill(slug);
    await page.getByLabel('Summary').fill('A summary for cards');
    await page.getByLabel('Tags (comma separated)').fill('ml, attention , notes');
    await page.getByLabel('Kind').selectOption('reference');
    await page.getByLabel('Link to the original').fill('https://codingclub.in/x');
    await page.getByLabel('Source name').fill('codingclub.in');
    await page.getByLabel('Series name').fill('Transformers');
    await page.getByLabel('Part').fill('2');
    await page.getByLabel('Saved authors').selectOption(String(author.id));
    await page.getByRole('button', { name: 'Add author' }).click();
    await md(page).fill('one two three four five');
    await expect(page.locator('#setStats')).toHaveText('5 words \u00B7 1 min read');
    await md(page).fill('![](/media/posts/x/1.webp)\n\nwords here');
    await expect(page.locator('#altWarn')).toContainText('1 image(s) have no alt text');
    await md(page).fill('Body of the settings post.');
    const d = new Date(Date.now() + 5 * 86400_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:30`;
    await page.getByLabel('Status', { exact: true }).selectOption('scheduled');
    await page.getByLabel('Schedule for').fill(when);
    await page.getByRole('button', { name: 'Schedule', exact: true }).click();
    await expect(status(page)).toContainText('Scheduled');
    const r = row<Record<string, unknown>>(slug, 'excerpt,tags,kind,ref_url,ref_source,series_name,series_part,status,publish_at,id');
    expect(r).toMatchObject({ excerpt: 'A summary for cards', tags: '["ml","attention","notes"]', kind: 'reference', ref_url: 'https://codingclub.in/x', ref_source: 'codingclub.in', series_name: 'Transformers', series_part: 2, status: 'scheduled' });
    expect(r.publish_at).toBe(new Date(when).getTime());
    expect(peek<{ author_id: number }>(P, 'SELECT author_id FROM post_authors WHERE post_id=? ORDER BY position', r.id as number).map((x) => x.author_id)).toEqual([author.id]);
    await page.reload();
    await expect(page.locator('#who')).toContainText('Signed in');
    await expect(page.locator('#settings')).toBeVisible(); // remembered
    await openFromList(page, slug);
    await expect(page.getByLabel('Summary')).toHaveValue('A summary for cards');
    await expect(page.getByLabel('Tags (comma separated)')).toHaveValue('ml, attention, notes');
    await expect(page.getByLabel('Kind')).toHaveValue('reference');
    await expect(page.getByLabel('Link to the original')).toHaveValue('https://codingclub.in/x');
    await expect(page.getByLabel('Series name')).toHaveValue('Transformers');
    await expect(page.getByLabel('Part')).toHaveValue('2');
    await expect(page.getByLabel('Status', { exact: true })).toHaveValue('scheduled');
    await expect(page.getByLabel('Schedule for')).toHaveValue(when);
    await expect(page.locator('#authorList li')).toHaveCount(1);
    await expect(page.locator('#authorList')).toContainText(author.name);
    await expect(page.locator('#authorList')).toContainText('github.com');
    await expect(page.locator('#pubInfo')).toContainText('Scheduled for');
  });

  test('authors: add a new one with a social link, pick a saved one, reorder, bad link refused', async ({ page }) => {
    await openAdmin(page);
    const slug = uid('auth');
    await page.getByLabel('Title').fill(`Authors ${slug}`);
    await page.getByLabel('Slug').fill(slug);
    await page.locator('#authorNew summary').click();
    const a1 = `Ada ${uid('n')}`;
    await page.getByLabel('Name', { exact: true }).fill(a1);
    await page.getByLabel('Social link (https://...)').fill('ftp://nope');
    await page.getByRole('button', { name: 'Save new author' }).click();
    await expect(status(page)).toContainText('social link must start with https://');
    await page.getByLabel('Social link (https://...)').fill('https://www.linkedin.com/in/ada');
    await page.getByRole('button', { name: 'Save new author' }).click();
    await expect(status(page)).toContainText(`Saved the new author ${a1}`);
    await page.locator('#authorNew summary').click();
    const a2 = `Bo ${uid('n')}`;
    await page.getByLabel('Name', { exact: true }).fill(a2);
    await page.getByRole('button', { name: 'Save new author' }).click();
    await expect(page.locator('#authorList li')).toHaveCount(2);
    await page.getByRole('button', { name: `Move ${a2} up` }).click();
    await expect(page.locator('#authorList li').first()).toContainText(a2);
    // the saved list offers both (they are chosen, so the picker excludes them)
    await page.getByRole('button', { name: `Remove ${a1}` }).click();
    await page.getByLabel('Saved authors').selectOption({ label: `${a1} (https://www.linkedin.com/in/ada)` });
    await page.getByRole('button', { name: 'Add author' }).click();
    await expect(page.locator('#authorList li').nth(1)).toContainText(a1);
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    const id = row<{ id: number }>(slug, 'id').id;
    const names = peek<{ name: string; social_url: string | null }>(P, 'SELECT a.name,a.social_url FROM post_authors pa JOIN authors a ON a.id=pa.author_id WHERE pa.post_id=? ORDER BY pa.position', id);
    expect(names).toEqual([{ name: a2, social_url: null }, { name: a1, social_url: 'https://www.linkedin.com/in/ada' }]);
  });

  test('duplicate: a new draft copy opens, images keep their size', async ({ page }) => {
    await openAdmin(page);
    const slug = uid('dup');
    await page.getByLabel('Title').fill(`Original ${slug}`);
    await page.getByLabel('Slug').fill(slug);
    const png = await makePng(page, 500, 250);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload image' }).click();
    await (await chooser).setFiles({ name: 'd.png', mimeType: 'image/png', buffer: png });
    await confirmImage(page, 'dup image');
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(status(page)).toContainText('Published');
    await md(page).fill((await md(page).inputValue()) + '\n\nunsaved');
    await page.getByRole('button', { name: 'Duplicate' }).click();
    await expect(status(page)).toContainText('save your changes first');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(status(page)).toContainText('Saved');
    await page.getByRole('button', { name: 'Duplicate' }).click();
    await expect(status(page)).toContainText('Duplicated as');
    await expect(page.getByLabel('Title')).toHaveValue(`Original ${slug} (copy)`);
    await expect(page.getByLabel('Slug')).toHaveValue(`${slug}-copy`);
    await expect(page.getByLabel('Status', { exact: true })).toHaveValue('draft');
    await expect(page.locator('#preview img[alt="dup image"]')).toHaveAttribute('width', '500');
    await md(page).fill((await md(page).inputValue()) + '\n\ncopy edit');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(status(page)).toContainText('Saved');
    expect(row<{ html: string }>(`${slug}-copy`, 'html').html).toContain('width="500" height="250"');
    expect(row<{ status: string }>(slug, 'status').status).toBe('published');
  });

  test('trash: move, find in the trash filter, restore; undo right after moving', async ({ page }) => {
    await openAdmin(page);
    const slug = uid('tr');
    await page.getByLabel('Title').fill(`Trash ${slug}`);
    await page.getByLabel('Slug').fill(slug);
    await md(page).fill('trash me');
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(status(page)).toContainText('Published');
    await page.getByRole('button', { name: 'Move to trash' }).click();
    await answer(page, true);
    await expect(status(page)).toContainText('Moved');
    expect(row<{ status: string; deleted_at: number }>(slug, 'status,deleted_at').status).toBe('draft');
    await expect(page.locator('#postList')).not.toContainText(slug);
    await page.getByRole('button', { name: 'Undo move to trash' }).click();
    await expect(status(page)).toContainText('Restored');
    expect(row<{ deleted_at: number | null }>(slug, 'deleted_at').deleted_at).toBeNull();
    await page.getByRole('button', { name: 'Move to trash' }).click();
    await answer(page, true);
    await page.getByLabel('Show').selectOption('trash');
    await expect(page.locator('#postList li', { hasText: slug }).locator('.chip')).toHaveText('trash');
    await openFromList(page, slug);
    await expect(page.locator('#trashBar')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeHidden();
    await page.getByRole('button', { name: 'Restore from trash' }).click();
    await expect(status(page)).toContainText('Restored');
    await expect(page.locator('#trashBar')).toBeHidden();
    expect(row<{ deleted_at: number | null; status: string }>(slug, 'deleted_at,status')).toEqual({ deleted_at: null, status: 'draft' });
  });
});
