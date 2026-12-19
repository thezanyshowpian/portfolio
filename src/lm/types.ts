// Shared types for the hero LM pipeline (spec: project hero-lm v1). Type-only; safe for Node type stripping.

export type Chunk = { id: string; text: string; len: number };
export type Index = {
  version: 1; k1: number; b: number;
  chunks: Chunk[]; df: Record<string, number>; avgdl: number; N: number; vocab: string[];
};
export type Hit = { id: string; score: number };

export type LmConfig = {
  version: 1;
  bm25: { k1: number; b: number; stopwords: string[] };
  chunk: { maxWords: number };
  retrieval: { k: number; fallbackQuery: string };
  sanitiser: { maxLen: number; charset: string; injection: string[] };
  banlist: { scheme: string; salt: string; wordHashes: string[]; stemHashes: string[]; stemLens: number[]; prefixHashes: string[]; suffixes: string[]; prefixMin: number };
  grounding: { functionWords: string[]; punct: string };
  prompt: { template: string };
  decode: { topK: number; minAllowedMass: number; steps: 'maxN' };
};

export type Sanitised = { ok: true; text: string } | { ok: false; reason: 'empty' | 'length' | 'charset' | 'injection' | 'banned' };

/** Grounding automaton state: null = boundary required (right after user text); string = current partial word. */
export type GState = string | null;

export type Cand = { token: string; piece: string; id: number; p: number; pRaw: number; joined: boolean; pModel?: number; biased?: boolean };
export type PrecomputedFile = {
  version: 1; model: 'Qwen/Qwen2.5-0.5B'; revision: string; dtype: 'float32'; mode: 'strict';
  tagline: string; prompt: string; retrieved: string[];
  steps: { context: string[]; allowedMass: number; cands: Cand[]; bias?: { token: string; pModel: number; rankRaw: number; rankMasked: number; dropped: number } | null }[];
  text: string;
};
