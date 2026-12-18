// /api/predict handler (spec hero-lm-cloud v3). Web APIs only: runs in Node 26 and workerd. Never imported by the hero bundle.
import indexJson from '../../public/lm/index.json' with { type: 'json' };
import profile from '../content/profile/profile.json' with { type: 'json' };
import { hash, rng } from '../components/hero/model.ts';
import { retrieve } from './bm25.ts';
import { groundingVocab, isBanned, sanitise } from './guard.ts';
import { config, words } from './text.ts';
import type { Chunk, Index } from './types.ts';
import { PREDICT_MAX_BODY, PREDICT_MODEL, PREDICT_N } from './predict-types.ts';
import type {
  CacheLike, PredictCand, PredictCtx, PredictEnv, PredictErrorCode, PredictOk, PredictRefused,
} from './predict-types.ts';

const INDEX = indexJson as unknown as Index;
const NAME: string = (profile as { name: string }).name;
const STOP = new Set<string>(config.bm25.stopwords);
const WORD_RE = /^[A-Za-z0-9]{1,9}$/;
const TAIL = ['and', 'with', 'for', 'to', 'in', 'of', 'the', 'on', 'by', 'at'];
const T = [0.15, 0.10, 0.08, 0.06, 0.05, 0.04, 0.03, 0.02, 0.01];
const DAY = 86400000;

export type HandlerCtx = PredictCtx & {
  cache?: CacheLike | null;
  now?: () => number;
  log?: (line: string) => void;
};

// ---- module state (per isolate) ----
let latchUntil = 0;
let iso = { day: '', n: 0 };
export function __resetForTests(): void { latchUntil = 0; iso = { day: '', n: 0 }; }

// ---- prompt ----
const SYSTEM =
  `You predict the next word of a one-line portfolio tagline written by ${NAME}. ` +
  'Reply only with JSON {"words":[...]} holding exactly 10 different single words, most likely first. ' +
  'Use words from the notes or common short English function words. No punctuation, no phrases, no names of other people.';

export function buildPrompt(sanitised: string, picked: string[], chunks: Chunk[]): { system: string; user: string } {
  const notes = chunks.map((c) => '- ' + c.text.replace(/\s+/g, ' ').trim()).join('\n');
  const so = picked.length ? sanitised + ' ' + picked.join(' ') : sanitised;
  return { system: SYSTEM, user: `Notes:\n${notes}\n\nTagline so far: ${so}` };
}

function aiInput(system: string, user: string): Record<string, unknown> {
  return {
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    response_format: {
      type: 'json_schema',
      json_schema: {
        name: 'next_words', strict: true,
        schema: {
          type: 'object', additionalProperties: false, required: ['words'],
          properties: { words: { type: 'array', minItems: 10, maxItems: 10, items: { type: 'string' } } },
        },
      },
    },
    chat_template_kwargs: { enable_thinking: false },
    max_completion_tokens: 96,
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

/** Never throws. */
export function parseWords(result: unknown): string[] {
  try {
    const r = result as { choices?: { message?: { content?: unknown } }[]; response?: unknown } | null;
    const cands: unknown[] = [r?.choices?.[0]?.message?.content, r?.response, result];
    for (const c of cands) {
      if (typeof c === 'string') {
        const out = fromString(c);
        if (out) return out;
      } else if (c && typeof c === 'object') {
        const out = fromValue(c);
        if (out) return out;
      }
    }
  } catch { /* fallthrough */ }
  return [];
}

export type WordCtx = { W: ReadonlySet<string>; tagline: string; picked: string[] };

function ctxWords(ctx: WordCtx): string[] {
  return words(ctx.tagline + ' ' + ctx.picked.join(' '));
}

export function filterWords(raw: string[], ctx: WordCtx): string[] {
  const cw = ctxWords(ctx);
  const last = cw[cw.length - 1];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tok = item.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (!WORD_RE.test(tok)) continue;
    const key = tok.toLowerCase();
    if (!ctx.W.has(key) || isBanned(key)) continue;
    if (key === last || seen.has(key)) continue;
    if (words(ctx.tagline + ' ' + ctx.picked.join(' ') + ' ' + tok).some((w) => isBanned(w))) continue;
    seen.add(key);
    out.push(tok);
    if (out.length === PREDICT_N) break;
  }
  return out;
}

/** Up to `n` (default: refill to 10) grounded deterministic words, skipping `kept`. */
export function fallbackWords(chunks: Chunk[], ctx: WordCtx, kept: string[] = [], n = PREDICT_N - kept.length): string[] {
  const cw = ctxWords(ctx);
  const skip = new Set<string>([...kept.map((k) => k.toLowerCase()), ...cw]);
  const last = cw[cw.length - 1];
  const out: string[] = [];
  const ok = (w: string) => !skip.has(w) && w !== last && ctx.W.has(w) && !isBanned(w);
  const add = (w: string) => { if (out.length < n && ok(w)) { skip.add(w); out.push(w); } };
  for (const c of chunks) {
    for (const w of words(c.text)) {
      if (w.length >= 3 && w.length <= 9 && !/^[0-9]+$/.test(w) && !STOP.has(w)) add(w);
    }
  }
  for (const w of TAIL) add(w);
  for (const w of config.grounding.functionWords) if (w.length <= 9) add(w); // safety net: always reachable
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
  // 3. kill switch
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
  if (!b.picked.every((p) => typeof p === 'string' && WORD_RE.test(p))) return err('bad_request');
  const picked = b.picked as string[];

  const cache = pickCache(ctx);

  // 6. sanitise, retrieve, validate picked
  const s = sanitise(b.tagline);
  if (!s.ok) {
    note = 'refused=' + s.reason;
    const refused: PredictRefused = { v: 1, ok: false, refused: s.reason, candidates: [] };
    return done(new Response(JSON.stringify(refused), { status: 200, headers: baseHeaders(cors) }), 'refused');
  }
  const chunks = retrieve(INDEX, s.text);
  const W = groundingVocab(chunks.map((c) => c.text));
  for (const p of picked) {
    const k = p.toLowerCase();
    if (!W.has(k) || isBanned(k)) return err('bad_request');
  }
  const wctx: WordCtx = { W, tagline: s.text, picked };

  // 7. response cache
  const respKey = `${own}/__predict/r/${await sha256Hex(JSON.stringify([s.text, picked]))}`;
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
  const cap = Number.isFinite(capN) && env.DAILY_CAP !== undefined && env.DAILY_CAP !== '' ? capN : 1200;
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
  const { system, user } = buildPrompt(s.text, picked, chunks);
  const tmN = Number(env.UPSTREAM_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(tmN) && env.UPSTREAM_TIMEOUT_MS ? tmN : 4000;
  let result: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = Promise.resolve().then(() => (env.AI as NonNullable<PredictEnv['AI']>).run(PREDICT_MODEL, aiInput(system, user)));
    run.catch(() => {}); // a late rejection after the race is settled must not be unhandled
    const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error('__timeout__')), timeoutMs); });
    result = await Promise.race([run, timeout]);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === '__timeout__') return err('upstream_timeout');
    if (/\b3036\b|daily free allocation/i.test(msg)) {
      latchUntil = nextMidnight(now());
      return err('daily_cap', { 'Retry-After': String(secsToMidnight(now())) });
    }
    if (/\b3040\b|capacity temporarily exceeded/i.test(msg)) return err('busy', { 'Retry-After': '30' });
    return err('upstream');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  iso.n = Math.max(iso.n, count) + 1; // colo counter may be ahead of this isolate
  const wu = ctx?.waitUntil ? (p: Promise<unknown>) => ctx.waitUntil?.(p) : null;
  const defer = (p: Promise<unknown>) => { const q = p.catch(() => {}); if (wu) wu(q); return q; };
  if (cache) {
    const tt = now();
    defer(cache.put(capKey, new Response(String(iso.n), { headers: { 'Cache-Control': `max-age=${secsToMidnight(tt)}` } })));
  }

  // 9. parse, filter, refill, distribute
  const model = filterWords(parseWords(result), wctx);
  const fill = model.length < PREDICT_N ? fallbackWords(chunks, wctx, model) : [];
  const toks = [...model, ...fill].slice(0, PREDICT_N);
  const source: PredictOk['source'] = model.length >= PREDICT_N ? 'model' : model.length === 0 ? 'fallback' : 'mixed';
  const ps = distribution(toks.length, hash(s.text + '\u0000' + picked.join(' ')));
  const candidates: PredictCand[] = toks.map((token, i) => ({ token, id: hash(token) % 50257, p: ps[i] }));
  const other = r4(1 - ps.reduce((a, c) => a + c, 0));
  const ok: PredictOk = { v: 1, ok: true, candidates, other, source, model: PREDICT_MODEL };
  const json = JSON.stringify(ok);
  if (cache) {
    defer(cache.put(respKey, new Response(json, { headers: { 'Cache-Control': 'max-age=86400', 'Content-Type': 'application/json' } })));
  }
  return done(new Response(json, { status: 200, headers: baseHeaders(cors) }), source);
}
