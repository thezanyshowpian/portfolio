// Track A owns this file. STUB: replace the body of mount() (contract in types.ts). The file input only proves that
// PDF extraction works from the production build.
export { default as css } from './docs.css?inline'; // injected by registry.ts (Astro drops CSS of lazy chunks)
import type { TabContext, TabHandle } from './types.ts';

export function mount(container: HTMLElement, ctx: TabContext): TabHandle {
  const h = document.createElement('h2');
  h.textContent = 'Documents';
  const label = document.createElement('label');
  label.textContent = 'PDF file';
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.pdf,application/pdf';
  label.append(input);
  const out = document.createElement('textarea');
  out.id = 'docs-text';
  out.rows = 8;
  out.setAttribute('aria-label', 'Extracted text');
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const { extractPdfText } = await import('./docs-pdf.ts');
      out.value = await extractPdfText(await file.arrayBuffer());
      ctx.say(out.value ? 'Text extracted.' : 'This PDF has no text (is it a scan?).', out.value ? 'ok' : 'err');
    } catch {
      ctx.say('Could not read that PDF.', 'err');
    }
  });
  container.append(h, label, out);
  return { isDirty: () => false };
}
