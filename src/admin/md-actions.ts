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
