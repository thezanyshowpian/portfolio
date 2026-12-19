// Sync salted hash for the banlist (spec hero-lm 4.1). Two FNV-1a 32-bit lanes -> 16 lowercase hex chars.
// Pure, no async digest API (those are async-only in workerd). Mirrored exactly by ban_hash() in scripts/lm/lmcore.py.
const PRIME = 0x01000193;

export function banHash(word: string, salt: string): string {
  const t = salt + word;
  let h1 = 0x811c9dc5;
  let h2 = 0x2f0b4a73;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, PRIME) >>> 0;
    h2 = Math.imul(h2 ^ c, PRIME) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
