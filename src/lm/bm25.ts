// Chunking, BM25 index and search (spec hero-lm 2). Pure; no Node-only APIs.
import type { Chunk, Index, Hit } from './types.ts';
import { config, terms, words } from './text.ts';

/** Split on blank lines, trim, drop empties. id = "<stem>#<n>". Over-long blocks are reported by checkChunks, not split. */
export function chunkDoc(file: string, text: string): { id: string; text: string }[] {
  const stem = file.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '');
  return text
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0)
    .map((b, n) => ({ id: `${stem}#${n}`, text: b }));
}

export function overlong(chunks: { id: string; text: string }[], maxWords = config.chunk.maxWords): string[] {
  return chunks.filter((c) => words(c.text).length > maxWords).map((c) => c.id);
}

export function buildIndex(chunks: { id: string; text: string }[]): Index {
  const out: Chunk[] = [];
  const dfMap = new Map<string, number>();
  let total = 0;
  for (const c of chunks) {
    const ts = terms(c.text);
    out.push({ id: c.id, text: c.text, len: ts.length });
    total += ts.length;
    for (const t of new Set(ts)) dfMap.set(t, (dfMap.get(t) ?? 0) + 1);
  }
  const df: Record<string, number> = {};
  for (const k of [...dfMap.keys()].sort()) df[k] = dfMap.get(k) as number;
  const vocab = [...new Set(chunks.flatMap((c) => words(c.text)))].sort();
  return {
    version: 1, k1: config.bm25.k1, b: config.bm25.b,
    chunks: out, df, avgdl: out.length ? total / out.length : 0, N: out.length, vocab,
  };
}

const tfCache = new WeakMap<Index, Map<string, number>[]>();
function tfs(index: Index): Map<string, number>[] {
  let v = tfCache.get(index);
  if (!v) {
    v = index.chunks.map((c) => {
      const m = new Map<string, number>();
      for (const t of terms(c.text)) m.set(t, (m.get(t) ?? 0) + 1);
      return m;
    });
    tfCache.set(index, v);
  }
  return v;
}

export function search(index: Index, query: string, k: number): Hit[] {
  const q = [...new Set(terms(query))].sort();
  const tf = tfs(index);
  const hits: { id: string; score: number; i: number }[] = [];
  for (let i = 0; i < index.chunks.length; i++) {
    const len = index.chunks[i].len;
    const norm = index.k1 * (1 - index.b + (index.avgdl > 0 ? (index.b * len) / index.avgdl : 0));
    let score = 0;
    for (const t of q) {
      const n = Object.prototype.hasOwnProperty.call(index.df, t) ? index.df[t] : 0;
      if (n === 0) continue;
      const f = tf[i].get(t) ?? 0;
      if (f === 0) continue;
      const idf = Math.log(1 + (index.N - n + 0.5) / (n + 0.5));
      score += (idf * (f * (index.k1 + 1))) / (f + norm);
    }
    if (score > 0) hits.push({ id: index.chunks[i].id, score, i });
  }
  hits.sort((a, b) => b.score - a.score || a.i - b.i);
  return hits.slice(0, k).map((h) => ({ id: h.id, score: h.score }));
}

export function retrieve(index: Index, query: string): Chunk[] {
  const k = config.retrieval.k;
  let hits = search(index, query, k);
  if (!hits.length) hits = search(index, config.retrieval.fallbackQuery, k);
  if (!hits.length) return index.chunks.slice(0, k);
  const byId = new Map(index.chunks.map((c) => [c.id, c]));
  return hits.map((h) => byId.get(h.id) as Chunk);
}
