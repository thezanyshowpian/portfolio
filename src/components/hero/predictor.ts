// Pluggable next-token predictor (ruling 16). No DOM; timers only in settle.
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

type Res = { c: Cand[]; source: 'hook' | 'scripted' };
// Request starts now; the fallback window starts when settle() is called (ruling 21).
export function startPrediction(tokens: string[]): { early: Promise<Res>; settle(timeoutMs?: number): Promise<Res> } {
  const fb = (): Res => ({ c: candidates(tokens), source: 'scripted' });
  const pr = active;
  if (pr === scripted) { const s = Promise.resolve(fb()); return { early: s, settle: () => s }; }
  const hook = Promise.resolve().then(() => pr.predictNext(tokens)).then(
    (o): Res | null => { const c = normalise(o); return c ? { c, source: 'hook' } : null; }, () => null);
  return {
    early: hook.then(h => h ?? new Promise<Res>(() => {})),
    settle(ms = 1500) {
      let t: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>(r => { t = setTimeout(r, ms, null); });
      return Promise.race([hook, timeout]).then(h => h ?? fb()).finally(() => clearTimeout(t));
    },
  };
}

export const predictWithFallback = (tokens: string[], timeoutMs = 1500): Promise<Res> => startPrediction(tokens).settle(timeoutMs);
