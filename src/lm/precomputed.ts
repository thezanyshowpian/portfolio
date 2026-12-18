// Fetch-backed predictor for the precomputed default tagline (spec hero-lm 7). Type-only imports; no bm25/guard/config.
import type { PrecomputedFile } from './types.ts';

export type Pred = { token: string; id: number; p: number };
type Step = PrecomputedFile['steps'][number];

export function precomputedPredictor(url = '/lm/default-tagline.json'): { predictNext(tokens: string[]): Promise<Pred[]>; prefetch(): void } {
  let pr: Promise<Step[]> | null = null;
  const load = (): Promise<Step[]> =>
    (pr ??= (async () => {
      try {
        const r = await fetch(url);
        if (!r.ok) return [];
        const j = await r.json();
        return j && j.version === 1 && Array.isArray(j.steps) ? (j.steps as Step[]) : [];
      } catch {
        return [];
      }
    })());
  return {
    prefetch: () => { void load(); },
    async predictNext(tokens) {
      const steps = await load();
      const s = steps.find(e => Array.isArray(e?.context) && e.context.length === tokens.length && e.context.every((t, i) => t === tokens[i]));
      if (!s || !Array.isArray(s.cands)) return [];
      // p is the true (masked, un-renormalised) probability; the hero shows the remainder as "other".
      return s.cands.map(c => ({ token: c.token, id: c.id, p: c.p }));
    },
  };
}
