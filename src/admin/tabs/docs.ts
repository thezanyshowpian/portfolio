// Documents tab: the text the hero's predictions draw on. Upload or type, check the passages, save; switch
// documents on and off, restore earlier versions, and try a tagline against the live retrieval.
export { default as css } from './docs.css?inline'; // injected by registry.ts (Astro drops CSS of lazy chunks)
import { looksBinary, splitPassages } from '../../server/docs-passages.ts';
import { ApiError } from '../api.ts';
import { explain } from '../errors.ts';
import { clearFields, fieldName, markField } from '../field-errors.ts';
import { refocus } from '../focus.ts';
import type { TabContext, TabHandle } from './types.ts';

type Doc = { id: number; title: string; source: string; enabled: number; words: number; passages: number; version: number; updated_at: number; text?: string };
type Listing = {
  docs: Doc[];
  deleted: { id: number; title: string; revision_id: number; deleted_at: number }[];
  seeded: boolean;
  enabled: { words: number; chars: number; passages: number; docs: number };
  limits: { title: number; text: number; enabledWords: number; enabledChars: number; enabledPassages: number };
};
type Rev = { id: number; version: number; action: string; created_at: number };
type Hit = { title: string; passage: number; score: number; matched: string[]; text: string };
type TestResult = { refused?: string; source?: string; fallback?: boolean; hits: Hit[] };

type Attrs = Record<string, string>;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
}
const button = (label: string, run: () => unknown, attrs: Attrs = {}) => {
  const b = el('button', { type: 'button', class: 'btn small', ...attrs }, label);
  b.addEventListener('click', () => void run());
  return b;
};
const when = (t: number) => new Date(t).toLocaleString();
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

const WHY: Record<string, string> = {
  documents: 'Ranked over your switched-on documents, as the live site does.',
  empty: 'No document is switched on, so the live site uses the built-in notes from the repository.',
  error: 'The database could not be read, so this used the built-in notes from the repository.',
  timeout: 'The database was too slow, so this used the built-in notes from the repository.',
  no_db: 'No database is connected, so this used the built-in notes from the repository.',
};

export function mount(container: HTMLElement, ctx: TabContext): TabHandle {
  // ---- state ----
  let listing: Listing | null = null;
  let open: { id: number; version: number } | null = null; // null = new document
  let source = 'typed';
  let saved = { title: '', text: '' };
  let picking = 0; // a file read that finishes after the editor moved on is dropped
  let busy = false;

  // ---- elements ----
  const totals = el('p', { class: 'hint', id: 'docs-totals' });
  const search = el('input', { type: 'text', id: 'docs-search' });
  const list = el('ul', { class: 'rlist', id: 'docs-list' });
  const history = el('div', { id: 'docs-history' });
  const deletedBox = el('details', { id: 'docs-deleted' });
  const heading = el('h3', { id: 'docs-editing', tabindex: '-1' }, 'New document');
  const file = el('input', { type: 'file', id: 'docs-file', accept: '.txt,.md,.markdown,.pdf,text/plain,text/markdown,application/pdf' });
  const title = el('input', { type: 'text', id: 'docs-title', maxlength: '120' });
  const text = el('textarea', { id: 'docs-text', rows: '12', spellcheck: 'true' });
  const summary = el('p', { class: 'hint', id: 'docs-summary', 'aria-live': 'polite' });
  const preview = el('ol', { id: 'docs-passages' });
  const save = el('button', { type: 'submit', class: 'btn primary' }, 'Save document');
  const tagline = el('input', { type: 'text', id: 'docs-tagline', maxlength: '200' });
  const results = el('div', { id: 'docs-results', 'aria-live': 'polite' });

  const dirty = () => title.value !== saved.title || text.value !== saved.text;
  const fail = (e: unknown) => {
    const p = e instanceof ApiError ? explain('doc', e.code, e.detail) : null;
    const field = p?.field === 'title' ? title : p?.field === 'text' ? text : null;
    if (p && field) {
      const message = `Not saved: ${fieldName(field)} ${p.says}`;
      ctx.say(message, 'err');
      return markField(field, message);
    }
    const own = e instanceof ApiError && ['corpus_full', 'invalid', 'too_large'].includes(e.code) && e.detail;
    ctx.say(
      own
        ? `Not saved: ${e.detail}.`
        : ctx.describe(e, {
            version_conflict: 'This document was changed somewhere else. Your text is still here: copy it if you need it, then press Edit on the document to load the latest version.',
            not_found: 'That document no longer exists. Reload the list.',
          }),
      'err',
    );
  };

  function showPassages() {
    const p = splitPassages(text.value);
    const n = p.reduce((a, x) => a + x.words, 0);
    summary.textContent = p.length ? `${plural(p.length, 'passage')}, ${plural(n, 'word')}, ${text.value.length} characters` : 'No passages yet.';
    preview.replaceChildren(...p.map((x) => el('li', {}, el('span', { class: 'muted' }, `${plural(x.words, 'word')}: `), x.text)));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  text.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(showPassages, 250);
  });

  function edit(doc: Doc | null) {
    picking++;
    open = doc ? { id: doc.id, version: doc.version } : null;
    source = doc?.source ?? 'typed';
    saved = { title: doc?.title ?? '', text: doc?.text ?? '' };
    title.value = saved.title;
    text.value = saved.text;
    file.value = '';
    heading.textContent = doc ? `Editing: ${doc.title}` : 'New document';
    showPassages();
  }
  const mayLeave = async () => !dirty() || ctx.confirm('The text in the editor is not saved. Discard it?', 'Discard', 'Unsaved document');

  /** Snapshot of the editor, to tell after a request whether it is still safe to replace its contents. */
  const editorStamp = () => {
    const before = [picking, title.value, text.value] as const;
    return () => picking === before[0] && title.value === before[1] && text.value === before[2];
  };

  async function openDoc(id: number) {
    if (!(await mayLeave())) return;
    const wanted = ++picking;
    const unchanged = editorStamp();
    try {
      const doc = await ctx.api<Doc>('GET', `/docs/${id}`);
      if (wanted !== picking || !unchanged()) return; // typed, or picked something else, meanwhile: keep that
      edit(doc);
      heading.focus();
      ctx.say('');
    } catch (e) {
      fail(e);
    }
  }

  async function refresh() {
    try {
      const q = search.value.trim();
      listing = await ctx.api<Listing>('GET', `/docs${q ? `?q=${encodeURIComponent(q)}` : ''}`);
      if (!listing.seeded) {
        await ctx.api('POST', '/docs/seed');
        listing = await ctx.api<Listing>('GET', '/docs');
      }
      render();
    } catch (e) {
      fail(e);
    }
  }

  function render() {
    if (!listing) return;
    const { enabled: on, limits } = listing;
    totals.textContent = `Switched on: ${plural(on.docs, 'document')}, ${on.words} of ${limits.enabledWords} words, ${on.chars} of ${limits.enabledChars} characters, ${on.passages} of ${limits.enabledPassages} passages.`;
    list.replaceChildren(
      ...listing.docs.map((d) => {
        const box = el('input', { type: 'checkbox', 'aria-label': `Use "${d.title}" in predictions` });
        box.checked = !!d.enabled;
        box.addEventListener('change', () => void toggle(d, box));
        return el(
          'li',
          { 'data-doc': String(d.id) },
          el('span', { class: 'grow' }, el('strong', {}, d.title), ' ', el('span', { class: 'muted' }, `${d.source}, ${plural(d.words, 'word')}, ${plural(d.passages, 'passage')}, ${when(d.updated_at)}`)),
          el('label', { class: 'inline' }, box, 'In predictions'),
          button('Edit', () => openDoc(d.id), { 'aria-label': `Edit ${d.title}` }),
          button('History', () => showHistory(d), { 'aria-label': `History of ${d.title}` }),
          button('Delete', () => remove(d), { 'aria-label': `Delete ${d.title}`, class: 'btn small danger' }),
        );
      }),
    );
    if (!listing.docs.length) list.append(el('li', {}, search.value.trim() ? 'No document matches.' : 'No documents yet.'));
    deletedBox.hidden = !listing.deleted.length;
    deletedBox.replaceChildren(
      el('summary', {}, `Deleted documents (${listing.deleted.length})`),
      el('ul', { class: 'rlist' }, ...listing.deleted.map((d) => el('li', {}, el('span', { class: 'grow' }, `${d.title}, deleted ${when(d.deleted_at)}`), button('Restore', () => restore(d.revision_id, d.id), { 'aria-label': `Restore ${d.title}` })))),
    );
  }

  async function toggle(d: Doc, box: HTMLInputElement) {
    try {
      const row = await ctx.api<Doc>('PUT', `/docs/${d.id}`, { expected_version: d.version, enabled: box.checked });
      if (open?.id === d.id && open.version === d.version) open.version = row.version; // same text: keep editing
      ctx.say(box.checked ? `"${row.title}" is now used in predictions.` : `"${row.title}" is no longer used.`, 'ok');
    } catch (e) {
      box.checked = !box.checked;
      fail(e);
    }
    await refresh();
    list.querySelector<HTMLInputElement>(`[data-doc="${d.id}"] input`)?.focus();
  }

  async function remove(d: Doc) {
    if (!(await ctx.confirm(`Delete "${d.title}"? You can restore it later from the deleted documents.`, 'Delete', 'Delete document'))) return;
    try {
      await ctx.api('DELETE', `/docs/${d.id}?expected_version=${d.version}`);
      // keep any unsaved text: it becomes a new document
      if (open?.id === d.id) {
        if (dirty()) {
          open = null;
          saved = { title: '', text: '' };
          heading.textContent = 'New document';
        } else edit(null);
      }
      history.replaceChildren();
      ctx.say(`Deleted "${d.title}".`, 'ok');
    } catch (e) {
      fail(e);
    }
    await refresh();
    // the row and its button are gone (or, if it failed, drawn anew)
    refocus(() => list.querySelector<HTMLElement>(`[data-doc="${d.id}"] button[aria-label^="Delete"]`), () => deletedBox.querySelector('summary'), () => list.querySelector('button'), title);
  }

  async function restore(revisionId: number, docId: number) {
    const wasClean = !dirty();
    const unchanged = editorStamp();
    try {
      const row = await ctx.api<Doc>('POST', `/docs/revisions/${revisionId}/restore`);
      if (open?.id === docId && wasClean && unchanged()) edit(row);
      history.replaceChildren();
      ctx.say(row.enabled ? `Restored "${row.title}".` : `Restored "${row.title}". It is switched off: tick "In predictions" to use it.`, 'ok');
    } catch (e) {
      fail(e);
    }
    await refresh();
    refocus(() => list.querySelector<HTMLElement>(`[data-doc="${docId}"] button[aria-label^="Edit"]`), () => deletedBox.querySelector('summary'), title);
  }

  async function showHistory(d: Doc) {
    try {
      const revs = await ctx.api<Rev[]>('GET', `/docs/${d.id}/revisions`);
      const view = el('pre', { class: 'revtext', tabindex: '0', 'aria-label': 'Text of the selected version' });
      view.hidden = true;
      const head = el('h4', { tabindex: '-1' }, `Versions of ${d.title}`);
      history.replaceChildren(
        head,
        el(
          'ul',
          { class: 'rlist' },
          ...revs.map((r) =>
            el(
              'li',
              {},
              el('span', { class: 'grow rtext' }, `v${r.version} ${r.action}, ${when(r.created_at)}`),
              button('View', async () => {
                try {
                  view.textContent = (await ctx.api<{ snapshot: { text: string } }>('GET', `/docs/revisions/${r.id}`)).snapshot.text;
                  view.hidden = false;
                } catch (e) {
                  fail(e);
                }
              }, { 'aria-label': `View version ${r.version}` }),
              button('Restore', () => restore(r.id, d.id), { 'aria-label': `Restore version ${r.version}` }),
            ),
          ),
        ),
        view,
        button('Close history', () => {
          history.replaceChildren();
          list.querySelector<HTMLElement>(`[data-doc="${d.id}"] button[aria-label^="History"]`)?.focus();
        }),
      );
      head.focus();
    } catch (e) {
      fail(e);
    }
  }

  async function submit() {
    if (busy) return;
    busy = true;
    clearFields(container);
    save.disabled = true;
    const sent = { title: title.value, text: text.value };
    const at = picking;
    try {
      const row = open
        ? await ctx.api<Doc>('PUT', `/docs/${open.id}`, { expected_version: open.version, ...sent })
        : await ctx.api<Doc>('POST', '/docs', { ...sent, source });
      if (at === picking) {
        // typing done while the request was out stays in the editor and stays unsaved
        const untouched = title.value === sent.title && text.value === sent.text;
        open = { id: row.id, version: row.version };
        saved = { title: row.title, text: row.text ?? '' };
        if (untouched) {
          title.value = saved.title;
          text.value = saved.text;
          showPassages();
        }
        heading.textContent = `Editing: ${row.title}`;
      }
      ctx.say(`Saved "${row.title}".`, 'ok');
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      busy = false;
      save.disabled = false;
      refocus(save);
    }
  }

  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    // a file replaces the text; only ask when that would lose something
    if (text.value !== saved.text && !(await ctx.confirm('Replace the unsaved text with the text of this file?', 'Replace', 'Unsaved document'))) {
      file.value = '';
      return;
    }
    const at = ++picking;
    const pdf = /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
    clearFields(container);
    const refuse = (message: string) => {
      file.value = '';
      ctx.say(message, 'err');
      markField(file, message);
    };
    const NOT_TEXT = `"${f.name}" is not a text file, so nothing was changed. Choose a .txt, .md or .pdf file.`;
    try {
      // the picker's "All files" lets anything through
      if (!pdf && !/\.(txt|text|md|markdown)$/i.test(f.name) && f.type && !f.type.startsWith('text/')) return refuse(NOT_TEXT);
      if (f.size > (pdf ? 10_000_000 : 400_000)) return refuse('That file is too large.');
      ctx.say('Reading the file...');
      let out: string;
      if (pdf) {
        const { extractPdfText } = await import('./docs-pdf.ts');
        out = await extractPdfText(await f.arrayBuffer());
      } else {
        const bytes = await f.arrayBuffer();
        try {
          out = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n');
        } catch {
          if (at !== picking) return;
          return refuse(`"${f.name}" is not a text file in UTF-8, so nothing was changed. If it is text, save it as UTF-8 and choose it again.`);
        }
        if (at !== picking) return;
        if (looksBinary(out) || out.includes('\u0000')) return refuse(NOT_TEXT);
      }
      if (at !== picking) return;
      if (!out.trim()) {
        return ctx.say(pdf ? 'This PDF has no text in it (it is probably a scan). Nothing was changed: type or paste the text instead.' : 'This file is empty. Nothing was changed.', 'err');
      }
      text.value = out;
      source = pdf ? 'pdf' : /\.(md|markdown)$/i.test(f.name) ? 'md' : 'txt';
      if (!title.value.trim()) title.value = f.name.replace(/\.[^.]*$/, '').slice(0, 120);
      showPassages();
      ctx.say('Text read. Check it, edit what you need, then save.', 'ok');
    } catch {
      if (at === picking) ctx.say(pdf ? 'Could not read that PDF.' : 'Could not read that file.', 'err');
    }
  });

  async function test() {
    try {
      const r = await ctx.api<TestResult>('POST', '/docs/test', { tagline: tagline.value });
      if (r.refused) {
        results.replaceChildren(el('p', {}, `The live site refuses this tagline (${r.refused}).`));
        return;
      }
      results.replaceChildren(
        el('p', { class: 'hint' }, WHY[r.source ?? ''] ?? ''),
        ...(r.fallback ? [el('p', { class: 'hint' }, 'No passage shares a word with this tagline; these are the default passages.')] : []),
        el(
          'ol',
          {},
          ...r.hits.map((h) =>
            el(
              'li',
              {},
              el('p', {}, el('strong', {}, `${h.title}, passage ${h.passage}`), r.fallback ? ' · default passage' : ` · score ${h.score.toFixed(3)} · matched: ${h.matched.join(', ')}`),
              el('p', { class: 'muted' }, h.text),
            ),
          ),
        ),
      );
    } catch (e) {
      fail(e);
    }
  }

  // ---- layout ----
  const editor = el(
    'form',
    { id: 'docs-editor', 'aria-labelledby': 'docs-editing' },
    heading,
    el('label', {}, 'File (.txt, .md or .pdf)', file),
    el('label', {}, 'Document name', title),
    el('label', {}, 'Document text', text),
    el('p', { class: 'hint' }, 'A blank line starts a new passage. Long blocks are split at sentence ends.'),
    summary,
    el('details', { id: 'docs-passagebox' }, el('summary', {}, 'Show passages'), preview),
    el('div', { class: 'row' }, save, button('New document', async () => { if (await mayLeave()) { edit(null); title.focus(); } }, { class: 'btn' })),
  );
  editor.addEventListener('submit', (e) => {
    e.preventDefault();
    void submit();
  });
  const tester = el(
    'form',
    { id: 'docs-tester', 'aria-label': 'Retrieval tester' },
    el('h3', {}, 'Try a tagline'),
    el('div', { class: 'row' }, el('label', { class: 'grow' }, 'Tagline', tagline), el('button', { type: 'submit', class: 'btn' }, 'Test')),
    results,
  );
  tester.addEventListener('submit', (e) => {
    e.preventDefault();
    void test();
  });
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void refresh(), 250);
  });

  container.append(
    el('h2', {}, 'Documents'),
    el(
      'p',
      { class: 'banner col', id: 'docs-public' },
      'Anything uploaded here can surface publicly in the hero on the home page. Do not upload anything private. If no document is switched on, the site uses the built-in resume and about notes from the repository.',
    ),
    totals,
    el('label', {}, 'Search the documents', search),
    list,
    history,
    deletedBox,
    editor,
    tester,
  );
  showPassages();
  void refresh();
  return { isDirty: dirty, onShow: () => void refresh() };
}
