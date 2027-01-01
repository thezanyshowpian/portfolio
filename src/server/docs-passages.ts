// Splits a document into the passages retrieval ranks. Pure: shared by the server (on save) and the admin tab (preview).
// Blank lines separate passages, exactly like the build-time chunker; only over-long blocks are split further, at
// sentence ends first, then line breaks, then spaces.
import { config, words } from '../lm/text.ts';

export const MAX_PASSAGE_WORDS = config.chunk.maxWords;
/** words() only counts Latin letters and digits, so text in other scripts needs its own limit. */
export const MAX_PASSAGE_CHARS = 1200;

export type Passage = { text: string; words: number };

const BREAKS = [/((?<=[.!?]["')\]]?)\s+)/, /(\n+)/, /(\s+)/];
const fits = (s: string) => s.length <= MAX_PASSAGE_CHARS && words(s).length <= MAX_PASSAGE_WORDS;

function split(block: string, level = 0): string[] {
  if (fits(block)) return [block];
  if (level >= BREAKS.length) {
    // one unbroken run: cut it by length (never inside a surrogate pair)
    const chars = [...block];
    const out: string[] = [];
    for (let i = 0; i < chars.length; i += MAX_PASSAGE_CHARS / 2) out.push(chars.slice(i, i + MAX_PASSAGE_CHARS / 2).join(''));
    return out.flatMap((s) => (words(s).length > MAX_PASSAGE_WORDS ? [s.slice(0, s.length / 2), s.slice(s.length / 2)] : [s]));
  }
  const parts = block.split(BREAKS[level]); // [unit, separator, unit, ...]
  const out: string[] = [];
  let cur = '';
  let curWords = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const unit = parts[i];
    // every separator is white space, so word counts simply add up: each unit is tokenised once, not the growing passage
    const n = words(unit).length;
    const length = cur ? cur.length + parts[i - 1].length + unit.length : unit.length;
    if (length <= MAX_PASSAGE_CHARS && curWords + n <= MAX_PASSAGE_WORDS) {
      cur = cur ? cur + parts[i - 1] + unit : unit;
      curWords += n;
      continue;
    }
    if (cur) out.push(cur);
    cur = '';
    curWords = 0;
    if (unit.length <= MAX_PASSAGE_CHARS && n <= MAX_PASSAGE_WORDS) {
      cur = unit;
      curWords = n;
    } else out.push(...split(unit, level + 1));
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * True for the content of an image, archive, PDF file or other binary read as text: a known signature, or more than one
 * character in a hundred is a control character or a byte that was no text at all (U+FFFD). A stray one is not enough
 * (extracted PDF text can hold a few); normaliseText removes those.
 */
export function looksBinary(text: string): boolean {
  if (/^(%PDF-|PK\u0003\u0004)/.test(text)) return true;
  const bad = text.match(/[\u0000-\u0008\u000e-\u001f\u007f\ufffd]/g)?.length ?? 0;
  return bad >= 3 && bad * 100 > text.length;
}

/** CRLF and stray control characters removed; this is the text that gets stored. */
export function normaliseText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim();
}

export function splitPassages(text: string): Passage[] {
  return normaliseText(text)
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean)
    .flatMap((b) => split(b))
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => ({ text: s, words: words(s).length }));
}
