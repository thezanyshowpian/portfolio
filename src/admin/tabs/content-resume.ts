// The résumé card of the Site content tab: which PDF /resume.pdf serves, uploading a new one and going back to an
// earlier one or to the file that came with the site. API: /api/admin/resume (interface I3).
import { ApiError, postForm } from '../api.ts';
import { clearFields, markField } from '../field-errors.ts';
import { refocus } from '../focus.ts';
import { button, h } from './content-form.ts';
import type { TabContext } from './types.ts';

type Version = { id: number; original_name: string; bytes: number; uploaded_at: number; uploaded_by: string };
type Resume = { ready: boolean; r2: boolean; max_bytes: number; current: number | null; versions: Version[] };

const size = (b: number) => (b < 1024 ** 2 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 ** 2).toFixed(1)} MB`);
const limit = (b: number) => `${+(b / 1024 ** 2).toFixed(1)} MB`;
const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const NOT_READY = 'Résumé uploads need database migration 0010. Until then the file that came with the site is live.';
const NO_R2 = 'File storage (R2) is not connected, so uploads are off. The file that came with the site is live.';

export function resumePane(ctx: TabContext): { el: HTMLElement; show(): void } {
  let data: Resume | null = null;
  let busy = false;

  const heading = h('h3', { id: 'content-resume-h', tabindex: '-1' }, 'Résumé (PDF)');
  const state = h('p', { class: 'hint warn', hidden: true });
  const live = h('p', { id: 'content-resume-live' });
  const msg = h('p', { class: 'cnt-msg', 'aria-hidden': 'true' }); // the status line of the page announces it
  const file = h('input', { type: 'file', id: 'content-resume-file', accept: '.pdf,application/pdf', 'aria-describedby': 'content-resume-warning' });
  const upload = button('Upload and make live', () => void send(), '', 'btn primary');
  const reset = button('Use the file that came with the site', () => void back(), '', 'btn');
  const retry = button('Retry', () => void load().then(() => refocus(heading)), '', 'btn');
  const versions = h('ol', { class: 'rlist', 'aria-label': 'Uploaded résumé versions' });
  const hint = h('p', { class: 'hint' });
  const form = h('div', {}, h('label', {}, 'New résumé file', file), hint, h('div', { class: 'row' }, upload, reset));
  const el = h(
    'section',
    { id: 'content-resume', class: 'cnt-resume', 'aria-labelledby': 'content-resume-h', hidden: true },
    heading,
    h('p', { class: 'banner col', id: 'content-resume-warning' }, 'This file is public: anyone can download it from the site. Check it for your phone number and roll number before you upload it.'),
    state,
    live,
    h('p', {}, h('a', { href: '/resume.pdf', target: '_blank', rel: 'noopener' }, 'Open the live résumé')),
    form,
    msg,
    retry,
    h('h3', { class: 'cnt-hh' }, 'Previous versions'),
    h('p', { class: 'hint' }, 'Only you can open old versions.'),
    versions,
  );
  retry.hidden = true;
  form.hidden = true;

  const tell = (m: string, kind: 'ok' | 'err' | '' = '') => {
    ctx.say(m, kind);
    msg.textContent = m;
    msg.dataset.kind = kind;
  };
  const name = (v: Version) => v.original_name || `version ${v.id}`;

  function render() {
    const d = data!;
    const off = !d.ready ? NOT_READY : !d.r2 ? NO_R2 : '';
    state.textContent = off;
    state.hidden = !off;
    form.hidden = !!off;
    hint.textContent = `PDF only, at most ${limit(d.max_bytes)}.`;
    const cur = d.versions.find((v) => v.id === d.current);
    live.textContent = cur ? `Live now: ${name(cur)}, ${size(cur.bytes)}, uploaded ${when(cur.uploaded_at)}.` : d.current === null ? 'Live now: the file that came with the site.' : `Live now: upload number ${d.current}.`;
    reset.hidden = d.current === null;
    versions.replaceChildren(
      ...d.versions.map((v) => {
        const label = `${name(v)} of ${when(v.uploaded_at)}`;
        const li = h(
          'li',
          { 'data-version': String(v.id) },
          h('span', { class: 'rtext' }, `${name(v)}, ${size(v.bytes)}, ${when(v.uploaded_at)}, by ${v.uploaded_by}`),
          h('a', { class: 'btn small', href: `/api/admin/resume/${v.id}/file`, target: '_blank', rel: 'noopener', 'aria-label': `View ${label}` }, 'View'),
        );
        if (v.id === d.current) li.append(h('span', { class: 'chip published' }, 'live'));
        else if (!off) li.append(button('Restore', () => void restore(v), `Restore ${label}`));
        return li;
      }),
    );
    if (!d.versions.length) versions.append(h('li', {}, 'Nothing uploaded yet.'));
  }

  const explain = (e: unknown) =>
    ctx.describe(e, {
      too_large: `That file is too large. A résumé can be at most ${limit(data?.max_bytes ?? 5 * 1024 * 1024)}.`,
      not_pdf: 'That file is not a PDF. Export your résumé as a PDF and choose that file.',
      not_found: 'That version does not exist any more. The list has been loaded again.',
      r2_unavailable: 'File storage (R2) is not available, so this was not done. Try again later.',
      not_ready: NOT_READY,
      db_unavailable: 'The database is not available, so this was not done. Try again later.',
    });

  async function load() {
    try {
      data = await ctx.api<Resume>('GET', '/resume');
      retry.hidden = true;
      if (msg.dataset.kind === 'err') msg.textContent = '';
      render();
    } catch (e) {
      live.textContent = '';
      retry.hidden = false;
      tell(`The résumé versions could not be loaded. ${explain(e)}`, 'err');
    }
  }

  /** One change at a time; `done` is said when it worked, and focus goes to `next`. */
  async function change(request: () => Promise<Resume>, done: string, next: HTMLElement) {
    if (busy) return;
    busy = true;
    clearFields(el);
    el.setAttribute('aria-busy', 'true');
    for (const b of el.querySelectorAll('button')) b.disabled = true;
    let failed: unknown;
    try {
      tell('Working...');
      data = await request();
    } catch (e) {
      failed = e ?? new Error();
    }
    busy = false;
    el.removeAttribute('aria-busy');
    for (const b of el.querySelectorAll('button')) b.disabled = false;
    if (!failed) {
      render();
      tell(done, 'ok');
      refocus(next, heading);
      return;
    }
    const code = failed instanceof ApiError ? failed.code : '';
    if (code === 'not_found' || code === 'not_ready') await load();
    tell(explain(failed), 'err');
    if (code === 'not_pdf' || code === 'too_large') markField(file, explain(failed));
    else refocus(next, heading);
  }

  function refuse(m: string) {
    tell(m, 'err');
    markField(file, m);
  }

  async function send() {
    const f = file.files?.[0];
    if (busy || !data) return;
    clearFields(el);
    if (!f) return refuse('Choose a PDF file first.');
    if (f.size > data.max_bytes) return refuse(`That file is ${size(f.size)}. A résumé can be at most ${limit(data.max_bytes)}.`);
    if ((await f.slice(0, 5).text()) !== '%PDF-') return refuse('That file is not a PDF. Export your résumé as a PDF and choose that file.');
    if (!(await ctx.confirm(`"${f.name}" becomes the public résumé at once. Check that it has no phone number or roll number you do not want online.`, 'Upload', 'Upload this résumé?'))) return refocus(upload);
    const body = new FormData();
    body.set('file', f);
    await change(async () => {
      const r = await postForm<Resume>('/resume', body);
      file.value = '';
      return r;
    }, 'Uploaded. The new résumé is live.', upload);
  }

  async function restore(v: Version) {
    if (!(await ctx.confirm(`"${name(v)}" of ${when(v.uploaded_at)} becomes the public résumé again.`, 'Restore', 'Restore this résumé?'))) return;
    await change(() => ctx.api<Resume>('POST', `/resume/${v.id}/restore`, {}), `Restored. "${name(v)}" is live.`, heading);
  }

  async function back() {
    if (!(await ctx.confirm('The résumé that came with the site becomes the public one again. Your uploads stay in the list.', 'Use it', 'Use the original file?'))) return;
    await change(() => ctx.api<Resume>('POST', '/resume/reset', {}), 'The file that came with the site is live again.', heading);
  }

  return { el, show: () => void (busy || load()) };
}
