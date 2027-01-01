// The extra admin tabs (between Posts and Audit): buttons, containers, lazy mounting. Each tab
// is switched on in its own <name>.meta.ts.
import comments from './comments.meta.ts';
import content from './content.meta.ts';
import dashboard from './dashboard.meta.ts';
import docs from './docs.meta.ts';
import type { TabContext, TabHandle, TabMeta, TabModule } from './types.ts';

const ALL: { id: string; meta: TabMeta; load: () => Promise<TabModule> }[] = [
  { id: 'docs', meta: docs, load: () => import('./docs.ts') },
  { id: 'content', meta: content, load: () => import('./content.ts') },
  { id: 'comments', meta: comments, load: () => import('./comments.ts') },
  { id: 'dashboard', meta: dashboard, load: () => import('./dashboard.ts') },
];

/** Creates the buttons (before `beforeBtn`) and hidden containers of every visible tab. */
export function createTabs(o: { nav: HTMLElement; beforeBtn: HTMLElement; main: HTMLElement; ctx: Omit<TabContext, 'badge'>; onSelect(id: string): void }) {
  const reveal = (new URLSearchParams(location.search).get('tabs') ?? '').split(',');
  const tabs = ALL.filter((t) => t.meta.ready || reveal.includes('all') || reveal.includes(t.id)).map((t) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = `tab-${t.id}`;
    button.textContent = t.meta.label;
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => o.onSelect(t.id));
    o.nav.insertBefore(button, o.beforeBtn);
    const view = document.createElement('section');
    view.id = `view-${t.id}`;
    view.className = 'tabview';
    view.setAttribute('aria-label', t.meta.label);
    view.hidden = true;
    o.main.append(view);
    const badge = (n: number | string | null) => { button.textContent = n ? `${t.meta.label} (${n})` : t.meta.label; };
    void t.meta.badge?.(o.ctx.api).then(badge, () => {});
    return { ...t, button, view, ctx: { ...o.ctx, badge }, handle: null as TabHandle | null, loading: false, failed: false };
  });

  async function open(t: (typeof tabs)[number]) {
    if (t.handle) return t.handle.onShow?.();
    if (t.loading) return;
    t.loading = true;
    const note = document.createElement('p');
    note.textContent = 'Loading...';
    t.view.replaceChildren(note);
    try {
      const mod = await t.load();
      if (mod.css && !document.getElementById(`css-${t.id}`)) {
        const style = document.createElement('style');
        style.id = `css-${t.id}`;
        style.textContent = mod.css;
        document.head.append(style);
      }
      const box = document.createElement('div');
      t.view.replaceChildren(box);
      t.handle = await mod.mount(box, t.ctx);
    } catch (e) {
      console.warn(`tab ${t.id} failed to load`, e);
      note.textContent = 'This tab could not be loaded. Check your connection and retry.';
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn';
      retry.textContent = 'Retry';
      const again = t.failed;
      t.failed = true;
      // A browser may remember a failed module and reject the same import() for good: the second retry reloads the
      // page (the beforeunload guard still asks first if anything is unsaved).
      retry.addEventListener('click', () => (again ? location.reload() : void open(t)));
      t.view.replaceChildren(note, retry);
    } finally {
      t.loading = false;
    }
  }

  return {
    /** Shows the tab with this id and hides the others (any other id hides them all). Nothing is ever unmounted. */
    show(id: string) {
      for (const t of tabs) {
        t.view.hidden = t.id !== id;
        t.button.setAttribute('aria-pressed', String(t.id === id));
        if (t.id === id) void open(t);
      }
    },
    isDirty: () => tabs.some((t) => t.handle?.isDirty()),
  };
}
