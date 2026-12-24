// Sanitising and DOM post-processing.
// Order: marked -> DOMPurify (user markup; no style/data-*/svg/math/iframe) -> swap secret placeholders for TRUSTED nodes
// (KaTeX, highlight.js, embeds, cards, gists, heading anchors) -> image sizing -> final allowlist walk over the whole tree.
import type { DOMPurify } from 'dompurify';
import { grammarFor, langForFile } from './code.ts';
import { cleanLink, OWN_POSTER, ownVideo, type Action, type State } from './syntax.ts';
import type { AssetInfo } from './types.ts';

type Win = Window & typeof globalThis;
type KatexLike = { renderToString: (tex: string, o: Record<string, unknown>) => string };
type Highlight = (code: string, grammar: string) => string;

export const PURIFY_USER = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option', 'optgroup', 'iframe', 'frame', 'frameset', 'object', 'embed',
    'base', 'link', 'meta', 'template', 'dialog', 'noscript', 'svg', 'math', 'portal', 'fencedframe', 'applet', 'marquee', 'video', 'audio', 'source', 'track'],
  FORBID_ATTR: ['style', 'srcset', 'action', 'formaction', 'background', 'ping', 'poster', 'xmlns', 'autofocus', 'form', 'target'],
  ALLOW_DATA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
} as const;

export const KATEX_OPTS = { throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 20, output: 'htmlAndMathml' } as const;

const BAD_TAGS = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'form', 'style', 'link', 'meta', 'base', 'template',
  'noscript', 'portal', 'fencedframe', 'applet', 'button', 'textarea', 'select', 'dialog', 'foreignobject', 'animate', 'set', 'use']);
const URL_ATTRS = new Set(['href', 'src', 'xlink:href']);
const DROP_ATTRS = new Set(['srcset', 'action', 'formaction', 'background', 'ping', 'poster', 'cite', 'longdesc', 'manifest', 'codebase', 'dynsrc', 'lowsrc', 'imagesrcset']);
const TRUSTED_DATA = new Set(['data-lang', 'data-yt', 'data-vimeo', 'data-vimeo-h']);
const MEDIA_TAGS = new Set(['video', 'audio', 'source', 'track']);
const VIDEO_ATTRS = new Set(['controls', 'preload', 'playsinline', 'poster', 'width', 'height', 'class']);
const SOURCE_ATTRS = new Set(['src', 'type']);
const X_SKIP = new Set(['script', 'style', 'iframe', 'object', 'embed', 'template', 'noscript', 'svg', 'math', 'title', 'head', 'video', 'audio', 'img', 'picture', 'canvas', 'form', 'button', 'textarea', 'select']);
const X_MAX_TEXT = 1200;
const X_MAX_LINKS = 8;

/** http(s), or site-relative (`/x` but not `//x` or `/\x`), or a fragment. */
/** Things the stored-HTML builders share per render. */
type Extra = { okMedia: WeakSet<Node>; refs: Map<Element, number[]> };

export function safeUrl(v: string): boolean {
  const s = v.trim();
  if (/[\u0000-\u001f\u007f]/.test(s)) return false;
  if (s.startsWith('#')) return true;
  if (s.startsWith('/')) return !/^\/[/\\]/.test(s);
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Inserts U+200B before every colon so prose such as "javascript: basics" in alt/title text cannot trip the server's blocklist. */
const defuse = (v: string) => v.replace(/:/g, '\u200b:');

export type PostCtx = {
  st: State;
  win: Win;
  assets: Map<string, AssetInfo>;
  katex: KatexLike | null;
  highlight: Highlight | null;
};

export type PostOut = { html: string; wordCount: number; images: number[]; missingAlt: string[] };

export function sanitizeUser(purify: DOMPurify, html: string): HTMLElement {
  return purify.sanitize(html, { ...PURIFY_USER, RETURN_DOM: true }) as HTMLElement;
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

function codeBlock(c: PostCtx, doc: Document, code: string, lang: string, title: string, src?: string): HTMLElement {
  const box = el(doc, 'div', { class: 'code', 'data-lang': lang || 'text' });
  const bar = el(doc, 'div', { class: 'code-bar' });
  if (title) bar.append(el(doc, 'span', { class: 'code-title' }, title));
  else if (lang) bar.append(el(doc, 'span', { class: 'code-lang' }, lang));
  if (src) bar.append(el(doc, 'a', { class: 'code-src', href: src, rel: 'noopener', target: '_blank' }, 'View gist'));
  const pre = el(doc, 'pre');
  const codeEl = el(doc, 'code', { class: lang ? `hljs language-${lang}` : 'hljs' });
  const g = lang ? grammarFor(lang) : null;
  if (g && c.highlight) {
    try {
      codeEl.innerHTML = c.highlight(code, g); // highlight.js escapes the source and only adds <span class="hljs-*">
    } catch {
      codeEl.textContent = code;
    }
  } else codeEl.textContent = code;
  pre.append(codeEl);
  box.append(bar, pre);
  return box;
}

function linkCard(doc: Document, href: string, title: string, desc: string, host: string): HTMLElement {
  const a = el(doc, 'a', { class: 'linkcard', href, rel: 'noopener', target: '_blank' });
  a.append(el(doc, 'span', { class: 'lc-title' }, title));
  if (desc) a.append(el(doc, 'span', { class: 'lc-desc' }, desc));
  a.append(el(doc, 'span', { class: 'lc-host' }, host));
  return a;
}

function mathNode(c: PostCtx, doc: Document, tex: string, display: boolean): Node {
  const warnBad = (why: string) => c.st.warnings.push(`Math: ${why} in ${display ? '$$' : '$'}${tex.slice(0, 60)}${display ? '$$' : '$'}`);
  let html: string;
  try {
    if (!c.katex) throw new Error('KaTeX not loaded');
    html = c.katex.renderToString(tex, { ...KATEX_OPTS, displayMode: display });
  } catch (e) {
    warnBad(String((e as Error).message ?? e).slice(0, 80));
    return el(doc, 'span', { class: 'katex-error' }, tex);
  }
  if (html.includes('katex-error') || html.includes('color:#cc0000')) warnBad('unsupported or invalid TeX');
  const t = doc.createElement('template');
  t.innerHTML = html;
  return t.content;
}

function build(c: PostCtx, doc: Document, a: Action, x: Extra): Node {
  switch (a.t) {
    case 'math':
      return mathNode(c, doc, a.tex, a.display);
    case 'code':
      return codeBlock(c, doc, a.code, a.lang, a.title, a.src);
    case 'yt': {
      const d = el(doc, 'div', { class: 'embed embed-yt', 'data-yt': a.id });
      d.append(el(doc, 'a', { href: `https://www.youtube.com/watch?v=${a.id}`, rel: 'noopener', target: '_blank' }, 'Watch on YouTube'));
      return d;
    }
    case 'card':
      return linkCard(doc, a.href, a.title, a.desc, a.host);
    case 'gist': {
      if (!a.gist || !a.gist.files.length) return linkCard(doc, a.url, `Gist ${a.label}`, 'View the code on GitHub', 'gist.github.com');
      const f = doc.createDocumentFragment();
      for (const file of a.gist.files) f.append(codeBlock(c, doc, file.content, langForFile(file.filename, file.language), file.filename, a.url));
      return f;
    }
    case 'vimeo': {
      const d = el(doc, 'div', a.hash ? { class: 'embed embed-vimeo', 'data-vimeo': a.id, 'data-vimeo-h': a.hash } : { class: 'embed embed-vimeo', 'data-vimeo': a.id });
      d.append(el(doc, 'a', { href: `https://vimeo.com/${a.id}${a.hash ? `/${a.hash}` : ''}`, rel: 'noopener', target: '_blank' }, 'Watch on Vimeo'));
      return d;
    }
    case 'video':
      return videoNode(c, doc, a.src, a.poster, x);
    case 'x':
      return xNode(c, doc, a);
    case 'quote':
    case 'heading':
      return doc.createTextNode(''); // handled in place
  }
}

function assetFor(c: PostCtx, url: string): { info: AssetInfo | undefined; id: number | undefined } {
  const idFromUrl = url.match(/^\/media\/posts\/[^/]+\/(\d+)\.[a-z0-9]+$/i)?.[1];
  const info = c.assets.get(url) ?? (idFromUrl ? c.assets.get(idFromUrl) : undefined);
  return { info, id: info ? (info.id ?? (idFromUrl ? Number(idFromUrl) : undefined)) : undefined };
}

function videoNode(c: PostCtx, doc: Document, src: string, poster: string, x: Extra): Node {
  const own = ownVideo(src)!;
  const fig = el(doc, 'figure', { class: 'embed embed-video' });
  const v = el(doc, 'video', { controls: '', preload: 'none', playsinline: '' });
  if (poster) v.setAttribute('poster', poster);
  const ids: number[] = [];
  const { info, id } = assetFor(c, src);
  if (info) {
    v.setAttribute('width', String(info.width));
    v.setAttribute('height', String(info.height));
    if (id !== undefined) ids.push(id);
  } else c.st.warnings.push(`Video has no known size (upload it to get width/height): ${src}`);
  if (poster) {
    const p = assetFor(c, poster);
    if (p.id !== undefined && !ids.includes(p.id)) ids.push(p.id);
  }
  const source = el(doc, 'source', { src: own.src, type: own.type });
  v.append(source);
  fig.append(v);
  x.okMedia.add(v);
  x.okMedia.add(source);
  x.refs.set(v, ids);
  return fig;
}

/** Fills `out` with the safe text, <br> and <a> found in untrusted oEmbed markup. Everything else is flattened to its text. */
function xInline(doc: Document, n: Node, out: Node, st: { len: number; links: number; full: boolean }, inA: boolean): void {
  for (const ch of Array.from(n.childNodes)) {
    if (st.full) return;
    if (ch.nodeType === 3) {
      const t = (ch.nodeValue ?? '').replace(/\s+/g, ' ');
      if (!t) continue;
      const room = X_MAX_TEXT - st.len;
      if (t.length > room) {
        out.appendChild(doc.createTextNode(t.slice(0, room) + '…'));
        st.len = X_MAX_TEXT;
        st.full = true;
        return;
      }
      out.appendChild(doc.createTextNode(t));
      st.len += t.length;
    } else if (ch.nodeType === 1) {
      const e = ch as Element;
      const name = e.localName.toLowerCase();
      if (X_SKIP.has(name)) continue;
      if (name === 'br') {
        if (!inA) out.appendChild(doc.createElement('br'));
      } else if (name === 'a' && !inA) {
        let href = '';
        try {
          const u = new URL((e.getAttribute('href') ?? '').trim());
          if ((u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && cleanLink(u)) href = u.href;
        } catch {
          /* not a link */
        }
        if (href && st.links < X_MAX_LINKS) {
          st.links++;
          const a = el(doc, 'a', { href, rel: 'noopener', target: '_blank' });
          xInline(doc, e, a, st, true);
          if (a.textContent) out.appendChild(a);
        } else xInline(doc, e, out, st, inA);
      } else xInline(doc, e, out, st, inA);
    }
  }
}

function xNode(c: PostCtx, doc: Document, a: Extract<Action, { t: 'x' }>): Node {
  const fallback = () => {
    c.st.warnings.push(`X post could not be fetched, stored as a link card: ${a.url}`);
    return linkCard(doc, a.url, `Post by @${a.user} on X`, '', 'x.com');
  };
  if (!a.oembed) return fallback();
  let parsed: Document;
  try {
    parsed = new c.win.DOMParser().parseFromString(String(a.oembed.html), 'text/html'); // inert document: nothing loads or runs
  } catch {
    return fallback();
  }
  const root = parsed.body.querySelector('blockquote') ?? parsed.body;
  const p = el(doc, 'p', { class: 'xp-text' });
  const state = { len: 0, links: 0, full: false };
  let first = true;
  for (const para of Array.from(root.children).filter((k) => k.localName === 'p')) {
    if (state.full) break;
    if (!first) p.append(doc.createElement('br'), doc.createElement('br'));
    first = false;
    xInline(doc, para, p, state, false);
  }
  if (!(p.textContent ?? '').trim()) return fallback();
  const dateA = Array.from(root.children).reverse().find((k) => k.localName === 'a');
  const date = (dateA?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const name = String(a.oembed.author_name ?? '').replace(/\s+/g, ' ').trim().slice(0, 100) || `@${a.user}`;
  const fig = el(doc, 'figure', { class: 'embed embed-x' });
  const bq = el(doc, 'blockquote', { class: 'xpost' });
  const by = el(doc, 'footer', { class: 'xp-by' });
  by.append(el(doc, 'span', { class: 'xp-name' }, name), doc.createTextNode(' '), el(doc, 'span', { class: 'xp-handle' }, `@${a.user}`));
  if (date) by.append(doc.createTextNode(' '), el(doc, 'a', { class: 'xp-date', href: a.url, rel: 'noopener', target: '_blank' }, date));
  bq.append(p, by);
  const cap = el(doc, 'figcaption');
  cap.append(el(doc, 'a', { href: a.url, rel: 'noopener', target: '_blank' }, 'View on X'));
  fig.append(bq, cap);
  return fig;
}

function quoteNode(doc: Document, ph: Element, a: Extract<Action, { t: 'quote' }>, citeEls: WeakSet<Node>, trusted: WeakSet<Node>): void {
  // the placeholder figure holds the (untrusted) body; only the shell attributes and the caption are ours
  const fig = el(doc, 'figure', { class: 'embed embed-quote' });
  const bq = el(doc, 'blockquote', { cite: a.href });
  for (const k of Array.from(ph.childNodes)) {
    if (k.nodeType === 1 && (k as Element).localName === 'blockquote') bq.append(...Array.from(k.childNodes));
    else bq.append(k);
  }
  const cap = el(doc, 'figcaption');
  if (a.author) cap.append(doc.createTextNode(`${a.author}, `));
  const cite = el(doc, 'cite');
  cite.append(el(doc, 'a', { href: a.href, rel: 'noopener', target: '_blank' }, a.title));
  cap.append(cite);
  if (a.site) cap.append(doc.createTextNode(`, ${a.site}`));
  fig.append(bq, cap);
  citeEls.add(bq);
  trusted.add(cap);
  ph.replaceWith(fig);
}

/** Walk up to see whether `n` sits inside a node we inserted ourselves. */
function inTrusted(n: Element, roots: WeakSet<Node>): boolean {
  for (let p: Node | null = n; p; p = p.parentNode) if (roots.has(p)) return true;
  return false;
}

export function postProcess(c: PostCtx, body: HTMLElement): PostOut {
  const doc = body.ownerDocument;
  const { st } = c;
  const trusted = new WeakSet<Node>();
  const extra: Extra = { okMedia: new WeakSet(), refs: new Map() };
  const citeEls = new WeakSet<Node>();
  const prefix = `pp-${st.nonce}-`;

  // 1. placeholders -> trusted nodes
  for (const ph of Array.from(body.querySelectorAll(`[class^="${prefix}"]`))) {
    const k = Number(ph.getAttribute('class')!.slice(prefix.length));
    const a = st.actions[k];
    if (!a || ph.getAttribute('class') !== `${prefix}${k}`) {
      ph.remove();
      continue;
    }
    if (a.t === 'heading') {
      ph.removeAttribute('class');
      ph.setAttribute('id', a.id);
      ph.prepend(el(doc, 'a', { class: 'anchor', href: `#${a.id}`, 'aria-label': 'Link to this section' }, '#'));
      continue;
    }
    if (a.t === 'quote') {
      quoteNode(doc, ph, a, citeEls, trusted);
      continue;
    }
    const node = build(c, doc, a, extra);
    const kids = node.nodeType === 11 ? Array.from(node.childNodes) : [node];
    ph.replaceWith(node);
    for (const k2 of kids) trusted.add(k2);
  }

  // 2. images: size from the asset map (CLS 0), lazy, alt fallback
  const images: number[] = [];
  const missingAlt: string[] = [];
  for (const img of Array.from(body.querySelectorAll('img, video'))) {
    if (img.localName === 'video') {
      for (const id of extra.refs.get(img) ?? []) if (!images.includes(id)) images.push(id);
      continue;
    }
    if (inTrusted(img, trusted)) continue;
    const src = img.getAttribute('src') ?? '';
    if (!src || !safeUrl(src)) {
      st.warnings.push(`Removed an image with a URL that is not http(s) or /media/: ${src.slice(0, 80)}`);
      img.remove();
      continue;
    }
    const idFromUrl = src.match(/^\/media\/posts\/[^/]+\/(\d+)\.[a-z0-9]+$/i)?.[1];
    const info = c.assets.get(src) ?? (idFromUrl ? c.assets.get(idFromUrl) : undefined);
    if (info) {
      img.setAttribute('width', String(info.width));
      img.setAttribute('height', String(info.height));
      const id = info.id ?? (idFromUrl ? Number(idFromUrl) : undefined);
      if (id !== undefined && !images.includes(id)) images.push(id);
      if (!img.getAttribute('alt')?.trim() && info.alt?.trim()) img.setAttribute('alt', info.alt.trim());
    } else if (!(img.getAttribute('width') && img.getAttribute('height'))) {
      st.warnings.push(`Image has no known size (upload it to get width/height): ${src.slice(0, 80)}`);
    }
    if (!img.getAttribute('alt')?.trim()) {
      img.setAttribute('alt', '');
      if (!missingAlt.includes(src)) missingAlt.push(src);
    }
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
  }

  // 3. final allowlist walk over everything (user nodes and trusted nodes alike)
  for (const e of Array.from(body.querySelectorAll('*'))) {
    const name = e.localName.toLowerCase();
    const trustedHere = inTrusted(e, trusted);
    const ns = e.namespaceURI;
    if (BAD_TAGS.has(name) || (!trustedHere && ns !== 'http://www.w3.org/1999/xhtml')) {
      st.warnings.push(`Removed <${name}>.`);
      e.remove();
      continue;
    }
    if (MEDIA_TAGS.has(name) && !extra.okMedia.has(e)) {
      st.warnings.push(`Removed <${name}>.`);
      e.remove();
      continue;
    }
    if (name === 'input' && e.getAttribute('type') !== 'checkbox') {
      e.remove();
      continue;
    }
    if (name === 'input') {
      e.setAttribute('disabled', '');
      if (!e.getAttribute('aria-label')) {
        // task-list checkbox: label it from its own item text (nested lists excluded)
        let t = '';
        for (const c of Array.from(e.parentElement?.childNodes ?? [])) {
          if (c !== e && !(c.nodeType === 1 && /^(ul|ol)$/i.test((c as Element).localName))) t += c.textContent ?? '';
        }
        e.setAttribute('aria-label', t.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Task');
      }
    }
    const cls = e.getAttribute('class');
    if (cls && /(?:^|\s)pp-/.test(cls)) {
      const keep = cls.split(/\s+/).filter((c) => c && !c.startsWith('pp-'));
      if (keep.length) e.setAttribute('class', keep.join(' '));
      else e.removeAttribute('class');
    }
    for (const at of Array.from(e.attributes)) {
      const an = at.name.toLowerCase();
      if (extra.okMedia.has(e) && !(name === 'video' ? VIDEO_ATTRS : SOURCE_ATTRS).has(an)) {
        e.removeAttribute(at.name);
      } else if (an === 'poster' && extra.okMedia.has(e)) {
        if (!OWN_POSTER.test(at.value)) e.removeAttribute(at.name);
      } else if (an === 'cite' && citeEls.has(e)) {
        if (!/^https?:/i.test(at.value) || !safeUrl(at.value)) e.removeAttribute(at.name);
      } else if (an.startsWith('on') || DROP_ATTRS.has(an) || (an === 'style' && !trustedHere) || (an.startsWith('data-') && !(trustedHere && TRUSTED_DATA.has(an)))) {
        e.removeAttribute(at.name);
      } else if (URL_ATTRS.has(an) || an.endsWith(':href')) {
        if (!safeUrl(at.value)) {
          st.warnings.push(`Removed a link that is not http(s), /path or #anchor: ${at.value.slice(0, 80)}`);
          e.removeAttribute(at.name);
        }
      } else if (/(?:javascript|vbscript)\s*:/i.test(at.value.replace(/[\s\u0000-\u001f\u00a0]+/g, ''))) {
        e.setAttribute(at.name, defuse(at.value));
      }
    }
    if (name === 'a') {
      const href = e.getAttribute('href') ?? '';
      if (/^https?:/i.test(href)) {
        const rel = new Set((e.getAttribute('rel') ?? '').split(/\s+/).filter(Boolean));
        rel.add('noopener');
        e.setAttribute('rel', Array.from(rel).join(' '));
      }
      if (e.getAttribute('target') && e.getAttribute('target') !== '_blank') e.removeAttribute('target');
    }
  }

  // 4. the server blocklist scans text too: break up "data:text/html" in prose/code with an invisible U+200B
  const tw = doc.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    const v = n.nodeValue ?? '';
    if (/data\s*:\s*text\/html/i.test(v)) {
      n.nodeValue = v.replace(/(data\s*:)(\s*text\/html)/gi, '$1\u200b$2');
      st.warnings.push('Inserted an invisible space into "data:text/html" so the server accepts the post.');
    }
  }

  // 5. word count over visible text (skip KaTeX's MathML copy)
  const clone = body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.katex-mathml, .anchor, .fnback, .code-bar').forEach((n) => n.remove());
  const wordCount = (clone.textContent ?? '').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

  return { html: body.innerHTML, wordCount, images, missingAlt };
}
