import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { precomputedPredictor } from './precomputed.ts';
import { tokenize } from '../components/hero/model.ts';

const cand = (token: string, id: number, p: number) => ({ token, piece: ' ' + token, id, p, pRaw: p, joined: false });
const file = {
  version: 1, model: 'Qwen/Qwen2.5-0.5B', revision: 'x', dtype: 'float32', mode: 'strict', tagline: 'I build things that', prompt: '', retrieved: [],
  steps: [
    { context: ['I', 'build', 'things', 'that'], allowedMass: 1, cands: [cand('data', 1, 0.6), cand('tools', 2, 0.4)] },
    { context: ['I', 'build', 'things', 'that', 'data'], allowedMass: 1, cands: [cand('for', 3, 0.7), cand('and', 4, 0.3)] },
    { context: ['I', 'build', 'things', 'that', 'data', 'for'], allowedMass: 1, cands: [cand('people', 5, 1)] },
  ],
  text: '',
};
const real = globalThis.fetch;
let calls = 0;
const mock = (f: () => Promise<unknown>) => { calls = 0; globalThis.fetch = (async () => { calls++; return f(); }) as unknown as typeof fetch; };
const ok = (body: unknown) => () => Promise.resolve({ ok: true, json: async () => body });
const base = ['I', 'build', 'things', 'that'];

mock(ok(file));
let p = precomputedPredictor();
p.prefetch();
assert.deepEqual(await p.predictNext(base), [{ token: 'data', id: 1, p: 0.6 }, { token: 'tools', id: 2, p: 0.4 }]);
assert.deepEqual((await p.predictNext([...base, 'data'])).map(e => e.token), ['for', 'and']);
assert.deepEqual((await p.predictNext([...base, 'data', 'for'])).map(e => e.token), ['people']);
assert.deepEqual(await p.predictNext(['hello', 'world']), []);
assert.deepEqual(await p.predictNext([...base, 'tools']), []);
p.prefetch();
assert.equal(calls, 1, 'single memoised fetch');

mock(() => Promise.reject(new Error('net')));
p = precomputedPredictor();
assert.deepEqual(await p.predictNext(base), []);
await p.predictNext(base);
assert.equal(calls, 1);

mock(() => Promise.resolve({ ok: false, json: async () => file }));
assert.deepEqual(await precomputedPredictor().predictNext(base), []);

mock(() => Promise.resolve({ ok: true, json: async () => { throw new SyntaxError('bad'); } }));
assert.deepEqual(await precomputedPredictor().predictNext(base), []);

mock(ok({ version: 2, steps: 'nope' }));
assert.deepEqual(await precomputedPredictor().predictNext(base), []);
mock(ok(null));
assert.deepEqual(await precomputedPredictor().predictNext(base), []);

globalThis.fetch = real;

// consistency of the REAL shipped file with the profile (cwd = site root)
const rf = JSON.parse(readFileSync('public/lm/default-tagline.json', 'utf8'));
const prof = JSON.parse(readFileSync('src/content/profile/profile.json', 'utf8'));
assert.equal(rf.tagline, prof.tagline, 'default-tagline.json tagline matches profile');
assert.deepEqual(rf.steps[0].context, tokenize(prof.tagline), 'steps[0].context === tokenize(tagline)');
for (const [i, s] of rf.steps.entries()) {
  const sum = s.cands.reduce((a: number, c: { p: number }) => a + c.p, 0);
  assert.ok(sum <= 1 + 1e-6, `step ${i} sum p ${sum} <= 1`);
}

// ruling 22: default-tagline bias contract
const dflt = JSON.parse(readFileSync('src/lm/config.json', 'utf8')).precompute?.default as { tagline: string; force: string[] } | undefined;
if (dflt && prof.tagline === dflt.tagline) {
  for (const [i, f] of dflt.force.entries()) {
    const cs = rf.steps[i].cands as { token: string; p: number }[];
    assert.equal(cs[0].token, f, `step ${i} pick is forced word`);
    for (const c of cs.slice(1)) assert.ok(cs[0].p > c.p, `step ${i} forced p strictly greatest`);
  }
}
for (const [i, s] of rf.steps.entries()) {
  for (const c of s.cands as { biased?: boolean; p: number; pModel?: number }[]) {
    if (!c.biased && c.pModel !== undefined) assert.equal(c.p, c.pModel, `step ${i} non-biased p === pModel`);
  }
}

console.log('precomputed.check ok');
