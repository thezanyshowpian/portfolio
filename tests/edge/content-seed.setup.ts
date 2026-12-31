// Edits the home page of the home-edit server through the admin tab, once, before the home specs run there. The edits keep
// every assertion of those specs true: text is only added. That the edits show is checked at the end.
import { expect, test } from '@playwright/test';
import { PORTS, base } from './helpers.ts';
import { openSection, openTab, resetAll, save, sec } from './content-helpers.ts';

const P = PORTS.homeEdit;
test('edit the home page through the admin tab', async ({ page, request }) => {
  await resetAll(request, P);
  await openTab(page, P, 'about');
  const last = sec(page).getByRole('group', { name: 'paragraph 3', exact: true }).getByRole('textbox'); // about-card.spec.ts counts three
  await last.fill(`${await last.inputValue()} Seeded text with "quotes" & <b>markup</b>.`);
  await save(page);

  await openSection(page, 'skills');
  await sec(page).getByRole('group', { name: 'folder 6', exact: true }).getByLabel('Skills, one per line').fill('Git\nLaTeX\nCLI\nSeeded skill');
  await save(page);

  await openSection(page, 'cvm-plus-plus');
  const hl = sec(page).getByLabel('Highlights, one per line');
  await hl.fill(`${await hl.inputValue()}\nSeeded highlight.`);
  await save(page);

  await openSection(page, 'inter-iit');
  const md = sec(page).getByLabel('Case study (Markdown)');
  await md.fill(`${await md.inputValue()}\n\nSeeded closing line.`);
  await save(page);

  const html = await (await request.get(`${base(P)}/`)).text();
  for (const s of ['Seeded text with &quot;quotes&quot; &amp; &lt;b&gt;markup&lt;/b&gt;.', '"Seeded skill"', '<li data-astro-cid-resrq4zz>Seeded highlight.</li>', '<p>Seeded closing line.</p>']) expect(html).toContain(s);
});
