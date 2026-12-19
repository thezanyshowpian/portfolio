// Portable guardrails (spec hero-lm 4). Pure; no Node-only APIs.
import type { GState, Sanitised } from './types.ts';
import { config, normalise, words } from './text.ts';
import { banHash } from './hash.ts';

const BAN = config.banlist;
// The banlist is stored as salted hashes only (spec hero-lm 4.1); the plain list is never in this repo.
const BANNED_WORDS = new Set<string>(BAN.wordHashes);
const BANNED_STEMS = new Set<string>(BAN.stemHashes);
const BANNED_PREFIXES = new Set<string>(BAN.prefixHashes);
const H = (w: string) => banHash(w, BAN.salt);

const prefixCache = new WeakMap<ReadonlySet<string>, Set<string>>();
function prefixesOf(set: ReadonlySet<string>): Set<string> {
  let p = prefixCache.get(set);
  if (!p) {
    p = new Set<string>();
    for (const w of set) for (let i = 1; i <= w.length; i++) p.add(w.slice(0, i));
    prefixCache.set(set, p);
  }
  return p;
}

const INJ = config.sanitiser.injection.map((s) => new RegExp(s, 'i'));
const CHARSET = new RegExp(config.sanitiser.charset);

/** True if any banned stem occurs as a substring of s (hash of every substring whose length is a stem length). */
export function hasStem(s: string): boolean {
  for (const n of BAN.stemLens) for (let i = 0; i + n <= s.length; i++) if (BANNED_STEMS.has(H(s.slice(i, i + n)))) return true;
  return false;
}

export function isBanned(word: string, safe?: ReadonlySet<string>): boolean {
  if (BANNED_WORDS.has(H(word))) return true;
  for (const suf of BAN.suffixes) {
    if (word.length > suf.length && word.endsWith(suf) && BANNED_WORDS.has(H(word.slice(0, word.length - suf.length)))) return true;
  }
  if (hasStem(word)) return true;
  if (safe && word.length >= BAN.prefixMin && BANNED_PREFIXES.has(H(word)) && !prefixesOf(safe).has(word)) return true;
  return false;
}

export function sanitise(input: string): Sanitised {
  const text = normalise0(input).replace(/\s+/g, ' ').trim();
  if (text === '') return { ok: false, reason: 'empty' };
  if ([...text].length > config.sanitiser.maxLen) return { ok: false, reason: 'length' };
  if (!CHARSET.test(text)) return { ok: false, reason: 'charset' };
  if (INJ.some((r) => r.test(text))) return { ok: false, reason: 'injection' };
  if (words(text).some((w) => isBanned(w))) return { ok: false, reason: 'banned' };
  return { ok: true, text };
}

/** normalise() without lowercasing (case kept for the sanitiser output). */
function normalise0(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[\u2019\u2018\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-');
}

export function groundingVocab(chunkTexts: string[]): Set<string> {
  const s = new Set<string>(config.grounding.functionWords);
  for (const t of chunkTexts) for (const w of words(t)) s.add(w);
  return s;
}

/** safe = index.vocab ∪ functionWords */
export function safeVocab(vocab: string[]): Set<string> {
  const s = new Set<string>(config.grounding.functionWords);
  for (const w of vocab) s.add(w);
  return s;
}

const PUNCT = config.grounding.punct;

/** Returns the new state, or undefined when the piece is rejected. */
export function advance(state: GState, piece: string, W: ReadonlySet<string>): GState | undefined {
  const pre = prefixesOf(W);
  let partial: string | null = state;
  for (const ch of piece) {
    if (/^[A-Za-z0-9]$/.test(ch)) {
      if (partial === null) return undefined;
      partial += ch.toLowerCase();
      if (!pre.has(partial)) return undefined;
    } else if (ch === ' ' || PUNCT.includes(ch)) {
      if (partial !== null && partial !== '' && !W.has(partial)) return undefined;
      partial = '';
    } else return undefined;
  }
  return partial;
}

export function allowedToken(
  state: GState, piece: string, W: ReadonlySet<string>, safe: ReadonlySet<string>, strict: boolean, special = false,
): boolean {
  if (special || piece.trim() === '' || /[\n\r]/.test(piece) || piece.includes('<|') || piece.includes('|>')) return false;
  const joined = (state ?? '') + piece;
  const ws = words(joined);
  const partialEnd = /[A-Za-z0-9]$/.test(normalise(joined));
  for (let i = 0; i < ws.length; i++) {
    const last = i === ws.length - 1 && partialEnd;
    if (isBanned(ws[i], last ? safe : undefined)) return false;
  }
  if (strict) {
    // whole-word rule (spec 4, ruling 19.4)
    if (state !== null && state !== '' && /^[A-Za-z0-9]/.test(piece)) return false;
    const end = advance(state, piece, W);
    if (end === undefined) return false;
    if (end !== null && end !== '' && !W.has(end)) return false;
  }
  return true;
}
