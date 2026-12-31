// Track A owns this file. PDF text extraction in the admin browser. Load it with import() so pdf.js is fetched only
// when a PDF is picked; its worker is a file of this site (no CDN). The legacy build is used on purpose: the modern one
// needs very new JavaScript APIs. No cMaps are shipped, so some CJK PDFs may extract badly.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Text of every page (lines kept, pages separated by a blank line); '' when the PDF has no text. Throws if unreadable. */
export async function extractPdfText(data: ArrayBuffer): Promise<string> {
  // pdf.js takes ownership of the buffer, so hand it a copy.
  const task = pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const { items } = await (await doc.getPage(n)).getTextContent();
      pages.push(items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join('').trim());
    }
    return pages.filter(Boolean).join('\n\n');
  } finally {
    await task.destroy();
  }
}
