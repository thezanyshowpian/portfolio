import assert from 'node:assert/strict';
import { cloudPredictor } from './cloud.ts';
import { localEnding } from './ending.ts';
import { scripted } from '../components/hero/predictor.ts';

const real = globalThis.fetch;
let calls: { url: string; body: any }[] = [];
let handler: () => Promise<unknown> = async () => { throw new Error('unset'); };
globalThis.fetch = (async (url: string, init: { body: string }) => { calls.push({ url, body: JSON.parse(init.body) }); return handler(); }) as unknown as typeof fetch;
const res = (status: number, body: unknown) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const cands = (...toks: string[]) => toks.map((token, i) => ({ token, id: i + 1, p: 0.5 / (i + 1) }));
const okBody = (...toks: string[]) => ({ v: 1, ok: true, candidates: cands(...toks), other: 0.1, source: 'model', model: 'm' });
const none = { predictNext: async () => [] as { token: string; id: number; p: number }[] };
const DEF = 'I build things that';
const T = 'hello big world';
const toks = (t: string) => scripted.tokenize(t).map(x => x.token);
const mk = (fb = none) => cloudPredictor('/api/predict', fb, DEF);

// not armed -> no fetch
{ calls = []; const c = mk(); c.tokenize(T); assert.deepEqual(await c.predictNext(toks(T)), []); assert.equal(calls.length, 0); }
// armed with default tagline (whitespace-collapsed) -> no fetch; empty -> no fetch
{ calls = []; const c = mk(); c.tokenize(DEF); c.arm('  I  build things   that '); assert.deepEqual(await c.predictNext(toks(DEF)), []); c.arm('   '); assert.equal(calls.length, 0); }
// precomputed answers win for the default only
{ calls = []; const c = mk({ predictNext: async () => [{ token: 'x', id: 1, p: 1 }] }); c.tokenize(DEF); c.arm(DEF); assert.equal((await c.predictNext(toks(DEF)))[0].token, 'x'); assert.equal(calls.length, 0); }
// fallback rejecting is treated as []
{ calls = []; handler = res(200, okBody('a', 'b')); const c = mk({ predictNext: async () => { throw new Error('x'); } }); c.tokenize(T); c.arm(DEF); assert.deepEqual(await c.predictNext(toks(T)), []); assert.equal(calls.length, 0); }
const LOCAL = ['and', 'keep', 'building']; // backup ending for T
const planBody = (plan: unknown, ...t: string[]) => ({ ...okBody(...t), plan });
/** Runs the hero loop: always takes the top word, stops when the plan is finished. */
const play = async (c: ReturnType<typeof mk>, t: string) => {
  const cur = toks(t), n = cur.length;
  do { cur.push((await c.predictNext(cur))[0].token); } while (c.planned(cur).length && cur.length < n + 9);
  return cur.slice(n);
};
// body, shape, memo + in-flight dedupe
{
  calls = []; handler = res(200, planBody(['alpha', 'Beta2'], 'alpha', 'beta')); const c = mk(); c.tokenize(T); c.arm(T);
  const [a, b] = await Promise.all([c.predictNext(toks(T)), c.predictNext(toks(T))]);
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].body, { v: 1, tagline: T, picked: [] }); assert.equal(calls[0].url, '/api/predict');
  assert.deepEqual(a, [{ token: 'alpha', id: 1, p: 0.5 }, { token: 'beta', id: 2, p: 0.25 }]); assert.deepEqual(a, b);
  await c.predictNext(toks(T)); assert.equal(calls.length, 1);
  // step 2: the planned word is put on top even when the model did not list it
  handler = res(200, okBody('gamma', 'delta')); const s2 = await c.predictNext([...toks(T), 'alpha']);
  assert.equal(calls.length, 2); assert.deepEqual(calls[1].body.picked, ['alpha']);
  assert.deepEqual(s2.map(x => [x.token, x.p]), [['Beta2', 0.5], ['gamma', 0.25]]);
  assert.deepEqual(c.planned(toks(T)), ['alpha', 'Beta2']); assert.deepEqual(c.planned([...toks(T), 'alpha', 'Beta2']), []);
  assert.deepEqual(await c.predictNext(['nope', 'alpha']), []); assert.equal(calls.length, 2);
}
// the planned sentence is always finished, also when later calls fail
{ calls = []; handler = res(200, planBody(['work', 'that', 'builds', 'theory'], 'work', 'x')); const c = mk(); c.tokenize(T); c.arm(T);
  await c.predictNext(toks(T)); handler = async () => { throw new Error('net'); };
  assert.deepEqual(await play(c, T), ['work', 'that', 'builds', 'theory']); }
// no usable plan -> local ending: network error (not retried), bad replies, bad plans
{ calls = []; handler = async () => { throw new Error('net'); }; const c = mk(); c.tokenize(T); c.arm(T); assert.deepEqual(await play(c, T), LOCAL); await c.predictNext(toks(T)); assert.equal(calls.filter(x => !x.body.picked.length).length, 1); }
const bad: unknown[] = [null, 'str', { ok: false, refused: 'banned', candidates: [] }, { ok: true, candidates: 'x' },
  { ok: true, candidates: [{ token: '', id: 1, p: 0.1 }] }, { ok: true, candidates: [{ token: 'a', id: NaN, p: 0.1 }] },
  { ok: true, candidates: [{ token: 'a', id: 1, p: -1 }] }, { ok: true, candidates: [{ token: 'a', id: 1, p: Infinity }] },
  okBody('a', 'b'), planBody('alpha', 'a'), planBody([], 'a'), planBody([1], 'a'), planBody(['<b>'], 'a'), planBody(['a', 'b', 'c', 'd', 'e', 'f', 'g'], 'a')];
for (const b of bad) { handler = res(200, b); const c = mk(); c.tokenize(T); c.arm(T); assert.deepEqual(await play(c, T), LOCAL); }
// off for session on 404/429/503: still full sentences, no more calls
for (const st of [404, 429, 503]) {
  calls = []; handler = res(st, { v: 1, ok: false, error: 'disabled' }); const c = mk(); c.tokenize(T); c.arm(T);
  assert.deepEqual(await play(c, T), LOCAL);
  c.tokenize('A coder who'); c.arm('A coder who'); assert.deepEqual(await play(c, 'A coder who'), ['builds', 'useful', 'things']);
  assert.equal(calls.length, 1, 'off after ' + st);
}
// 40-fetch cap
{
  calls = []; handler = res(200, okBody('w')); const c = mk();
  for (let i = 0; i < 50; i++) { const t = `tag number ${i}`; c.tokenize(t); c.arm(t); await c.predictNext(toks(t)); }
  assert.equal(calls.length, 40);
}
// backup endings: short, display-safe, never stop on a joining word
for (const t of ['', 'cricket', 'I love pizza and', 'Models that', 'A tool that', 'From gears to', 'I want to become a', 'I am', 'I am learning', 'Machine learning is', '???']) {
  const e = localEnding(t);
  assert.ok(e.length >= 1 && e.length <= 4 && e.every(w => /^[A-Za-z0-9]{1,9}$/.test(w)) && !/^(and|that|to|with|the|a)$/.test(e[e.length - 1]), t);
}
// tokenize delegates to scripted
assert.deepEqual(mk().tokenize(T), scripted.tokenize(T));
globalThis.fetch = real;
console.log('cloud.check ok');
