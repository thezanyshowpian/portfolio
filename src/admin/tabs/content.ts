// Site content tab: edit the sections of the home page that live in src/content. The files stay the original; what is
// saved here goes on top of them (API: src/server/routes/content.ts). Every section keeps its own form in the page, so
// switching sections or tabs never loses an edit.
export { default as css } from './content.css?inline'; // injected by registry.ts (Astro drops CSS of lazy chunks)
import { projectId, slugFrom, type ContentRevision, type ContentRow, type ProjectFlags } from '../../server/content-types.ts';
import type { AboutData, HandlesData, OrderData, ProjectData, SkillsData, SubtitleData } from '../../server/content-render.ts';
import { ApiError } from '../api.ts';
import { explain, type Problem } from '../errors.ts';
import { clearFields, fieldName, markField } from '../field-errors.ts';
import { resizeToWebp } from '../image.ts';
import { lineDiff } from '../pipeline/index.ts';
import { button, h, list, text, textLines, type Field } from './content-form.ts';
import { resumePane } from './content-resume.ts';
import { addedProject, sections, type Section, type Value } from './content-repo.ts';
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
  slug_taken: 'There is already a project with this name (perhaps under Removed projects). Change the title.',
  r2_unavailable: 'Image storage (R2) is not set up, so uploads are off. You can still type the address of an image.',
};

export async function mount(container: HTMLElement, ctx: TabContext): Promise<TabHandle> {
  const states: State[] = [];
  const isProject = (s: State) => s.sec.kind === 'project';
  const flags = (s: State): ProjectFlags => (s.row?.data ?? {}) as ProjectFlags;
  function addState(sec: Section): State {
    const s: State = { sec, row: null, view: null, nav: h('button', { type: 'button', class: 'btn cnt-nav' }) };
    s.nav.addEventListener('click', () => open(s));
    states.push(s);
    return s;
  }
  /** A project goes by the title that is saved. */
  function setRow(s: State, row: ContentRow | null) {
    s.row = row;
    if (isProject(s)) s.sec.label = (row?.data as ProjectData | null | undefined)?.title || (s.sec.original.data as ProjectData).title || 'New project';
  }
  const pane = h('div', { class: 'cnt-pane' });
  let current: State | null = null;

  const uls = { sections: h('ul', { class: 'cnt-navs' }), projects: h('ul', { class: 'cnt-navs' }), removed: h('ul', { class: 'cnt-navs' }) };
  const removedBox = h('div', { hidden: true }, h('h3', {}, 'Removed projects'), uls.removed);
  const addBtn = button('New project', () => {
    let s = states.find((x) => x.sec.id === 0);
    if (!s) {
      const n = states.filter((x) => isProject(x) && !flags(x).hidden).length + 1;
      s = addState(addedProject(0, null, String(n).padStart(2, '0')));
      drawLists();
    }
    open(s);
    s.view!.el.querySelector<HTMLElement>('input')?.focus();
  }, '', 'btn cnt-add');
  // Not a section: the résumé is a file with its own versions. It shares the pane, one of the two is on screen.
  const resume = resumePane(ctx);
  const resumeNav = h('button', { type: 'button', class: 'btn cnt-nav', id: 'content-nav-resume', click: () => openResume() }, h('span', {}, 'Résumé (PDF)'));
  pane.append(resume.el);
  function openResume() {
    current = null;
    for (const x of states) if (x.view) x.view.el.hidden = true;
    states.forEach(drawNav);
    resumeNav.setAttribute('aria-current', 'true');
    resume.el.hidden = false;
    resume.show();
  }
  function drawLists() {
    const focused = document.activeElement;
    const fill = (ul: HTMLElement, some: State[]) => ul.replaceChildren(...some.map((s) => h('li', {}, s.nav)));
    fill(uls.sections, states.filter((s) => !isProject(s)));
    uls.sections.append(h('li', {}, resumeNav));
    fill(uls.projects, states.filter((s) => isProject(s) && !flags(s).hidden));
    const off = states.filter((s) => isProject(s) && flags(s).hidden);
    fill(uls.removed, off);
    removedBox.hidden = !off.length;
    if (focused instanceof HTMLElement && focused !== document.activeElement && focused.isConnected) focused.focus();
  }
  const intro = h('p', { class: 'hint' }, 'The original texts are files of the site. What you save here replaces them on the home page at once; "Reset to original" goes back.');
  container.append(
    h('h2', {}, 'Site content'),
    intro,
    h('div', { class: 'cnt-layout' }, h('nav', { 'aria-label': 'Sections of the home page' }, h('div', {}, h('h3', {}, 'Sections'), uls.sections), h('div', {}, h('h3', {}, 'Projects'), uls.projects, addBtn), removedBox), pane),
  );

  const isDirty = (s: State) => !!s.view && JSON.stringify(s.view.form.get()) !== s.view.base;
  const saved = (s: State): Value => (s.row?.data ? { data: s.row.data, markdown: s.row.markdown ?? s.sec.original.markdown } : s.sec.original);
  function drawNav(s: State) {
    s.nav.id = `content-nav-${s.sec.slug ?? (isProject(s) ? 'new-project' : s.sec.kind)}`;
    const note = isDirty(s) || !s.sec.id ? 'not saved' : flags(s).hidden ? 'removed' : s.sec.added ? 'added' : s.row?.data ? 'edited' : '';
    s.nav.replaceChildren(h('span', {}, s.sec.label), ...(note ? [h('span', { class: 'chip' }, note)] : []));
    if (s === current) s.nav.setAttribute('aria-current', 'true');
    else s.nav.removeAttribute('aria-current');
  }

  async function load() {
    const rows = await ctx.api<ContentRow[]>('GET', '/content');
    for (const r of rows) if (r.kind === 'project' && (r.data as ProjectFlags | null)?.added && !states.some((s) => s.sec.id === r.id)) addState(addedProject(r.id, r.slug));
    for (const s of states) {
      const row = rows.find((r) => r.id === s.sec.id) ?? null;
      // an open section with unsaved text keeps its version: saving then reports the conflict
      if (isDirty(s)) continue;
      const changed = row?.version !== s.row?.version;
      setRow(s, row);
      if (changed && s.view) open(s, true);
      drawNav(s);
    }
    drawLists();
  }

  /** After a project was added, renamed, removed or put back: the lists and the order form follow. */
  function projectsChanged() {
    states.forEach(drawNav);
    drawLists();
    const order = states.find((s) => s.sec.kind === 'order')!;
    if (order.view && !isDirty(order)) open(order, true);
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
      resume.el.hidden = true;
      resumeNav.removeAttribute('aria-current');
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
    const form = formFor(sec, saved(s), changed, ctx, () => states.filter(isProject).filter((x) => x.sec.slug).map((x) => ({ slug: x.sec.slug!, label: x.sec.label, hidden: !!flags(x).hidden })));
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
      clearFields(el);
      try {
        await what();
      } catch (e) {
        fail(e);
        if (e instanceof ApiError && e.code === 'version_conflict') reload.hidden = false;
      } finally {
        view.busy = false;
        el.removeAttribute('aria-busy');
      }
    };
    /** Says what went wrong in plain words and, when it is about a field, names it, marks it and goes there. */
    const fail = (e: unknown) => {
      const own = e instanceof Error && !(e instanceof ApiError) ? (e as Error & { field?: string }) : null;
      const problem: Problem | null = own?.field ? { field: own.field, says: own.message, whole: true } : explain('content', e instanceof ApiError ? e.code : 'invalid', e instanceof ApiError ? e.detail : own?.message);
      const target = problem && fieldOf(el, problem);
      let message = e instanceof ApiError ? ctx.describe(e, ERRORS) : own?.message || ctx.describe(e);
      if (problem) {
        const row = problem.row && target?.closest('[role="group"][aria-label]')?.getAttribute('aria-label');
        const name = target ? fieldName(target).replace(/, one per line| \(comma separated\)| \(Markdown\)/, '') : '';
        message = problem.whole || !target ? problem.says : `${name}${row ? ` (${row})` : ''} ${problem.says}`;
      }
      tell(message, 'err');
      if (target) markField(target, message);
    };
    /** The request body. A case study that still has the original text is left out, so the page keeps the original HTML. */
    const payload = async (v: Value) => {
      const body: Record<string, unknown> = { slug: sec.slug, data: v.data };
      if (!sec.id) Object.assign(body, { create: true, slug: newSlug((v.data as ProjectData).title) });
      if (sec.kind === 'project' && v.markdown !== sec.original.markdown) {
        const { caseStudyHtml } = await import('./content-panel.ts');
        const r = await caseStudyHtml(v.markdown, (v.data as ProjectData).gallery);
        if (r.problem) throw Object.assign(new Error(r.problem), { field: 'study' });
        Object.assign(body, { markdown: v.markdown, html: r.html });
      }
      return body;
    };
    /** The address of a new project comes from its title and never changes afterwards. */
    const newSlug = (title: string) => {
      const slug = slugFrom(title);
      if (!slug) throw Object.assign(new Error('Give the project a title with letters or digits first.'), { field: 'title' });
      let out = slug;
      for (let n = 2; states.some((x) => x.sec.slug === out); n++) out = `${slug}-${n}`;
      return out;
    };
    /** Takes a row the server returned. The form is rebuilt from it unless it already shows (or outran) that text. */
    const adopt = (row: ContentRow | null, sent?: string) => {
      setRow(s, row);
      if (isProject(s)) projectsChanged();
      if (sent !== undefined) {
        view.base = sent;
        changed();
        refresh();
        void history();
      } else open(s, true);
    };
    const infoText = () => (!sec.id ? 'A new project. It goes on the home page when you save it, after the other projects.' : flags(s).hidden ? 'Not on the site. The text and history are kept; "Put back" shows it again.' : s.row?.data ? `${sec.added ? 'Added here' : 'Edited'}, version ${s.row.version}, saved ${new Date(s.row.updated_at).toLocaleString()}.` : 'The original text is live.');

    const save = button('Save', act(async () => {
      const v = form.get();
      const sent = JSON.stringify(v);
      tell('Saving...');
      const body = await payload(v);
      const row = await ctx.api<ContentRow>('PUT', `/content/${sec.id || projectId(body.slug as string)}`, { ...body, expected_version: s.row?.version ?? 0 });
      if (!sec.id) Object.assign(sec, { id: row.id, slug: row.slug });
      adopt(row, sent);
      tell(flags(s).hidden ? `Saved. ${sec.label} is still off the site.` : `Saved. ${sec.label} is live on the home page.`, 'ok');
    }), '', 'btn primary');
    const reset = button('Reset to original', act(async () => {
      if (!(await ctx.confirm(`"${sec.label}" goes back to the original text of the site. The edited versions stay in its history.${isDirty(s) ? ' Your unsaved changes to it will be lost.' : ''}`, 'Reset', 'Reset to original?'))) return;
      const row = await ctx.api<ContentRow>('POST', `/content/${sec.id}/reset`, { expected_version: s.row?.version ?? 0 });
      adopt(row);
      ctx.say(`${sec.label} shows the original text again.`, 'ok');
      s.nav.focus();
    }), '', 'btn');
    const remove = button('Remove from site', act(async () => {
      if (!(await ctx.confirm(`"${sec.label}" disappears from the home page at once. Its text and history are kept under "Removed projects", so you can put it back.${isDirty(s) ? ' Unsaved changes stay in this form.' : ''}`, 'Remove', 'Remove this project?'))) return;
      const row = await ctx.api<ContentRow>('POST', `/content/${sec.id}/remove`, { expected_version: s.row?.version ?? 0, slug: sec.slug, data: s.row?.data ? undefined : sec.original.data });
      adopt(row, view.base);
      tell(`${sec.label} is off the site.`, 'ok');
      s.nav.focus();
    }), '', 'btn danger');
    const putBack = button('Put back', act(async () => {
      adopt(await ctx.api<ContentRow>('POST', `/content/${sec.id}/show`, { expected_version: s.row!.version }), view.base);
      tell(`${sec.label} is on the site again.`, 'ok');
      s.nav.focus();
    }), '', 'btn');
    const discard = button('Discard', act(async () => {
      if (isDirty(s) && !(await ctx.confirm('The text of this new project will be lost.', 'Discard', 'Discard the new project?'))) return;
      states.splice(states.indexOf(s), 1);
      el.remove();
      projectsChanged();
      open(states[0]);
      ctx.say('Discarded the new project.', 'ok');
      addBtn.focus();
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
      const body = await payload(form.get());
      body.id = sec.id || projectId(body.slug as string);
      const r = await ctx.api<{ html: string }>('POST', '/content/preview', body);
      const { previewDoc } = await import('./content-preview.ts');
      frame.srcdoc = previewDoc(r.html, { ...sec, slug: body.slug as string | null });
      frame.hidden = false;
      preview.textContent = 'Update preview';
      frame.scrollIntoView({ block: 'nearest' });
      tell('Preview is ready below the form. Nothing is saved yet.', 'ok');
    }), '', 'btn');
    const bar = h('div', { class: 'cnt-bar' }, save, preview, putBack, reset, remove, discard, reload, msg);
    const title = h('h3', { id: `content-h-${sec.id}` });
    reload.hidden = true;
    const info = h('p', { class: 'hint' });
    function refresh() {
      title.textContent = sec.label;
      info.textContent = infoText();
      reset.hidden = !s.row?.data || !!sec.added;
      remove.hidden = sec.kind !== 'project' || !sec.id || !!flags(s).hidden;
      putBack.hidden = !flags(s).hidden;
      discard.hidden = !!sec.id;
    }
    refresh();

    // ---------- history ----------
    const revs = h('ol', { class: 'rlist' });
    const diffBox = h('div', { class: 'revview', hidden: true });
    const readable = (v: Value) => `${JSON.stringify(v.data, null, 2)}${sec.kind === 'project' ? `\n\n${v.markdown}` : ''}`;
    async function history() {
      const rows = s.row ? await ctx.api<ContentRevision[]>('GET', `/content/${sec.id}/revisions`).catch(() => null) : [];
      if (!rows) return revs.replaceChildren(h('li', {}, 'The history could not be loaded.'));
      const ACTION: Record<string, string> = { update: 'saved', reset: 'reset to original', restore: 'restored', add: 'added', remove: 'removed from the site', show: 'put back' };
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
    el.append(title, info, bar, form.el, frame, h('h3', { class: 'cnt-hh' }, 'History'), revs, diffBox);
    view.base = JSON.stringify(form.get());
    void history();
    return view;
  }

  for (const sec of sections) drawNav(addState({ ...sec }));
  drawLists();
  await load().catch((e) => {
    ctx.say(ctx.describe(e, ERRORS), 'err');
    throw e; // the registry shows its Retry
  });
  if (resume.el.hidden) open(states[0]); // unless the résumé was opened while the sections were loading
  return {
    isDirty: () => states.some(isDirty),
    onShow: () => {
      if (!resume.el.hidden) resume.show();
      void load().catch((e) => ctx.say(ctx.describe(e, ERRORS), 'err'));
    },
  };
}

/** The control a problem is about, looked up in the form as it is now (entries can have been moved). */
function fieldOf(root: HTMLElement, p: Problem): HTMLElement | null {
  let scope: Element = root;
  if (p.row) {
    const { list: name, index, value, last } = p.row;
    const entries = [...root.querySelectorAll(`[role="group"][aria-label^="${name} "]`)];
    if (value !== undefined) {
      const named = entries.filter((x) => x.querySelector<HTMLInputElement>('[data-field="folder"]')?.value.trim() === value);
      scope = named[last ? named.length - 1 : 0] ?? root;
    } else if (index !== undefined) scope = entries[index] ?? root;
    // a count that is wrong: point at the Add button
    else return [...root.querySelectorAll('button')].find((b) => b.textContent === `Add ${name}`) ?? null;
  }
  return p.field ? scope.querySelector<HTMLElement>(`[data-field="${p.field}"]`) : null;
}

// ---------- forms ----------
const group = (...fs: { el: HTMLElement }[]) => h('div', { class: 'cnt-form' }, ...fs.map((f) => f.el));

function formFor(sec: Section, v: Value, changed: () => void, ctx: TabContext, projects: () => { slug: string; label: string; hidden: boolean }[]): Field<Value> {
  const only = (el: HTMLElement, data: () => unknown): Field<Value> => ({ el, get: () => ({ data: data(), markdown: '' }) });
  switch (sec.kind) {
    case 'subtitle': {
      const d = v.data as SubtitleData & { intro?: string };
      const f = text('Subtitle', d.subtitle, { key: 'subtitle', max: 200, hint: 'Under your name at the top. Search engines and link previews show it too.' });
      const intro = text('Intro line', d.intro ?? '', { key: 'intro', max: 120, hint: 'Optional, plain text, at most 120 characters. Shown on its own line under the text above. Leave it empty to show nothing.' });
      // an empty intro is left out, as the server stores it
      return only(group(f, intro), () => ({ subtitle: f.get(), ...(intro.get() ? { intro: intro.get() } : {}) }));
    }
    case 'about': {
      const d = v.data as AboutData;
      const ps = list({ legend: 'Paragraphs', name: 'paragraph', values: d.about, max: 12, blank: () => '', changed, item: (p) => text('Text', p, { key: 'paragraph', rows: 6, max: 3000 }) });
      const caption = text('Photo caption', d.photo.caption, { key: 'caption', max: 120 });
      const alt = text('Photo description', d.photo.alt, { key: 'alt', max: 300, hint: 'Read aloud by screen readers instead of the photo.' });
      return only(group(ps, caption, alt), () => ({ about: ps.get(), photo: { alt: alt.get(), caption: caption.get() } }));
    }
    case 'handles': {
      const ls = list({
        legend: 'Links', name: 'link', values: (v.data as HandlesData).handles, max: 8, blank: () => ({ label: '', display: '', href: '' }), changed,
        item: (x) => {
          const label = text('Name', x.label, { key: 'label', max: 14 });
          const display = text('Text shown', x.display, { key: 'display', max: 80 });
          const href = text('Address', x.href, { key: 'href', max: 2000, hint: 'https://... or mailto:name@example.com' });
          return { el: group(label, display, href), get: () => ({ label: label.get(), display: display.get(), href: href.get() }) };
        },
      });
      return only(h('div', {}, ls.el, h('p', { class: 'hint' }, 'Up to 8 links. The page draws them as a small network that adjusts to the number of links. The preview lists them as text.')), () => ({ handles: ls.get() }));
    }
    case 'skills': {
      const gs = list({
        legend: 'Folders of the terminal', name: 'folder', values: (v.data as SkillsData).groups, max: 12, blank: () => ({ folder: '', items: [] as string[] }), changed,
        item: (x) => {
          const folder = text('Folder name', x.folder, { key: 'folder', max: 20, hint: 'No spaces. Visitors type it: ls skills/name' });
          const items = textLines('Skills, one per line', x.items, { key: 'items', rows: 5 });
          return { el: group(folder, items), get: () => ({ folder: folder.get(), items: items.get() }) };
        },
      });
      return only(gs.el, () => ({ groups: gs.get() }));
    }
    case 'order': {
      const known = projects();
      const all = known.filter((p) => !p.hidden).map((p) => p.slug);
      const off = known.filter((p) => p.hidden).map((p) => p.slug);
      const saved = (v.data as OrderData).slugs.filter((s) => all.includes(s));
      const ps = list({ legend: 'Order on the page', name: 'project', values: [...saved, ...all.filter((s) => !saved.includes(s))], changed, item: (slug) => ({ el: h('p', { class: 'cnt-name' }, known.find((p) => p.slug === slug)!.label), get: () => slug }) });
      return only(h('div', {}, h('p', { class: 'hint' }, 'The first three show at once, the others after "show more projects". Cards are numbered by their place in this order.'), ps.el), () => ({ slugs: [...ps.get(), ...off] })); // removed ones too: put back, they come after the others
    }
    case 'project':
      return projectForm(sec, v, changed, ctx);
  }
}

function projectForm(sec: Section, v: Value, changed: () => void, ctx: TabContext): Field<Value> {
  const d = v.data as ProjectData;
  const title = text('Project title', d.title, { key: 'title', max: 120 });
  const meta = text('Label', d.meta, { key: 'meta', max: 60, hint: 'Small text at the top right of the card, for example a date.' });
  const summary = text('Summary', d.summary, { key: 'summary', rows: 3, max: 600 });
  const result = text('Result', d.result, { key: 'result', max: 160 });
  const tags = text('Tags (comma separated)', d.tags.join(', '), { key: 'tags' });
  const link = (k: 'repo' | 'report' | 'presentation' | 'demo' | 'live', label: string) => ({ k, f: text(label, d[k] ?? '', { key: k, max: 2000 }) });
  const links = [link('repo', 'GitHub repo'), link('report', 'Report'), link('presentation', 'Presentation'), link('demo', 'Demo video'), link('live', 'Live site')];
  const highlights = textLines('Highlights, one per line', d.highlights, { key: 'highlights', rows: 5, hint: 'Shown on the card of a project without a case study.' });
  const study = text('Case study (Markdown)', v.markdown, { key: 'study', rows: 18, multiline: true, max: 100_000, hint: 'Opens in the panel of the project. Headings start with ##. An image on its own line: ![what it shows](/address.webp "caption"). Leave it empty for a project without a panel.' });
  study.input.classList.add('cnt-md');

  const gallery = list({
    legend: 'Images', name: 'image', values: d.gallery, max: 24, blank: () => ({ src: '', alt: '', width: 800, height: 600 }), changed,
    item: (g) => {
      const src = text('Address', g.src, { key: 'src', max: 2000 });
      const alt = text('Description', g.alt, { key: 'alt', max: 600 });
      const width = text('Width', String(g.width), { key: 'width' });
      const height = text('Height', String(g.height), { key: 'height' });
      const file = h('input', { type: 'file', accept: 'image/*', hidden: true, 'aria-label': 'Image file' });
      const up = button('Upload a file', () => {
        if (alt.get()) return file.click();
        ctx.say('Write the description of the image first, then upload it.', 'err');
        markField(alt.input, 'Write the description of the image first, then upload it.');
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
          form.set('slug', `site-${sec.slug ?? 'new-project'}`.slice(0, 80));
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
        if (!src.get() || !alt.get()) {
          markField(src.get() ? alt.input : src.input, 'The image needs an address and a description first.');
          return ctx.say('The image needs an address and a description first.', 'err');
        }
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
      title, meta, summary, result, tags,
      { el: h('fieldset', {}, h('legend', {}, 'Links'), h('p', { class: 'hint' }, 'https://... or a file of this site such as /projects/report.pdf. Empty ones are not shown.'), ...links.map((l) => l.f.el)) },
      highlights, study, gallery, { el: galleryHint },
    ),
    get: () => ({
      markdown: study.get(),
      data: {
        // not editable: cards are numbered by their place in the order
        num: d.num, meta: meta.get(), title: title.get(), summary: summary.get(), result: result.get(),
        tags: tags.get().split(',').map((t) => t.trim()).filter(Boolean),
        ...Object.fromEntries(links.map((l) => [l.k, l.f.get()]).filter(([, x]) => x)),
        highlights: highlights.get(), gallery: gallery.get(),
      } satisfies ProjectData,
    }),
  };
}
