// Hero transformer model: typed port of v12 (spec section 5). No DOM.
export const D = 6;
export const MAX_TOKENS = 8;
export const MAX_GEN = 3;
export const DEFAULT_TOKENS: string[] = ['I', 'build', 'things', 'that'];

export type Cand = [string, number];
export type Scored = { k: number[]; prod: number[]; s: number };

export const maxN = (base: string[]): number => Math.min(8, base.length + 3);

export const runMax = (base: string[], gen?: number): number => gen && gen >= 1 && gen <= 3 ? Math.min(8, base.length + gen) : maxN(base);

export function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function rng(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed ^ seed >>> 15, 1 | seed) + 0x6D2B79F5) >>> 0;
    return ((seed ^ seed >>> 14) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(a: T[], r: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function tokenize(text: string): string[] {
  const out: string[] = [];
  const parts = text.match(/\s*[A-Za-z']+|\s*\d+|\s*[^\sA-Za-z\d]/g) || [];
  for (const p of parts) {
    const w = p.trim();
    if (w.length <= 7) { out.push(w); continue; }
    let i = 0;
    while (i < w.length) {
      const n = w.length - i <= 5 ? w.length - i : 3 + hash(w + i) % 3;
      out.push(w.slice(i, i + n));
      i += n;
    }
  }
  return out.slice(-8);
}

export const NEXT: string[] = [' models', ' data', ' that', ' learn', ' fast', ' things', ' with', ' carefully', ' together', ' at', ' scale', ' agents', ' maths', ' daily', ' better', ' systems'];
export const SCRIPT: Record<string, string[]> = {
  that: ['learn', 'think', 'scale', 'ship', 'work'],
  learn: ['fast', 'daily', 'together', 'things', 'more'],
  things: ['that', 'with', 'for', 'daily', 'fast'],
};

export function candidates(toks: string[]): Cand[] {
  const last = (toks[toks.length - 1] || '').toLowerCase();
  const r = rng(hash(toks.join(' ')));
  const pool: string[] = Object.hasOwn(SCRIPT, last) ? [...SCRIPT[last]] : shuffle([...NEXT].map(s => s.trim()), r);
  const rest = shuffle([...NEXT].map(s => s.trim()).filter(w => !pool.includes(w)), r);
  const list = [...pool, ...rest].slice(0, 9);
  const p = list.map((_, i) => i < 5 ? Math.exp(2.6 - i * .75 + r() * .35) : 0);
  const s = p.reduce((a, b) => a + b, 0);
  return list.map((t, i): Cand => [t, p[i] / s]);
}

export const vec = (t: string, salt: string): number[] => {
  const r = rng(hash(t + salt));
  return Array.from({ length: D }, () => +(r() * 2 - 1).toFixed(2));
};
export const pe = (i: number): number[] =>
  Array.from({ length: D }, (_, k) => +(k % 2 ? Math.cos(i / Math.pow(100, (k - 1) / D)) : Math.sin(i / Math.pow(100, k / D))).toFixed(2));

export function xv(toks: string[], i: number): number[] {
  const e = vec(toks[i], 'e'), p = pe(i);
  return e.map((v, k) => +(v + p[k]).toFixed(2));
}

export function proj(toks: string[], i: number, kind: string, head: number): number[] {
  const x = xv(toks, i), r = rng(hash('W' + kind + head));
  const W = Array.from({ length: D }, () => Array.from({ length: D }, () => (r() * 2 - 1) * .8));
  return W.map(row => +Math.tanh(row.reduce((s, w, k) => s + w * x[k], 0)).toFixed(2));
}

export function scores(toks: string[], i: number, head: number): { q: number[]; out: Scored[] } {
  const q = proj(toks, i, 'q', head);
  const out: Scored[] = [];
  for (let j = 0; j <= i; j++) {
    const k = proj(toks, j, 'k', head);
    const prod = q.map((v, d) => +(v * k[d]).toFixed(2));
    out.push({ k, prod, s: prod.reduce((a, b) => a + b, 0) });
  }
  return { q, out };
}

export function attnWeights(toks: string[], i: number, head: number): number[] {
  const { out } = scores(toks, i, head);
  const z = out.map(o => Math.exp(o.s * 2.2 / Math.sqrt(D)));
  const t = z.reduce((a, b) => a + b, 0);
  return z.map(v => v / t);
}

const memo = new Map<string, number[][]>();
export function attnMatrix(toks: string[], head: number): number[][] {
  const key = toks.join('\u0000') + '\u0001' + head;
  let m = memo.get(key);
  if (!m) {
    m = toks.map((_, i) => attnWeights(toks, i, head));
    if (memo.size > 64) memo.clear();
    memo.set(key, m);
  }
  return m;
}
