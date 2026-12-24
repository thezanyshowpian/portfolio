// Markdown editing actions for the toolbar and keyboard shortcuts. Pure: text + selection in, text + selection out.
export type Sel = { text: string; start: number; end: number };
export type Action = 'bold' | 'italic' | 'link' | 'heading' | 'quote' | 'code' | 'list' | 'math' | 'callout' | 'footnote' | 'table';

const lineStart = (t: string, i: number) => t.lastIndexOf('\n', i - 1) + 1;
const lineEnd = (t: string, i: number) => {
  const n = t.indexOf('\n', i);
  return n < 0 ? t.length : n;
};

/** Wraps the selection in `l`/`r`, or unwraps it when it is already wrapped. Empty selection inserts a selected placeholder. */
function wrap(s: Sel, l: string, r: string, placeholder: string): Sel {
  const { text, start, end } = s;
  const sel = text.slice(start, end);
  if (text.slice(start - l.length, start) === l && text.slice(end, end + r.length) === r && sel) {
    return { text: text.slice(0, start - l.length) + sel + text.slice(end + r.length), start: start - l.length, end: end - l.length };
  }
  if (sel.length > l.length + r.length && sel.startsWith(l) && sel.endsWith(r)) {
    const inner = sel.slice(l.length, sel.length - r.length);
    return { text: text.slice(0, start) + inner + text.slice(end), start, end: start + inner.length };
  }
  const body = sel || placeholder;
  return { text: text.slice(0, start) + l + body + r + text.slice(end), start: start + l.length, end: start + l.length + body.length };
}

/** Applies `fn` to every line touched by the selection; keeps the whole block selected. */
function lines(s: Sel, fn: (line: string, i: number, all: string[]) => string): Sel {
  const a = lineStart(s.text, s.start);
  const b = lineEnd(s.text, s.end > s.start && s.text[s.end - 1] === '\n' ? s.end - 1 : s.end);
  const src = s.text.slice(a, b).split('\n');
  const out = src.map((l, i) => fn(l, i, src)).join('\n');
  return { text: s.text.slice(0, a) + out + s.text.slice(b), start: a, end: a + out.length };
}

/** Inserts `block` on its own paragraph at the selection (replacing it); `pick` selects a sub-range of the block. */
export function insertBlock(s: Sel, block: string, pick?: [number, number]): Sel {
  const before = s.text.slice(0, s.start);
  const after = s.text.slice(s.end);
  const pre = before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const post = after === '' ? '\n' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  const at = before.length + pre.length;
  const [ps, pe] = pick ?? [block.length, block.length];
  return { text: before + pre + block + post + after, start: at + ps, end: at + pe };
}

const HEADINGS = ['', '## ', '### ', '#### '];

export function apply(action: Action, s: Sel): Sel {
  const sel = s.text.slice(s.start, s.end);
  switch (action) {
    case 'bold':
      return wrap(s, '**', '**', 'bold text');
    case 'italic':
      return wrap(s, '_', '_', 'italic text');
    case 'link': {
      const label = sel || 'link text';
      const url = /^https?:\/\/\S+$/.test(sel) ? sel : 'https://';
      const ins = /^https?:\/\/\S+$/.test(sel) ? `[link text](${url})` : `[${label}](${url})`;
      const urlAt = s.start + ins.lastIndexOf('(') + 1;
      const text = s.text.slice(0, s.start) + ins + s.text.slice(s.end);
      // with a URL selected, select the label; otherwise select the URL placeholder
      return /^https?:\/\/\S+$/.test(sel) ? { text, start: s.start + 1, end: s.start + 10 } : { text, start: urlAt, end: urlAt + url.length };
    }
    case 'heading':
      return lines(s, (l) => {
        const m = l.match(/^(#{2,4}) /);
        const cur = m ? HEADINGS.indexOf(`${m[1]} `) : 0;
        const next = HEADINGS[(cur + 1) % HEADINGS.length];
        return next + l.replace(/^#{1,6} /, '');
      });
    case 'quote':
      return lines(s, (l, _i, all) => (all.every((x) => x.startsWith('> ') || x === '>') ? l.replace(/^> ?/, '') : `> ${l}`));
    case 'list':
      return lines(s, (l, _i, all) => (all.every((x) => /^[-*] /.test(x)) ? l.replace(/^[-*] /, '') : `- ${l}`));
    case 'code':
      if (sel && !sel.includes('\n')) return wrap(s, '`', '`', 'code');
      {
        const body = sel.replace(/\n$/, '') || 'code';
        const block = '```python\n' + body + '\n```';
        return insertBlock(s, block, sel ? [3, 9] : [10, 10 + body.length]);
      }
    case 'math':
      if (sel.includes('\n')) return insertBlock(s, `$$\n${sel.replace(/\n$/, '')}\n$$`, [3, 3 + sel.replace(/\n$/, '').length]);
      return wrap(s, '$', '$', 'x^2');
    case 'callout': {
      const body = sel ? sel.replace(/\n$/, '').split('\n').map((l) => `> ${l}`).join('\n') : '> Text';
      const block = `> [!NOTE]\n${body}`;
      return insertBlock(s, block, [4, 8]);
    }
    case 'footnote': {
      let n = 1;
      for (const m of s.text.matchAll(/\[\^(\d+)\]/g)) n = Math.max(n, Number(m[1]) + 1);
      const ref = `[^${n}]`;
      const mid = s.text.slice(0, s.end) + ref + s.text.slice(s.end);
      const tail = mid.replace(/\s*$/, '');
      const def = `[^${n}]: Footnote text`;
      const text = `${tail}\n\n${def}\n`;
      const at = tail.length + 2 + def.indexOf('Footnote');
      return { text, start: at, end: at + 'Footnote text'.length };
    }
    case 'table': {
      const block = '| Column | Column |\n| --- | --- |\n| Cell | Cell |';
      return insertBlock(s, block, [2, 8]);
    }
  }
}

/** Markdown for an uploaded image. Brackets/quotes in alt and caption are neutralised so the syntax stays intact. */
export function imageMarkdown(url: string, alt: string, caption = '', size: 'normal' | 'wide' | 'full' = 'normal'): string {
  const a = alt.replace(/[[\]\\]/g, '').replace(/\s+/g, ' ').trim();
  const c = caption.replace(/["\\]/g, '').replace(/\s+/g, ' ').trim();
  return `![${a}](${url}${c ? ` "${c}"` : ''})${size === 'normal' ? '' : `{${size}}`}`;
}

/** Keyboard shortcut -> action. Matched on `code` so Alt combinations work on macOS too. */
export function shortcut(e: { key: string; code: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): Action | 'save' | 'image' | null {
  if (!(e.ctrlKey || e.metaKey)) return null;
  const c = e.code;
  if (!e.shiftKey && !e.altKey) {
    if (c === 'KeyS') return 'save';
    if (c === 'KeyB') return 'bold';
    if (c === 'KeyI') return 'italic';
    if (c === 'KeyK') return 'link';
    if (c === 'KeyE') return 'code';
    return null;
  }
  if (e.shiftKey && !e.altKey && c === 'KeyI') return 'image';
  if (e.altKey && !e.shiftKey) {
    const m: Record<string, Action> = { KeyH: 'heading', KeyQ: 'quote', KeyL: 'list', KeyM: 'math', KeyC: 'callout', KeyF: 'footnote', KeyT: 'table' };
    return m[c] ?? null;
  }
  return null;
}

/** Labels shown in the toolbar (and in tooltips) for each action, with the shortcut in a platform-neutral form. */
export const TOOLS: Array<{ id: Action | 'image'; label: string; keys: string; glyph: string }> = [
  { id: 'bold', label: 'Bold', keys: 'Mod+B', glyph: 'B' },
  { id: 'italic', label: 'Italic', keys: 'Mod+I', glyph: 'I' },
  { id: 'link', label: 'Link', keys: 'Mod+K', glyph: 'Link' },
  { id: 'heading', label: 'Heading', keys: 'Mod+Alt+H', glyph: 'H' },
  { id: 'quote', label: 'Quote', keys: 'Mod+Alt+Q', glyph: '\u201C' },
  { id: 'code', label: 'Code', keys: 'Mod+E', glyph: '</>' },
  { id: 'list', label: 'List', keys: 'Mod+Alt+L', glyph: '\u2022' },
  { id: 'math', label: 'Math', keys: 'Mod+Alt+M', glyph: '\u2211' },
  { id: 'callout', label: 'Callout', keys: 'Mod+Alt+C', glyph: '!' },
  { id: 'footnote', label: 'Footnote', keys: 'Mod+Alt+F', glyph: '\u2020' },
  { id: 'table', label: 'Table', keys: 'Mod+Alt+T', glyph: '\u229E' },
  { id: 'image', label: 'Upload image', keys: 'Mod+Shift+I', glyph: 'Image' },
];

// ---------- embeds (blog spec section 10) ----------
export type EmbedKind = 'youtube' | 'video' | 'x' | 'gist' | 'card' | 'quote';
export type EmbedOpts = { title?: string; desc?: string; author?: string; site?: string; poster?: string; body?: string };

/** Menu entries in order: id, label, (kept here so tests and the menu agree). */
export const EMBEDS: Array<{ kind: EmbedKind; label: string }> = [
  { kind: 'youtube', label: 'YouTube' },
  { kind: 'video', label: 'Video (Vimeo or upload)' },
  { kind: 'x', label: 'X post' },
  { kind: 'gist', label: 'GitHub Gist' },
  { kind: 'card', label: 'Blog link card' },
  { kind: 'quote', label: 'Blog excerpt' },
];

/** Attribute values live inside "..." and the pipeline has no escapes: quotes become ', braces and control chars go, whitespace collapses. */
export function attrValue(v: string | undefined, max = 300): string {
  return (v ?? '').replace(/"/g, "'").replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
const attrs = (o: Record<string, string | undefined>): string => {
  const parts = Object.entries(o).flatMap(([k, v]) => {
    const x = attrValue(v);
    return x ? [`${k}="${x}"`] : [];
  });
  return parts.length ? `{${parts.join(' ')}}` : '';
};

const YT_ID = /^[\w-]{11}$/;
function parseUrl(raw: string): URL | null {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}
const host = (u: URL) => u.hostname.toLowerCase().replace(/^(www|m|mobile|music)\./, '');

/** Validates a pasted link for an embed kind. Returns the trimmed link to write, or a plain-wording error. */
export function checkEmbedLink(kind: EmbedKind, raw: string): { ok: true; link: string } | { ok: false; error: string } {
  const link = raw.trim();
  const bad = (error: string) => ({ ok: false as const, error });
  if (!link) return bad('Paste a link first.');
  if (/[\s[\]]/.test(link)) return bad('That link has spaces or brackets in it. Paste just the address.');
  if (kind === 'video' && /^\/media\/posts\/[a-z0-9-]+\/\d+\.(mp4|webm)$/.test(link)) return { ok: true, link };
  const u = parseUrl(link);
  if (!u) return bad('That is not a web link. It must start with https://');
  const h = host(u);
  switch (kind) {
    case 'youtube': {
      let id = '';
      if (h === 'youtu.be') id = u.pathname.split('/')[1] ?? '';
      else if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
        const p = u.pathname.split('/').filter(Boolean);
        id = p[0] === 'watch' ? (u.searchParams.get('v') ?? '') : ['shorts', 'live', 'embed', 'v'].includes(p[0]) ? (p[1] ?? '') : '';
      } else return bad('That is not a YouTube link (youtube.com or youtu.be).');
      return YT_ID.test(id) ? { ok: true, link } : bad('Could not find a YouTube video id in that link.');
    }
    case 'video': {
      const p = u.pathname.split('/').filter(Boolean);
      let ok = false;
      if (h === 'vimeo.com') ok = /^\d{1,12}$/.test(p[0] ?? '') && (p.length === 1 || (p.length === 2 && /^[0-9a-f]{6,16}$/.test(p[1])));
      else if (h === 'player.vimeo.com') ok = p[0] === 'video' && /^\d{1,12}$/.test(p[1] ?? '') && p.length === 2;
      else return bad('Use a Vimeo link (vimeo.com/123456789), or upload a file.');
      return ok ? { ok: true, link } : bad('Could not find a Vimeo video id in that link.');
    }
    case 'x': {
      if (h !== 'x.com' && h !== 'twitter.com') return bad('That is not an X link (x.com/user/status/123...).');
      const p = u.pathname.split('/').filter(Boolean);
      return p.length === 3 && /^\w{1,15}$/.test(p[0]) && p[1] === 'status' && /^\d{1,25}$/.test(p[2]) ? { ok: true, link } : bad('Use the link of one post: x.com/user/status/123...');
    }
    case 'gist': {
      const p = u.pathname.split('/').filter(Boolean);
      if (u.protocol !== 'https:' || h !== 'gist.github.com') return bad('That is not a GitHub Gist link (https://gist.github.com/user/id).');
      return p.length === 2 && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(p[0]) && /^[0-9a-f]{6,64}$/.test(p[1]) ? { ok: true, link } : bad('Use the link of one gist: https://gist.github.com/user/id');
    }
    case 'card':
    case 'quote':
      return { ok: true, link };
  }
}

/** The directive text for an embed (no surrounding blank lines). `link` is assumed validated by checkEmbedLink. */
export function embedMarkdown(kind: EmbedKind, link: string, opts: EmbedOpts = {}): string {
  const l = link.trim();
  switch (kind) {
    case 'youtube':
      return `::youtube[${l}]`;
    case 'gist':
      return `::gist[${l}]`;
    case 'x':
      return `::x[${l}]`;
    case 'video':
      return `::video[${l}]${/^\/media\//.test(l) ? attrs({ poster: opts.poster }) : ''}`;
    case 'card':
      return `::card[${l}]${attrs({ title: opts.title, desc: opts.desc })}`;
    case 'quote': {
      // body lines must not contain the closing marker or another directive
      const body = (opts.body ?? '').replace(/\r/g, '').replace(/\n+$/, '').split('\n').map((x) => (/^\s*(:::|::\w)/.test(x) ? `\\${x.trimStart()}` : x)).join('\n') || 'Quoted text';
      return `:::quote[${l}]${attrs({ title: opts.title, author: opts.author, site: opts.site })}\n${body}\n:::`;
    }
  }
}

/** Inserts an embed on its own paragraph at the selection. A quote keeps the selection as its body; with no selection the body placeholder is selected. */
export function insertEmbed(s: Sel, kind: EmbedKind, link: string, opts: EmbedOpts = {}): Sel {
  const sel = s.text.slice(s.start, s.end);
  const raw = kind === 'quote' ? (opts.body ?? sel) : '';
  const body = raw.trim() ? raw : '';
  const block = embedMarkdown(kind, link, { ...opts, body });
  if (kind === 'quote' && !body.trim()) {
    const at = block.indexOf('\n') + 1;
    return insertBlock(s, block, [at, at + 'Quoted text'.length]);
  }
  return insertBlock(s, block);
}
