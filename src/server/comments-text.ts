// Clean-up of reader and owner comment text. The result is stored and later shown as plain, escaped text.

// Line and paragraph separators, CR and CRLF all become "\n".
const NEWLINES = /\r\n?|[\u2028\u2029]/g;
// Default-ignorable and format characters draw nothing: zero-width spaces, BOM, word joiner, bidi controls, fillers,
// tag characters. Kept: ZWNJ and ZWJ (emoji, Indic and Persian text) and variation selectors.
const INVISIBLE = /(?![\u200C\u200D\uFE00-\uFE0F]|[\u{E0100}-\u{E01EF}])[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu;
const CONTROL = /(?![\n\t])\p{Cc}/gu;
const LONE_SURROGATE = /\p{Cs}/gu;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

const clean = (s: string): string => s.replace(LONE_SURROGATE, '').replace(NEWLINES, '\n').replace(CONTROL, '').replace(INVISIBLE, '').normalize('NFC');

/** '' when nothing visible is left. */
export function normalizeBody(s: string): string {
  const t = clean(s).replace(/\n{3,}/g, '\n\n').trim();
  return VISIBLE.test(t) ? t : '';
}
/** One line, no joiners. '' when nothing visible is left. */
export function normalizeName(s: string): string {
  const t = clean(s).replace(/[\u200C\u200D]/g, '').replace(/\s+/g, ' ').trim();
  return VISIBLE.test(t) ? t : '';
}

/** Length in code points (what SQLite's length() counts). */
export const length = (s: string): number => [...s].length;

// Look-alike letters (Cyrillic, Greek, Latin extensions) and digit / symbol substitutes -> the Latin letter they imitate.
const LOOKALIKE: Record<string, string> = {
  'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'ԁ': 'd', 'һ': 'h', 'і': 'i', 'ї': 'i', 'ј': 'j', 'к': 'k', 'ӏ': 'l', 'м': 'm', 'н': 'h', 'п': 'n', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'ѕ': 's', 'ԝ': 'w', 'ԛ': 'q', 'г': 'r',
  'α': 'a', 'β': 'b', 'ε': 'e', 'η': 'n', 'ι': 'i', 'κ': 'k', 'μ': 'm', 'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x', 'ω': 'w',
  'ɑ': 'a', 'ɡ': 'g', 'ı': 'i', 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ħ': 'h', 'ꭱ': 'r', 'օ': 'o', 'ո': 'n',
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '|': 'i', '!': 'i',
};
/** Reduces a string to letters only, folding look-alikes; i and l count as the same letter. */
const skeleton = (s: string): string =>
  Array.from(s.normalize('NFKD').toLowerCase(), (c) => LOOKALIKE[c] ?? c)
    .join('')
    .replace(/[^\p{L}]/gu, '')
    .replace(/l/g, 'i')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w');

const RESERVED_PART = ['author', 'owner', 'admin', 'moderator'].map(skeleton);
const RESERVED_WHOLE = new Set(['adnan', 'mdadnan', 'adnankhalid', 'mdadnankhalid'].map(skeleton));

/** True for reader names that could pass for the site owner or the "Author" label. */
export function looksReserved(name: string): boolean {
  const k = skeleton(name.normalize('NFKC'));
  return RESERVED_WHOLE.has(k) || RESERVED_PART.some((w) => k.includes(w));
}

export const countLinks = (s: string): number => (s.match(/\b(?:https?:\/\/(?:www\.)?|www\.)/gi) ?? []).length;
