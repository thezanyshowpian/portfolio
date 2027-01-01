// The Site content tab: every section, unsaved edits, conflicts, preview, history, uploads, accessibility.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { projectId } from '../../src/server/content-types.ts';
import { act, openSection, openTab, resetAll, rows, save, sec } from './content-helpers.ts';
import { answer, makePng, noHorizontalOverflow } from './editor-helpers.ts';
import { PORTS, base, call } from './helpers.ts';

const P = PORTS.devR2;
const status = (page: Page) => page.locator('#status');
const home = async (page: Page) => (await page.request.get(`${base(P)}/`)).text();
const wouldAsk = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
const SLUGS = ['inter-iit', 'systematic-alpha-engine', 'neural-world-model', 'cvm-plus-plus', 'this-portfolio'];
const ALL = ['subtitle', 'about', 'handles', 'skills', 'order', ...SLUGS];

test.describe.configure({ mode: 'serial' });
test.beforeEach(({ request }) => resetAll(request, P));
test.afterAll(({ request }) => resetAll(request, P));

test('saving every section unchanged leaves the home page byte-identical', async ({ page }) => {
  const before = await home(page);
  await openTab(page, P);
  for (const s of ALL) {
    await openSection(page, s);
    expect(await wouldAsk(page), `${s} opens clean`).toBe(false);
    await act(page, 'Save').click();
    await expect(sec(page).locator('.cnt-msg')).toContainText('Saved.');
    await expect(page.locator(`#content-nav-${s}`)).toContainText('edited');
  }
  expect((await rows(page.request, P)).filter((r) => r.data)).toHaveLength(ALL.length);
  expect(await home(page)).toBe(before);
});

test('unsaved edits survive other sections and tabs, make leaving ask, and are gone after Save', async ({ page }) => {
  await openTab(page, P, 'subtitle');
  await sec(page).getByLabel('Subtitle').fill('Unsaved one');
  await expect(page.locator('#content-nav-subtitle')).toContainText('not saved');
  await expect(sec(page).locator('.cnt-msg')).toContainText('Not saved yet');
  await openSection(page, 'about');
  await sec(page).getByRole('button', { name: 'Move paragraph 1 down' }).click();
  await expect(sec(page).getByRole('button', { name: 'Move paragraph 2 down' })).toBeFocused();
  await page.locator('#tabPosts').click();
  expect(await wouldAsk(page)).toBe(true);
  await page.getByRole('button', { name: 'Site content', exact: true }).click();
  await expect(page.locator('#content-nav-about')).toContainText('not saved');
  await sec(page).getByRole('button', { name: 'Move paragraph 2 up' }).click();
  await expect(page.locator('#content-nav-about')).not.toContainText('not saved');
  await openSection(page, 'subtitle');
  await expect(sec(page).getByLabel('Subtitle')).toHaveValue('Unsaved one');
  await save(page);
  expect(await wouldAsk(page)).toBe(false);
  expect(await home(page)).toContain('<!--c:subtitle-->Unsaved one<!--/c:subtitle-->');
});

test('preview shows the draft and saves nothing; it runs no scripts', async ({ page }) => {
  const before = await home(page);
  const blocked: string[] = [];
  page.on('console', (m) => m.type() === 'error' && blocked.push(m.text()));
  await openTab(page, P, 'about');
  await sec(page).getByRole('group', { name: 'paragraph 1', exact: true }).getByRole('textbox').fill('Draft <i>text</i>');
  await act(page, 'Preview').click();
  const f = sec(page).frameLocator('iframe');
  await expect(f.locator('.abx-p').first()).toHaveText('Draft <i>text</i>');
  await expect(f.locator('#projects')).toHaveCount(0);
  await expect(sec(page).locator('iframe')).toHaveAttribute('sandbox', '');
  await expect(sec(page).locator('iframe')).toBeInViewport();
  await openSection(page, 'skills');
  await sec(page).getByRole('button', { name: 'Remove folder 1' }).click();
  await act(page, 'Preview').click();
  await expect(sec(page).frameLocator('iframe').locator('#tout')).toContainText('ml-data/');
  await expect(sec(page).frameLocator('iframe').locator('#tout')).not.toContainText('languages/');
  await openSection(page, 'inter-iit');
  await sec(page).getByLabel('Case study (Markdown)').fill('## Draft heading\n\nIt\'s "quoted".');
  await act(page, 'Preview').click();
  const g = sec(page).frameLocator('iframe');
  await expect(g.locator('#ppbody h2')).toHaveText('Draft heading');
  await expect(g.locator('#ppbody')).toContainText('It’s “quoted”.');
  await expect(g.locator('#ptitle')).toHaveText('Voice for How India Talks');
  expect(blocked, 'fonts, styles and images load in the sandboxed frame').toEqual([]);
  expect(await home(page)).toBe(before);
});

test('history: view, restore, reset, and the version keeps counting', async ({ page }) => {
  await openTab(page, P, 'subtitle');
  const field = () => sec(page).getByLabel('Subtitle');
  const original = await field().inputValue();
  for (const t of ['First text', 'Second text']) {
    await field().fill(t);
    await save(page);
    await expect(status(page)).toContainText('Saved.');
    await expect(page.locator('#content-nav-subtitle')).not.toContainText('not saved');
  }
  const v = (await rows(page.request, P)).find((r) => r.id === 1)!.version;
  await sec(page).getByRole('button', { name: `View version ${v - 1}` }).click();
  await expect(sec(page).locator('.diff .d-del')).toContainText('First text');
  await sec(page).getByRole('button', { name: `Restore version ${v - 1}` }).click();
  await answer(page, true);
  await expect(field()).toHaveValue('First text');
  expect(await home(page)).toContain('First text');
  await field().fill('Not saved');
  await act(page, 'Reset to original').click();
  await expect(page.locator('#askDlg')).toContainText('unsaved changes');
  await answer(page, true);
  await expect(field()).toHaveValue(original);
  await expect(act(page, 'Reset to original')).toBeHidden();
  const row = (await rows(page.request, P)).find((r) => r.id === 1)!;
  expect([row.data, row.version]).toEqual([null, v + 2]);
});

test('a change made elsewhere is reported, nothing typed is lost, and the saved version can be loaded', async ({ page }) => {
  await openTab(page, P, 'subtitle');
  const v = (await rows(page.request, P)).find((r) => r.id === 1)?.version ?? 0;
  expect((await call(page.request, P, 'PUT', '/api/admin/content/1', { json: { expected_version: v, data: { subtitle: 'From elsewhere' } } })).status()).toBe(200);
  await sec(page).getByLabel('Subtitle').fill('Mine');
  await act(page, 'Save').click();
  await expect(status(page)).toContainText('changed somewhere else');
  await expect(sec(page).getByLabel('Subtitle')).toHaveValue('Mine');
  await act(page, 'Load saved version').click();
  await answer(page, true);
  await expect(sec(page).getByLabel('Subtitle')).toHaveValue('From elsewhere');
});

test('problems are told in plain words', async ({ page }) => {
  await openTab(page, P, 'handles');
  await sec(page).getByLabel('Address').first().fill('javascript:alert(1)');
  await act(page, 'Save').click();
  await expect(status(page)).toContainText('Address (link 1) must start with https://');
  await openSection(page, 'skills');
  await sec(page).getByLabel('Folder name').first().fill('two words');
  await act(page, 'Save').click();
  await expect(status(page)).toContainText('no spaces');
  await openSection(page, 'inter-iit');
  await sec(page).getByLabel('Case study (Markdown)').fill('Euler: $e^{i\\pi}=-1$');
  await act(page, 'Save').click();
  await expect(status(page)).toContainText('cannot show formulas');
  await page.route('**/api/admin/content/**', (r) => r.abort());
  await openSection(page, 'subtitle');
  await act(page, 'Save').click();
  await expect(status(page)).toContainText('Could not reach the server');
});

test('the addresses the editor writes (query strings, accented and spaced paths) still save', async ({ page }) => {
  await openTab(page, P, 'cvm-plus-plus');
  await sec(page).getByLabel('Case study (Markdown)').fill('[q](https://a.example/x?a=1&b=2&c=%20) [e](/projects/caf\u00e9.pdf) [s](</projects/my report.pdf>) [r](https://a.example/r\u00e9sum\u00e9?q=a+b#s)');
  await save(page);
  const html = (await rows(page.request, P)).find((r) => r.id === projectId('cvm-plus-plus'))!.html!;
  expect([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(['https://a.example/x?a=1&amp;b=2&amp;c=%20', '/projects/caf%C3%A9.pdf', '/projects/my%20report.pdf', 'https://a.example/r%C3%A9sum%C3%A9?q=a+b#s']);
});

test('an uploaded image gets its size, goes into the case study and opens in the lightbox', async ({ page }) => {
  await openTab(page, P, 'cvm-plus-plus');
  await sec(page).getByRole('button', { name: 'Add image' }).click();
  const img = sec(page).getByRole('group', { name: 'image 1', exact: true });
  await img.getByRole('button', { name: 'Upload a file' }).click();
  await expect(status(page)).toContainText('description of the image first');
  await img.getByLabel('Description').fill('A gradient');
  const chooser = page.waitForEvent('filechooser');
  await img.getByRole('button', { name: 'Upload a file' }).click();
  await (await chooser).setFiles({ name: 'a.png', mimeType: 'image/png', buffer: await makePng(page, 320, 200) });
  await expect(status(page)).toContainText('Image uploaded');
  await expect(img.getByLabel('Width')).toHaveValue('320');
  await expect(img.getByLabel('Address')).toHaveValue(/^\/media\/posts\/site-cvm-plus-plus\/\d+\.webp$/);
  await img.getByRole('button', { name: 'Put into the case study' }).click();
  await save(page);
  const row = (await rows(page.request, P)).find((r) => r.id === projectId('cvm-plus-plus'))!;
  expect(row.html).toMatch(/^<figure><button type="button" class="fzoom" aria-label="Enlarge image: A gradient"><img [^>]*width="320" height="200"[^>]*><\/button><figcaption>caption<\/figcaption><\/figure>$/);
  await page.goto(`${base(P)}/`);
  await page.locator('#pmore-toggle').click();
  await page.locator('.pcard[data-slug="cvm-plus-plus"] .pexp').click();
  await page.locator('#ppbody .fzoom').click();
  await expect(page.locator('.lb img')).toBeVisible();
});

test('a case study written again by the editor has the same text and structure as the original', async ({ page }) => {
  await openTab(page, P);
  // every element with its attributes and text; only white space between blocks may differ
  const shape = (html: string) => page.evaluate((h) => {
    const d = new DOMParser().parseFromString(h, 'text/html').body;
    const el = (e: Element): string => `${e.localName}${['src', 'alt', 'width', 'height', 'href', 'class', 'aria-label', 'loading'].map((a) => (e.hasAttribute(a) ? `|${a}=${e.getAttribute(a)}` : '')).join('')}(${[...e.childNodes].map((n) => (n instanceof Element ? el(n) : (n.nodeValue ?? '').replace(/\s+/g, ' '))).filter((t) => t !== ' ' || /^(p|li|h\d|a|strong|em)$/.test(e.localName)).join('')})`;
    return [...d.children].map(el);
  }, html);
  const body = async (slug: string) => {
    const html = await home(page);
    const a = html.indexOf(`<template data-panel="${slug}"`);
    const b = html.indexOf('<div class="pprose"', a);
    return html.slice(html.indexOf('>', b) + 1, html.indexOf('</div></template>', b));
  };
  for (const slug of SLUGS.filter((s) => s !== 'cvm-plus-plus')) {
    const before = await shape(await body(slug));
    await openSection(page, slug);
    const md = sec(page).getByLabel('Case study (Markdown)');
    await md.fill(`${await md.inputValue()}\n\nEnd.`);
    await act(page, 'Save').click();
    await expect(sec(page).locator('.cnt-msg')).toContainText('Saved.');
    const after = await shape(await body(slug));
    expect(after, slug).toEqual([...before, 'p(End.)']);
  }
});

for (const theme of ['dark', 'light'] as const) {
  test(`axe 0 serious and no sideways scroll at 320 px in every section (${theme})`, async ({ page }) => {
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await page.setViewportSize({ width: 320, height: 720 });
    await openTab(page, P, 'subtitle');
    await sec(page).getByLabel('Subtitle').fill('Changed');
    await save(page);
    for (const s of ALL) {
      await openSection(page, s);
      await noHorizontalOverflow(page);
      const r = await new AxeBuilder({ page }).include('#view-content').analyze();
      expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${s} ${v.id}: ${v.nodes[0].target}`)).toEqual([]);
    }
  });
}

test('keyboard: a list can be edited without a mouse', async ({ page }) => {
  await openTab(page, P, 'order');
  const down = sec(page).getByRole('button', { name: 'Move project 1 down' });
  await down.focus();
  await page.keyboard.press('Enter');
  await expect(sec(page).getByRole('button', { name: 'Move project 2 down' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sec(page).locator('.cnt-name').nth(2)).toHaveText('Voice for How India Talks');
  await act(page, 'Save').focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toContainText('Saved.');
  await page.goto(`${base(P)}/`);
  await expect(page.locator('.pcard h3').nth(2)).toHaveText('Voice for How India Talks');
});

test('a project can be added, reordered, removed and put back', async ({ page }) => {
  const title = `My Rocket & <b>Lander</b> ${Date.now().toString(36)}`;
  const nav = (group: string, name: string) => page.locator('.cnt-layout nav > div', { has: page.getByRole('heading', { name: group, exact: true }) }).getByRole('button', { name });
  await openTab(page, P);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(sec(page).getByLabel('Number')).toHaveCount(0); // p27: numbered by order
  await expect(act(page, 'Remove from site')).toBeHidden();
  await act(page, 'Save').click();
  await expect(sec(page).locator('.cnt-msg')).toContainText('Give the project a title');
  await sec(page).getByLabel('Project title').fill(title);
  await act(page, 'Save').click();
  await expect(sec(page).locator('.cnt-msg')).toContainText('Label is empty');
  expect(await home(page)).not.toContain('My Rocket');
  await sec(page).getByLabel('Label').fill('dec 2026');
  await sec(page).getByLabel('Summary').fill('It lands.');
  await sec(page).getByLabel('Result').fill('Works');
  await sec(page).getByLabel('Case study (Markdown)').fill('## Problem\n\nGravity.');
  await act(page, 'Preview').click();
  await expect(sec(page).locator('iframe').contentFrame().locator('.pcard:visible h3')).toHaveText(title);
  await save(page);
  await expect(nav('Projects', title)).toContainText('added');
  await expect(act(page, 'Reset to original')).toBeHidden();
  const slug = (await rows(page.request, P)).find((r) => r.data?.title === title)!.slug!;
  expect(slug).toMatch(/^my-rocket-b-lander-b-/);

  await openSection(page, 'order');
  await expect(sec(page).locator('.cnt-name').nth(5)).toHaveText(title);
  await sec(page).getByRole('button', { name: 'Move project 6 up' }).click();
  await save(page);

  const site = await page.context().newPage();
  await site.goto(`${base(P)}/`);
  await expect(site.locator('.pcard h3').nth(4)).toHaveText(title);
  await site.locator('#pmore-toggle').click();
  await site.locator(`.pcard[data-slug="${slug}"] .pexp`).click();
  await expect(site.locator('#ptitle')).toHaveText(title);
  await expect(site.locator('#ppbody')).toContainText('Gravity.');
  await site.goto('about:blank');
  await site.goto(`${base(P)}/#project-${slug}`);
  await expect(site.locator('#ptitle')).toHaveText(title);

  // a repo project that was never saved, and the new one
  for (const [s, name] of [['inter-iit', 'Voice for How India Talks'], [slug, title]]) {
    await openSection(page, s);
    await act(page, 'Remove from site').click();
    await answer(page, true);
    await expect(sec(page).locator('.cnt-msg')).toContainText('is off the site');
    await expect(nav('Removed projects', name)).toBeVisible();
    expect(await home(page)).not.toContain(`data-slug="${s}"`);
  }
  await page.reload();
  await page.getByRole('button', { name: 'Site content', exact: true }).click();
  await openSection(page, 'order');
  await expect(sec(page).locator('.cnt-name')).toHaveCount(4);
  await openSection(page, slug);
  await sec(page).getByLabel('Result').fill('Still works');
  await act(page, 'Save').click();
  await expect(sec(page).locator('.cnt-msg')).toContainText('still off the site');
  expect(await home(page)).not.toContain(slug);
  for (const s of ['inter-iit', slug]) {
    await openSection(page, s);
    await act(page, 'Put back').click();
    await expect(sec(page).locator('.cnt-msg')).toContainText('on the site again');
  }
  await site.goto('about:blank');
  await site.goto(`${base(P)}/`);
  await expect(site.locator('.pcard')).toHaveCount(6);
  await expect(site.locator('.pcard h3').first()).toHaveText('Voice for How India Talks');
  await expect(site.locator(`.pcard[data-slug="${slug}"] .pres`)).toHaveText('Still works');
  const r = await new AxeBuilder({ page }).include('#view-content').analyze();
  expect(r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
  if (process.env.CONTENT_SHOTS) await page.screenshot({ path: path.join(process.env.CONTENT_SHOTS, 'projects-tab.png') });
});

test('a new project can be discarded, and unsaved text asks first', async ({ page }) => {
  await openTab(page, P);
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await sec(page).getByLabel('Project title').fill('Never mind');
  expect(await wouldAsk(page)).toBe(true);
  await openSection(page, 'about');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(sec(page).getByLabel('Project title')).toHaveValue('Never mind');
  await act(page, 'Discard').click();
  await answer(page, true);
  await expect(page.locator('#content-nav-new-project')).toHaveCount(0);
  expect(await wouldAsk(page)).toBe(false);
});

// Screenshots for review. Off unless CONTENT_SHOTS points at a directory outside the repo.
test('screenshots', async ({ page }) => {
  test.skip(!process.env.CONTENT_SHOTS, 'set CONTENT_SHOTS=<dir> to write screenshots');
  const dir = process.env.CONTENT_SHOTS!;
  fs.mkdirSync(dir, { recursive: true });
  for (const [theme, w] of [['dark', 1280], ['light', 1280], ['dark', 320]] as const) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto(`${base(P)}/admin`);
    await page.evaluate((t) => localStorage.setItem('theme', t), theme);
    await openTab(page, P);
    for (const s of ['about', 'handles', 'skills', 'subtitle', 'order', 'inter-iit', 'cvm-plus-plus']) {
      await openSection(page, s);
      await act(page, 'Preview').click();
      await expect(sec(page).locator('.cnt-msg')).toContainText('Preview is ready');
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(dir, `${s}-${theme}-${w}.png`), fullPage: true });
      await sec(page).locator('iframe').scrollIntoViewIfNeeded(); // a frame off screen is not painted in the full-page shot
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(dir, `${s}-${theme}-${w}-preview.png`) });
    }
  }
});
