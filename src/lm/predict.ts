// /api/predict handler (spec hero-lm-cloud v3). Web APIs only: runs in Node 26 and workerd. Never imported by the hero bundle.
import profile from './data/profile.ts';
import { hash, rng } from '../components/hero/model.ts';
import { retrieve } from './bm25.ts';
import { BUNDLED, __resetDocsForTests, loadDocs, previousCorpora } from './predict-docs.ts';
import { checkVisitor, recordPredict, type PredictOutcome } from '../server/usage.ts';
import { groundingVocab, isBanned, sanitise } from './guard.ts';
import { config, normalise, words } from './text.ts';
import { CONT, FALLBACK_EXCLUDE, LINKERS, NOUNS_PL, NOUNS_ROLE, VERBS_BASE, VERBS_S } from './vocab.ts';
import type { Chunk } from './types.ts';
import { PREDICT_MAX_BODY, PREDICT_MODEL, PREDICT_N } from './predict-types.ts';
import type {
  CacheLike, PredictCand, PredictCtx, PredictEnv, PredictErrorCode, PredictOk, PredictRefused,
} from './predict-types.ts';

const NAME: string = (profile as { name: string }).name;
const STOP = new Set<string>(config.bm25.stopwords);
const WORD_RE = /^[A-Za-z0-9]{1,9}$/;
const TAIL = ['and', 'with', 'for', 'to', 'in', 'of', 'the', 'on', 'by', 'at'];
const T = [0.15, 0.10, 0.08, 0.06, 0.05, 0.04, 0.03, 0.02, 0.01];
const DAY = 86400000;
export const PREDICT_CACHE_VERSION = 'v6';
const NAME_TOKENS = new Set<string>(words(NAME));

export type HandlerCtx = PredictCtx & {
  cache?: CacheLike | null;
  now?: () => number;
  log?: (line: string) => void;
};

// ---- module state (per isolate) ----
let latchUntil = 0;
let iso = { day: '', n: 0 };
export function __resetForTests(): void { latchUntil = 0; iso = { day: '', n: 0 }; __resetDocsForTests(); }

// ---- prompt ----
// First step: the model plans a whole short ending, so the sentence always finishes. Later steps only need alternatives.
const RULES = 'Everything is lowercase, plain common English that fits the notes, every word at most 9 letters. No punctuation, names, dates, numbers, places, emails or acronyms.';
const WORDS_RULE = '"words" holds exactly 10 different single words that could come right after the tagline so far, most likely first; each must grammatically continue it. ';
const SYSTEM_PLAN =
  `You finish one-line portfolio taglines written by ${NAME}. Reply only with JSON {"endings":[a,b,c],"words":[...]}. ` +
  '"endings" holds 3 different endings, best first. An ending is the 2 to 5 words that come right after the tagline so far, so that the tagline plus the ending is ONE short, complete, natural sentence that could be followed by a full stop. ' +
  'Do not repeat the tagline in the ending. Never stop on a word that needs more after it (and, that, with, to, for, the). ' +
  WORDS_RULE + RULES;
const SYSTEM_WORDS =
  `You predict the next word of a one-line portfolio tagline written by ${NAME}. Reply only with JSON {"words":[...]}. ` + WORDS_RULE + RULES;

type Msg = { role: 'user' | 'assistant'; content: string };
const SHOTS: readonly [string, string[], string[]][] = [
  ['A coder who', ['builds tools people love', 'turns ideas into software', 'learns by making things'],
    ['builds', 'trains', 'designs', 'ships', 'solves', 'learns', 'writes', 'predicts', 'tests', 'makes']],
  ['I enjoy maths', ['and the models behind it', 'because it explains everything', 'more than most people'],
    ['and', 'because', 'more', 'with', 'for', 'that', 'as', 'when', 'daily', 'in']],
  ['Weekends spent', ['building small models', 'reading papers and coding', 'fixing things i broke'],
    ['building', 'coding', 'reading', 'debugging', 'learning', 'testing', 'writing', 'fixing', 'exploring', 'sketching']],
];
export const fewshot = (plan: boolean): Msg[] => SHOTS.flatMap(([u, endings, ws]): Msg[] => [
  { role: 'user', content: 'Tagline so far: ' + u },
  { role: 'assistant', content: JSON.stringify(plan ? { endings, words: ws } : { words: ws }) },
]);

/** Chat-template control markers. Passages are untrusted text: each stays one "- " line under Notes, without these. */
const TEMPLATE_TOKENS = /<\|[^<>]{0,40}>|<[^<>]{0,40}\|>|<\/?(?:start_of_turn|end_of_turn|bos|eos)>/gi;

export function buildPrompt(sanitised: string, picked: string[], chunks: Chunk[]): { system: string; user: string } {
  const notes = chunks.map((c) => '- ' + c.text.replace(TEMPLATE_TOKENS, ' ').replace(/\s+/g, ' ').trim()).join('\n');
  const so = picked.length ? sanitised + ' ' + picked.join(' ') : sanitised;
  return { system: picked.length ? SYSTEM_WORDS : SYSTEM_PLAN, user: `Notes:\n${notes}\n\nTagline so far: ${so}` };
}

function aiInput(system: string, user: string, plan: boolean): Record<string, unknown> {
  const list = (n: number) => ({ type: 'array', minItems: n, maxItems: n, items: { type: 'string' } });
  return {
    messages: [{ role: 'system', content: system }, ...fewshot(plan), { role: 'user', content: user }],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'next_words', strict: true,
        schema: {
          type: 'object', additionalProperties: false, required: plan ? ['endings', 'words'] : ['words'],
          properties: plan ? { endings: list(3), words: list(10) } : { words: list(10) },
        },
      },
    },
    chat_template_kwargs: { enable_thinking: false },
    max_completion_tokens: plan ? 180 : 96,
    temperature: 0,
  };
}

// ---- parse / filter / fallback / distribution ----
function fromValue(v: unknown): string[] | null {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (v && typeof v === 'object' && Array.isArray((v as { words?: unknown }).words)) {
    return (v as { words: unknown[] }).words.filter((x): x is string => typeof x === 'string');
  }
  return null;
}

function fromString(s: string): string[] | null {
  const tries: string[] = [s];
  const fence = s.replace(/```[A-Za-z]*/g, '').trim();
  if (fence !== s) tries.push(fence);
  for (const [a, b] of [['{', '}'], ['[', ']']]) {
    const i = s.indexOf(a), j = s.lastIndexOf(b);
    if (i >= 0 && j > i) tries.push(s.slice(i, j + 1));
  }
  for (const t of tries) {
    try {
      const r = fromValue(JSON.parse(t));
      if (r) return r;
    } catch { /* next */ }
  }
  return null;
}

function salvage(s: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(/"((?:[^"\\]|\\.)*)"/g)) if (m[1] !== 'words' && m[1] !== 'endings') out.push(m[1]);
  return out;
}

export type ParseMode = 'ok' | 'salvage' | 'fail';

/** Reads the model's proposed endings; never throws, [] when missing. */
export function parseEndings(result: unknown): string[] {
  try {
    const r = result as { choices?: { message?: { content?: unknown } }[]; response?: unknown } | null;
    for (const c of [r?.choices?.[0]?.message?.content, r?.response, result]) {
      let o: unknown = c;
      if (typeof c === 'string') {
        const m = /"endings"\s*:\s*(\[[^\]]*\])/.exec(c);
        if (!m) continue;
        o = { endings: JSON.parse(m[1]) };
      }
      const e = (o as { endings?: unknown } | null)?.endings;
      if (Array.isArray(e)) return e.filter((x): x is string => typeof x === 'string');
    }
  } catch { /* none */ }
  return [];
}

/** Never throws. */
export function parseWordsInfo(result: unknown): { words: string[]; mode: ParseMode } {
  try {
    const r = result as { choices?: { message?: { content?: unknown } }[]; response?: unknown } | null;
    const cands: unknown[] = [r?.choices?.[0]?.message?.content, r?.response, result];
    for (const c of cands) {
      if (typeof c === 'string') {
        const out = fromString(c);
        if (out) return { words: out, mode: 'ok' };
      } else if (c && typeof c === 'object') {
        const out = fromValue(c);
        if (out) return { words: out, mode: 'ok' };
      }
    }
    for (const c of cands) {
      if (typeof c === 'string') {
        const out = salvage(c);
        if (out.length) return { words: out, mode: 'salvage' };
      }
    }
  } catch { /* fallthrough */ }
  return { words: [], mode: 'fail' };
}

/** Never throws. */
export function parseWords(result: unknown): string[] { return parseWordsInfo(result).words; }

export type WordCtx = { W: ReadonlySet<string>; tagline: string; picked: string[] };

function ctxWords(ctx: WordCtx): string[] {
  return words(ctx.tagline + ' ' + ctx.picked.join(' '));
}

/** The only words with a digit that may be offered or picked. */
const DIGIT_WORDS: ReadonlySet<string> = new Set(['c17']);

/**
 * Grounded in the retrieved chunks, or a curated common continuation word; never banned. A word with a digit never
 * depends on the documents, so neither an answer nor a refused pick says whether a number is in one of them.
 */
function allowed(key: string, W: ReadonlySet<string>): boolean {
  if (/[0-9]/.test(key)) return DIGIT_WORDS.has(key);
  return (W.has(key) || CONT.has(key)) && !isBanned(key);
}

const TLD = 'com|in|org|io|net|dev|ac|co|me|ai|app|edu|gov|info|xyz|site|tech|uk|gg|ly';
/** Emails, also written as "name [at] host", and @handles and "GitHub: name": no part of these is offered, wherever else it stands. */
const PERSONAL = [
  /[^\s<>"'(),;:]{1,80}(?:@|\s?[[({]\s?at\s?[\])}]\s?)[^\s<>"'(),;]+(?:\s?[[({]\s?dot\s?[\])}]\s?[^\s<>"'(),;]+)*/gi,
  /(?<![\w@])@[\w.-]+/g,
  /(?<=\b(?:github|gitlab|linkedin|codeforces|codechef|leetcode|kaggle|twitter|instagram|telegram|discord|facebook|reddit|skype|e-?mail|handle|username)(?: (?:id|handle|profile|username))?\s?[:=]\s?)[^\s,;]+/gi,
  /(?<=\b(?:github|gitlab|linkedin|codeforces|codechef|leetcode|kaggle|twitter|x|instagram|facebook|reddit|medium|t)\.(?:com|me)\/(?:(?:in|u|user|users|profile)\/)?)[^\s/?#),;]+/gi,
];
/** Any other address is left out of the vocabulary; its words may still stand elsewhere as ordinary text. */
const ADDRESSES = [/(?:https?:\/\/|www\.)\S+/gi, new RegExp(`\\b[\\w-]{1,63}(?:\\.[\\w-]{1,63}){0,6}\\.(?:${TLD})\\b\\S*`, 'gi')];
const withoutAddresses = (text: string): string => [...PERSONAL, ...ADDRESSES].reduce((t, re) => t.replace(re, ' '), text);

const FUNCTION_WORDS = new Set<string>(config.grounding.functionWords);
/** The words of the retrieved passages that may be offered: groundingVocab without contact details. */
export function publicVocab(texts: string[]): Set<string> {
  const plain = texts.map(normalise);
  const W = groundingVocab(plain.map(withoutAddresses));
  for (const t of plain) for (const re of PERSONAL) for (const m of t.match(re) ?? []) for (const w of words(m)) if (!FUNCTION_WORDS.has(w)) W.delete(w);
  return W;
}

export function filterWords(raw: string[], ctx: WordCtx, rejected?: string[]): string[] {
  const cw = ctxWords(ctx);
  const last = cw[cw.length - 1];
  const seen = new Set<string>();
  const out: string[] = [];
  const rej = (w: string, why: string) => { if (rejected && rejected.length < 40) rejected.push(`${String(w).slice(0, 12)}:${why}`); };
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tok = item.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (!WORD_RE.test(tok)) { rej(item, 'shape'); continue; }
    const key = tok.toLowerCase();
    if (isBanned(key)) { rej(key, 'banned'); continue; }
    if (!allowed(key, ctx.W)) { rej(key, 'ungrounded'); continue; }
    if (key === last) { rej(key, 'last'); continue; }
    if (seen.has(key)) { rej(key, 'dup'); continue; }
    if (words(ctx.tagline + ' ' + ctx.picked.join(' ') + ' ' + tok).some((w) => isBanned(w))) { rej(key, 'banned'); continue; }
    seen.add(key);
    out.push(tok);
    if (out.length === PREDICT_N) break;
  }
  return out;
}

/** Words a sentence cannot stop on. */
const DANGLING = new Set(('a an and are am as at because but by for from i if in into is its my of on or our than that the their to via ' +
  'was were when which while who whose with your every each very').split(' '));
export const PLAN_MAX = 6;

/** First ending whose every word passes the word guard and that does not stop mid-phrase; null when none does. */
export function pickEnding(endings: string[], ctx: WordCtx): string[] | null {
  for (const e of endings) {
    const ws = e.trim().replace(/[.!?]+$/, '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!ws.length || ws.length > PLAN_MAX || DANGLING.has(ws[ws.length - 1])) continue;
    const picked = [...ctx.picked];
    if (ws.every((w) => { const ok = WORD_RE.test(w) && filterWords([w], { ...ctx, picked })[0] === w; picked.push(w); return ok; })) return ws;
  }
  return null;
}

const SUBJ = new Set(['i', 'we', 'you', 'they', 'to', 'can', 'will', 'could', 'would', 'should', 'must', 'may', 'might', 'and']);
const REL = new Set(['who', 'that', 'which']);
const NOT_PLURAL = new Set(['his', 'this', 'its', 'is', 'was', 'has', 'does']);
const DET = new Set(['the', 'my', 'our', 'your', 'his', 'her', 'their', 'of', 'in', 'into', 'for', 'with', 'on', 'about', 'from', 'by', 'at', 'as', 'through', 'via', 'like']);

/** Up to `n` (default: refill to 10) deterministic allowed words, skipping `kept`. Order is POS-ish by the last context word. */
export function fallbackWords(chunks: Chunk[], ctx: WordCtx, kept: string[] = [], n = PREDICT_N - kept.length): string[] {
  const cw = ctxWords(ctx);
  const skip = new Set<string>([...kept.map((k) => k.toLowerCase()), ...cw]);
  const last = cw[cw.length - 1];
  const L = last ?? '';
  const P = cw[cw.length - 2] ?? '';
  const out: string[] = [];
  const ok = (w: string) => !skip.has(w) && w !== last && allowed(w, ctx.W);
  const add = (w: string) => { if (out.length < n && ok(w)) { skip.add(w); out.push(w); } };
  const inW = (xs: readonly string[]) => [...xs.filter((w) => ctx.W.has(w)), ...xs.filter((w) => !ctx.W.has(w))];

  const classes: Record<string, readonly string[]> = { VB: VERBS_BASE, VS: VERBS_S, NP: NOUNS_PL, NR: NOUNS_ROLE, LK: LINKERS };
  let order: string[];
  if (REL.has(L)) order = P.endsWith('s') && !NOT_PLURAL.has(P) ? ['VB', 'VS'] : ['VS', 'VB'];
  else if (L === 'and') order = ['VB', 'NP'];
  else if (SUBJ.has(L)) order = ['VB', 'NP'];
  else if (L === 'a' || L === 'an') order = ['NR', 'NP'];
  else if (DET.has(L) || L.endsWith('ing') || L.endsWith('ed') || VERBS_BASE.includes(L) || VERBS_S.includes(L)) order = ['NP', 'NR'];
  else order = ['LK', 'VS'];
  for (const k of ['VB', 'VS', 'NP', 'NR', 'LK']) if (!order.includes(k)) order.push(k);
  if (L === 'and') order = order.filter((k) => k !== 'LK');
  for (const k of order) for (const w of inW(classes[k])) add(w);

  const bad = (w: string) => FALLBACK_EXCLUDE.has(w) || NAME_TOKENS.has(w) || /[0-9]/.test(w);
  for (const c of chunks) {
    for (const w of words(withoutAddresses(c.text))) {
      if (w.length >= 3 && w.length <= 9 && !STOP.has(w) && !bad(w)) add(w);
    }
  }
  for (const w of TAIL) add(w);
  for (const w of config.grounding.functionWords) if (w.length <= 9 && !NAME_TOKENS.has(w)) add(w); // safety net: always reachable
  return out;
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

export function distribution(n: number, seed: number): number[] {
  const r = rng(seed);
  const p: number[] = [r4(0.30 + 0.10 * r())];
  for (let i = 1; i < n; i++) {
    const base = (T[i - 1] ?? 0.01) * (0.85 + 0.30 * r());
    p.push(Math.max(0.001, Math.min(r4(base), r4(p[i - 1] - 0.001))));
  }
  let s = p.reduce((a, b) => a + b, 0);
  if (s > 0.98) {
    const k = 0.98 / s;
    for (let i = 0; i < n; i++) p[i] = Math.floor(p[i] * k * 1e4) / 1e4;
    s = p.reduce((a, b) => a + b, 0);
  }
  return p;
}

// ---- helpers ----
function utcDay(t: number): string { return new Date(t).toISOString().slice(0, 10); }
function nextMidnight(t: number): number { return Math.floor(t / DAY) * DAY + DAY; }
function secsToMidnight(t: number): number { return Math.max(1, Math.ceil((nextMidnight(t) - t) / 1000)); }

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const ERR_STATUS: Record<PredictErrorCode, number> = {
  bad_request: 400, origin: 403, method: 405, too_large: 413, daily_cap: 429, upstream: 502, disabled: 503, busy: 503,
  upstream_timeout: 504,
};

function baseHeaders(cors: string | null): Headers {
  const h = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  if (cors) {
    h.set('Access-Control-Allow-Origin', cors);
    h.set('Vary', 'Origin');
    h.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    h.set('Access-Control-Allow-Headers', 'Content-Type');
    h.set('Access-Control-Max-Age', '86400');
  }
  return h;
}

function pickCache(ctx?: HandlerCtx): CacheLike | null {
  if (ctx && ctx.cache !== undefined) return ctx.cache;
  const c = (globalThis as { caches?: { default?: CacheLike } }).caches;
  return c?.default ?? null;
}

// ---- handler ----
export async function handlePredict(req: Request, env: PredictEnv, ctx?: HandlerCtx): Promise<Response> {
  const now = ctx?.now ?? Date.now;
  const t0 = now();
  const log = ctx?.log ?? ((l: string) => console.log(l));
  let cors: string | null = null;
  let note = '';
  const done = (res: Response, source = '-'): Response => {
    log(`predict status=${res.status} ms=${Math.max(0, now() - t0)} source=${source}${note ? ' ' + note : ''}`);
    return res;
  };
  const err = (code: PredictErrorCode, extra?: Record<string, string>): Response => {
    const h = baseHeaders(cors);
    for (const [k, v] of Object.entries(extra ?? {})) h.set(k, v);
    return done(new Response(JSON.stringify({ v: 1, ok: false, error: code }), { status: ERR_STATUS[code], headers: h }));
  };

  // 1. origin
  const own = new URL(req.url).origin;
  const origin = req.headers.get('Origin');
  const allowList = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!origin || (origin !== own && !allowList.includes(origin))) return err('origin');
  if (origin !== own) cors = origin;
  if (req.method === 'OPTIONS') return done(new Response(null, { status: 204, headers: baseHeaders(cors) }));
  // 2. method
  if (req.method !== 'POST') return err('method', { Allow: 'POST, OPTIONS' });
  // 3. off switch
  if (env.PREDICT_ENABLED !== '1' || !env.AI) return err('disabled');
  // 4. size, parse, types
  const cl = req.headers.get('Content-Length');
  if (cl !== null && Number(cl) > PREDICT_MAX_BODY) return err('too_large');
  if (!/application\/json/i.test(req.headers.get('Content-Type') ?? '')) return err('bad_request');
  let text: string;
  try { text = await req.text(); } catch { return err('bad_request'); }
  if (new TextEncoder().encode(text).length > PREDICT_MAX_BODY) return err('too_large');
  let body: unknown;
  try { body = JSON.parse(text); } catch { return err('bad_request'); }
  const b = body as { v?: unknown; tagline?: unknown; picked?: unknown } | null;
  if (!b || typeof b !== 'object' || b.v !== 1 || typeof b.tagline !== 'string' || !Array.isArray(b.picked)) return err('bad_request');
  if ([...b.tagline].length > 200 || b.picked.length > 7) return err('bad_request');
  // Words with a digit are settled here, before any document is read: the answer cannot depend on one.
  if (!b.picked.every((p) => typeof p === 'string' && WORD_RE.test(p) && (!/[0-9]/.test(p) || DIGIT_WORDS.has(p.toLowerCase())))) return err('bad_request');
  const picked = b.picked as string[];

  const cache = pickCache(ctx);

  // 6. sanitise, retrieve, validate picked
  const s = sanitise(b.tagline);
  if (!s.ok) {
    note = 'refused=' + s.reason;
    const refused: PredictRefused = { v: 1, ok: false, refused: s.reason, candidates: [] };
    return done(new Response(JSON.stringify(refused), { status: 200, headers: baseHeaders(cors) }), 'refused');
  }
  const dn = Number(env.DOCS_TIMEOUT_MS);
  const docs = await loadDocs(env.DB, { now, ...(env.DOCS_TIMEOUT_MS && Number.isFinite(dn) ? { timeoutMs: dn } : {}) });
  const chunks = retrieve(docs.corpus?.index ?? BUNDLED, s.text);
  const W = publicVocab(chunks.map((c) => c.text));
  // A pick is valid if it is grounded in what serves now, or in what may have served the previous step (an edit, or D1
  // failing in between, must not turn a good request into a 400). With no D1 this is exactly the bundled check.
  const others = picked.length ? [...previousCorpora(docs.corpus).map((c) => c.index), ...(docs.corpus ? [BUNDLED] : [])] : [];
  const earlier = others.map((ix) => publicVocab(retrieve(ix, s.text).map((c) => c.text)));
  for (const p of picked) {
    const k = p.toLowerCase();
    if (!allowed(k, W) && !earlier.some((V) => allowed(k, V))) return err('bad_request');
  }
  const wctx: WordCtx = { W, tagline: s.text, picked };

  // 7. response cache
  // Bundled answers keep their old key; answers from documents are keyed by docs_version, so an edit retires them.
  const respKey = `${own}/__predict/r/${PREDICT_CACHE_VERSION}/${docs.corpus ? `d${docs.corpus.version}/` : ''}${await sha256Hex(JSON.stringify([s.text, picked]))}`;
  if (cache) {
    try {
      const hit = await cache.match(respKey);
      if (hit) {
        const txt = await hit.text();
        const src = (JSON.parse(txt) as PredictOk).source;
        return done(new Response(txt, { status: 200, headers: baseHeaders(cors) }), 'cache-' + src);
      }
    } catch { /* miss */ }
  }

  // 5. daily cap (after the response cache: cached answers cost nothing and keep serving)
  const t = now();
  const day = utcDay(t);
  const retryCap = { 'Retry-After': String(secsToMidnight(t)) };
  if (latchUntil > t) return err('daily_cap', retryCap);
  const capN = Number(env.DAILY_CAP);
  const cap = Number.isFinite(capN) && env.DAILY_CAP !== undefined && env.DAILY_CAP !== '' ? capN : 1100;
  const capKey = `${own}/__predict/cap/${day}`;
  if (iso.day !== day) iso = { day, n: 0 };
  let count = iso.n;
  if (cache) {
    try {
      const hit = await cache.match(capKey);
      if (hit) count = Math.max(count, Number.parseInt(await hit.text(), 10) || 0);
    } catch { /* isolate counter only */ }
  }
  if (count >= cap) return err('daily_cap', retryCap);

  // 8. model call
  // The per-visitor limit comes after everything that costs nothing. Refusing one visitor must not touch the latch or
  // the isolate counter, which would block everybody else.
  const wu = ctx?.waitUntil ? (p: Promise<unknown>) => ctx.waitUntil?.(p) : null;
  const defer = (p: Promise<unknown>) => { const q = p.catch(() => {}); if (wu) wu(q); return q; };
  if (!(await checkVisitor(env.DB, req, now())).allowed) {
    note = 'limit=visitor';
    return err('daily_cap', { 'Retry-After': String(secsToMidnight(now())) });
  }
  // Count before calling, so that calls that fail or time out use up the cap too. Checked again because other requests
  // of this isolate may have been counted during the wait above.
  const used = Math.max(iso.n, count); // colo counter may be ahead of this isolate
  if (used >= cap) return err('daily_cap', retryCap);
  iso.n = used + 1;
  if (cache) defer(cache.put(capKey, new Response(String(iso.n), { headers: { 'Cache-Control': `max-age=${secsToMidnight(t)}` } })));
  const record = (outcome: PredictOutcome) => { if (env.DB) defer(recordPredict(env.DB, outcome, now())); };
  const { system, user } = buildPrompt(s.text, picked, chunks);
  const tmN = Number(env.UPSTREAM_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(tmN) && env.UPSTREAM_TIMEOUT_MS ? tmN : 7000;
  let result: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = Promise.resolve().then(() => (env.AI as NonNullable<PredictEnv['AI']>).run(PREDICT_MODEL, aiInput(system, user, picked.length === 0)));
    run.catch(() => {}); // a late rejection after the race is settled must not be unhandled
    const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('__timeout__')), timeoutMs); });
    result = await Promise.race([run, timeout]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const code = msg === '__timeout__' ? 'upstream_timeout'
      : /\b3036\b|daily free allocation/i.test(msg) ? 'daily_cap'
        : /\b3040\b|capacity temporarily exceeded/i.test(msg) ? 'busy' : 'upstream';
    record(code);
    if (code === 'daily_cap') {
      latchUntil = nextMidnight(now());
      return err(code, { 'Retry-After': String(secsToMidnight(now())) });
    }
    return err(code, code === 'busy' ? { 'Retry-After': '30' } : undefined);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  // 9. parse, filter, refill, distribute
  const parsed = parseWordsInfo(result);
  const plan = picked.length ? null : pickEnding(parseEndings(result), wctx);
  const rejected: string[] = [];
  const model = filterWords(plan ? [plan[0], ...parsed.words] : parsed.words, wctx, rejected);
  note = `parse=${parsed.mode} raw=${parsed.words.length} kept=${model.length}${picked.length ? '' : ` plan=${plan?.length ?? 0}`}`;
  if ((env as { PREDICT_DEBUG?: string }).PREDICT_DEBUG === '1') {
    log(`predict debug raw=[${parsed.words.slice(0, 20).join(',')}] kept=[${model.join(',')}] rejected=[${rejected.join(',')}]`);
  }
  const fill = model.length < PREDICT_N ? fallbackWords(chunks, wctx, model) : [];
  const toks = [...model, ...fill].slice(0, PREDICT_N);
  const source: PredictOk['source'] = model.length >= PREDICT_N ? 'model' : model.length === 0 ? 'fallback' : 'mixed';
  record(source);
  const ps = distribution(toks.length, hash(s.text + '\u0000' + picked.join(' ')));
  const candidates: PredictCand[] = toks.map((token, i) => ({ token, id: hash(token) % 50257, p: ps[i] }));
  const other = r4(1 - ps.reduce((a, c) => a + c, 0));
  const ok: PredictOk = { v: 1, ok: true, candidates, other, source, model: PREDICT_MODEL, ...(plan ? { plan } : {}) };
  const json = JSON.stringify(ok);
  if (cache) {
    defer(cache.put(respKey, new Response(json, { headers: { 'Cache-Control': 'max-age=86400', 'Content-Type': 'application/json' } })));
  }
  return done(new Response(json, { status: 200, headers: baseHeaders(cors) }), source);
}
