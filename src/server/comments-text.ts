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
  // at most one empty line in a row; a line of spaces or joiners counts as empty
  const t = clean(s).replace(/\n[\p{Zs}\t\v\f\u200C\u200D]*(?=\n)/gu, '\n').replace(/\n{3,}/g, '\n\n').trim();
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
  // capitals whose lower case has another shape
  'Ν': 'n', 'Η': 'h', 'Υ': 'y', 'Ρ': 'p',
  'ᴀ': 'a', 'ʙ': 'b', 'ᴄ': 'c', 'ᴅ': 'd', 'ᴇ': 'e', 'ʜ': 'h', 'ɪ': 'i', 'ᴋ': 'k', 'ʟ': 'l', 'ᴍ': 'm', 'ɴ': 'n', 'ᴏ': 'o', 'ʀ': 'r', 'ᴛ': 't', 'ᴜ': 'u', 'ᴡ': 'w',
  'ꭺ': 'a', 'ꭼ': 'e', 'ꮋ': 'h', 'ꮮ': 'l', 'ꮃ': 'w', 'ꭰ': 'd', 'ꭲ': 'i', 'ꮇ': 'm', 'ꮖ': 'i',
  'ꓮ': 'a', 'ꓒ': 'd', 'ꓓ': 'd', 'ꓠ': 'n', 'ꓢ': 's', 'ꓔ': 't', 'ꓴ': 'u', 'ꓧ': 'h', 'ꓳ': 'o', 'ꓣ': 'r', 'ꓟ': 'm', 'ꓲ': 'i', 'ꓡ': 'l', 'ꓗ': 'k', 'ꓪ': 'w', 'ꓰ': 'e',
  'ɑ': 'a', 'ɡ': 'g', 'ı': 'i', 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ħ': 'h', 'ꭱ': 'r', 'օ': 'o', 'ո': 'n',
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '|': 'i', '!': 'i',
};
/** One character -> the Latin letter it imitates, in lower case. White-on-black circled and squared letters included. */
function fold(c: string): string {
  const n = c.codePointAt(0)!;
  for (const first of [0x1f150, 0x1f170]) if (n >= first && n < first + 26) return String.fromCharCode(97 + n - first);
  return LOOKALIKE[c] ?? LOOKALIKE[c.toLowerCase()] ?? c.toLowerCase();
}
/** The words of a name, letters only, look-alikes folded; i and l count as the same letter. */
const skeleton = (s: string): string[] =>
  Array.from(s.normalize('NFKD').replace(/\p{M}/gu, ''), fold)
    .join('')
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
    .map((w) => w.replace(/l/g, 'i').replace(/rn/g, 'm').replace(/vv/g, 'w'));

const join = (s: string) => skeleton(s).join('');
// "owner" as a word of its own or behind a usual prefix. Not as any substring: Ahmad Minhas and Downer are real names.
const ROLE = new RegExp(`^(?:${['site', 'blog', 'web', 'post', 'the', 'real', 'official'].map(join).join('|')})*(?:${['author', 'owner', 'admin', 'administrator', 'moderator', 'mod'].map(join).join('|')})s?$`);
const OWNER = new Set(['adnan', 'mdadnan', 'adnankhalid', 'mdadnankhalid'].map(join));

/** True for reader names that could pass for the site owner or the "Author" label. */
export function looksReserved(name: string): boolean {
  // Digits and marks can stand for letters (0wner) or be decoration (Adnan!), so the name is read each way.
  const ways = [name, name.replace(/^[^\p{L}]+|[^\p{L}\p{M}]+$/gu, ''), name.replace(/[^\p{L}\p{M}\s]/gu, '')];
  return ways.some((w) => {
    const ws = skeleton(w);
    const all = ws.join('');
    return OWNER.has(all) || ROLE.test(all) || ws.some((x) => ROLE.test(x));
  });
}

export const countLinks = (s: string): number => (s.match(/\b(?:https?:\/\/(?:www\.)?|www\.)/gi) ?? []).length;
