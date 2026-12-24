// Derived text for posts. Pure string functions: a text EXTRACTOR for search/word counts, not a sanitiser.
// Linear single pass over the tags, so a 2 MB input costs a few ms.

export const PLAIN_CAP = 200_000;

const BLOCK = new Set(['p', 'div', 'br', 'li', 'ul', 'ol', 'tr', 'td', 'th', 'table', 'section', 'article', 'aside', 'figure', 'figcaption', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'dt', 'dd', 'details', 'summary']);
const SKIP_TAGS = new Set(['script', 'style', 'math', 'svg', 'template', 'noscript']);
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'source', 'col', 'wbr']);
// KaTeX also emits an aria-hidden visual copy of every formula; heading anchors and footnote back-arrows are chrome.
const SKIP_CLASS = /(?:^|\s)(?:katex-html|anchor|fnback|code-bar)(?:\s|$)/;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”' };
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<!--[\s\S]*?-->/g;

function decode(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, h, d, n) => {
    if (n) return NAMED[n.toLowerCase()] ?? m;
    const cp = h ? parseInt(h, 16) : parseInt(d, 10);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
  });
}

/** Visible text of stored post html: tags removed, block boundaries become spaces, math/anchors skipped, entities decoded. */
export function htmlToPlain(html: string): string {
  const out: string[] = [];
  let last = 0;
  let skipName: string | null = null;
  let skipDepth = 0;
  TAG.lastIndex = 0;
  for (let m = TAG.exec(html); m; m = TAG.exec(html)) {
    if (skipName === null && m.index > last) out.push(html.slice(last, m.index));
    last = TAG.lastIndex;
    if (!m[2]) continue; // comment
    const close = m[1] === '/';
    const name = m[2].toLowerCase();
    if (skipName !== null) {
      if (name === skipName && !VOID.has(name)) {
        if (close) {
          if (--skipDepth === 0) skipName = null;
        } else if (!m[3].endsWith('/')) skipDepth++;
      }
      continue;
    }
    if (!close && (SKIP_TAGS.has(name) || (m[3].includes('class') && SKIP_CLASS.test(/class\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[3])?.slice(1).join('') ?? '')))) {
      if (!VOID.has(name) && !m[3].endsWith('/')) {
        skipName = name;
        skipDepth = 1;
      }
      continue;
    }
    if (BLOCK.has(name)) out.push(' ');
    else if (name === 'img' && !close) {
      const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(m[3]);
      if (alt) out.push(' ', alt[1] ?? alt[2] ?? '', ' ');
    }
  }
  if (skipName === null && last < html.length) out.push(html.slice(last));
  return decode(out.join('')).replace(/\s+/g, ' ').trim();
}

/** Words = whitespace-separated chunks that contain at least one letter or digit. */
export function countWords(plain: string): number {
  let n = 0;
  for (const w of plain.split(' ')) if (w && /[\p{L}\p{N}]/u.test(w)) n++;
  return n;
}

export const readingMinutes = (words: number): number => Math.max(1, Math.ceil(words / 200));

export type Derived = { plain: string; word_count: number; reading_min: number };

/** plain is capped for storage (D1 rows are limited); counts come from the full text. */
export function derive(html: string): Derived {
  const full = htmlToPlain(html);
  const word_count = countWords(full);
  return { plain: full.length > PLAIN_CAP ? full.slice(0, PLAIN_CAP) : full, word_count, reading_min: readingMinutes(word_count) };
}

/** Safe FTS5 expression from user text: only letters/digits/marks survive, each term quoted, last term prefixed. Null = nothing searchable. */
export function toFtsQuery(q: string): string | null {
  const terms = (q.normalize('NFKC').match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).map((t) => t.slice(0, 64)).slice(0, 8);
  if (!terms.length) return null;
  return terms.map((t, i) => `"${t}"${i === terms.length - 1 ? '*' : ''}`).join(' ');
}
