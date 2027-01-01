// Admin editor: post list, split Markdown/preview editor, settings, uploads, autosave, import, history, trash, audit.
// The preview is the pipeline's output in a `.post-body` (same stylesheet as the reader), and Save sends exactly that HTML.
import './embed.css';
import { api, upload, uploadWithProgress, describe, ApiError } from './api.ts';
import { resizeToWebp } from './image.ts';
import { createTabs } from './tabs/registry.ts';
import { explain, type Area, type Problem } from './errors.ts';
import { clearField, clearFields, fieldName, markField } from './field-errors.ts';
import { refocus } from './focus.ts';
import { apply, checkEmbedLink, EMBEDS, imageMarkdown, insertBlock, insertEmbed, shortcut, TOOLS, type Action, type EmbedKind, type EmbedOpts, type Sel } from './md-actions.ts';
import { MAX_VIDEO_BYTES, posterFromVideo, probeVideo } from './video.ts';
import { clearDraft, readDraft, writeDraft } from './autosave.ts';
import { importMarkdown, lineDiff, preloadPipeline, renderPost, type AssetInfo, type RenderResult } from './pipeline/index.ts';

type Status = 'draft' | 'published' | 'scheduled';
type AssetRow = { id: number; r2_key: string; width: number; height: number; alt: string };
type Post = {
  id: number; slug: string; title: string; kind: 'post' | 'reference'; status: Status; publish_at: number | null; excerpt: string;
  cover_asset_id: number | null; og_asset_id: number | null; html: string; markdown: string; tags: string[]; ref_url: string | null;
  ref_source: string | null; version: number; authors: number[]; series_name: string | null; series_part: number | null;
  word_count?: number; reading_min?: number; deleted_at: number | null; assets?: AssetRow[];
};
type ListItem = Pick<Post, 'id' | 'slug' | 'title' | 'kind' | 'status' | 'publish_at' | 'version' | 'deleted_at'> & { updated_at: number };
type Rev = { id: number; version: number; action: string; created_at: number };
type Author = { id: number; name: string; social_url: string | null; avatar_url: string | null; post_count: number };
type UploadTarget = { kind: 'inline'; start: number; end: number } | { kind: 'cover' } | { kind: 'og' } | { kind: 'flag'; src: string };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = {
  who: $('who'), status: $('status'), undoRow: $('undoRow'), undoBtn: $<HTMLButtonElement>('undoBtn'), themeBtn: $('themeBtn'),
  tabPosts: $('tabPosts'), tabAudit: $('tabAudit'), viewPosts: $('viewPosts'), viewAudit: $('viewAudit'),
  newBtn: $<HTMLButtonElement>('newBtn'), importBtn: $<HTMLButtonElement>('importBtn'), importFile: $<HTMLInputElement>('importFile'),
  filter: $<HTMLSelectElement>('filter'), postList: $('postList'), listEmpty: $('listEmpty'),
  editor: $('editor'), editH: $('editH'), saveBtn: $<HTMLButtonElement>('saveBtn'), pubBtn: $<HTMLButtonElement>('pubBtn'),
  unpubBtn: $<HTMLButtonElement>('unpubBtn'), reloadBtn: $<HTMLButtonElement>('reloadBtn'), settingsBtn: $<HTMLButtonElement>('settingsBtn'),
  fsBtn: $<HTMLButtonElement>('fsBtn'), trashBar: $('trashBar'), untrashBtn: $<HTMLButtonElement>('untrashBtn'), purgeBtn: $<HTMLButtonElement>('purgeBtn'),
  restoreBar: $('restoreBar'), restoreText: $('restoreText'), restoreBtn: $<HTMLButtonElement>('restoreBtn'), discardBtn: $<HTMLButtonElement>('discardBtn'),
  importFlags: $('importFlags'), flagList: $('flagList'),
  title: $<HTMLInputElement>('fTitle'), toolbar: $('toolbar'), md: $<HTMLTextAreaElement>('fMd'), preview: $('preview'),
  settings: $('settings'), slug: $<HTMLInputElement>('fSlug'), excerpt: $<HTMLTextAreaElement>('fExcerpt'), tags: $<HTMLInputElement>('fTags'),
  fStatus: $<HTMLSelectElement>('fStatus'), whenRow: $('whenRow'), when: $<HTMLInputElement>('fWhen'), pubInfo: $('pubInfo'),
  prevLinkBtn: $<HTMLButtonElement>('prevLinkBtn'), linkRow: $('linkRow'), linkOut: $<HTMLInputElement>('linkOut'), copyBtn: $('copyBtn'),
  kind: $<HTMLSelectElement>('fKind'), refFields: $('refFields'), refUrl: $<HTMLInputElement>('fRefUrl'), refSource: $<HTMLInputElement>('fRefSource'),
  authorList: $('authorList'), authorsEmpty: $('authorsEmpty'), authorPick: $<HTMLSelectElement>('authorPick'), authorAdd: $<HTMLButtonElement>('authorAdd'),
  authorNew: $<HTMLDetailsElement>('authorNew'), naName: $<HTMLInputElement>('naName'), naUrl: $<HTMLInputElement>('naUrl'), naSave: $<HTMLButtonElement>('naSave'),
  series: $<HTMLInputElement>('fSeries'), part: $<HTMLInputElement>('fPart'), setStats: $('setStats'), altWarn: $('altWarn'),
  r2Note: $('r2Note'), coverThumb: $<HTMLImageElement>('coverThumb'), coverInfo: $('coverInfo'), coverBtn: $<HTMLButtonElement>('coverBtn'), coverClear: $<HTMLButtonElement>('coverClear'),
  ogThumb: $<HTMLImageElement>('ogThumb'), ogInfo: $('ogInfo'), ogBtn: $<HTMLButtonElement>('ogBtn'), ogClear: $<HTMLButtonElement>('ogClear'),
  dupBtn: $<HTMLButtonElement>('dupBtn'), trashBtn: $<HTMLButtonElement>('trashBtn'),
  stats: $('stats'), warnList: $('warnList'), imgFile: $<HTMLInputElement>('imgFile'),
  revEmpty: $('revEmpty'), revList: $('revList'), revView: $('revView'), revViewH: $('revViewH'), revDiff: $('revDiff'), revPre: $('revPre'),
  auditList: $('auditList'), auditMore: $('auditMore'),
  imgDlg: $<HTMLDialogElement>('imgDlg'), imgForm: $<HTMLFormElement>('imgForm'), imgDlgH: $('imgDlgH'), imgDlgThumb: $<HTMLImageElement>('imgDlgThumb'),
  imgDlgFile: $('imgDlgFile'), imgAlt: $<HTMLInputElement>('imgAlt'), imgExtra: $('imgExtra'), imgCaption: $<HTMLInputElement>('imgCaption'),
  imgSize: $<HTMLSelectElement>('imgSize'), imgDlgMsg: $('imgDlgMsg'), imgOk: $<HTMLButtonElement>('imgOk'), imgCancel: $<HTMLButtonElement>('imgCancel'),
  askDlg: $<HTMLDialogElement>('askDlg'), askH: $('askH'), askText: $('askText'), askOk: $<HTMLButtonElement>('askOk'),
};

const state = {
  post: null as Post | null, // null = new post not saved yet
  dirty: false,
  slugTouched: false,
  coverId: null as number | null,
  ogId: null as number | null,
  authors: [] as number[],
  allAuthors: [] as Author[],
  assets: new Map<string, AssetInfo>(),
  assetUrl: new Map<number, string>(),
  r2: true,
  busy: false,
  undo: null as { label: string; run: () => Promise<void> } | null,
  auditBefore: null as number | null,
  last: null as RenderResult | null,
};

// ---------- helpers ----------
const say = (msg: string, kind: 'ok' | 'err' | '' = '') => {
  el.status.textContent = msg;
  el.status.className = `status ${kind}`;
};
const fmt = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : '');
const pad = (n: number) => String(n).padStart(2, '0');
const toLocalInput = (ms: number | null) => {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
function slugify(t: string): string {
  return t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/g, '');
}
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, ...kids: Array<Node | string>) {
  const n = document.createElement(tag);
  const { class: cls, ...rest } = props as Record<string, unknown>;
  if (cls) n.className = String(cls);
  Object.assign(n, rest);
  n.append(...kids);
  return n;
}
function btn(label: string, onClick: () => void, aria?: string, cls = 'btn small') {
  const b = h('button', { type: 'button', class: cls }, label);
  if (aria) b.setAttribute('aria-label', aria);
  b.addEventListener('click', onClick);
  return b;
}
const ACTION_BUTTONS = () => document.querySelectorAll<HTMLButtonElement>('.ehead .actions button, #trashBar button, #dupBtn, #trashBtn, #newBtn, #importBtn, #prevLinkBtn');
function setBusy(b: boolean) {
  state.busy = b;
  ACTION_BUTTONS().forEach((x) => (x.disabled = b));
}
/** Field key of a Problem (errors.ts) -> the editor's control, and a name where the label reads badly in a sentence. */
const FIELDS: Record<string, { at: () => HTMLElement; name?: string }> = {
  title: { at: () => el.title }, slug: { at: () => el.slug }, excerpt: { at: () => el.excerpt }, tags: { at: () => el.tags },
  md: { at: () => el.md }, when: { at: () => el.when, name: 'Schedule time' }, refUrl: { at: () => el.refUrl }, refSource: { at: () => el.refSource },
  series: { at: () => el.series }, part: { at: () => el.part }, authors: { at: () => el.authorPick, name: 'Authors' },
  cover: { at: () => el.coverBtn, name: 'Cover image' }, og: { at: () => el.ogBtn, name: 'Social image' },
  naName: { at: () => el.naName }, naUrl: { at: () => el.naUrl },
};
/** Says what went wrong; when it is about a field, names it, marks it and moves there. */
function fail(e: unknown, area: Area) {
  const p: Problem | null = e instanceof ApiError ? explain(area, e.code, e.detail) : null;
  const f = p ? FIELDS[p.field] : undefined;
  if (!p || !f) return say(describe(e), 'err');
  const field = f.at();
  // codes with a sentence of their own keep it
  const own = e instanceof ApiError && (e.code === 'slug_taken' || e.code === 'unsafe_html');
  const message = own ? describe(e) : `${f.name ?? fieldName(field).replace(/\s*\([^)]*\)/, '')} ${p.says}`;
  say(message, 'err');
  if (el.settings.contains(field) && el.settings.hidden) setSettings(true);
  markField(field, message);
}

/** One action at a time. Afterwards focus is where it was or, if that control is gone, on the first of `after`. */
async function guard<T>(fn: () => Promise<T>, o: { area?: Area; after?: () => HTMLElement | null } = {}): Promise<T | undefined> {
  if (state.busy) return undefined;
  const before = document.activeElement as HTMLElement | null;
  clearFields(el.editor);
  setBusy(true);
  let error: unknown;
  let result: T | undefined;
  try {
    result = await fn();
  } catch (e) {
    error = e ?? new Error('failed');
  }
  setBusy(false);
  syncUi();
  if (error) {
    fail(error, o.area ?? 'post');
    if (error instanceof ApiError && error.code === 'version_conflict') el.reloadBtn.hidden = false;
  }
  refocus(before, o.after, el.saveBtn);
  return result;
}

/** In-page confirmation (window.confirm is not used: it blocks and cannot be styled or tested reliably). */
function ask(text: string, ok = 'OK', title = 'Are you sure?'): Promise<boolean> {
  el.askH.textContent = title;
  el.askText.textContent = text;
  el.askOk.textContent = ok;
  el.askDlg.returnValue = '';
  el.askDlg.showModal();
  return new Promise((res) => el.askDlg.addEventListener('close', () => res(el.askDlg.returnValue === 'ok'), { once: true }));
}

// ---------- theme ----------
function syncTheme() {
  const light = document.documentElement.getAttribute('data-theme') === 'light';
  el.themeBtn.textContent = light ? '\u25D1' : '\u25D0';
  el.themeBtn.setAttribute('aria-label', light ? 'switch to dark mode' : 'switch to light mode');
}
el.themeBtn.addEventListener('click', () => {
  const t = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  document.documentElement.style.colorScheme = t;
  try { localStorage.setItem('theme', t); } catch { /* private mode */ }
  syncTheme();
});
syncTheme();

// ---------- tabs ----------
function showTab(t: string) {
  el.viewPosts.hidden = t !== 'posts';
  el.viewAudit.hidden = t !== 'audit';
  el.tabPosts.setAttribute('aria-pressed', String(t === 'posts'));
  el.tabAudit.setAttribute('aria-pressed', String(t === 'audit'));
  extraTabs.show(t);
  if (t === 'audit') void loadAudit(true);
}
el.tabPosts.addEventListener('click', () => showTab('posts'));
el.tabAudit.addEventListener('click', () => showTab('audit'));
// Documents, Site content, Dashboard (hidden until ready).
const extraTabs = createTabs({
  nav: el.tabAudit.parentElement as HTMLElement,
  beforeBtn: el.tabAudit,
  main: el.viewAudit.parentElement as HTMLElement,
  ctx: { api, upload, uploadWithProgress, say, confirm: ask, describe: (e, byCode) => (e instanceof ApiError && byCode?.[e.code]) || describe(e) },
  onSelect: showTab,
});

// ---------- sign-in state ----------
async function loadMe() {
  try {
    const me = await api<{ email: string; dev: boolean; r2: boolean }>('GET', '/me');
    el.who.textContent = me.dev ? `Signed in as ${me.email} (local dev mode)` : `Signed in as ${me.email}`;
    state.r2 = me.r2;
    el.r2Note.hidden = me.r2;
  } catch (e) {
    el.who.textContent = 'Not signed in';
    say(describe(e), 'err');
  }
}

// ---------- post list ----------
async function loadList() {
  const f = el.filter.value;
  const q = f === 'trash' ? '?trashed=1' : f ? `?status=${encodeURIComponent(f)}` : '';
  try {
    const rows = await api<ListItem[]>('GET', `/posts${q}`);
    const held = (el.postList.contains(document.activeElement) && (document.activeElement as HTMLElement).dataset.id) || null;
    el.postList.replaceChildren(
      ...rows.map((p) => {
        const chip = p.deleted_at ? 'trash' : p.status;
        const b = h('button', { type: 'button', class: 'pitem' }, h('span', { class: 'ptitle' }, p.title || '(untitled)'), h('span', { class: `chip ${chip}` }, chip), h('span', { class: 'pmeta' }, `${p.kind} \u00B7 ${p.slug}`));
        if (state.post?.id === p.id) b.setAttribute('aria-current', 'true');
        b.dataset.id = String(p.id);
        b.addEventListener('click', () => void openPost(p.id));
        return h('li', {}, b);
      }),
    );
    el.listEmpty.textContent = f === 'trash' ? 'The trash is empty.' : 'No posts yet.';
    el.listEmpty.hidden = rows.length > 0;
    if (held) refocus(() => el.postList.querySelector<HTMLElement>(`[data-id="${held}"]`), el.newBtn);
  } catch (e) {
    say(describe(e), 'err');
  }
}
el.filter.addEventListener('change', () => void loadList());

// ---------- assets map (url -> size/alt) ----------
function rememberAsset(id: number, url: string, width: number, height: number, alt: string) {
  const info: AssetInfo = { id, width, height, alt };
  state.assets.set(url, info);
  state.assets.set(String(id), info);
  state.assetUrl.set(id, url);
}
/** Seeds the map from the post's own assets and from <img> sizes in the stored html (covers duplicates/restores whose assets belong to another post). */
function seedAssets(p: Post | null) {
  state.assets = new Map();
  state.assetUrl = new Map();
  if (!p) return;
  const doc = new DOMParser().parseFromString(`<body>${p.html ?? ''}</body>`, 'text/html');
  doc.querySelectorAll('img[src^="/media/"]').forEach((img) => {
    const src = img.getAttribute('src') ?? '';
    const id = Number(src.match(/\/(\d+)\.[a-z0-9]+$/)?.[1] ?? 0);
    const w = Number(img.getAttribute('width')), hh = Number(img.getAttribute('height'));
    if (id && w > 0 && hh > 0) rememberAsset(id, src, w, hh, '');
  });
  for (const a of p.assets ?? []) rememberAsset(a.id, `/media/${a.r2_key}`, a.width, a.height, a.alt);
}

// ---------- preview ----------
let seq = 0;
function showPreview(res: RenderResult) {
  el.preview.innerHTML = res.html;
  state.last = res;
  el.preview.dataset.ready = '1';
  // Scrollable regions (wide code, display math, tables) must be keyboard reachable; the stored HTML stays untouched.
  const focusable = () =>
    el.preview.querySelectorAll<HTMLElement>('pre, .katex-display, table').forEach((n) => {
      if (n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight) n.setAttribute('tabindex', '0');
    });
  requestAnimationFrame(focusable);
  void document.fonts?.ready.then(focusable);
  const words = res.wordCount;
  const mins = Math.max(1, Math.ceil(words / 200));
  const s = `${words} ${words === 1 ? 'word' : 'words'} \u00B7 ${mins} min read`;
  el.stats.textContent = s;
  el.setStats.textContent = s;
  const warns = [...res.missingAlt.map((src) => `Image without alt text: ${src}`), ...res.warnings];
  el.warnList.replaceChildren(...warns.map((w) => h('li', {}, w)));
  el.warnList.hidden = !warns.length;
  el.altWarn.textContent = res.missingAlt.length ? `${res.missingAlt.length} image(s) have no alt text. Screen reader users get nothing for them.` : '';
  el.altWarn.hidden = !res.missingAlt.length;
}
function ctx() {
  return { assets: state.assets };
}
async function renderPreview() {
  const my = ++seq;
  const res = await renderPost(el.md.value, ctx());
  if (my === seq) showPreview(res);
}
/** Render used for saving: the preview is set from the same result, so preview == stored HTML. */
async function renderFinal(): Promise<RenderResult> {
  const my = ++seq;
  const res = await renderPost(el.md.value, ctx());
  if (my === seq) showPreview(res);
  return res;
}

// ---------- form <-> state ----------
function wantStatus(): Status {
  return el.fStatus.value as Status;
}
function syncUi() {
  const p = state.post;
  const cur: Status = p?.status ?? 'draft';
  const want = wantStatus();
  const trashed = !!p?.deleted_at;
  const when = el.when.value ? new Date(el.when.value).getTime() : NaN;
  el.saveBtn.textContent =
    want === 'draft' ? (cur === 'draft' ? 'Save draft' : 'Save as draft')
    : want === 'published' ? (cur === 'published' ? 'Save changes' : 'Publish')
    : cur === 'scheduled' && when === p?.publish_at ? 'Save changes' : 'Schedule';
  el.pubBtn.hidden = trashed || want !== 'draft' || cur !== 'draft';
  el.unpubBtn.hidden = trashed || cur === 'draft' || want === 'draft';
  el.whenRow.hidden = want !== 'scheduled';
  el.pubInfo.textContent = !p ? 'Not saved yet.' : cur === 'published' ? `Published ${fmt(p.publish_at)}.` : cur === 'scheduled' ? `Scheduled for ${fmt(p.publish_at)}.` : 'Draft: only you can see it.';
  el.editH.textContent = p ? `Edit: ${p.title}` : 'New post';
  el.refFields.hidden = el.kind.value !== 'reference';
  el.trashBar.hidden = !trashed;
  el.trashBtn.hidden = !p || trashed;
  el.dupBtn.hidden = !p;
  el.prevLinkBtn.hidden = !p;
  for (const [id, info, thumb, clear, none, label] of [
    [state.coverId, el.coverInfo, el.coverThumb, el.coverClear, 'No cover image.', 'Cover image'],
    [state.ogId, el.ogInfo, el.ogThumb, el.ogClear, 'No social image (the cover is used).', 'Social image'],
  ] as const) {
    const url = id ? state.assetUrl.get(id) : undefined;
    info.textContent = id ? `${label}: asset #${id}` : none;
    clear.hidden = !id;
    thumb.hidden = !url;
    if (url) thumb.src = url;
  }
  const up = state.busy || !state.r2;
  el.coverBtn.disabled = el.ogBtn.disabled = up;
  const imgTool = el.toolbar.querySelector<HTMLButtonElement>('[data-act="image"]');
  if (imgTool) imgTool.disabled = !state.r2;
  renderAuthors();
}

function fillForm(p: Post | null) {
  state.post = p;
  state.dirty = false;
  state.slugTouched = !!p;
  state.coverId = p?.cover_asset_id ?? null;
  state.ogId = p?.og_asset_id ?? null;
  state.authors = [...(p?.authors ?? [])];
  seedAssets(p);
  el.title.value = p?.title ?? '';
  el.slug.value = p?.slug ?? '';
  el.kind.value = p?.kind ?? 'post';
  el.tags.value = (p?.tags ?? []).join(', ');
  el.refUrl.value = p?.ref_url ?? '';
  el.refSource.value = p?.ref_source ?? '';
  el.excerpt.value = p?.excerpt ?? '';
  el.md.value = p?.markdown ?? '';
  el.series.value = p?.series_name ?? '';
  el.part.value = p?.series_part ? String(p.series_part) : '';
  el.fStatus.value = p?.status ?? 'draft';
  el.when.value = p?.status === 'scheduled' ? toLocalInput(p.publish_at) : '';
  el.linkRow.hidden = true;
  el.reloadBtn.hidden = true;
  el.revView.hidden = true;
  el.restoreBar.hidden = true;
  el.importFlags.hidden = true;
  el.flagList.replaceChildren();
  syncUi();
  void renderPreview();
  void loadRevs();
  void loadList();
  offerDraft();
}

/** Everything the editor holds, for autosave and for restoring it. */
function snapshot(): Record<string, unknown> {
  return {
    title: el.title.value, slug: el.slug.value, slugTouched: state.slugTouched, kind: el.kind.value, tags: el.tags.value, excerpt: el.excerpt.value,
    ref_url: el.refUrl.value, ref_source: el.refSource.value, markdown: el.md.value, status: el.fStatus.value, when: el.when.value,
    series: el.series.value, part: el.part.value, authors: state.authors, coverId: state.coverId, ogId: state.ogId,
    assets: [...state.assetUrl].map(([id, url]) => [id, url, state.assets.get(url)]),
  };
}
function applySnapshot(f: Record<string, unknown>) {
  const s = (k: string) => (typeof f[k] === 'string' ? (f[k] as string) : '');
  el.title.value = s('title');
  el.slug.value = s('slug');
  state.slugTouched = !!f.slugTouched;
  el.kind.value = s('kind') === 'reference' ? 'reference' : 'post';
  el.tags.value = s('tags');
  el.excerpt.value = s('excerpt');
  el.refUrl.value = s('ref_url');
  el.refSource.value = s('ref_source');
  el.md.value = s('markdown');
  el.fStatus.value = ['draft', 'published', 'scheduled'].includes(s('status')) ? s('status') : 'draft';
  el.when.value = s('when');
  el.series.value = s('series');
  el.part.value = s('part');
  state.authors = Array.isArray(f.authors) ? (f.authors as unknown[]).filter((x): x is number => Number.isInteger(x)) : [];
  state.coverId = Number.isInteger(f.coverId) ? (f.coverId as number) : null;
  state.ogId = Number.isInteger(f.ogId) ? (f.ogId as number) : null;
  for (const row of Array.isArray(f.assets) ? (f.assets as unknown[]) : []) {
    const [id, url, info] = row as [number, string, AssetInfo | undefined];
    if (Number.isInteger(id) && typeof url === 'string' && url.startsWith('/media/') && info && info.width > 0 && info.height > 0) rememberAsset(id, url, info.width, info.height, info.alt ?? '');
  }
}

// ---------- autosave ----------
let saveTimer = 0;
function scheduleAutosave() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    if (state.dirty) writeDraft(state.post?.id ?? null, { savedAt: Date.now(), baseVersion: state.post?.version ?? null, fields: snapshot() });
  }, 500);
}
function offerDraft() {
  const id = state.post?.id ?? null;
  const d = readDraft(id);
  if (!d) return;
  const cur = snapshot();
  const differs = ['title', 'markdown', 'excerpt', 'tags', 'slug', 'series', 'part', 'ref_url', 'ref_source', 'kind'].some((k) => (d.fields[k] ?? '') !== (cur[k] ?? ''))
    || JSON.stringify(d.fields.authors ?? []) !== JSON.stringify(cur.authors) || (d.fields.coverId ?? null) !== cur.coverId || (d.fields.ogId ?? null) !== cur.ogId;
  if (!differs) {
    clearDraft(id);
    return;
  }
  const based = d.baseVersion && state.post && d.baseVersion !== state.post.version ? ` They were made on version ${d.baseVersion}; the saved post is now version ${state.post.version}.` : '';
  el.restoreText.textContent = `Unsaved changes from ${fmt(d.savedAt)} were found in this browser.${based}`;
  el.restoreBar.hidden = false;
}
el.restoreBtn.addEventListener('click', () => {
  const d = readDraft(state.post?.id ?? null);
  el.restoreBar.hidden = true;
  refocus(el.md);
  if (!d) return;
  applySnapshot(d.fields);
  state.dirty = true;
  syncUi();
  void renderPreview();
  say('Restored the unsaved changes from this browser. Save to keep them.', 'ok');
});
el.discardBtn.addEventListener('click', () => {
  clearDraft(state.post?.id ?? null);
  el.restoreBar.hidden = true;
  refocus(el.md);
  say('Discarded the unsaved changes from this browser.');
});

function markDirty(previewToo = true) {
  state.dirty = true;
  scheduleAutosave();
  if (previewToo) {
    window.clearTimeout(prevTimer);
    prevTimer = window.setTimeout(() => void renderPreview(), 120);
  }
}
let prevTimer = 0;
el.title.addEventListener('input', () => {
  if (!state.slugTouched) el.slug.value = slugify(el.title.value);
  markDirty(false);
});
el.slug.addEventListener('input', () => {
  state.slugTouched = true;
  markDirty(false);
});
el.kind.addEventListener('change', () => { syncUi(); markDirty(false); });
el.fStatus.addEventListener('change', () => { syncUi(); markDirty(false); });
el.when.addEventListener('input', () => { syncUi(); markDirty(false); });
for (const n of [el.tags, el.refUrl, el.refSource, el.excerpt, el.series, el.part]) n.addEventListener('input', () => markDirty(false));
el.md.addEventListener('input', () => markDirty(true));
window.addEventListener('beforeunload', (e) => {
  if (state.dirty || extraTabs.isDirty()) e.preventDefault();
});

function readForm() {
  const tags = el.tags.value.split(',').map((t) => t.trim()).filter(Boolean);
  const part = el.part.value.trim() ? Number(el.part.value) : null;
  return {
    title: el.title.value.trim(),
    slug: el.slug.value.trim(),
    kind: el.kind.value,
    excerpt: el.excerpt.value,
    tags,
    markdown: el.md.value,
    ref_url: el.refUrl.value.trim() || null,
    ref_source: el.refSource.value.trim() || null,
    cover_asset_id: state.coverId,
    og_asset_id: state.ogId,
    authors: state.authors,
    series_name: el.series.value.trim() || null,
    series_part: part,
  };
}

// ---------- save / publish ----------
async function confirmDiscard(): Promise<boolean> {
  if (!state.dirty) return true;
  return ask('The editor has unsaved changes. They stay in this browser and are offered again when you reopen the post.', 'Leave', 'Leave this post?');
}

async function openPost(id: number) {
  if (state.busy || !(await confirmDiscard())) return;
  await guard(async () => {
    const p = await api<Post>('GET', `/posts/${id}`);
    fillForm(p);
    say(`Opened "${p.title}" (version ${p.version}).`);
  });
}
async function reopen(id: number) {
  const full = await api<Post>('GET', `/posts/${id}`);
  const keep = [...state.assetUrl].map(([aid, url]) => [aid, url, state.assets.get(url)] as const);
  fillForm(full);
  for (const [aid, url, info] of keep) if (info && !state.assets.has(url)) rememberAsset(aid, url, info.width, info.height, info.alt ?? '');
  syncUi();
}

async function save(): Promise<true> {
  const want = wantStatus();
  const f = readForm();
  if (!f.title) throw new ApiError(422, 'invalid', 'title is required');
  if (!f.slug) f.slug = slugify(f.title);
  let at = NaN;
  if (want === 'scheduled') {
    at = el.when.value ? new Date(el.when.value).getTime() : NaN;
    if (!Number.isFinite(at) || at <= Date.now()) throw new ApiError(422, 'invalid', 'pick a date and time in the future');
  }
  const res = await renderFinal();
  const body = { ...f, html: res.html, toc: res.toc };
  const p = state.post;
  const wasNew = !p;
  let saved = p ? await api<Post>('PUT', `/posts/${p.id}`, { ...body, expected_version: p.version }) : await api<Post>('POST', '/posts', { ...body, status: 'draft' });
  // From here the content is saved: keep the editor bound to the saved row even if a status change fails.
  state.post = { ...saved, assets: undefined };
  state.dirty = false;
  clearDraft(saved.id);
  if (wasNew) clearDraft(null);
  let msg = `Saved "${saved.title}" as ${saved.status} (version ${saved.version}).`;
  if (want === 'published' && saved.status !== 'published') {
    saved = await api<Post>('POST', `/posts/${saved.id}/publish`, {});
    msg = `Published "${saved.title}". It is live at /blog/${saved.slug}.`;
  } else if (want === 'scheduled' && (saved.status !== 'scheduled' || saved.publish_at !== at)) {
    saved = await api<Post>('POST', `/posts/${saved.id}/publish`, { publish_at: at });
    msg = `Scheduled "${saved.title}" for ${fmt(saved.publish_at)}.`;
  } else if (want === 'draft' && saved.status !== 'draft') {
    saved = await api<Post>('POST', `/posts/${saved.id}/unpublish`, {});
    msg = `Unpublished "${saved.title}". It is a draft again (version ${saved.version}).`;
  }
  state.post = { ...saved, assets: undefined };
  el.fStatus.value = saved.status;
  el.when.value = saved.status === 'scheduled' ? toLocalInput(saved.publish_at) : '';
  el.slug.value = saved.slug;
  state.slugTouched = true;
  el.reloadBtn.hidden = true;
  const warn = res.warnings.length ? ` Note: ${res.warnings.length} warning(s) below the editor.` : '';
  say(msg + warn, 'ok');
  syncUi();
  void loadRevs();
  void loadList();
  return true;
}
el.saveBtn.addEventListener('click', () => void guard(save));
/** Quick status buttons: set the wanted status and save; on failure the status field goes back. */
function saveAs(st: Status) {
  const prev = el.fStatus.value;
  el.fStatus.value = st;
  void guard(save).then((ok) => {
    if (!ok) el.fStatus.value = prev;
    syncUi();
  });
}
el.pubBtn.addEventListener('click', () => saveAs('published'));
el.unpubBtn.addEventListener('click', () => saveAs('draft'));
el.reloadBtn.addEventListener('click', () =>
  void guard(async () => {
    const p = state.post;
    if (!p) return;
    await reopen(p.id);
    say('Loaded the latest version.', 'ok');
  }),
);
el.prevLinkBtn.addEventListener('click', () =>
  void guard(async () => {
    const p = state.post;
    if (!p) return;
    const r = await api<{ url: string; expires_at: number }>('POST', `/posts/${p.id}/preview-link`, {});
    el.linkOut.value = r.url;
    el.linkRow.hidden = false;
    say(`Preview link ready. It works until ${fmt(r.expires_at)} and shows the last saved version.`, 'ok');
  }),
);
el.copyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(el.linkOut.value);
    say('Preview link copied.', 'ok');
  } catch {
    el.linkOut.select();
    say('Copy failed. The link is selected: press Ctrl+C or Cmd+C.', 'err');
  }
});
el.newBtn.addEventListener('click', async () => {
  if (state.busy || !(await confirmDiscard())) return;
  fillForm(null);
  say('');
  el.title.focus();
});

// ---------- duplicate / trash / purge ----------
function setUndo(label: string | null, run?: () => Promise<void>) {
  state.undo = label && run ? { label, run } : null;
  el.undoBtn.textContent = label ?? '';
  el.undoRow.hidden = !state.undo;
}
el.undoBtn.addEventListener('click', () =>
  void guard(async () => {
    const u = state.undo;
    if (!u) return;
    setUndo(null);
    await u.run();
  }, { after: () => el.editH }),
);
el.dupBtn.addEventListener('click', () =>
  void guard(async () => {
    const p = state.post;
    if (!p) return;
    if (state.dirty) throw new ApiError(422, 'invalid', 'save your changes first: duplicate copies the saved version');
    const d = await api<Post>('POST', `/posts/${p.id}/duplicate`, {});
    const keep = [...state.assetUrl].map(([aid, url]) => [aid, url, state.assets.get(url)] as const);
    await reopen(d.id);
    for (const [aid, url, info] of keep) if (info && !state.assets.has(url)) rememberAsset(aid, url, info.width, info.height, info.alt ?? '');
    say(`Duplicated as "${d.title}" (a new draft at /blog/${d.slug}).`, 'ok');
  }),
);
el.trashBtn.addEventListener('click', async () => {
  const p = state.post;
  if (!p || state.busy) return;
  if (!(await ask(`Move "${p.title}" to the trash? It disappears from the site at once and can be restored from the trash.`, 'Move to trash', 'Move to trash?'))) return;
  await guard(async () => {
    await api<Post>('POST', `/posts/${p.id}/trash`, {});
    clearDraft(p.id);
    fillForm(null);
    setUndo('Undo move to trash', async () => {
      await api<Post>('POST', `/posts/${p.id}/untrash`, {});
      await reopen(p.id);
      say(`Restored "${p.title}" from the trash as a draft.`, 'ok');
    });
    say(`Moved "${p.title}" to the trash.`, 'ok');
  }, { after: () => el.undoBtn });
});
el.untrashBtn.addEventListener('click', () =>
  void guard(async () => {
    const p = state.post;
    if (!p) return;
    await api<Post>('POST', `/posts/${p.id}/untrash`, {});
    await reopen(p.id);
    say(`Restored "${p.title}" from the trash as a draft.`, 'ok');
  }),
);
el.purgeBtn.addEventListener('click', async () => {
  const p = state.post;
  if (!p || state.busy) return;
  if (!(await ask(`Delete "${p.title}" forever? Its history is kept, so "Undo delete" can still bring it back straight afterwards.`, 'Delete forever', 'Delete forever?'))) return;
  await guard(async () => {
    await api('DELETE', `/posts/${p.id}?expected_version=${p.version}`);
    clearDraft(p.id);
    fillForm(null);
    setUndo('Undo delete', async () => {
      const revs = await api<Rev[]>('GET', `/posts/${p.id}/revisions`);
      if (!revs.length) throw new ApiError(404, 'not_found');
      const r = await api<Post>('POST', `/revisions/${revs[0].id}/restore`, {});
      await reopen(r.id);
      say(`Restored "${r.title}".`, 'ok');
    });
    say(`Deleted "${p.title}" forever.`, 'ok');
  }, { after: () => el.undoBtn });
});

// ---------- toolbar + shortcuts ----------
/** Replaces the textarea text through the editing API where possible, so Ctrl+Z still works. */
function replaceText(next: Sel) {
  const ta = el.md;
  const old = ta.value;
  let a = 0;
  while (a < old.length && a < next.text.length && old[a] === next.text[a]) a++;
  let b = 0;
  while (b < old.length - a && b < next.text.length - a && old[old.length - 1 - b] === next.text[next.text.length - 1 - b]) b++;
  ta.focus();
  ta.setSelectionRange(a, old.length - b);
  const mid = next.text.slice(a, next.text.length - b);
  let ok = false;
  try {
    ok = mid ? document.execCommand('insertText', false, mid) : document.execCommand('delete');
  } catch {
    ok = false;
  }
  if (!ok || ta.value !== next.text) {
    ta.value = next.text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  ta.setSelectionRange(next.start, next.end);
}
function runAction(a: Action) {
  const s: Sel = { text: el.md.value, start: el.md.selectionStart ?? 0, end: el.md.selectionEnd ?? 0 };
  replaceText(apply(a, s));
}
const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const keysText = (k: string) => k.replace('Mod', mac ? 'Cmd' : 'Ctrl').replace('Alt', mac ? 'Option' : 'Alt');
const ariaKeys = (k: string) => ['Control', 'Meta'].map((m) => k.replace('Mod', m)).join(' ');
for (const [i, t] of TOOLS.entries()) {
  const b = h('button', { type: 'button', class: 'tool', title: `${t.label} (${keysText(t.keys)})`, tabIndex: i === 0 ? 0 : -1 }, t.glyph);
  b.dataset.act = t.id;
  b.setAttribute('aria-label', t.label);
  b.setAttribute('aria-keyshortcuts', ariaKeys(t.keys));
  b.addEventListener('click', () => {
    if (t.id === 'image') pickImage({ kind: 'inline', start: el.md.selectionStart ?? el.md.value.length, end: el.md.selectionEnd ?? el.md.value.length });
    else runAction(t.id);
  });
  el.toolbar.append(b);
}
// roving focus inside the toolbar (one tab stop, arrow keys move)
el.toolbar.addEventListener('keydown', (e) => {
  const items = [...el.toolbar.querySelectorAll<HTMLButtonElement>('button')];
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  if (i < 0) return;
  const j = e.key === 'ArrowRight' ? (i + 1) % items.length : e.key === 'ArrowLeft' ? (i - 1 + items.length) % items.length : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
  if (j < 0) return;
  e.preventDefault();
  items[i].tabIndex = -1;
  items[j].tabIndex = 0;
  items[j].focus();
});
// ---------- embeds: toolbar menu + dialog (spec section 10.6) ----------
// The menu is a sibling of #toolbar (not inside it), so the toolbar's roving-focus handler never sees its keys.
const embedBtn = h('button', { type: 'button', class: 'tool', id: 'embedBtn', title: 'Embed a video, post, gist, link card or blog excerpt' }, 'Embed \u25BE');
embedBtn.dataset.act = 'embed';
embedBtn.setAttribute('aria-label', 'Embed');
embedBtn.setAttribute('aria-haspopup', 'menu');
embedBtn.setAttribute('aria-expanded', 'false');
embedBtn.setAttribute('aria-controls', 'embedMenu');
// The button sits in a bar with the toolbar (same look) but outside the role=toolbar element, so the toolbar's roving focus and
// its twelve-tool contract are untouched; it is its own tab stop right after the toolbar.
const tbWrap = h('div', { class: 'tb-wrap' });
el.toolbar.replaceWith(tbWrap);
tbWrap.append(el.toolbar, embedBtn);
const embedMenu = h('div', { id: 'embedMenu', class: 'embed-menu' });
embedMenu.setAttribute('role', 'menu');
embedMenu.setAttribute('aria-label', 'Embed');
embedMenu.hidden = true;
const menuItems = EMBEDS.map((m) => {
  const b = h('button', { type: 'button', class: 'embed-item', tabIndex: -1 }, m.label);
  b.setAttribute('role', 'menuitem');
  b.dataset.embed = m.kind;
  embedMenu.append(b);
  return b;
});
tbWrap.insertAdjacentElement('afterend', embedMenu);
function closeMenu(refocus: boolean) {
  if (embedMenu.hidden) return;
  embedMenu.hidden = true;
  embedBtn.setAttribute('aria-expanded', 'false');
  if (refocus) embedBtn.focus();
}
function openMenu() {
  const r = embedBtn.getBoundingClientRect();
  embedMenu.hidden = false;
  const w = embedMenu.offsetWidth;
  const mh = embedMenu.offsetHeight;
  let top = r.bottom + 2;
  if (top + mh > window.innerHeight - 4) top = r.top - mh - 2 >= 4 ? r.top - mh - 2 : Math.max(4, window.innerHeight - mh - 4); // flip above, else pin inside the viewport
  embedMenu.style.top = `${Math.round(top)}px`;
  embedMenu.style.left = `${Math.round(Math.max(4, Math.min(r.left, window.innerWidth - w - 4)))}px`;
  embedBtn.setAttribute('aria-expanded', 'true');
  menuItems[0].focus();
}
embedBtn.addEventListener('click', () => (embedMenu.hidden ? openMenu() : closeMenu(true)));
embedBtn.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' && embedMenu.hidden) {
    e.preventDefault();
    openMenu();
  }
});
embedMenu.addEventListener('keydown', (e) => {
  e.stopPropagation();
  const i = menuItems.indexOf(document.activeElement as HTMLButtonElement);
  const go = (j: number) => {
    e.preventDefault();
    menuItems[(j + menuItems.length) % menuItems.length].focus();
  };
  if (e.key === 'ArrowDown') go(i + 1);
  else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(menuItems.length - 1);
  else if (e.key === 'Escape') {
    e.preventDefault();
    closeMenu(true);
  } else if (e.key === 'Tab') closeMenu(false);
});
embedMenu.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-embed]');
  if (!b) return;
  closeMenu(false);
  openEmbedDialog(b.dataset.embed as EmbedKind);
});
document.addEventListener('pointerdown', (e) => {
  if (!embedMenu.hidden && !embedMenu.contains(e.target as Node) && !embedBtn.contains(e.target as Node)) closeMenu(false);
});
window.addEventListener('resize', () => closeMenu(false));

type EmbedField = 'title' | 'desc' | 'author' | 'site';
const EMBED_UI: Record<EmbedKind, { h: string; link: string; ph: string; hint: string; fields: EmbedField[] }> = {
  youtube: { h: 'Embed a YouTube video', link: 'YouTube link', ph: 'https://www.youtube.com/watch?v=...', hint: 'Any YouTube link works: watch, youtu.be, Shorts or live. It loads only after the reader clicks.', fields: [] },
  video: { h: 'Embed a video', link: 'Vimeo link', ph: 'https://vimeo.com/123456789', hint: 'Paste a Vimeo link, or upload an MP4 or WebM file below.', fields: [] },
  x: { h: 'Embed an X post', link: 'X post link', ph: 'https://x.com/user/status/123...', hint: 'The post text is fetched when you save and stored as plain text with a link back to X.', fields: [] },
  gist: { h: 'Embed a GitHub Gist', link: 'Gist link', ph: 'https://gist.github.com/user/id', hint: 'The code is fetched when you save and stored in the post.', fields: [] },
  card: { h: 'Add a blog link card', link: 'Page link', ph: 'https://example.com/post', hint: 'A card with title, description and site name that links out. Title and description are optional.', fields: ['title', 'desc'] },
  quote: { h: 'Quote from another blog', link: 'Source link', ph: 'https://other.blog/post', hint: 'Selected text in the editor becomes the quote; otherwise a placeholder is inserted. All fields below are optional.', fields: ['title', 'author', 'site'] },
};
const FIELD_LABEL: Record<EmbedField, string> = { title: 'Headline', desc: 'Description', author: 'Written by', site: 'Website' };
const embedDlg = h('dialog', { id: 'embedDlg', class: 'dlg' });
embedDlg.setAttribute('aria-labelledby', 'embedH');
const eH = h('h2', { id: 'embedH' }, 'Embed');
const eHint = h('p', { class: 'hint', id: 'embedHint' });
const eLink = h('input', { type: 'text', id: 'embedLink', autocomplete: 'off', spellcheck: false });
eLink.setAttribute('aria-describedby', 'embedHint embedErr');
const eLinkLabel = h('label', {}, h('span', { id: 'embedLinkLbl' }, 'Link'), eLink);
const eFields = (['title', 'desc', 'author', 'site'] as EmbedField[]).map((f) => {
  const i = h('input', { type: 'text', maxLength: 300, id: `embed-${f}` });
  const l = h('label', {}, FIELD_LABEL[f], i);
  l.dataset.field = f;
  return { f, i, l };
});
const eUp = h('div', { id: 'embedUp', class: 'embed-up' });
const eFile = h('input', { type: 'file', id: 'embedFile', accept: 'video/mp4,video/webm' });
const eAlt = h('input', { type: 'text', maxLength: 300, id: 'embedAlt' });
const eWarn = h('p', { class: 'hint warn', id: 'embedMetaWarn' }, 'The file is published exactly as it is. Hidden details such as the place where it was filmed (GPS location) and the phone model stay in it, and anyone can download it. Remove them before uploading.');
eFile.setAttribute('aria-describedby', 'embedMetaWarn');
eUp.append(
  h('p', { class: 'hint' }, 'Or upload a video file: MP4 or WebM, at most 50 MB. Longer clips are better hosted on YouTube or Vimeo.'),
  eWarn,
  h('label', {}, 'Video file', eFile),
  h('label', {}, 'Label for the video (required for uploads; also its accessible name)', eAlt),
);
const eErr = h('p', { id: 'embedErr', class: 'dmsg' });
eErr.setAttribute('role', 'alert');
const eMsg = h('p', { id: 'embedMsg', class: 'dmsg' });
eMsg.setAttribute('role', 'status');
const eOk = h('button', { type: 'submit', id: 'embedOk', class: 'btn primary' }, 'Insert');
const eCancel = h('button', { type: 'button', id: 'embedCancel', class: 'btn' }, 'Cancel');
const eForm = h('form', { id: 'embedForm' }, eH, eHint, eLinkLabel, ...eFields.map((x) => x.l), eUp, eErr, eMsg, h('div', { class: 'row' }, eOk, eCancel));
eForm.noValidate = true;
embedDlg.append(eForm);
document.body.append(embedDlg);
let embedKind: EmbedKind = 'youtube';
let embedSel = { start: 0, end: 0 };
function embedOpen() {
  return embedDlg.open;
}
function openEmbedDialog(kind: EmbedKind) {
  const u = EMBED_UI[kind];
  embedKind = kind;
  embedSel = { start: el.md.selectionStart ?? el.md.value.length, end: el.md.selectionEnd ?? el.md.value.length };
  eH.textContent = u.h;
  eHint.textContent = u.hint;
  document.getElementById('embedLinkLbl')!.textContent = u.link;
  eLink.value = '';
  eLink.placeholder = u.ph;
  eLink.removeAttribute('aria-invalid');
  for (const x of eFields) {
    x.i.value = '';
    x.l.hidden = !u.fields.includes(x.f);
  }
  eUp.hidden = kind !== 'video';
  eFile.value = '';
  eAlt.value = '';
  eErr.textContent = eMsg.textContent = '';
  clearFields(eForm);
  eOk.textContent = 'Insert';
  eOk.disabled = eCancel.disabled = false;
  embedDlg.showModal();
  eLink.focus();
}
eCancel.addEventListener('click', () => embedDlg.close());
embedDlg.addEventListener('cancel', (e) => {
  if (eOk.disabled) e.preventDefault(); // uploading: wait
});
eFile.addEventListener('change', () => {
  const f = eFile.files?.[0];
  eErr.textContent = '';
  if (f && f.size > MAX_VIDEO_BYTES) eErr.textContent = `That file is ${(f.size / 1048576).toFixed(1)} MB. The limit is 50 MB. Host it on YouTube or Vimeo instead.`;
  else if (f && eAlt.value === '') eAlt.value = f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
});
function insertEmbedNow(link: string, extra: EmbedOpts = {}) {
  const o: EmbedOpts = { ...extra };
  for (const x of eFields) if (!x.l.hidden) o[x.f] = x.i.value;
  const text = el.md.value;
  const start = Math.min(embedSel.start, text.length);
  replaceText(insertEmbed({ text, start, end: Math.min(Math.max(embedSel.end, start), text.length) }, embedKind, link, o));
  embedDlg.close();
  markDirty(true);
  syncUi();
}
async function uploadVideoEmbed(file: File) {
  const fail = (m: string, field?: HTMLElement) => {
    eErr.textContent = m;
    eMsg.textContent = '';
    say(m, 'err');
    if (field) markField(field, m, eErr);
  };
  clearFields(eForm);
  if (!state.r2) return fail(describe(new ApiError(503, 'r2_unavailable')));
  if (file.size > MAX_VIDEO_BYTES) return fail(`That file is ${(file.size / 1048576).toFixed(1)} MB. The limit is 50 MB. Host it on YouTube or Vimeo instead.`, eFile);
  if (!/^video\/(mp4|webm)$/.test(file.type) && !/\.(mp4|webm)$/i.test(file.name)) return fail('Choose an MP4 or WebM video file.', eFile);
  const alt = eAlt.value.trim();
  if (!alt) return fail('Give the video a label. It is used as its accessible name.', eAlt);
  const slug = el.slug.value.trim() || slugify(el.title.value);
  if (!slug) return fail('Give the post a title or slug first, uploads are stored under it.');
  eOk.disabled = eCancel.disabled = true;
  eErr.textContent = '';
  try {
    eMsg.textContent = 'Reading the video...';
    const pr = await probeVideo(file);
    if (pr.width > 4096 || pr.height > 4096) throw new Error('That video is larger than 4096 px on one side. Re-export it smaller.');
    const poster = await posterFromVideo(file);
    const fd = new FormData();
    fd.set('file', file, file.name || 'video');
    fd.set('slug', slug);
    fd.set('alt', alt);
    fd.set('width', String(pr.width));
    fd.set('height', String(pr.height));
    eMsg.textContent = 'Uploading video... 0%';
    const r = await uploadWithProgress(fd, (a, b) => (eMsg.textContent = `Uploading video... ${Math.min(100, Math.round((a / b) * 100))}%`));
    rememberAsset(r.id, r.url, r.width, r.height, alt);
    let posterUrl: string | undefined;
    if (poster) {
      try {
        eMsg.textContent = 'Uploading poster image...';
        const pf = new FormData();
        pf.set('file', poster.blob, 'poster.webp');
        pf.set('slug', slug);
        pf.set('alt', `Poster of ${alt}`.slice(0, 300));
        pf.set('width', String(poster.width));
        pf.set('height', String(poster.height));
        const pu = await upload(pf);
        rememberAsset(pu.id, pu.url, pu.width, pu.height, `Poster of ${alt}`);
        posterUrl = pu.url;
      } catch {
        posterUrl = undefined; // video still inserts, just without a poster
      }
    }
    insertEmbedNow(r.url, { poster: posterUrl });
    say(`Uploaded ${r.width} x ${r.height} video${posterUrl ? ' with a poster' : ''} and inserted it. Save the post to keep the link.`, 'ok');
  } catch (e) {
    fail(e instanceof ApiError ? describe(e) : (e as Error).message || describe(e));
  } finally {
    eOk.disabled = eCancel.disabled = false;
    if (embedDlg.open) refocus(eOk);
  }
}
eForm.addEventListener('submit', (e) => {
  e.preventDefault();
  eErr.textContent = '';
  const file = embedKind === 'video' ? eFile.files?.[0] : undefined;
  if (file) {
    eLink.removeAttribute('aria-invalid');
    void uploadVideoEmbed(file);
    return;
  }
  const c = checkEmbedLink(embedKind, eLink.value);
  if (!c.ok) {
    eLink.setAttribute('aria-invalid', 'true');
    eErr.textContent = c.error;
    eLink.focus();
    return;
  }
  eLink.removeAttribute('aria-invalid');
  insertEmbedNow(c.link);
});

el.md.addEventListener('keydown', (e) => {
  const a = shortcut(e);
  if (!a || a === 'save') return; // save is handled at document level
  e.preventDefault();
  if (a === 'image') pickImage({ kind: 'inline', start: el.md.selectionStart, end: el.md.selectionEnd });
  else runAction(a);
});
document.addEventListener('keydown', (e) => {
  if (shortcut(e) === 'save' && !el.viewPosts.hidden && !el.imgDlg.open && !el.askDlg.open && !embedOpen()) {
    e.preventDefault();
    void guard(save);
  } else if (e.key === 'Escape' && el.editor.classList.contains('fs') && !el.imgDlg.open && !el.askDlg.open && !embedOpen()) {
    setFullscreen(false);
  }
});

// ---------- settings panel + fullscreen ----------
function setSettings(open: boolean) {
  el.settings.hidden = !open;
  el.settingsBtn.setAttribute('aria-expanded', String(open));
  el.editor.classList.toggle('with-settings', open);
  try { localStorage.setItem('admin-settings-open', open ? '1' : '0'); } catch { /* ignore */ }
}
el.settingsBtn.addEventListener('click', () => setSettings(Boolean(el.settings.hidden)));
function setFullscreen(on: boolean) {
  el.editor.classList.toggle('fs', on);
  document.body.classList.toggle('noscroll', on);
  el.fsBtn.setAttribute('aria-pressed', String(on));
  el.fsBtn.textContent = on ? 'Exit fullscreen' : 'Fullscreen';
}
el.fsBtn.addEventListener('click', () => setFullscreen(!el.editor.classList.contains('fs')));

// ---------- authors ----------
async function loadAuthors() {
  try {
    state.allAuthors = await api<Author[]>('GET', '/authors');
  } catch (e) {
    say(describe(e), 'err');
  }
  renderAuthors();
}
function authorName(id: number) {
  return state.allAuthors.find((a) => a.id === id)?.name ?? `author #${id}`;
}
function renderAuthors() {
  const held = (el.authorList.contains(document.activeElement) && document.activeElement?.getAttribute('aria-label')) || null;
  el.authorList.replaceChildren(
    ...state.authors.map((id, i) => {
      const a = state.allAuthors.find((x) => x.id === id);
      const name = authorName(id);
      const kids: Array<Node | string> = [h('span', { class: 'aname' }, name)];
      if (a?.social_url) kids.push(h('span', { class: 'hint' }, ` ${(() => { try { return new URL(a.social_url!).host; } catch { return ''; } })()}`));
      if (i > 0) kids.push(btn('Up', () => moveAuthor(i, -1), `Move ${name} up`));
      kids.push(btn('Remove', () => removeAuthor(i), `Remove ${name}`));
      return h('li', {}, ...kids);
    }),
  );
  el.authorsEmpty.hidden = state.authors.length > 0;
  const keep = el.authorPick.value;
  const free = state.allAuthors.filter((a) => !state.authors.includes(a.id));
  el.authorPick.replaceChildren(
    h('option', { value: '' }, free.length ? 'Pick a saved author' : state.allAuthors.length ? 'All saved authors are added' : 'No saved authors yet'),
    ...free.map((a) => h('option', { value: String(a.id) }, a.social_url ? `${a.name} (${a.social_url})` : a.name)),
  );
  if (free.some((a) => String(a.id) === keep)) el.authorPick.value = keep;
  const adding = document.activeElement === el.authorAdd;
  el.authorAdd.disabled = !free.length;
  if (held) refocus(() => el.authorList.querySelector<HTMLElement>(`[aria-label="${held}"]`), () => el.authorList.querySelector<HTMLElement>(`[aria-label="${held.replace(/^Move (.*) up$/, 'Remove $1')}"]`), () => el.authorList.querySelector('button'), el.authorPick);
  else if (adding) refocus(el.authorAdd, el.authorPick, () => el.authorNew.querySelector('summary'));
}
function moveAuthor(i: number, d: number) {
  const a = state.authors;
  [a[i], a[i + d]] = [a[i + d], a[i]];
  renderAuthors();
  markDirty(false);
}
function removeAuthor(i: number) {
  state.authors.splice(i, 1);
  renderAuthors();
  markDirty(false);
}
el.authorAdd.addEventListener('click', () => {
  const id = Number(el.authorPick.value);
  if (!id) return say('Pick a saved author first, or add a new one below.', 'err');
  if (state.authors.length >= 10) return say('A post can have at most 10 authors.', 'err');
  state.authors.push(id);
  renderAuthors();
  markDirty(false);
  say(`Added ${authorName(id)} as an author. Save to keep it.`, 'ok');
});
el.naSave.addEventListener('click', () =>
  void guard(async () => {
    const name = el.naName.value.trim();
    const social = el.naUrl.value.trim();
    if (!name) throw new ApiError(422, 'invalid', 'the author needs a name');
    if (social && !/^https?:\/\//i.test(social)) throw new ApiError(422, 'invalid', 'the social link must start with https:// or http://');
    const a = await api<{ id: number; name: string }>('POST', '/authors', { name, social_url: social || null });
    await loadAuthors();
    if (!state.authors.includes(a.id) && state.authors.length < 10) state.authors.push(a.id);
    el.naName.value = el.naUrl.value = '';
    el.authorNew.open = false;
    renderAuthors();
    markDirty(false);
    say(`Saved the new author ${a.name} and added them to this post. Save the post to keep it.`, 'ok');
  }, { area: 'author', after: () => el.authorNew.querySelector('summary') }),
);

// ---------- images: button, paste, drop, cover, social image, import flags ----------
let pending: UploadTarget | null = null;
let pendingFile: File | null = null;
let thumbUrl = '';
function pickImage(t: UploadTarget) {
  if (!state.r2) return say(describe(new ApiError(503, 'r2_unavailable')), 'err');
  pending = t;
  el.imgFile.value = '';
  el.imgFile.click();
}
el.imgFile.addEventListener('change', () => {
  const f = el.imgFile.files?.[0];
  if (f && pending) openImageDialog(f, pending);
});
function openImageDialog(file: File, t: UploadTarget) {
  if (!state.r2) return say(describe(new ApiError(503, 'r2_unavailable')), 'err');
  if (!file.type.startsWith('image/')) return say('That file is not an image.', 'err');
  pending = t;
  pendingFile = file;
  if (thumbUrl) URL.revokeObjectURL(thumbUrl);
  thumbUrl = URL.createObjectURL(file);
  el.imgDlgThumb.src = thumbUrl;
  el.imgDlgFile.textContent = `${file.name || 'pasted image'} (${Math.round(file.size / 1024)} KB). It is resized to WebP, at most 1600 px on the long edge.`;
  const inline = t.kind === 'inline' || t.kind === 'flag';
  el.imgExtra.hidden = !inline;
  el.imgDlgH.textContent = t.kind === 'cover' ? 'Upload cover image' : t.kind === 'og' ? 'Upload social image' : 'Upload image';
  el.imgOk.textContent = inline ? 'Upload and insert' : 'Upload';
  el.imgAlt.value = t.kind === 'flag' ? (el.md.value.match(new RegExp(`!\\[([^\\]]*)\\]\\(\\s*<?${t.src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))?.[1] ?? '') : '';
  el.imgCaption.value = '';
  el.imgSize.value = 'normal';
  el.imgDlgMsg.textContent = '';
  clearFields(el.imgForm);
  el.imgOk.disabled = el.imgCancel.disabled = false;
  el.imgDlg.showModal();
  el.imgAlt.focus();
}
el.imgCancel.addEventListener('click', () => el.imgDlg.close());
el.imgDlg.addEventListener('close', () => {
  pending = null;
  pendingFile = null;
  if (thumbUrl) URL.revokeObjectURL(thumbUrl);
  thumbUrl = '';
});
el.imgDlg.addEventListener('cancel', (e) => {
  if (el.imgOk.disabled) e.preventDefault(); // uploading: wait for it
});
el.imgForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void doUpload();
});
async function doUpload() {
  const file = pendingFile;
  const t = pending;
  if (!file || !t) return;
  const alt = el.imgAlt.value.trim();
  const slug = el.slug.value.trim() || slugify(el.title.value);
  const fail = (m: string, field?: HTMLElement) => {
    el.imgDlgMsg.textContent = m;
    say(m, 'err');
    if (field) markField(field, m, el.imgDlgMsg);
  };
  clearField(el.imgAlt);
  if (!alt) return fail(describe(new ApiError(422, 'invalid', 'alt text is required')), el.imgAlt);
  if (!slug) return fail(describe(new ApiError(422, 'invalid', 'give the post a title or slug first, images are stored under it')));
  el.imgOk.disabled = el.imgCancel.disabled = true;
  el.imgDlgMsg.textContent = 'Resizing and uploading...';
  try {
    const rs = await resizeToWebp(file);
    const fd = new FormData();
    fd.set('file', rs.blob, 'image.webp');
    fd.set('slug', slug);
    fd.set('alt', alt);
    fd.set('width', String(rs.width));
    fd.set('height', String(rs.height));
    const r = await upload(fd);
    rememberAsset(r.id, r.url, r.width, r.height, alt);
    let where = '';
    if (t.kind === 'cover') {
      state.coverId = r.id;
      where = ' as the cover';
    } else if (t.kind === 'og') {
      state.ogId = r.id;
      where = ' as the social image';
    } else if (t.kind === 'flag') {
      const esc = t.src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const next = el.md.value.replace(new RegExp(`(\\]\\(\\s*)<?${esc}>?`, 'g'), `$1${r.url}`).replace(new RegExp(`(src\\s*=\\s*["']?)${esc}`, 'g'), `$1${r.url}`);
      replaceText({ text: next, start: el.md.selectionStart, end: el.md.selectionStart });
      el.flagList.querySelectorAll('li').forEach((li) => li.dataset.src === t.src && li.remove());
      el.importFlags.hidden = !el.flagList.children.length;
      where = ` in place of ${t.src}`;
    } else {
      const ins = imageMarkdown(r.url, alt, el.imgCaption.value, el.imgSize.value as 'normal' | 'wide' | 'full');
      const s = Math.min(t.start, el.md.value.length);
      const next = insertBlock({ text: el.md.value, start: s, end: Math.min(Math.max(t.end, s), el.md.value.length) }, ins);
      replaceText(next);
      where = ' and inserted it';
    }
    el.imgDlg.close();
    markDirty(true);
    syncUi();
    say(`Uploaded ${r.width} x ${r.height} WebP${where}. Save the post to keep the link.`, 'ok');
  } catch (e) {
    fail(e instanceof ApiError ? describe(e) : (e as Error).message || describe(e));
  } finally {
    el.imgOk.disabled = el.imgCancel.disabled = false;
    if (el.imgDlg.open) refocus(el.imgOk);
  }
}
const imageFrom = (list: FileList | null | undefined) => [...(list ?? [])].find((f) => f.type.startsWith('image/'));
el.md.addEventListener('paste', (e) => {
  const f = imageFrom(e.clipboardData?.files);
  if (!f) return;
  e.preventDefault();
  openImageDialog(f, { kind: 'inline', start: el.md.selectionStart, end: el.md.selectionEnd });
});
el.md.addEventListener('dragover', (e) => {
  if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }
});
el.md.addEventListener('drop', (e) => {
  const f = imageFrom(e.dataTransfer?.files);
  if (!f) return;
  e.preventDefault();
  // drop point when the browser can tell it, else the caret
  let at = el.md.selectionStart;
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  const pos = doc.caretPositionFromPoint?.(e.clientX, e.clientY);
  if (pos && pos.offsetNode === el.md) at = pos.offset;
  openImageDialog(f, { kind: 'inline', start: at, end: at });
});
el.coverBtn.addEventListener('click', () => pickImage({ kind: 'cover' }));
el.ogBtn.addEventListener('click', () => pickImage({ kind: 'og' }));
el.coverClear.addEventListener('click', () => {
  state.coverId = null;
  markDirty(false);
  syncUi();
  refocus(el.coverBtn);
});
el.ogClear.addEventListener('click', () => {
  state.ogId = null;
  markDirty(false);
  syncUi();
  refocus(el.ogBtn);
});

// ---------- .md import ----------
el.importBtn.addEventListener('click', () => {
  el.importFile.value = '';
  el.importFile.click();
});
el.importFile.addEventListener('change', async () => {
  const f = el.importFile.files?.[0];
  if (!f || state.busy) return;
  if (f.size > 1_000_000) return say('That file is over 1 MB, the limit for one post.', 'err');
  if ((state.dirty || el.md.value.trim() || state.post) && !(await ask(`Start a new post from "${f.name}"? The editor is replaced; unsaved changes stay in this browser.`, 'Import', 'Import a Markdown file?'))) return;
  const text = await f.text();
  const r = importMarkdown(text);
  fillForm(null);
  el.title.value = r.meta.title ?? f.name.replace(/\.(md|markdown|txt)$/i, '');
  el.slug.value = r.meta.slug && /^[a-z0-9][a-z0-9-]{0,79}$/.test(r.meta.slug) ? r.meta.slug : slugify(el.title.value);
  state.slugTouched = !!r.meta.slug;
  el.tags.value = (r.meta.tags ?? []).join(', ');
  el.excerpt.value = r.meta.excerpt ?? '';
  el.md.value = r.markdown;
  if (r.meta.date) {
    el.when.value = toLocalInput(r.meta.date);
    if (r.meta.date > Date.now()) el.fStatus.value = 'scheduled';
  }
  el.flagList.replaceChildren(
    ...r.localImages.map((src) => {
      const li = h('li', {}, h('code', {}, src), btn('Upload', () => pickImage({ kind: 'flag', src }), `Upload the image for ${src}`));
      li.dataset.src = src;
      return li;
    }),
  );
  el.importFlags.hidden = !r.localImages.length;
  state.dirty = true;
  scheduleAutosave();
  syncUi();
  void renderPreview();
  const n = r.localImages.length;
  say(`Imported "${f.name}".${n ? ` ${n} local image(s) need uploading (listed above the editor).` : ''}${r.warnings.filter((w) => !/local image/.test(w)).map((w) => ` ${w}`).join('')} Save to keep it.`, 'ok');
});

// ---------- revisions ----------
async function loadRevs() {
  const p = state.post;
  const held = (el.revList.contains(document.activeElement) && document.activeElement?.getAttribute('aria-label')) || null;
  el.revList.replaceChildren();
  el.revEmpty.hidden = !!p;
  if (!p) return;
  try {
    const revs = await api<Rev[]>('GET', `/posts/${p.id}/revisions`);
    el.revList.replaceChildren(
      ...revs.map((r) =>
        h('li', {}, h('span', { class: 'rtext' }, `v${r.version} \u00B7 ${r.action} \u00B7 ${fmt(r.created_at)}`), btn('View', () => void viewRev(r.id), `View version ${r.version}`), btn('Restore', () => void restoreRev(r), `Restore version ${r.version}`)),
      ),
    );
    if (held) refocus(() => el.revList.querySelector<HTMLElement>(`[aria-label="${held}"]`), el.saveBtn);
  } catch (e) {
    say(describe(e), 'err');
  }
}
async function viewRev(id: number) {
  await guard(async () => {
    const r = await api<{ version: number; action: string; snapshot: Post }>('GET', `/revisions/${id}`);
    const old = r.snapshot.markdown ?? '';
    const diff = await lineDiff(old, el.md.value);
    const changed = diff.filter((d) => d.op !== 'eq').length;
    el.revViewH.textContent = `Version ${r.version} (${r.action}): ${r.snapshot.title}${r.snapshot.title !== el.title.value ? ` (title now: ${el.title.value})` : ''} \u00B7 ${changed ? `${changed} changed line(s)` : 'same text as the editor'}`;
    el.revDiff.replaceChildren(...diff.map((d) => h('li', { class: `d-${d.op}` }, h('span', { class: 'dm' }, d.op === 'add' ? '+' : d.op === 'del' ? '-' : ' '), d.text || ' ')));
    el.revPre.textContent = old || '(empty)';
    el.revView.hidden = false;
  });
}
async function restoreRev(r: Rev) {
  if (state.busy) return;
  if (state.dirty && !(await ask('Restoring replaces the editor content with that version. Your unsaved changes stay in this browser.', 'Restore', 'Restore this version?'))) return;
  await guard(async () => {
    const p = await api<Post>('POST', `/revisions/${r.id}/restore`, {});
    await reopen(p.id);
    await loadRevs(); // so that the button is there again when focus returns to it
    say(`Restored version ${r.version} as the new version ${p.version}.`, 'ok');
  }, { after: () => el.revList.querySelector<HTMLElement>(`[aria-label="Restore version ${r.version}"]`) });
}

// ---------- audit ----------
type Audit = { id: number; action: string; entity: string; entity_id: number | null; summary: string; actor: string; at: number };
async function loadAudit(reset: boolean) {
  if (reset) state.auditBefore = null;
  try {
    const q = state.auditBefore ? `&before=${state.auditBefore}` : '';
    const rows = await api<Audit[]>('GET', `/audit?limit=50${q}`);
    const items = rows.map((a) => h('li', {}, h('span', { class: 'rtext' }, `${fmt(a.at)} \u00B7 ${a.actor} \u00B7 ${a.action} ${a.entity}${a.entity_id ? ` #${a.entity_id}` : ''}`), h('span', { class: 'muted' }, ` ${a.summary}`)));
    if (reset) el.auditList.replaceChildren(...items);
    else el.auditList.append(...items);
    if (rows.length) state.auditBefore = rows[rows.length - 1].id;
    el.auditMore.hidden = rows.length < 50;
    if (!reset) refocus(el.auditMore, el.auditList);
    if (reset && !rows.length) el.auditList.append(h('li', { class: 'muted' }, 'Nothing yet.'));
  } catch (e) {
    say(describe(e), 'err');
  }
}
el.auditMore.addEventListener('click', () => void loadAudit(false));

// ---------- boot ----------
let settingsOpen = false;
try { settingsOpen = localStorage.getItem('admin-settings-open') === '1'; } catch { /* ignore */ }
setSettings(settingsOpen);
void preloadPipeline();
fillForm(null);
void loadMe().then(() => syncUi());
void loadAuthors();
