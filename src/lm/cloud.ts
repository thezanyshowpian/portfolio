// Hero cloud predictor client (spec hero-lm-cloud v3 s8). Custom taglines only; never rejects; memoised.
import { scripted } from '../components/hero/predictor.ts';
import type { Pred, Tok } from '../components/hero/predictor.ts';
import type { PredictRequest, PredictResponse } from './predict-types.ts';

const ws = (s: string): string => s.trim().replace(/\s+/g, ' ');

export function cloudPredictor(
  url: string,
  fallback: { predictNext(t: string[]): Promise<Pred[]> },
  defaultTagline: string,
): { tokenize(text: string): Tok[]; predictNext(tokens: string[]): Promise<Pred[]>; arm(text: string): void; endsAfter(tokens: string[]): boolean } {
  let lastText = '', armed = false, off = false, fetches = 0;
  const seen = new Set<string>();
  const memo = new Map<string, Promise<Pred[]>>();
  const ends = new Set<string>(); // joined token lists after which the model said the sentence is complete

  const call = async (body: PredictRequest, tokens: string[]): Promise<Pred[]> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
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
      if ((j as { end?: unknown }).end === true && out.length) ends.add([...tokens, out[0].token].join(' '));
      return out;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    tokenize(text) {
      lastText = text;
      return scripted.tokenize(text);
    },
    endsAfter(tokens) {
      return armed && ends.has(tokens.join(' '));
    },
    arm(text) {
      armed = text.trim() !== '' && ws(text) !== ws(defaultTagline);
    },
    async predictNext(tokens) {
      try {
        const pre = await fallback.predictNext(tokens).catch((): Pred[] => []);
        if (pre.length) return pre;
        if (!armed || off) return [];
        const base = scripted.tokenize(lastText).map(t => t.token).slice(-8);
        const picked = tokens.slice(base.length);
        if (!base.length || tokens.length < base.length || base.some((t, i) => tokens[i] !== t)) return [];
        if (picked.length > 7 || picked.some(t => !seen.has(t))) return [];
        const key = JSON.stringify([lastText, picked]);
        let m = memo.get(key);
        if (!m) {
          if (fetches >= 24) return [];
          fetches++;
          m = call({ v: 1, tagline: lastText, picked }, tokens);
          memo.set(key, m);
        }
        return await m;
      } catch {
        return [];
      }
    },
  };
}
