// Hero cloud predictor client (spec hero-lm-cloud v3 s8). Custom taglines only; never rejects; memoised.
import { scripted } from '../components/hero/predictor.ts';
import { hash } from '../components/hero/model.ts';
import { localEnding } from './ending.ts';
import type { Pred, Tok } from '../components/hero/predictor.ts';
import type { PredictRequest, PredictResponse } from './predict-types.ts';

const ws = (s: string): string => s.trim().replace(/\s+/g, ' ');

export function cloudPredictor(
  url: string,
  fallback: { predictNext(t: string[]): Promise<Pred[]> },
  defaultTagline: string,
): { tokenize(text: string): Tok[]; predictNext(tokens: string[]): Promise<Pred[]>; arm(text: string): void; armed(): boolean; planned(tokens: string[]): string[] } {
  let lastText = '', armed = false, off = false, fetches = 0;
  const seen = new Set<string>();
  const memo = new Map<string, Promise<Pred[]>>();
  const plans = new Map<string, string[]>(); // tagline -> the words that finish it (the model's ending, else a local one)

  const call = async (body: PredictRequest): Promise<Pred[]> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8500);
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
      if (r.status === 404 || r.status === 429 || r.status === 503) { off = true; return []; }
      const j = (await r.json()) as PredictResponse;
      if (!r.ok || !j || j.ok !== true || !Array.isArray(j.candidates)) return [];
      const out: Pred[] = [];
      for (const c of j.candidates) {
        if (!c || typeof c.token !== 'string' || !c.token || !Number.isFinite(c.id) || !Number.isFinite(c.p) || c.p < 0) return [];
        out.push({ token: c.token, id: c.id, p: c.p });
      }
      out.forEach(c => seen.add(c.token));
      const pl: unknown = j.plan;
      if (!body.picked.length && !plans.has(body.tagline) && Array.isArray(pl) && pl.length && pl.length <= 6 && pl.every(w => typeof w === 'string' && /^[A-Za-z0-9]{1,9}$/.test(w))) plans.set(body.tagline, pl as string[]);
      return out;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  /** Puts the planned word on top of `list` (probabilities keep their order). */
  const lead = (list: Pred[], word: string): Pred[] => {
    const w = word.toLowerCase();
    const hit = list.find(c => c.token.toLowerCase() === w);
    const rest = list.filter(c => c !== hit);
    const toks = [hit ?? { token: word, id: hash(word) % 50257, p: 0 }, ...rest].slice(0, list.length);
    const ps = list.map(c => c.p).sort((a, b) => b - a);
    return toks.map((c, i) => ({ token: c.token, id: c.id, p: ps[i] }));
  };

  return {
    tokenize(text) {
      lastText = text;
      return scripted.tokenize(text);
    },
    armed: () => armed,
    /** Planned words still to come after `tokens`; [] once the sentence is finished. Known after the first prediction. */
    planned(tokens) {
      const base = scripted.tokenize(lastText).slice(-8).length;
      if (!plans.has(lastText)) plans.set(lastText, localEnding(lastText));
      return plans.get(lastText)!.slice(Math.max(0, tokens.length - base));
    },
    arm(text) {
      armed = text.trim() !== '' && ws(text) !== ws(defaultTagline);
    },
    async predictNext(tokens) {
      try {
        if (!armed) return await fallback.predictNext(tokens).catch((): Pred[] => []);
        const base = scripted.tokenize(lastText).map(t => t.token).slice(-8);
        const picked = tokens.slice(base.length);
        const text = lastText;
        if (!base.length || tokens.length < base.length || base.some((t, i) => tokens[i] !== t)) return [];
        const key = JSON.stringify([text, picked]);
        let m = memo.get(key);
        if (!m && !off && fetches < 40 && picked.length <= 7 && picked.every(t => seen.has(t))) {
          fetches++;
          m = call({ v: 1, tagline: text, picked });
          memo.set(key, m);
        }
        let list = m ? await m : [];
        if (!plans.has(text)) plans.set(text, localEnding(text)); // fixed from here on, so the sentence never changes course
        const next = plans.get(text)![picked.length];
        if (!next) return list;
        if (!list.length) list = await scripted.predictNext(tokens);
        seen.add(next);
        return lead(list, next);
      } catch {
        return [];
      }
    },
  };
}
