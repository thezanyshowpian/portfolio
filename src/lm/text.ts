// Portable text helpers (spec hero-lm 2). No Node-only APIs: runs in a Cloudflare Worker too.
import cfg from './config.json' with { type: 'json' };
import type { LmConfig } from './types.ts';

export const config = cfg as unknown as LmConfig;

const STOP = new Set<string>(config.bm25.stopwords);

export function normalise(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[\u2019\u2018\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .toLowerCase();
}

export function words(s: string): string[] {
  return normalise(s).match(/[a-z0-9]+/g) ?? [];
}

export function terms(s: string, stop: ReadonlySet<string> = STOP): string[] {
  return words(s).filter((w) => !stop.has(w));
}
