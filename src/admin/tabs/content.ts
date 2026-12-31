// Site content tab: edit the sections of the home page that live in src/content. The files stay the original; what is
// saved here goes on top of them (API: src/server/routes/content.ts). Every section keeps its own form in the page, so
// switching sections or tabs never loses an edit.
export { default as css } from './content.css?inline'; // injected by registry.ts (Astro drops CSS of lazy chunks)
import type { ContentRevision, ContentRow } from '../../server/content-types.ts';
import type { AboutData, HandlesData, OrderData, ProjectData, SkillsData, SubtitleData } from '../../server/content-render.ts';
import { ApiError } from '../api.ts';
import { resizeToWebp } from '../image.ts';
import { lineDiff } from '../pipeline/index.ts';
import { button, h, list, text, textLines, type Field } from './content-form.ts';
import { sections, type Section, type Value } from './content-repo.ts';
import type { TabContext, TabHandle } from './types.ts';

type State = {
  sec: Section;
  row: ContentRow | null;
  /** Null until the section is opened for the first time. */
  view: { el: HTMLElement; form: Field<Value>; base: string; busy: boolean } | null;
  nav: HTMLButtonElement;
};

const ERRORS = {
  version_conflict: 'This section was changed somewhere else. Your text is still here. Copy what you need, then use "Load saved version".',
  not_found: 'That section does not exist any more. Reload the page.',
  r2_unavailable: 'Image storage (R2) is not set up, so uploads are off. You can still type the address of an image.',
};

export async function mount(container: HTMLElement, ctx: TabContext): Promise<TabHandle> {
  const states: State[] = sections.map((sec) => ({ sec, row: null, view: null, nav: h('button', { type: 'button', class: 'btn cnt-nav', id: `content-nav-${sec.slug ?? sec.kind}` }) }));
  const pane = h('div', { class: 'cnt-pane' });
  let current: State | null = null;

  const navList = (label: string, some: State[]) => h('div', {}, h('h3', {}, label), h('ul', { class: 'cnt-navs' }, ...some.map((s) => h('li', {}, s.nav))));
  const intro = h('p', { class: 'hint' }, 'The original texts are files of the site. What you save here replaces them on the home page at once; "Reset to original" goes back.');
  container.append(
    h('h2', {}, 'Site content'),
    intro,
    h('div', { class: 'cnt-layout' }, h('nav', { 'aria-label': 'Sections of the home page' }, navList('Sections', states.filter((s) => s.sec.kind !== 'project')), navList('Projects', states.filter((s) => s.sec.kind === 'project'))), pane),
  );

  const isDirty = (s: State) => !!s.view && JSON.stringify(s.view.form.get()) !== s.view.base;
  const saved = (s: State): Value => (s.row?.data ? { data: s.row.data, markdown: s.row.markdown ?? s.sec.original.markdown } : s.sec.original);
  function drawNav(s: State) {
    const note = isDirty(s) ? 'not saved' : s.row?.data ? 'edited' : '';
    s.nav.replaceChildren(h('span', {}, s.sec.label), ...(note ? [h('span', { class: 'chip' }, note)] : []));
    if (s === current) s.nav.setAttribute('aria-current', 'true');
    else s.nav.removeAttribute('aria-current');
  }

  async function load() {
    const rows = await ctx.api<ContentRow[]>('GET', '/content');
    for (const s of states) {
      const row = rows.find((r) => r.id === s.sec.id) ?? null;
      // an open section with unsaved text keeps its version: saving then reports the conflict
      if (isDirty(s)) continue;
      const changed = row?.version !== s.row?.version;
      s.row = row;
      if (changed && s.view) open(s, true);
      drawNav(s);
    }
  }

  function open(s: State, rebuild = false) {
    if (rebuild) s.view?.el.remove();
    if (rebuild || !s.view) {
      s.view = build(s);
      pane.append(s.view.el);
    }
    if (rebuild && current !== s) s.view.el.hidden = true;
    else {
      current = s;
      for (const x of states) if (x.view) x.view.el.hidden = x !== s;
    }
    states.forEach(drawNav);
  }

  // ---------- one section ----------
  function build(s: State): NonNullable<State['view']> {
    const { sec } = s;
    const UNSAVED = 'Not saved yet. The site still shows the last saved version.';
    const changed = () => {
      drawNav(s);
      const dirty = isDirty(s);
      bar.dataset.dirty = String(dirty);
      if (dirty && !view.busy) (msg.textContent = UNSAVED, msg.dataset.kind = 'warn');
      else if (!dirty && msg.textContent === UNSAVED) (msg.textContent = '', msg.dataset.kind = '');
    };
    const form = formFor(sec, saved(s), changed, ctx);
    const el = h('section', { class: 'cnt-section', 'aria-labelledby': `content-h-${sec.id}` });
    const msg = h('p', { class: 'cnt-msg', 'aria-hidden': 'true' }); // the status line of the page announces it; this copy is next to the buttons
    const tell = (m: string, kind: 'ok' | 'err' | '' = '') => {
      ctx.say(m, kind);
      msg.textContent = m;
      msg.dataset.kind = kind;
    };
    const view = { el, form, base: '', busy: false };

    /** Runs one action at a time and shows its error in plain words. */
    const act = (what: () => Promise<void>) => async () => {
      if (view.busy) return;
      view.busy = true;
      el.setAttribute('aria-busy', 'true');
      try {
        await what();
      } catch (e) {
        tell(e instanceof ApiError ? ctx.describe(e, ERRORS) : e instanceof Error && e.message ? e.message : ctx.describe(e), 'err');
        if (e instanceof ApiError && e.code === 'version_conflict') reload.hidden = false;
      } finally {
        view.busy = false;
        el.removeAttribute('aria-busy');
      }
    };
    /** The request body. A case study that still has the original text is left out, so the page keeps the original HTML. */
    const payload = async (v: Value) => {
      const body: Record<string, unknown> = { slug: sec.slug, data: v.data };
      if (sec.kind === 'project' && v.markdown !== sec.original.markdown) {
        const { caseStudyHtml } = await import('./content-panel.ts');
        const r = await caseStudyHtml(v.markdown, (v.data as ProjectData).gallery);
        if (r.problem) throw new Error(r.problem);
        Object.assign(body, { markdown: v.markdown, html: r.html });
      }
      return body;
    };
    /** Takes a row the server returned. The form is rebuilt from it unless it already shows (or outran) that text. */
    const adopt = (row: ContentRow | null, sent?: string) => {
      s.row = row;
      if (sent !== undefined) {
        view.base = sent;
        changed();
        reset.hidden = !row?.data;
        info.textContent = infoText();
        void history();
      } else open(s, true);
    };
    const infoText = () => (s.row?.data ? `Edited, version ${s.row.version}, saved ${new Date(s.row.updated_at).toLocaleString()}.` : 'The original text is live.');

    const save = button('Save', act(async () => {
      const v = form.get();
      const sent = JSON.stringify(v);
      tell('Saving...');
      adopt(await ctx.api<ContentRow>('PUT', `/content/${sec.id}`, { ...(await payload(v)), expected_version: s.row?.version ?? 0 }), sent);
      tell(`Saved. ${sec.label} is live on the home page.`, 'ok');
    }), '', 'btn primary');
    const reset = button('Reset to original', act(async () => {
      if (!(await ctx.confirm(`"${sec.label}" goes back to the original text of the site. The edited versions stay in its history.${isDirty(s) ? ' Your unsaved changes to it will be lost.' : ''}`, 'Reset', 'Reset to original?'))) return;
      const row = await ctx.api<ContentRow>('POST', `/content/${sec.id}/reset`, { expected_version: s.row?.version ?? 0 });
      adopt(row);
      ctx.say(`${sec.label} shows the original text again.`, 'ok');
      s.nav.focus();
    }), '', 'btn');
    const reload = button('Load saved version', act(async () => {
      if (isDirty(s) && !(await ctx.confirm('Your unsaved changes to this section will be lost.', 'Load', 'Load the saved version?'))) return;
      const rows = await ctx.api<ContentRow[]>('GET', '/content');
      adopt(rows.find((r) => r.id === sec.id) ?? null);
      ctx.say('Loaded the saved version.', 'ok');
      s.nav.focus();
    }), '', 'btn');
    const frame = h('iframe', { title: `Preview of ${sec.label}`, sandbox: '', class: 'cnt-frame', hidden: true });
    const preview = button('Preview', act(async () => {
      tell('Building the preview...');
      const r = await ctx.api<{ html: string }>('POST', '/content/preview', { ...(await payload(form.get())), id: sec.id });
      const { previewDoc } = await import('./content-preview.ts');
      frame.srcdoc = previewDoc(r.html, sec);
      frame.hidden = false;
      preview.textContent = 'Update preview';
      frame.scrollIntoView({ block: 'nearest' });
      tell('Preview is ready below the form. Nothing is saved yet.', 'ok');
    }), '', 'btn');
    const bar = h('div', { class: 'cnt-bar' }, save, preview, reset, reload, msg);
    reset.hidden = !s.row?.data;
    reload.hidden = true;
    const info = h('p', { class: 'hint' }, infoText());

    // ---------- history ----------
    const revs = h('ol', { class: 'rlist' });
    const diffBox = h('div', { class: 'revview', hidden: true });
    const readable = (v: Value) => `${JSON.stringify(v.data, null, 2)}${sec.kind === 'project' ? `\n\n${v.markdown}` : ''}`;
    async function history() {
      const rows = s.row ? await ctx.api<ContentRevision[]>('GET', `/content/${sec.id}/revisions`).catch(() => null) : [];
      if (!rows) return revs.replaceChildren(h('li', {}, 'The history could not be loaded.'));
      const ACTION: Record<string, string> = { update: 'saved', reset: 'reset to original', restore: 'restored' };
      revs.replaceChildren(
        ...rows.map((r, i) => {
          const name = `version ${r.version}`;
          const li = h('li', {}, h('span', { class: 'rtext' }, `v${r.version} ${ACTION[r.action] ?? r.action}, ${new Date(r.created_at).toLocaleString()}`), button('View', act(() => show(r)), `View ${name}`));
          if (i > 0) li.append(button('Restore', act(() => restore(r)), `Restore ${name}`));
          return li;
        }),
      );
      if (!rows.length) revs.append(h('li', {}, 'Nothing saved yet.'));
    }
    async function show(r: ContentRevision) {
      const { snapshot: v } = await ctx.api<{ snapshot: { data: unknown; markdown: string | null } }>('GET', `/content/revisions/${r.id}`);
      const old = v.data ? { data: v.data, markdown: v.markdown ?? sec.original.markdown } : sec.original;
      const diff = await lineDiff(readable(old), readable(form.get()));
      diffBox.replaceChildren(
        h('h4', {}, `Version ${r.version}`),
        h('p', { class: 'hint' }, 'From that version to the form now: lines marked + are new, lines marked - are gone.'),
        h('ol', { class: 'diff', tabindex: '0', 'aria-label': 'Line changes' }, ...diff.map((d) => h('li', { class: `d-${d.op}` }, h('span', { class: 'dm' }, d.op === 'add' ? '+' : d.op === 'del' ? '-' : ''), h('span', {}, d.text)))),
      );
      diffBox.hidden = false;
    }
    async function restore(r: ContentRevision) {
      const lose = isDirty(s) ? ' Your unsaved changes to it will be lost.' : '';
      if (!(await ctx.confirm(`Version ${r.version} of "${sec.label}" goes live again, as a new version.${lose}`, 'Restore', 'Restore this version?'))) return;
      adopt(await ctx.api<ContentRow>('POST', `/content/revisions/${r.id}/restore`));
      ctx.say(`Restored version ${r.version} of ${sec.label}.`, 'ok');
      s.nav.focus();
    }

    el.addEventListener('input', changed);
    el.append(h('h3', { id: `content-h-${sec.id}` }, sec.label), info, bar, form.el, frame, h('h3', { class: 'cnt-hh' }, 'History'), revs, diffBox);
    view.base = JSON.stringify(form.get());
    void history();
    return view;
  }

  for (const s of states) {
    s.nav.addEventListener('click', () => open(s));
    drawNav(s);
  }
  await load().catch((e) => {
    ctx.say(ctx.describe(e, ERRORS), 'err');
    throw e; // the registry shows its Retry
  });
  open(states[0]);
  return { isDirty: () => states.some(isDirty), onShow: () => void load().catch((e) => ctx.say(ctx.describe(e, ERRORS), 'err')) };
}

// ---------- forms ----------
const group = (...fs: { el: HTMLElement }[]) => h('div', { class: 'cnt-form' }, ...fs.map((f) => f.el));

function formFor(sec: Section, v: Value, changed: () => void, ctx: TabContext): Field<Value> {
  const only = (el: HTMLElement, data: () => unknown): Field<Value> => ({ el, get: () => ({ data: data(), markdown: '' }) });
  switch (sec.kind) {
    case 'subtitle': {
      const f = text('Subtitle', (v.data as SubtitleData).subtitle, { max: 200, hint: 'Under your name at the top. Search engines and link previews show it too.' });
      return only(group(f), () => ({ subtitle: f.get() }));
    }
    case 'about': {
      const d = v.data as AboutData;
      const ps = list({ legend: 'Paragraphs', name: 'paragraph', values: d.about, max: 12, blank: () => '', changed, item: (p) => text('Text', p, { rows: 6, max: 3000 }) });
      const caption = text('Photo caption', d.photo.caption, { max: 120 });
      const alt = text('Photo description', d.photo.alt, { max: 300, hint: 'Read aloud by screen readers instead of the photo.' });
      return only(group(ps, caption, alt), () => ({ about: ps.get(), photo: { alt: alt.get(), caption: caption.get() } }));
    }
    case 'handles': {
      const ls = list({
        legend: 'Links', name: 'link', values: (v.data as HandlesData).handles, max: 8, blank: () => ({ label: '', display: '', href: '' }), changed,
        item: (x) => {
          const label = text('Name', x.label, { max: 14 });
          const display = text('Text shown', x.display, { max: 80 });
          const href = text('Address', x.href, { max: 2000, hint: 'https://... or mailto:name@example.com' });
          return { el: group(label, display, href), get: () => ({ label: label.get(), display: display.get(), href: href.get() }) };
        },
      });
      return only(h('div', {}, ls.el, h('p', { class: 'hint' }, 'Up to 8 links. The page draws them as a small network that adjusts to the number of links. The preview lists them as text.')), () => ({ handles: ls.get() }));
    }
    case 'skills': {
      const gs = list({
        legend: 'Folders of the terminal', name: 'folder', values: (v.data as SkillsData).groups, max: 12, blank: () => ({ folder: '', items: [] as string[] }), changed,
        item: (x) => {
          const folder = text('Folder name', x.folder, { max: 20, hint: 'No spaces. Visitors type it: ls skills/name' });
          const items = textLines('Skills, one per line', x.items, { rows: 5 });
          return { el: group(folder, items), get: () => ({ folder: folder.get(), items: items.get() }) };
        },
      });
      return only(gs.el, () => ({ groups: gs.get() }));
    }
    case 'order': {
      const all = sections.filter((s) => s.kind === 'project').map((s) => s.slug!);
      const saved = (v.data as OrderData).slugs.filter((s) => all.includes(s));
      const ps = list({ legend: 'Order on the page', name: 'project', values: [...saved, ...all.filter((s) => !saved.includes(s))], changed, item: (slug) => ({ el: h('p', { class: 'cnt-name' }, sections.find((s) => s.slug === slug)!.label), get: () => slug }) });
      return only(h('div', {}, h('p', { class: 'hint' }, 'The first three show at once, the others after "show more projects". The number on a card is a field of the project itself.'), ps.el), () => ({ slugs: ps.get() }));
    }
    case 'project':
      return projectForm(sec, v, changed, ctx);
  }
}

function projectForm(sec: Section, v: Value, changed: () => void, ctx: TabContext): Field<Value> {
  const d = v.data as ProjectData;
  const title = text('Project title', d.title, { max: 120 });
  const num = text('Number', d.num, { max: 8 });
  const meta = text('Label', d.meta, { max: 60, hint: 'Small text at the top right of the card, for example a date.' });
  const summary = text('Summary', d.summary, { rows: 3, max: 600 });
  const result = text('Result', d.result, { max: 160 });
  const tags = text('Tags (comma separated)', d.tags.join(', '));
  const link = (k: 'repo' | 'report' | 'presentation' | 'demo' | 'live', label: string) => ({ k, f: text(label, d[k] ?? '', { max: 2000 }) });
  const links = [link('repo', 'GitHub repo'), link('report', 'Report'), link('presentation', 'Presentation'), link('demo', 'Demo video'), link('live', 'Live site')];
  const highlights = textLines('Highlights, one per line', d.highlights, { rows: 5, hint: 'Shown on the card of a project without a case study.' });
  const study = text('Case study (Markdown)', v.markdown, { rows: 18, multiline: true, max: 100_000, hint: 'Opens in the panel of the project. Headings start with ##. An image on its own line: ![what it shows](/address.webp "caption"). Leave it empty for a project without a panel.' });
  study.input.classList.add('cnt-md');

  const gallery = list({
    legend: 'Images', name: 'image', values: d.gallery, max: 24, blank: () => ({ src: '', alt: '', width: 800, height: 600 }), changed,
    item: (g) => {
      const src = text('Address', g.src, { max: 2000 });
      const alt = text('Description', g.alt, { max: 600 });
      const width = text('Width', String(g.width));
      const height = text('Height', String(g.height));
      const file = h('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': 'Image file' });
      const up = button('Upload a file', () => {
        if (alt.get()) return file.click();
        ctx.say('Write the description of the image first, then upload it.', 'err');
        alt.input.focus();
      });
      file.addEventListener('change', async () => {
        const f = file.files?.[0];
        file.value = '';
        if (!f) return;
        up.disabled = true;
        ctx.say('Uploading the image...');
        try {
          const r = await resizeToWebp(f);
          const form = new FormData();
          form.set('file', new File([r.blob], 'image.webp', { type: 'image/webp' }));
          form.set('slug', `site-${sec.slug}`.slice(0, 80));
          form.set('alt', alt.get().slice(0, 300));
          form.set('width', String(r.width));
          form.set('height', String(r.height));
          const a = await ctx.upload(form);
          src.input.value = a.url;
          width.input.value = String(a.width);
          height.input.value = String(a.height);
          changed();
          ctx.say('Image uploaded. Save the project to keep it.', 'ok');
        } catch (e) {
          ctx.say(e instanceof ApiError ? ctx.describe(e, ERRORS) : (e as Error).message, 'err');
        } finally {
          up.disabled = false;
          up.focus();
        }
      });
      const insert = button('Put into the case study', () => {
        if (!src.get() || !alt.get()) return ctx.say('The image needs an address and a description first.', 'err');
        const ta = study.input as HTMLTextAreaElement;
        const at = ta.selectionEnd;
        const md = `![${alt.get().replace(/[\[\]\\]/g, '\\$&')}](${src.get()} "caption")`;
        ta.setRangeText(`${at > 0 ? '\n\n' : ''}${md}\n\n`, at, at, 'end');
        ta.focus();
        changed();
      });
      return {
        el: group(src, alt, { el: h('div', { class: 'cnt-two' }, width.el, height.el) }, { el: h('div', { class: 'row' }, up, insert, file) }),
        get: () => ({ src: src.get(), alt: alt.get(), width: Number(width.get()), height: Number(height.get()) }),
      };
    },
  });
  const galleryHint = h('p', { class: 'hint' }, 'Shown on the card of a project without a case study. For a case study they only give the size of its images, so list them here too.');

  return {
    el: group(
      title, { el: h('div', { class: 'cnt-two' }, num.el, meta.el) }, summary, result, tags,
      { el: h('fieldset', {}, h('legend', {}, 'Links'), h('p', { class: 'hint' }, 'https://... or a file of this site such as /projects/report.pdf. Empty ones are not shown.'), ...links.map((l) => l.f.el)) },
      highlights, study, gallery, { el: galleryHint },
    ),
    get: () => ({
      markdown: study.get(),
      data: {
        num: num.get(), meta: meta.get(), title: title.get(), summary: summary.get(), result: result.get(),
        tags: tags.get().split(',').map((t) => t.trim()).filter(Boolean),
        ...Object.fromEntries(links.map((l) => [l.k, l.f.get()]).filter(([, x]) => x)),
        highlights: highlights.get(), gallery: gallery.get(),
      } satisfies ProjectData,
    }),
  };
}
