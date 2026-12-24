// marked extensions for the post syntax of spec blog.md section 5.
// Everything that must not pass through the user-HTML sanitiser as markup (math, code, embeds, cards, gists,
// heading ids) is emitted as an empty placeholder element carrying a per-render secret class `pp-<nonce>-<n>`.
// dom.ts swaps the placeholders for trusted nodes AFTER DOMPurify has cleaned the user markup.
import type { MarkedExtension, RendererThis, Token, TokenizerThis, Tokens } from 'marked';
import { parseInfo } from './code.ts';
import { xStatusRef } from '../../server/oembed.ts';
import type { Gist, TocEntry, XOembed } from './types.ts';

export type Action =
  | { t: 'math'; tex: string; display: boolean }
  | { t: 'code'; code: string; lang: string; title: string; src?: string }
  | { t: 'yt'; id: string }
  | { t: 'card'; href: string; title: string; desc: string; host: string }
  | { t: 'gist'; url: string; label: string; gist: Gist | null }
  | { t: 'vimeo'; id: string; hash: string }
  | { t: 'video'; src: string; poster: string }
  | { t: 'x'; user: string; id: string; url: string; oembed: XOembed | null }
  | { t: 'quote'; href: string; title: string; author: string; site: string }
  | { t: 'heading'; id: string };

export type State = {
  nonce: string;
  actions: Action[];
  warnings: string[];
  toc: TocEntry[];
  slug: (text: string) => string;
  footDefs: Map<string, Token[]>;
  footOrder: string[];
  hasMath: boolean;
  hasCode: boolean;
};

const CALLOUTS: Record<string, string> = { note: 'Note', tip: 'Tip', warning: 'Warning', important: 'Important', caution: 'Caution' };

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function ph(st: State, a: Action, tag: 'span' | 'div' | 'figure', inner = ''): string {
  st.actions.push(a);
  return `<${tag} class="pp-${st.nonce}-${st.actions.length - 1}">${inner}</${tag}>`;
}

/**
 * Fast `start` helper for block syntax: finds `needle` with indexOf, then tests the sticky regex `re`
 * at the start of that line. Only line starts are returned, so paragraphs are never cut mid-line.
 */
function lineStart(src: string, needle: string, re: RegExp): number | undefined {
  let from = 0;
  for (;;) {
    const i = src.indexOf(needle, from);
    if (i < 0) return undefined;
    const ls = src.lastIndexOf('\n', i - 1) + 1;
    re.lastIndex = ls;
    if (re.test(src)) return ls;
    from = i + needle.length;
  }
}

// ---- block patterns (anchored ^ for the tokenizer, sticky twins for start()) ----
const IMG_SRC = String.raw`!\[([^\]\n]*)\]\(\s*<?([^\s<>()]+)>?(?:\s+(?:"([^"\n]*)"|'([^'\n]*)'))?\s*\)`;
const FIGURE = new RegExp(String.raw`^ {0,3}${IMG_SRC}(?:\{(normal|wide|full)\})?[ \t]*(?:\n+|$)`);
const FIGURE_Y = new RegExp(FIGURE.source.slice(1), 'y');
const IMG_LINE = new RegExp(String.raw`^\s*${IMG_SRC}\s*$`);
const MATH_BLOCK = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/;
const MATH_BLOCK_Y = new RegExp(MATH_BLOCK.source.slice(1), 'y');
const DIRECTIVE = /^ {0,3}::(youtube|gist|card|video|x|quote)\[([^\]\n]*)\](?:\{([^}\n]*)\})?[ \t]*(?:\n+|$)/;
const DIRECTIVE_Y = new RegExp(DIRECTIVE.source.slice(1), 'y');
const CONTAINER = /^ {0,3}:::(gallery|references)[ \t]*\n([\s\S]*?)\n {0,3}:::[ \t]*(?:\n+|$)/;
const CONTAINER_Y = new RegExp(CONTAINER.source.slice(1), 'y');
const QUOTE = /^ {0,3}:::quote\[([^\]\n]*)\](?:\{([^}\n]*)\})?[ \t]*(?:\n([\s\S]*?))?\n {0,3}:::[ \t]*(?:\n+|$)/;
const QUOTE_Y = new RegExp(QUOTE.source.slice(1), 'y');
const CALLOUT = /^ {0,3}>[ \t]?\[!(note|tip|warning|important|caution)\][ \t]*(?:\n|$)((?: {0,3}>[^\n]*(?:\n|$))*)\n*/i;
const CALLOUT_Y = new RegExp(CALLOUT.source.slice(1), 'yi');
const FOOTDEF = /^ {0,3}\[\^([^\]\s]{1,40})\]:[ \t]*([^\n]*(?:\n(?: {2,}|\t)[^\n]*)*)(?:\n+|$)/;
const FOOTDEF_Y = new RegExp(FOOTDEF.source.slice(1), 'y');
// inline
const MATH_INLINE_DISPLAY = /^\$\$((?:\\.|[^\\$])+?)\$\$/;
const MATH_INLINE = /^\$(?![\s$])((?:\\.|[^\\$\n])+?)(?<!\s)\$(?!\d)/;
const FOOTREF = /^\[\^([^\]\s]{1,40})\]/;

type Img = { alt: string; src: string; caption: string; size: 'normal' | 'wide' | 'full' };
function imgFrom(m: RegExpMatchArray, size?: string): Img {
  return { alt: m[1], src: m[2], caption: m[3] ?? m[4] ?? '', size: (size as Img['size']) || 'normal' };
}
function figureHtml(i: Img, cls: string): string {
  const cap = i.caption ? `<figcaption>${esc(i.caption)}</figcaption>` : '';
  return `<figure class="${cls}"><img src="${esc(i.src)}" alt="${esc(i.alt)}">${cap}</figure>`;
}

const YT_HOSTS = new Set(['youtu.be', 'www.youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com']);
export function youtubeId(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!YT_HOSTS.has(u.hostname.toLowerCase()) || u.username || u.password || u.port) return null;
  let id: string | null = null;
  if (u.hostname.endsWith('youtu.be')) id = u.pathname.slice(1);
  else if (u.pathname === '/watch') id = u.searchParams.get('v');
  else id = u.pathname.match(/^\/(?:embed|shorts|live|v)\/([^/]+)\/?$/)?.[1] ?? null;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}

export function httpUrl(raw: string): URL | null {
  try {
    const u = new URL(raw.trim());
    if ((u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password && u.hostname) return u;
  } catch {
    /* fall through */
  }
  return null;
}

/** Normalised href (quotes and spaces percent-encoded); no trailing slash added to a bare origin. */
function cardHref(u: URL, raw: string): string {
  const h = u.href;
  return u.pathname === '/' && !u.search && !u.hash && !raw.trim().endsWith('/') ? h.slice(0, -1) : h;
}

export function gistRef(raw: string): { url: string; user: string; id: string } | null {
  const m = raw.trim().match(/^https:\/\/gist\.github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([0-9a-f]{6,64})\/?$/);
  return m ? { url: `https://gist.github.com/${m[1]}/${m[2]}`, user: m[1], id: m[2] } : null;
}

const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);
export function vimeoRef(raw: string): { id: string; hash: string } | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!VIMEO_HOSTS.has(u.hostname.toLowerCase()) || u.username || u.password || u.port) return null;
  let id: string | undefined;
  let hash: string | undefined;
  if (u.hostname.toLowerCase() === 'player.vimeo.com') id = u.pathname.match(/^\/video\/(\d{1,12})\/?$/)?.[1];
  else {
    const m = u.pathname.match(/^\/(\d{1,12})(?:\/([^/]+))?\/?$/);
    id = m?.[1];
    hash = m?.[2];
  }
  if (!id) return null;
  const q = u.searchParams.get('h');
  if (q !== null) {
    if (hash !== undefined && hash !== q) return null;
    hash = q;
  }
  if (hash !== undefined && !/^[0-9a-f]{6,16}$/.test(hash)) return null;
  return { id, hash: hash ?? '' };
}

const OWN_SLUG = String.raw`[a-z0-9][a-z0-9-]{0,79}`;
const OWN_VIDEO = new RegExp(String.raw`^/media/posts/${OWN_SLUG}/\d{1,12}\.(mp4|webm)$`);
export const OWN_POSTER = new RegExp(String.raw`^/media/posts/${OWN_SLUG}/\d{1,12}\.(?:webp|png|jpg)$`);
export function ownVideo(raw: string): { src: string; type: 'video/mp4' | 'video/webm' } | null {
  const s = raw.trim();
  const m = s.match(OWN_VIDEO);
  return m ? { src: s, type: m[1] === 'mp4' ? 'video/mp4' : 'video/webm' } : null;
}
/** Stops script URLs hiding in an otherwise valid http(s) link (the server blocklist scans tags). */
export function cleanLink(u: URL): boolean {
  let h = u.href;
  try {
    h = decodeURIComponent(h);
  } catch {
    /* keep encoded */
  }
  return !/(?:javascript|vbscript):|data:text\/html/.test(h.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase());
}

function attrs(s: string | undefined): Record<string, string> {
  const o: Record<string, string> = {};
  for (const m of (s ?? '').matchAll(/(\w+)=(?:"([^"]*)"|'([^']*)')/g)) o[m[1].toLowerCase()] = (m[2] ?? m[3]).slice(0, 300);
  return o;
}

/** Plain text of inline tokens (heading text for slugs and the TOC). */
export function plainText(tokens: Token[] | undefined): string {
  let s = '';
  for (const t of tokens ?? []) {
    const g = t as Tokens.Generic;
    if (t.type === 'text' || t.type === 'escape' || t.type === 'codespan') s += g.tokens ? plainText(g.tokens) : (g.text ?? '');
    else if (t.type === 'math') s += g.tex;
    else if (t.type === 'image') s += g.text ?? '';
    else if (t.type === 'footnoteRef' || t.type === 'html' || t.type === 'br') s += t.type === 'br' ? ' ' : '';
    else if (g.tokens) s += plainText(g.tokens);
    else if (typeof g.text === 'string') s += g.text;
  }
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

export function extensions(st: State): MarkedExtension {
  return {
    gfm: true,
    breaks: false,
    extensions: [
      {
        name: 'callout',
        level: 'block',
        start: (src: string) => lineStart(src, '[!', CALLOUT_Y),
        tokenizer(this: TokenizerThis, src: string) {
          const m = CALLOUT.exec(src);
          if (!m) return undefined;
          const inner = m[2].replace(/^ {0,3}>[ \t]?/gm, '');
          return { type: 'callout', raw: m[0], kind: m[1].toLowerCase(), tokens: this.lexer.blockTokens(inner, []) };
        },
        renderer(this: RendererThis, t: Tokens.Generic) {
          const kind = t.kind as string;
          return `<aside class="callout callout-${kind}" role="note"><p class="callout-title">${CALLOUTS[kind]}</p>${this.parser.parse(t.tokens ?? [])}</aside>`;
        },
        childTokens: ['tokens'],
      },
      {
        name: 'mathBlock',
        level: 'block',
        start: (src: string) => lineStart(src, '$$', MATH_BLOCK_Y),
        tokenizer(src: string) {
          const m = MATH_BLOCK.exec(src);
          if (!m || !m[1].trim()) return undefined;
          st.hasMath = true;
          return { type: 'mathBlock', raw: m[0], tex: m[1].trim() };
        },
        renderer: (t: Tokens.Generic) => ph(st, { t: 'math', tex: t.tex, display: true }, 'div'),
      },
      {
        name: 'container',
        level: 'block',
        start: (src: string) => lineStart(src, ':::', CONTAINER_Y),
        tokenizer(this: TokenizerThis, src: string) {
          const m = CONTAINER.exec(src);
          if (!m) return undefined;
          if (m[1] === 'references') return { type: 'references', raw: m[0], tokens: this.lexer.blockTokens(m[2], []) };
          const imgs: Img[] = [];
          const bad: string[] = [];
          for (const line of m[2].split('\n')) {
            if (!line.trim()) continue;
            const im = line.match(IMG_LINE);
            if (im) imgs.push(imgFrom(im));
            else bad.push(line.trim());
          }
          return { type: 'gallery', raw: m[0], imgs, bad };
        },
      },
      {
        name: 'quoteBlock',
        level: 'block',
        start: (src: string) => lineStart(src, ':::quote[', QUOTE_Y),
        tokenizer(this: TokenizerThis, src: string) {
          const m = QUOTE.exec(src);
          if (!m) return undefined;
          // body = paragraphs with inline formatting only; anything else (directives, headings, lists...) stays plain text
          const paras = (m[3] ?? '').split(/\n[ \t]*\n/).map((p) => p.trim()).filter(Boolean);
          return { type: 'quoteBlock', raw: m[0], arg: m[1], attrs: attrs(m[2]), head: m[0].split('\n')[0].trim(), paras: paras.map((p) => this.lexer.inline(p.replace(/\n/g, ' '), [])), lines: paras };
        },
        renderer(this: RendererThis, t: Tokens.Generic) {
          const paras = (t.paras as Token[][]).map((p) => `<p>${this.parser.parseInline(p)}</p>`).join('');
          const u = httpUrl(t.arg);
          if (!u || !cleanLink(u)) {
            st.warnings.push(`Quote needs an http(s) link: ${String(t.head).slice(0, 120)}`);
            return `<p>${esc(String(t.head))}</p>${paras}`;
          }
          for (const l of t.lines as string[]) if (/^::\w/.test(l)) st.warnings.push(`Directives are not allowed inside a quote and are shown as text: ${l.slice(0, 60)}`);
          const host = u.hostname.replace(/^www\./, '');
          const a = t.attrs as Record<string, string>;
          return ph(st, { t: 'quote', href: cardHref(u, t.arg), title: a.title || host, author: a.author || '', site: a.site || (a.title && a.title !== host ? host : '') }, 'figure', `<blockquote>${paras}</blockquote>`);
        },
      },
      {
        name: 'references',
        renderer(this: RendererThis, t: Tokens.Generic) {
          return `<section class="references"><h2 id="references">References</h2>${this.parser.parse(t.tokens ?? [])}</section>`;
        },
        childTokens: ['tokens'],
      },
      {
        name: 'gallery',
        renderer(t: Tokens.Generic) {
          const imgs = t.imgs as Img[];
          for (const b of t.bad as string[]) st.warnings.push(`Gallery: ignored a line that is not an image: ${b.slice(0, 80)}`);
          if (imgs.length < 2 || imgs.length > 3) st.warnings.push(`Gallery has ${imgs.length} image(s); use 2 or 3.`);
          if (!imgs.length) return '';
          const n = imgs.length >= 3 ? 3 : 2;
          return `<div class="gallery gallery-${n}">${imgs.map((i) => figureHtml(i, 'fig')).join('')}</div>`;
        },
      },
      {
        name: 'directive',
        level: 'block',
        start: (src: string) => lineStart(src, '::', DIRECTIVE_Y),
        tokenizer(src: string) {
          const m = DIRECTIVE.exec(src);
          if (!m) return undefined;
          return { type: 'directive', raw: m[0], kind: m[1], arg: m[2], attrs: attrs(m[3]), gist: undefined, x: undefined };
        },
        renderer(t: Tokens.Generic) {
          const raw = String(t.raw).trim();
          const fail = (why: string) => {
            st.warnings.push(`${why}: ${raw.slice(0, 120)}`);
            return `<p>${esc(raw)}</p>`;
          };
          if (t.kind === 'youtube') {
            const id = youtubeId(t.arg);
            return id ? ph(st, { t: 'yt', id }, 'div') : fail('Not a YouTube video link');
          }
          if (t.kind === 'card') {
            const u = httpUrl(t.arg);
            if (!u) return fail('Link cards need an http(s) URL');
            const host = u.hostname.replace(/^www\./, '');
            return ph(st, { t: 'card', href: cardHref(u, t.arg), title: t.attrs.title || host, desc: t.attrs.desc || '', host }, 'div');
          }
          if (t.kind === 'quote') return fail('A lone ::quote line is not a quote (use :::quote[...] ... :::)');
          if (t.kind === 'video') {
            const v = vimeoRef(t.arg);
            if (v) return ph(st, { t: 'vimeo', id: v.id, hash: v.hash }, 'div');
            const own = ownVideo(t.arg);
            if (!own) return fail('Not a Vimeo link or an own /media/posts/<slug>/<id>.mp4|webm video');
            let poster = '';
            if (t.attrs.poster) {
              if (OWN_POSTER.test(t.attrs.poster)) poster = t.attrs.poster;
              else st.warnings.push(`Video poster ignored (it must be an own /media/posts/ webp, png or jpg image): ${t.attrs.poster.slice(0, 80)}`);
            }
            return ph(st, { t: 'video', src: own.src, poster }, 'div');
          }
          if (t.kind === 'x') {
            const x = xStatusRef(t.arg);
            if (!x) return fail('Not an X post link (https://x.com/<user>/status/<id>)');
            return ph(st, { t: 'x', user: x.user, id: x.id, url: x.url, oembed: t.x ?? null }, 'div');
          }
          const g = gistRef(t.arg);
          if (!g) return fail('Not a gist link (https://gist.github.com/<user>/<id>)');
          if (!t.gist) st.warnings.push(`Gist could not be fetched, stored as a link card: ${g.url}`);
          return ph(st, { t: 'gist', url: g.url, label: `${g.user}/${g.id.slice(0, 8)}`, gist: t.gist ?? null }, 'div');
        },
      },
      {
        name: 'figure',
        level: 'block',
        start: (src: string) => lineStart(src, '![', FIGURE_Y),
        tokenizer(src: string) {
          const m = FIGURE.exec(src);
          if (!m) return undefined;
          return { type: 'figure', raw: m[0], img: imgFrom(m, m[5]) };
        },
        renderer(t: Tokens.Generic) {
          const i = t.img as Img;
          return figureHtml(i, i.size === 'normal' ? 'fig' : `fig fig-${i.size}`);
        },
      },
      {
        name: 'footnoteDef',
        level: 'block',
        start: (src: string) => lineStart(src, '[^', FOOTDEF_Y),
        tokenizer(this: TokenizerThis, src: string) {
          const m = FOOTDEF.exec(src);
          if (!m) return undefined;
          const label = m[1].toLowerCase();
          const tokens = this.lexer.inline(m[2].replace(/\n\s+/g, ' ').trim(), []);
          if (st.footDefs.has(label)) st.warnings.push(`Footnote [^${m[1]}] is defined twice; the first one is used.`);
          else st.footDefs.set(label, tokens);
          return { type: 'footnoteDef', raw: m[0], label, tokens };
        },
        renderer: () => '',
        childTokens: ['tokens'],
      },
      {
        name: 'mathInline',
        level: 'inline',
        start: (src: string) => {
          const i = src.indexOf('$');
          return i < 0 ? undefined : i;
        },
        tokenizer(src: string) {
          const m = MATH_INLINE_DISPLAY.exec(src) ?? MATH_INLINE.exec(src);
          if (!m) return undefined;
          st.hasMath = true;
          return { type: 'math', raw: m[0], tex: m[1].trim(), display: m[0].startsWith('$$') };
        },
      },
      { name: 'math', renderer: (t: Tokens.Generic) => ph(st, { t: 'math', tex: t.tex, display: t.display }, 'span') },
      {
        name: 'footnoteRef',
        level: 'inline',
        start: (src: string) => {
          const i = src.indexOf('[^');
          return i < 0 ? undefined : i;
        },
        tokenizer(src: string) {
          const m = FOOTREF.exec(src);
          if (!m || !st.footDefs.has(m[1].toLowerCase())) return undefined;
          return { type: 'footnoteRef', raw: m[0], label: m[1].toLowerCase() };
        },
        renderer(t: Tokens.Generic) {
          let n = st.footOrder.indexOf(t.label) + 1;
          const again = n > 0;
          if (!again) n = st.footOrder.push(t.label);
          return `<sup class="fnref"><a href="#fn-${n}"${again ? '' : ` id="fnref-${n}"`}>${n}</a></sup>`;
        },
      },
      {
        // synthetic token appended by the engine after lexing
        name: 'footnotes',
        renderer(this: RendererThis) {
          if (!st.footOrder.length) return '';
          let items = '';
          for (let i = 0; i < st.footOrder.length; i++) {
            const n = i + 1;
            items += `<li id="fn-${n}">${this.parser.parseInline(st.footDefs.get(st.footOrder[i]) ?? [])} <a class="fnback" href="#fnref-${n}">↩</a></li>`;
          }
          return `<section class="footnotes"><h2 id="footnotes">Footnotes</h2><ol>${items}</ol></section>`;
        },
      },
    ],
    renderer: {
      heading(this: RendererThis, t: Tokens.Heading) {
        let depth = t.depth;
        if (depth === 1) {
          depth = 2;
          st.warnings.push(`"# ${plainText(t.tokens).slice(0, 60)}" was turned into a level-2 heading (the post title is the only h1).`);
        }
        const inner = this.parser.parseInline(t.tokens);
        if (depth > 4) return `<h${depth}>${inner}</h${depth}>`;
        const text = plainText(t.tokens);
        const id = st.slug(text);
        if (depth <= 3) st.toc.push({ id, text: text.slice(0, 200), level: depth as 2 | 3 });
        st.actions.push({ t: 'heading', id });
        return `<h${depth} class="pp-${st.nonce}-${st.actions.length - 1}">${inner}</h${depth}>`;
      },
      code(t: Tokens.Code) {
        const { lang, title } = parseInfo(t.codeBlockStyle === 'indented' ? '' : t.lang);
        st.hasCode = true;
        return ph(st, { t: 'code', code: t.text, lang, title }, 'div');
      },
    },
  };
}
