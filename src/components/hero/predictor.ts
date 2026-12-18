// Pluggable next-token predictor (ruling 16). No DOM; timers only in predictWithFallback.
import { candidates, hash, tokenize } from './model.ts';
import type { Cand } from './model.ts';

export type Tok = { token: string; id: number };
export type Pred = { token: string; id: number; p: number };
export interface Predictor {
  tokenize(text: string): Tok[];
  predictNext(tokens: string[]): Promise<Pred[]>;
}

const VOCAB = 50257;
const toId = (t: string): number => hash(t) % VOCAB;

export const scripted: Predictor = {
  tokenize: text => tokenize(text).map(token => ({ token, id: toId(token) })),
  predictNext: tokens => Promise.resolve(candidates(tokens).map(([token, p]) => ({ token, id: toId(token), p }))),
};

let active: Predictor = scripted;

export function setPredictor(p: Partial<Predictor> | null): void {
  active = p ? { tokenize: p.tokenize ?? scripted.tokenize, predictNext: p.predictNext ?? scripted.predictNext } : scripted;
}
export const getPredictor = (): Predictor => active;

function normalise(out: unknown): Cand[] | null {
  if (!Array.isArray(out) || !out.length) return null;
  const list: { token: string; p: number }[] = [];
  for (const e of out) {
    const tk = e?.token, p = e?.p;
    if (typeof tk !== 'string' || !tk || typeof p !== 'number' || !Number.isFinite(p) || p < 0) return null;
    list.push({ token: tk, p });
  }
  const top = list.sort((a, b) => b.p - a.p).slice(0, 9);
  if (list.reduce((a, b) => a + b.p, 0) > 1 + 1e-6) return null;
  // True probabilities are kept as given (no renormalising); an over-full distribution (sum over all entries) is invalid.
  const sum = top.reduce((a, b) => a + b.p, 0);
  if (!(sum > 0)) return null;
  return top.map((e): Cand => [e.token, e.p]);
}

export async function predictWithFallback(tokens: string[], timeoutMs = 1500): Promise<{ c: Cand[]; source: 'hook' | 'scripted' }> {
  const fb = () => ({ c: candidates(tokens), source: 'scripted' as const });
  const pr = active;
  if (pr === scripted) return fb();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>(r => { timer = setTimeout(() => r(null), timeoutMs); });
    const out = await Promise.race([Promise.resolve().then(() => pr.predictNext(tokens)), timeout]);
    const c = normalise(out);
    return c ? { c, source: 'hook' } : fb();
  } catch {
    return fb();
  } finally {
    clearTimeout(timer);
  }
}
