// Backup sentence endings for the hero: used when the model gives none (offline, over the daily limit, refused).
// Tiny and dependency-free: it ships in the hero bundle.
const E: [RegExp, string][] = [
  [/^who$/, 'builds useful things'],
  [/^(and|or|but)$/, 'keep learning'],
  [/^(to|can|will|could|would|should|must)$/, 'build useful things'],
  [/^(i|we|you|they)$/, 'love building things'],
  [/^a$/, 'better builder'],
  [/^an$/, 'engineer'],
  [/^(the|my|our|your|his|her|their)$/, 'next big idea'],
  [/^(am|are)$/, 'still learning'],
  [/^(is|was)$/, 'worth learning'],
  [/^(in|on|at)$/, 'everything I build'],
  [/^into$/, 'useful things'],
  [/^(by|with|for|of|about|from|like|love|enjoy)$/, 'building things'],
  [/^[a-z]{2,}ing$/, 'new things'],
];

/** Words that finish `text` as a short sentence. */
export function localEnding(text: string): string[] {
  const ws = text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const last = ws[ws.length - 1] ?? '';
  if (last === 'that' || last === 'which') return (/s$/.test(ws[ws.length - 2] ?? '') ? 'learn fast' : 'works well').split(' ');
  return (E.find(([re]) => re.test(last))?.[1] ?? 'and keep building').split(' ');
}
