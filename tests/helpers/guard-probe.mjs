// Reads {words: string[], phrases: string[]} on stdin; prints only booleans/counts (never echoes the words).
import { readFileSync } from 'node:fs';
const { isBanned, sanitise } = await import(new URL('../../src/lm/guard.ts', import.meta.url).href);
const { words = [], phrases = [], clean = [] } = JSON.parse(readFileSync(0, 'utf8'));
const out = {
  wordBanned: words.map((w) => isBanned(String(w).toLowerCase())),
  phraseReason: phrases.map((p) => { const r = sanitise(p); return r.ok ? 'ok' : r.reason; }),
  cleanBanned: clean.map((w) => isBanned(w)),
  cleanReason: clean.map((p) => { const r = sanitise(p); return r.ok ? 'ok' : r.reason; }),
};
process.stdout.write(JSON.stringify(out));
