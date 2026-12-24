// The heavy half of the pipeline (marked, DOMPurify, and on demand KaTeX / highlight.js). Loaded by index.ts with import().
import createDOMPurify, { type DOMPurify } from 'dompurify';
import { Marked, type Token, type Tokens } from 'marked';
import { findUnsafeHtml } from '../../server/validate.ts';
import { loadHighlighter } from './code.ts';
import { postProcess, sanitizeUser } from './dom.ts';
import { extensions, gistRef, type State } from './syntax.ts';
import { xStatusRef } from '../../server/oembed.ts';
import { makeSlugger } from './slug.ts';
import type { FetchGist, FetchX, Gist, RenderCtx, RenderResult, XOembed } from './types.ts';

type Win = Window & typeof globalThis;
const purifiers = new WeakMap<object, DOMPurify>();
let katexP: Promise<{ renderToString: (t: string, o: Record<string, unknown>) => string }> | null = null;

const MAX_GIST_FILES = 10;
// Gists are cached per fetcher for the page's lifetime (live preview re-renders often; GitHub allows 60 unauthenticated calls/hour).
const gistCache = new WeakMap<FetchGist, Map<string, Promise<Gist>>>();
function cachedGist(f: FetchGist, url: string, id: string): Promise<Gist> {
  let m = gistCache.get(f);
  if (!m) gistCache.set(f, (m = new Map()));
  let p = m.get(id);
  if (!p) {
    p = f(url, id);
    m.set(id, p);
    p.catch(() => m.delete(id)); // a failure may be retried on the next render
  }
  return p;
}
const MAX_GIST_BYTES = 200_000;

const MAX_X = 10;
const xCache = new WeakMap<FetchX, Map<string, Promise<XOembed>>>();
function cachedX(f: FetchX, url: string, user: string, id: string): Promise<XOembed> {
  let m = xCache.get(f);
  if (!m) xCache.set(f, (m = new Map()));
  let p = m.get(url);
  if (!p) {
    p = f(url, user, id);
    m.set(url, p);
    p.catch(() => m.delete(url));
  }
  return p;
}

/** Default X fetcher: the same-origin, Access-guarded oEmbed proxy (spec blog.md section 10.4). */
export const fetchXFromAdmin: FetchX = async (url) => {
  const r = await fetch('/api/admin/oembed?url=' + encodeURIComponent(url), { credentials: 'same-origin', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`oEmbed answered ${r.status}`);
  return (await r.json()) as XOembed;
};

function nonce(win: Win): string {
  const b = new Uint8Array(9);
  (win.crypto ?? globalThis.crypto).getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** Default gist fetcher: GitHub REST API from the browser (CORS allowed, unauthenticated). */
export const fetchGistFromGitHub: FetchGist = async (_url, id) => {
  const r = await fetch(`https://api.github.com/gists/${id}`, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  const j = (await r.json()) as { files?: Record<string, { filename?: string; language?: string | null; content?: string }> };
  return { files: Object.values(j.files ?? {}).map((f) => ({ filename: String(f.filename ?? 'gist'), language: f.language ?? null, content: String(f.content ?? '') })) };
};

function cleanGist(g: Gist, warnings: string[], url: string): Gist {
  let files = g.files.filter((f) => f && typeof f.content === 'string' && typeof f.filename === 'string');
  if (files.length > MAX_GIST_FILES) {
    warnings.push(`Gist ${url} has ${files.length} files; only the first ${MAX_GIST_FILES} are stored.`);
    files = files.slice(0, MAX_GIST_FILES);
  }
  return {
    files: files.map((f) => {
      if (f.content.length <= MAX_GIST_BYTES) return { ...f, filename: f.filename.slice(0, 200) };
      warnings.push(`Gist file ${f.filename} was cut to ${MAX_GIST_BYTES} characters.`);
      return { ...f, filename: f.filename.slice(0, 200), content: f.content.slice(0, MAX_GIST_BYTES) };
    }),
  };
}

export async function render(markdown: string, ctx: RenderCtx = {}): Promise<RenderResult> {
  const win = (ctx.window ?? globalThis) as Win;
  let purify = purifiers.get(win);
  if (!purify) {
    purify = createDOMPurify(win);
    purifiers.set(win, purify);
  }
  const st: State = {
    nonce: nonce(win),
    actions: [],
    warnings: [],
    toc: [],
    slug: makeSlugger(['footnotes', 'references']),
    footDefs: new Map(),
    footOrder: [],
    hasMath: false,
    hasCode: false,
  };
  const md = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const m = new Marked(); // never the global `marked` (src/admin/render.ts uses it)
  m.use(extensions(st));
  const tokens = m.lexer(md);

  // gists are fetched between lexing and parsing so rendering stays synchronous
  const gists: Tokens.Generic[] = [];
  const xs: Tokens.Generic[] = [];
  m.walkTokens(tokens, (t: Token) => {
    if (t.type === 'code') st.hasCode = true;
    else if (t.type === 'directive' && (t as Tokens.Generic).kind === 'gist') gists.push(t as Tokens.Generic);
    else if (t.type === 'directive' && (t as Tokens.Generic).kind === 'x') xs.push(t as Tokens.Generic);
  });
  const fetchGist = ctx.fetchGist ?? fetchGistFromGitHub;
  await Promise.all(
    gists.map(async (t) => {
      const g = gistRef(t.arg);
      if (!g) return;
      try {
        t.gist = cleanGist(await cachedGist(fetchGist, g.url, g.id), st.warnings, g.url);
        if (t.gist.files.length) st.hasCode = true;
      } catch {
        t.gist = null;
      }
    }),
  );

  const fetchX = ctx.fetchX ?? fetchXFromAdmin;
  if (xs.length > MAX_X) st.warnings.push(`Only the first ${MAX_X} X posts of a post are embedded; the rest become link cards.`);
  await Promise.all(
    xs.slice(0, MAX_X).map(async (t) => {
      const x = xStatusRef(t.arg);
      if (!x) return;
      try {
        const o = await cachedX(fetchX, x.url, x.user, x.id);
        t.x = o && typeof o === 'object' && typeof o.html === 'string' ? { html: o.html.slice(0, 20_000), author_name: typeof o.author_name === 'string' ? o.author_name.slice(0, 200) : undefined } : null;
      } catch {
        t.x = null;
      }
    }),
  );

  const [katex, hl] = await Promise.all([
    st.hasMath ? (katexP ??= import('katex').then((k) => k.default)) : null,
    st.hasCode ? loadHighlighter() : null,
  ]);

  tokens.push({ type: 'footnotes', raw: '' } as Tokens.Generic);
  const raw = m.parser(tokens);
  for (const [label] of st.footDefs) if (!st.footOrder.includes(label)) st.warnings.push(`Footnote [^${label}] is never referenced.`);

  const body = sanitizeUser(purify, raw);

  const out = postProcess({ st, win, assets: ctx.assets ?? new Map(), katex, highlight: hl ? hl.highlight : null }, body);
  const unsafe = findUnsafeHtml(out.html);
  if (unsafe) st.warnings.push(`The server will refuse this HTML (${unsafe}). Usually a code sample or formula containing that text; reword it.`);
  return { html: out.html, toc: st.toc, wordCount: out.wordCount, images: out.images, missingAlt: out.missingAlt, warnings: st.warnings };
}
