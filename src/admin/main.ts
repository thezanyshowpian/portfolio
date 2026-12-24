import { api, upload, describe, ApiError } from './api.ts';
import { loadRenderer, type AssetInfo } from './render.ts';
import { resizeToWebp } from './image.ts';

type Post = {
  id: number; slug: string; title: string; kind: 'post' | 'reference'; status: 'draft' | 'published' | 'scheduled';
  publish_at: number | null; excerpt: string; cover_asset_id: number | null; html: string; markdown: string; tags: string[];
  ref_url: string | null; ref_source: string | null; version: number; assets?: Array<{ id: number; r2_key: string; width: number; height: number; alt: string }>;
};
type ListItem = Pick<Post, 'id' | 'slug' | 'title' | 'kind' | 'status' | 'publish_at' | 'version'> & { updated_at: number };
type Rev = { id: number; version: number; action: string; created_at: number };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = {
  who: $('who'), status: $('status'), undoRow: $('undoRow'), undoBtn: $('undoBtn'), themeBtn: $('themeBtn'),
  tabPosts: $('tabPosts'), tabAudit: $('tabAudit'), viewPosts: $('viewPosts'), viewAudit: $('viewAudit'),
  newBtn: $('newBtn'), filter: $<HTMLSelectElement>('filter'), postList: $('postList'), listEmpty: $('listEmpty'),
  editH: $('editH'), title: $<HTMLInputElement>('fTitle'), slug: $<HTMLInputElement>('fSlug'), kind: $<HTMLSelectElement>('fKind'),
  tags: $<HTMLInputElement>('fTags'), refFields: $('refFields'), refUrl: $<HTMLInputElement>('fRefUrl'), refSource: $<HTMLInputElement>('fRefSource'),
  excerpt: $<HTMLTextAreaElement>('fExcerpt'), md: $<HTMLTextAreaElement>('fMd'), preview: $('preview'),
  r2Note: $('r2Note'), imgFile: $<HTMLInputElement>('imgFile'), imgAlt: $<HTMLInputElement>('imgAlt'), imgInsert: $<HTMLButtonElement>('imgInsert'),
  imgCover: $<HTMLButtonElement>('imgCover'), coverClear: $('coverClear'), coverInfo: $('coverInfo'),
  saveBtn: $<HTMLButtonElement>('saveBtn'), pubBtn: $<HTMLButtonElement>('pubBtn'), unpubBtn: $<HTMLButtonElement>('unpubBtn'),
  schedAt: $<HTMLInputElement>('schedAt'), schedBtn: $<HTMLButtonElement>('schedBtn'), prevLinkBtn: $<HTMLButtonElement>('prevLinkBtn'),
  delBtn: $<HTMLButtonElement>('delBtn'), reloadBtn: $('reloadBtn'), linkRow: $('linkRow'), linkOut: $<HTMLInputElement>('linkOut'), copyBtn: $('copyBtn'),
  revEmpty: $('revEmpty'), revList: $('revList'), revView: $('revView'), revViewH: $('revViewH'), revPre: $('revPre'),
  auditList: $('auditList'), auditMore: $('auditMore'),
};

const state = {
  post: null as Post | null, // null = new post not saved yet
  dirty: false,
  slugTouched: false,
  coverId: null as number | null,
  assets: new Map<string, AssetInfo>(),
  r2: true,
  busy: false,
  lastDeleted: null as { id: number; title: string } | null,
  auditBefore: null as number | null,
};

// ---- helpers ----
const say = (msg: string, kind: 'ok' | 'err' | '' = '') => {
  el.status.textContent = msg;
  el.status.className = `status ${kind}`;
};
const fmt = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : '');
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
function setBusy(b: boolean) {
  state.busy = b;
  document.querySelectorAll<HTMLButtonElement>('.actions button, #imgInsert, #imgCover, #newBtn').forEach((x) => (x.disabled = b));
}
async function guard<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (state.busy) return undefined;
  setBusy(true);
  try {
    return await fn();
  } catch (e) {
    say(describe(e), 'err');
    if (e instanceof ApiError && e.code === 'version_conflict') el.reloadBtn.hidden = false;
    return undefined;
  } finally {
    setBusy(false);
    syncButtons();
  }
}

// ---- theme ----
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

// ---- tabs ----
function showTab(t: 'posts' | 'audit') {
  el.viewPosts.hidden = t !== 'posts';
  el.viewAudit.hidden = t !== 'audit';
  el.tabPosts.setAttribute('aria-pressed', String(t === 'posts'));
  el.tabAudit.setAttribute('aria-pressed', String(t === 'audit'));
  if (t === 'audit') void loadAudit(true);
}
el.tabPosts.addEventListener('click', () => showTab('posts'));
el.tabAudit.addEventListener('click', () => showTab('audit'));

// ---- me ----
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

// ---- post list ----
async function loadList() {
  const q = el.filter.value ? `?status=${encodeURIComponent(el.filter.value)}` : '';
  try {
    const rows = await api<ListItem[]>('GET', `/posts${q}`);
    el.postList.replaceChildren(
      ...rows.map((p) => {
        const b = h('button', { type: 'button', class: 'pitem' }, h('span', { class: 'ptitle' }, p.title || '(untitled)'), h('span', { class: `chip ${p.status}` }, p.status), h('span', { class: 'pmeta' }, `${p.kind} \u00B7 ${p.slug}`));
        if (state.post?.id === p.id) b.setAttribute('aria-current', 'true');
        b.addEventListener('click', () => void openPost(p.id));
        return h('li', {}, b);
      }),
    );
    el.listEmpty.hidden = rows.length > 0;
  } catch (e) {
    say(describe(e), 'err');
  }
}
el.filter.addEventListener('change', () => void loadList());

// ---- editor state <-> form ----
function syncButtons() {
  const p = state.post;
  const st = p?.status ?? 'draft';
  el.saveBtn.textContent = st === 'draft' ? 'Save draft' : 'Save changes';
  el.pubBtn.textContent = st === 'published' ? 'Republish now' : 'Publish';
  el.unpubBtn.hidden = !p || st === 'draft';
  el.delBtn.hidden = !p;
  el.prevLinkBtn.hidden = !p;
  el.editH.textContent = p ? `Edit: ${p.title}` : 'New post';
  el.refFields.hidden = el.kind.value !== 'reference';
  el.coverClear.hidden = state.coverId === null;
  el.coverInfo.hidden = state.coverId === null;
  el.coverInfo.textContent = state.coverId === null ? '' : `Cover image: asset #${state.coverId}`;
  el.imgInsert.disabled = el.imgCover.disabled = state.busy || !state.r2;
}

function fillForm(p: Post | null) {
  state.post = p;
  state.dirty = false;
  state.slugTouched = !!p;
  state.coverId = p?.cover_asset_id ?? null;
  state.assets = new Map();
  for (const a of p?.assets ?? []) state.assets.set(`/media/${a.r2_key}`, { width: a.width, height: a.height, alt: a.alt });
  el.title.value = p?.title ?? '';
  el.slug.value = p?.slug ?? '';
  el.kind.value = p?.kind ?? 'post';
  el.tags.value = (p?.tags ?? []).join(', ');
  el.refUrl.value = p?.ref_url ?? '';
  el.refSource.value = p?.ref_source ?? '';
  el.excerpt.value = p?.excerpt ?? '';
  el.md.value = p?.markdown ?? '';
  el.schedAt.value = '';
  el.linkRow.hidden = true;
  el.reloadBtn.hidden = true;
  el.revView.hidden = true;
  syncButtons();
  void renderPreview();
  void loadRevs();
  void loadList();
}

function readForm() {
  const tags = el.tags.value.split(',').map((t) => t.trim()).filter(Boolean);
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
  };
}

async function currentHtml(): Promise<string> {
  const render = await loadRenderer();
  return render(el.md.value, state.assets);
}

let prevTimer = 0;
async function renderPreview() {
  try {
    const render = await loadRenderer();
    const html = render(el.md.value, state.assets);
    el.preview.innerHTML = html;
    el.preview.querySelectorAll<HTMLElement>('pre, table').forEach((n) => n.setAttribute('tabindex', '0'));
    el.preview.dataset.ready = '1';
  } catch {
    el.preview.textContent = 'The preview could not load.';
  }
}

function markDirty() {
  state.dirty = true;
  window.clearTimeout(prevTimer);
  prevTimer = window.setTimeout(() => void renderPreview(), 120);
}
el.title.addEventListener('input', () => {
  if (!state.slugTouched) el.slug.value = slugify(el.title.value);
  markDirty();
});
el.slug.addEventListener('input', () => {
  state.slugTouched = true;
  markDirty();
});
el.kind.addEventListener('change', () => { syncButtons(); markDirty(); });
for (const n of [el.tags, el.refUrl, el.refSource, el.excerpt, el.md]) n.addEventListener('input', markDirty);
el.md.addEventListener('input', markDirty);
window.addEventListener('beforeunload', (e) => {
  if (state.dirty) e.preventDefault();
});

// ---- actions ----
async function openPost(id: number) {
  if (state.dirty && !window.confirm('Discard unsaved changes in the editor?')) return;
  await guard(async () => {
    const p = await api<Post>('GET', `/posts/${id}`);
    fillForm(p);
    say(`Opened "${p.title}" (version ${p.version}).`);
  });
}

async function saveCore(): Promise<Post> {
  const f = readForm();
  const html = await currentHtml();
  if (!f.title) throw new ApiError(422, 'invalid', 'title is required');
  if (!f.slug) f.slug = slugify(f.title);
  const p = state.post;
  let saved: Post;
  if (!p) {
    saved = await api<Post>('POST', '/posts', { ...f, html, status: 'draft' });
  } else {
    saved = await api<Post>('PUT', `/posts/${p.id}`, { ...f, html, expected_version: p.version });
  }
  return saved;
}

function afterSave(saved: Post, msg: string) {
  const keepAssets = state.assets;
  fillForm({ ...saved, assets: undefined });
  state.assets = keepAssets;
  say(msg, 'ok');
}

el.saveBtn.addEventListener('click', () =>
  void guard(async () => {
    const saved = await saveCore();
    afterSave(saved, `Saved "${saved.title}" as ${saved.status} (version ${saved.version}).`);
  }),
);

el.pubBtn.addEventListener('click', () =>
  void guard(async () => {
    const saved = await saveCore();
    const pub = await api<Post>('POST', `/posts/${saved.id}/publish`, {});
    afterSave(pub, `Published "${pub.title}". It is live at /blog/${pub.slug}.`);
  }),
);

el.unpubBtn.addEventListener('click', () =>
  void guard(async () => {
    const p = state.post;
    if (!p) return;
    const r = await api<Post>('POST', `/posts/${p.id}/unpublish`, {});
    await openAfterServerChange(r.id);
    say(`Unpublished "${r.title}". It is a draft again.`, 'ok');
  }),
);

async function openAfterServerChange(id: number) {
  const full = await api<Post>('GET', `/posts/${id}`);
  const keep = state.assets;
  fillForm(full);
  for (const [k, v] of keep) if (!state.assets.has(k)) state.assets.set(k, v);
}

el.schedBtn.addEventListener('click', () =>
  void guard(async () => {
    const at = el.schedAt.value ? new Date(el.schedAt.value).getTime() : NaN;
    if (!Number.isFinite(at) || at <= Date.now()) throw new ApiError(422, 'invalid', 'pick a date and time in the future');
    const saved = await saveCore();
    const r = await api<Post>('POST', `/posts/${saved.id}/publish`, { publish_at: at });
    afterSave(r, `Scheduled "${r.title}" for ${fmt(r.publish_at)}.`);
  }),
);

el.delBtn.addEventListener('click', () =>
  void guard(async () => {
    const p = state.post;
    if (!p) return;
    if (!window.confirm(`Delete "${p.title}"? You can undo this straight afterwards from the history.`)) return;
    await api('DELETE', `/posts/${p.id}?expected_version=${p.version}`);
    state.lastDeleted = { id: p.id, title: p.title };
    fillForm(null);
    el.undoRow.hidden = false;
    say(`Deleted "${p.title}".`, 'ok');
  }),
);

el.undoBtn.addEventListener('click', () =>
  void guard(async () => {
    const d = state.lastDeleted;
    if (!d) return;
    const revs = await api<Rev[]>('GET', `/posts/${d.id}/revisions`);
    if (!revs.length) throw new ApiError(404, 'not_found');
    const r = await api<Post>('POST', `/revisions/${revs[0].id}/restore`, {});
    state.lastDeleted = null;
    el.undoRow.hidden = true;
    await openAfterServerChange(r.id);
    say(`Restored "${r.title}".`, 'ok');
  }),
);

el.reloadBtn.addEventListener('click', () =>
  void guard(async () => {
    const p = state.post;
    if (!p) return;
    await openAfterServerChange(p.id);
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
el.newBtn.addEventListener('click', () => {
  if (state.dirty && !window.confirm('Discard unsaved changes in the editor?')) return;
  fillForm(null);
  say('');
  el.title.focus();
});

// ---- images ----
el.coverClear.addEventListener('click', () => {
  state.coverId = null;
  markDirty();
  syncButtons();
});

async function doUpload(asCover: boolean) {
  const file = el.imgFile.files?.[0];
  const alt = el.imgAlt.value.trim();
  const slug = el.slug.value.trim() || slugify(el.title.value);
  if (!file) throw new ApiError(422, 'invalid', 'choose an image file first');
  if (!alt) throw new ApiError(422, 'invalid', 'alt text is required');
  if (!slug) throw new ApiError(422, 'invalid', 'give the post a title or slug first, images are stored under it');
  let rs;
  try {
    rs = await resizeToWebp(file);
  } catch (e) {
    say((e as Error).message, 'err');
    return;
  }
  const fd = new FormData();
  fd.set('file', rs.blob, 'image.webp');
  fd.set('slug', slug);
  fd.set('alt', alt);
  fd.set('width', String(rs.width));
  fd.set('height', String(rs.height));
  const r = await upload(fd);
  state.assets.set(r.url, { width: r.width, height: r.height, alt });
  if (asCover) {
    state.coverId = r.id;
  } else {
    const ins = `![${alt.replace(/[[\]]/g, '')}](${r.url})`;
    const s = el.md.selectionStart ?? el.md.value.length;
    const e = el.md.selectionEnd ?? s;
    el.md.value = `${el.md.value.slice(0, s)}${ins}${el.md.value.slice(e)}`;
    el.md.selectionStart = el.md.selectionEnd = s + ins.length;
  }
  el.imgFile.value = '';
  el.imgAlt.value = '';
  markDirty();
  say(`Uploaded ${r.width} x ${r.height} WebP${asCover ? ' as the cover' : ' and inserted it'}. Save the post to keep the link.`, 'ok');
}
el.imgInsert.addEventListener('click', () => void guard(() => doUpload(false)));
el.imgCover.addEventListener('click', () => void guard(() => doUpload(true)));

// ---- revisions ----
async function loadRevs() {
  const p = state.post;
  el.revList.replaceChildren();
  el.revEmpty.hidden = !!p;
  if (!p) return;
  try {
    const revs = await api<Rev[]>('GET', `/posts/${p.id}/revisions`);
    el.revList.replaceChildren(
      ...revs.map((r) => {
        const view = h('button', { type: 'button', class: 'btn small' }, 'View');
        const restore = h('button', { type: 'button', class: 'btn small' }, 'Restore');
        view.setAttribute('aria-label', `View version ${r.version}`);
        restore.setAttribute('aria-label', `Restore version ${r.version}`);
        view.addEventListener('click', () => void viewRev(r.id));
        restore.addEventListener('click', () => void restoreRev(r));
        return h('li', {}, h('span', { class: 'rtext' }, `v${r.version} \u00B7 ${r.action} \u00B7 ${fmt(r.created_at)}`), view, restore);
      }),
    );
  } catch (e) {
    say(describe(e), 'err');
  }
}
async function viewRev(id: number) {
  await guard(async () => {
    const r = await api<{ version: number; action: string; snapshot: Post }>('GET', `/revisions/${id}`);
    el.revViewH.textContent = `Version ${r.version} (${r.action}): ${r.snapshot.title}`;
    el.revPre.textContent = r.snapshot.markdown || '(empty)';
    el.revView.hidden = false;
  });
}
async function restoreRev(r: Rev) {
  if (state.dirty && !window.confirm('Restoring replaces the editor content. Discard unsaved changes?')) return;
  await guard(async () => {
    const p = await api<Post>('POST', `/revisions/${r.id}/restore`, {});
    await openAfterServerChange(p.id);
    say(`Restored version ${r.version} as the new version ${p.version}.`, 'ok');
  });
}

// ---- audit ----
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
    if (reset && !rows.length) el.auditList.append(h('li', { class: 'muted' }, 'Nothing yet.'));
  } catch (e) {
    say(describe(e), 'err');
  }
}
el.auditMore.addEventListener('click', () => void loadAudit(false));

// ---- boot ----
syncButtons();
void loadMe().then(() => syncButtons());
void loadList();
void renderPreview();
