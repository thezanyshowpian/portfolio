// The Comments tab: the review queue, replies and the open/closed switches. Everything from readers is written with
// textContent (append of strings), never as markup.
export { default as css } from './comments.css?inline'; // injected by registry.ts (Astro drops CSS of lazy chunks)
import type { Action, AdminComment, CommentStatus, Counts } from '../../server/comments.ts';
import type { ActionResult, CommentSettings } from '../../server/comments-admin.ts';
import type { TabContext, TabHandle } from './types.ts';
import { waiting } from './comments.meta.ts';
import { ApiError } from '../api.ts';
import { explain } from '../errors.ts';
import { markField } from '../field-errors.ts';
import { refocus } from '../focus.ts';

type List = { items: AdminComment[]; counts: Counts; page: number; pages: number };

const FILTERS: [CommentStatus, string][] = [['pending', 'Pending'], ['approved', 'Approved'], ['spam', 'Spam'], ['trash', 'Trash']];
const LABEL: Record<Action, string> = { approve: 'Approve', spam: 'Spam', trash: 'Trash', restore: 'Restore', delete: 'Delete forever' };
const ACTIONS: Record<CommentStatus, Action[]> = {
  pending: ['approve', 'spam', 'trash'],
  approved: ['spam', 'trash'],
  spam: ['approve', 'restore', 'trash', 'delete'],
  trash: ['restore', 'spam', 'delete'],
};
const ERRORS: Record<string, string> = {
  version_conflict: 'That comment was changed somewhere else. The list is reloaded; check it and try again.',
  not_allowed: 'That is not possible for this comment any more. The list is reloaded.',
  server_error: 'The server could not do that. Check that database migration 0009 has been applied, then try again.',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}
const button = (label: string, onClick: () => void, props: Record<string, string> = {}) => {
  const b = el('button', { type: 'button', class: 'btn small', ...props }, label);
  b.addEventListener('click', onClick);
  return b;
};
const checkbox = (label: string, checked: boolean, onChange: (on: boolean) => void, props: Record<string, string> = {}) => {
  const input = el('input', { type: 'checkbox', ...props });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return el('label', { class: 'ccheck' }, input, label);
};
const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function mount(container: HTMLElement, ctx: TabContext): TabHandle {
  let status: CommentStatus = 'pending';
  let page = 1;
  let data: List | null = null;
  let busy = false;
  let loads = 0;
  const selected = new Set<number>();
  /** Unsent replies and edits by comment id; kept across reloads of the list. */
  const drafts = new Map<number, { kind: 'reply' | 'edit'; text: string }>();

  const siteBox = el('div');
  const postList = el('ul', { class: 'cposts' });
  const perPost = el('details', {}, el('summary', {}, 'Close comments on single posts'), postList);
  const filters = el('div', { class: 'cbar cfilter', role: 'group', 'aria-label': 'Show comments' });
  const bulk = el('div', { class: 'cbar', id: 'comments-bulk' });
  const list = el('div', { id: 'comments-list', tabindex: '-1', role: 'region', 'aria-label': 'Comment list' });
  const pager = el('div', { class: 'cbar' });
  container.append(el('div', { class: 'chead' }, el('h2', {}, 'Comments'), button('Refresh', () => void refresh(), { id: 'comments-refresh' })), siteBox, perPost, filters, bulk, list, pager);
  list.append(el('p', { class: 'cempty' }, 'Loading...'));

  const fail = (e: unknown) => ctx.say(ctx.describe(e, ERRORS), 'err');

  /** Another filter or page: the old rows must not stay usable while the new ones load. */
  function show(next: CommentStatus, at: number) {
    status = next;
    page = at;
    selected.clear();
    for (const b of filters.children) b.setAttribute('aria-pressed', String(b.id === `comments-filter-${next}`));
    bulk.replaceChildren();
    pager.replaceChildren();
    list.replaceChildren(el('p', { class: 'cempty' }, 'Loading...'));
    return load();
  }

  async function load() {
    const n = ++loads;
    try {
      const d = await ctx.api<List>('GET', `/comments?status=${status}&page=${page}`);
      if (n !== loads) return;
      if (page > d.pages) {
        page = d.pages;
        return await load();
      }
      data = d;
      for (const id of selected) if (!d.items.some((c) => c.id === id)) selected.delete(id);
      ctx.badge(waiting(d.counts.pending, d.counts.spam));
      render();
    } catch (e) {
      if (n !== loads) return;
      list.replaceChildren(el('p', { class: 'cempty' }, 'The comments could not be loaded. Press Refresh to try again.'));
      fail(e);
    }
  }

  async function loadSettings() {
    try {
      const s = await ctx.api<CommentSettings>('GET', '/comments/settings');
      siteBox.replaceChildren(
        checkbox('Accept new comments on the whole site', s.enabled, (enabled) => void save('/comments/settings', { enabled }, enabled ? 'Comments are open.' : 'Comments are closed on the whole site.'), { id: 'comments-enabled' }),
      );
      postList.replaceChildren(
        ...s.posts.map((p) =>
          el('li', {}, el('span', {}, `${p.title} (${p.comments})`), checkbox('Closed', p.closed, (closed) => void save(`/comments/posts/${p.id}`, { closed }, `Comments ${closed ? 'closed' : 'open'} on "${p.title}".`), { 'aria-label': `Close comments on ${p.title}` })),
        ),
      );
      if (!s.posts.length) postList.replaceChildren(el('li', {}, 'No published posts yet.'));
    } catch (e) {
      fail(e);
    }
  }

  async function save(path: string, body: unknown, done: string) {
    try {
      await ctx.api('PUT', path, body);
      ctx.say(done, 'ok');
    } catch (e) {
      fail(e);
      await loadSettings(); // show what is really stored
    }
  }

  const refresh = () => Promise.all([load(), loadSettings()]);

  /** `draft` is the id of the reply box the work sends, so that an error about its text can be shown on it. */
  async function run(work: () => Promise<string>, draft?: number) {
    if (busy) return;
    busy = true;
    let wrong = '';
    try {
      ctx.say(await work(), 'ok');
    } catch (e) {
      const p = draft !== undefined && e instanceof ApiError ? explain('comment', e.code, e.detail) : null;
      if (p) ctx.say((wrong = `Your reply ${p.says}`), 'err');
      else fail(e);
    }
    await load();
    busy = false;
    // the boxes were drawn again by load()
    const box = wrong ? document.getElementById(`comments-draft-${draft}`) : null;
    if (box) markField(box, wrong);
    else list.focus({ preventScroll: true }); // the button that was used is gone
  }

  async function act(action: Action, items: AdminComment[]) {
    if (!items.length) return ctx.say('Select at least one comment first.', 'err');
    const many = items.length > 1;
    if (action === 'delete' && !(await ctx.confirm(`Delete ${many ? `these ${items.length} comments` : 'this comment'} forever? Any replies go too. This cannot be undone.`, 'Delete forever'))) return;
    await run(async () => {
      const pairs = items.map((c) => ({ id: c.id, expected_version: c.version }));
      if (!many) {
        await ctx.api('POST', `/comments/${pairs[0].id}/${action}`, { expected_version: pairs[0].expected_version });
        return `${LABEL[action]}: done.`;
      }
      const r = await ctx.api<ActionResult>('POST', '/comments/bulk', { action, items: pairs });
      selected.clear();
      return `${LABEL[action]}: ${r.done.length} done${r.failed.length ? `, ${r.failed.length} not changed (they were changed elsewhere)` : ''}.`;
    });
  }

  function editor(c: AdminComment): HTMLElement | null {
    const d = drafts.get(c.id);
    if (!d) return null;
    const label = d.kind === 'reply' ? `Your reply to ${c.name}` : 'Edit your reply';
    const text = el('textarea', { id: `comments-draft-${c.id}`, 'aria-label': label, maxlength: '4000', dir: 'auto' });
    text.value = d.text;
    text.addEventListener('input', () => { d.text = text.value; });
    const send = () =>
      void run(async () => {
        const body = { body: d.text, expected_version: c.version };
        await (d.kind === 'reply' ? ctx.api('POST', `/comments/${c.id}/reply`, body) : ctx.api('PUT', `/comments/${c.id}`, body));
        drafts.delete(c.id);
        return d.kind === 'reply' ? 'Reply published.' : 'Reply saved.';
      }, c.id);
    return el(
      'div',
      {},
      text,
      el('div', { class: 'cbar' }, button(d.kind === 'reply' ? 'Publish reply' : 'Save reply', send, { class: 'btn small primary' }), button('Cancel', () => {
        drafts.delete(c.id);
        render();
        refocus(() => list.querySelector<HTMLElement>(`[data-id="${c.id}"] button[aria-label^="${d.kind === 'reply' ? 'Reply to' : 'Edit '}"]`), list);
      })),
    );
  }

  function openEditor(c: AdminComment, kind: 'reply' | 'edit') {
    drafts.set(c.id, drafts.get(c.id) ?? { kind, text: kind === 'edit' ? c.body : '' });
    render();
    document.getElementById(`comments-draft-${c.id}`)?.focus();
  }

  function item(c: AdminComment): HTMLElement {
    const by = `comment ${c.id} by ${c.name}`;
    const actions = ACTIONS[c.status].map((a) => button(LABEL[a], () => void act(a, [c]), { 'aria-label': `${LABEL[a]} ${by}` }));
    if (c.author_kind === 'reader' && c.parent_id === null && (c.status === 'pending' || c.status === 'approved')) actions.unshift(button('Reply', () => openEditor(c, 'reply'), { 'aria-label': `Reply to ${by}` }));
    if (c.author_kind === 'owner') actions.unshift(button('Edit', () => openEditor(c, 'edit'), { 'aria-label': `Edit ${by}` }));
    const select = el('input', { type: 'checkbox', 'aria-label': `Select ${by}` });
    select.checked = selected.has(c.id);
    select.addEventListener('change', () => (select.checked ? selected.add(c.id) : selected.delete(c.id)));
    const head = el(
      'div',
      { class: 'cmeta' },
      el('label', { class: 'ccheck' }, select, el('strong', { dir: 'auto' }, el('bdi', {}, c.name))),
      ...(c.author_kind === 'owner' ? [el('span', { class: 'chip' }, 'Author')] : []),
      el('span', {}, when(c.created_at)),
      el('a', { href: `/blog/${encodeURIComponent(c.post_slug)}`, target: '_blank', rel: 'noopener' }, c.post_title),
      ...(c.parent_name === null ? [] : [el('span', {}, 'reply to ', el('bdi', {}, c.parent_name))]),
    );
    const edit = editor(c);
    return el('li', { class: 'citem', 'data-id': String(c.id) }, head, el('p', { class: 'cbody', dir: 'auto' }, c.body), el('div', { class: 'cbar' }, ...actions), ...(edit ? [edit] : []));
  }

  function render() {
    if (!data) return;
    const d = data;
    filters.replaceChildren(
      ...FILTERS.map(([s, label]) =>
        button(`${label} (${d.counts[s]})`, () => void show(s, 1).then(() => document.getElementById(`comments-filter-${s}`)?.focus()), { id: `comments-filter-${s}`, 'aria-pressed': String(s === status) }),
      ),
    );
    const chosen = () => d.items.filter((c) => selected.has(c.id));
    bulk.replaceChildren();
    if (d.items.length) {
      bulk.append(
        checkbox('Select all', d.items.every((c) => selected.has(c.id)), (on) => {
          for (const c of d.items) on ? selected.add(c.id) : selected.delete(c.id);
          render();
          document.getElementById('comments-all')?.focus();
        }, { id: 'comments-all' }),
        ...ACTIONS[status].map((a) => button(`${LABEL[a]} selected`, () => void act(a, chosen()))),
      );
    }
    list.replaceChildren(d.items.length ? el('ul', {}, ...d.items.map(item)) : el('p', { class: 'cempty' }, `No ${status === 'trash' ? 'comments in the trash' : `${status} comments`}.`));
    pager.replaceChildren();
    if (d.pages > 1) {
      const prev = button('Newer', () => void show(status, page - 1).then(() => list.focus()));
      const next = button('Older', () => void show(status, page + 1).then(() => list.focus()));
      prev.disabled = d.page <= 1;
      next.disabled = d.page >= d.pages;
      pager.append(prev, el('span', {}, `Page ${d.page} of ${d.pages}`), next);
    }
  }

  void refresh();
  return {
    isDirty: () => [...drafts.values()].some((d) => d.text.trim() !== ''),
    onShow: () => void refresh(),
  };
}
