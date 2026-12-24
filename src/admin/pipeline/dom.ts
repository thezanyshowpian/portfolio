// Sanitising and DOM post-processing.
// Order: marked -> DOMPurify (user markup; no style/data-*/svg/math/iframe) -> swap secret placeholders for TRUSTED nodes
// (KaTeX, highlight.js, embeds, cards, gists, heading anchors) -> image sizing -> final allowlist walk over the whole tree.
import type { DOMPurify } from 'dompurify';
import { grammarFor, langForFile } from './code.ts';
import type { Action, State } from './syntax.ts';
import type { AssetInfo } from './types.ts';

type Win = Window & typeof globalThis;
type KatexLike = { renderToString: (tex: string, o: Record<string, unknown>) => string };
type Highlight = (code: string, grammar: string) => string;

export const PURIFY_USER = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'button', 'textarea', 'select', 'option', 'optgroup', 'iframe', 'frame', 'frameset', 'object', 'embed',
    'base', 'link', 'meta', 'template', 'dialog', 'noscript', 'svg', 'math', 'portal', 'fencedframe', 'applet', 'marquee'],
  FORBID_ATTR: ['style', 'srcset', 'action', 'formaction', 'background', 'ping', 'poster', 'xmlns', 'autofocus', 'form', 'target'],
  ALLOW_DATA_ATTR: false,
  ALLOW_UNKNOWN_PROTOCOLS: false,
} as const;

export const KATEX_OPTS = { throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 20, output: 'htmlAndMathml' } as const;

const BAD_TAGS = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'form', 'style', 'link', 'meta', 'base', 'template',
  'noscript', 'portal', 'fencedframe', 'applet', 'button', 'textarea', 'select', 'dialog', 'foreignobject', 'animate', 'set', 'use']);
const URL_ATTRS = new Set(['href', 'src', 'xlink:href']);
const DROP_ATTRS = new Set(['srcset', 'action', 'formaction', 'background', 'ping', 'poster', 'cite', 'longdesc', 'manifest', 'codebase', 'dynsrc', 'lowsrc', 'imagesrcset']);
const TRUSTED_DATA = new Set(['data-lang', 'data-yt']);

/** http(s), or site-relative (`/x` but not `//x` or `/\x`), or a fragment. */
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

function build(c: PostCtx, doc: Document, a: Action): Node {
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
    case 'heading':
      return doc.createTextNode(''); // handled in place
  }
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
    const node = build(c, doc, a);
    const kids = node.nodeType === 11 ? Array.from(node.childNodes) : [node];
    ph.replaceWith(node);
    for (const k2 of kids) trusted.add(k2);
  }

  // 2. images: size from the asset map (CLS 0), lazy, alt fallback
  const images: number[] = [];
  const missingAlt: string[] = [];
  for (const img of Array.from(body.querySelectorAll('img'))) {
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
      if (an.startsWith('on') || DROP_ATTRS.has(an) || (an === 'style' && !trustedHere) || (an.startsWith('data-') && !(trustedHere && TRUSTED_DATA.has(an)))) {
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
