// Track A owns this file. PDF text extraction from the production build (self-hosted pdf.js worker).
import { expect, test, type Page } from '@playwright/test';
import { base } from './helpers.ts';
import { P, adminUrl, openAdmin, status } from './editor-helpers.ts';

/** A one-page PDF whose page content stream is `content` (correct xref offsets). */
function pdf(content: string): Buffer {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const at = objs.map((o, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return String(offset).padStart(10, '0');
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${a} 00000 n \n`).join('')}`;
  return Buffer.from(`${out}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, 'latin1');
}
const pick = (page: Page, name: string, buffer: Buffer) => page.getByLabel('File (.txt, .md or .pdf)').setInputFiles({ name, mimeType: 'application/pdf', buffer });

test('text PDF gives its text, a PDF without text gives an empty result, a broken one is reported', async ({ page }) => {
  const errors: string[] = [];
  const seen: { url: string; type: string }[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('response', (r) => seen.push({ url: r.url(), type: r.headers()['content-type'] ?? '' }));
  await openAdmin(page);
  await page.goto(`${adminUrl()}?tabs=docs`);
  await page.getByRole('button', { name: 'Documents' }).click();
  expect(seen.filter((r) => /pdf/.test(r.url)), 'pdf.js is not fetched before a file is picked').toEqual([]);

  const out = page.getByLabel('Document text');
  await pick(page, 'a.pdf', pdf('BT /F1 14 Tf 20 150 Td (Hello from a test PDF) Tj 0 -20 Td (second line) Tj ET'));
  await expect(out).toHaveValue('Hello from a test PDF\nsecond line');
  await expect(page.getByLabel('Document name')).toHaveValue('a');
  // a later pick would replace unsaved text: asked first
  await pick(page, 'scan.pdf', pdf('20 20 100 100 re f'));
  await page.getByRole('button', { name: 'Replace' }).click();
  await expect(status(page)).toContainText('no text');
  await expect(out).toHaveValue('Hello from a test PDF\nsecond line');
  await pick(page, 'broken.pdf', Buffer.from('not a pdf'));
  await page.getByRole('button', { name: 'Replace' }).click();
  await expect(status(page)).toContainText('Could not read');

  const worker = seen.find((r) => /\/_astro\/pdf\.worker\.min\.[\w-]+\.mjs$/.test(r.url));
  expect(worker, 'the worker is served by this site').toBeTruthy();
  expect(worker!.type).toContain('javascript');
  expect(seen.filter((r) => !r.url.startsWith(base(P)) && !r.url.startsWith('data:') && !r.url.startsWith('blob:')).filter((r) => /pdf/.test(r.url)), 'no CDN').toEqual([]);
  expect(errors).toEqual([]);
});
