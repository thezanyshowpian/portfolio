import assert from 'node:assert/strict';
import { cloudPredictor } from './cloud.ts';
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
// precomputed answers win
{ calls = []; const c = mk({ predictNext: async () => [{ token: 'x', id: 1, p: 1 }] }); c.tokenize(T); c.arm(T); assert.equal((await c.predictNext(toks(T)))[0].token, 'x'); assert.equal(calls.length, 0); }
// fallback rejecting is treated as []
{ calls = []; handler = res(200, okBody('a', 'b')); const c = mk({ predictNext: async () => { throw new Error('x'); } }); c.tokenize(T); c.arm(T); assert.equal((await c.predictNext(toks(T))).length, 2); }
// body, shape, memo + in-flight dedupe
{
  calls = []; handler = res(200, okBody('alpha', 'beta')); const c = mk(); c.tokenize(T); c.arm(T);
  const [a, b] = await Promise.all([c.predictNext(toks(T)), c.predictNext(toks(T))]);
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].body, { v: 1, tagline: T, picked: [] }); assert.equal(calls[0].url, '/api/predict');
  assert.deepEqual(a, [{ token: 'alpha', id: 1, p: 0.5 }, { token: 'beta', id: 2, p: 0.25 }]); assert.equal(a, b);
  await c.predictNext(toks(T)); assert.equal(calls.length, 1);
  // picked ungrounded -> [] without fetch; grounded -> fetch with picked
  assert.deepEqual(await c.predictNext([...toks(T), 'zzz']), []); assert.equal(calls.length, 1);
  handler = res(200, okBody('gamma')); assert.equal((await c.predictNext([...toks(T), 'alpha'])).length, 1);
  assert.equal(calls.length, 2); assert.deepEqual(calls[1].body.picked, ['alpha']);
  // tokens not starting with base -> []
  assert.deepEqual(await c.predictNext(['nope', 'alpha']), []); assert.equal(calls.length, 2);
}
// failures memoised as [] (no retry)
{ calls = []; handler = async () => { throw new Error('net'); }; const c = mk(); c.tokenize(T); c.arm(T); assert.deepEqual(await c.predictNext(toks(T)), []); assert.deepEqual(await c.predictNext(toks(T)), []); assert.equal(calls.length, 1); }
// off for session on 404/429/503
for (const st of [404, 429, 503]) {
  calls = []; handler = res(st, { v: 1, ok: false, error: 'disabled' }); const c = mk(); c.tokenize(T); c.arm(T);
  assert.deepEqual(await c.predictNext(toks(T)), []);
  c.tokenize('other text here'); c.arm('other text here'); assert.deepEqual(await c.predictNext(toks('other text here')), []);
  assert.equal(calls.length, 1, 'off after ' + st);
}
// never rejects: bad json, ok:false, refused, invalid cands
const bad: unknown[] = [null, 'str', { ok: false, refused: 'banned', candidates: [] }, { ok: true, candidates: 'x' },
  { ok: true, candidates: [{ token: '', id: 1, p: 0.1 }] }, { ok: true, candidates: [{ token: 'a', id: NaN, p: 0.1 }] },
  { ok: true, candidates: [{ token: 'a', id: 1, p: -1 }] }, { ok: true, candidates: [{ token: 'a', id: 1, p: Infinity }] }];
for (const b of bad) { handler = res(200, b); const c = mk(); c.tokenize(T); c.arm(T); assert.deepEqual(await c.predictNext(toks(T)), []); }
{ handler = async () => ({ ok: true, status: 200, json: async () => { throw new Error('json'); } }); const c = mk(); c.tokenize(T); c.arm(T); assert.deepEqual(await c.predictNext(toks(T)), []); }
// 24-fetch cap
{
  calls = []; handler = res(200, okBody('w')); const c = mk();
  for (let i = 0; i < 30; i++) { const t = `tag number ${i}`; c.tokenize(t); c.arm(t); await c.predictNext(toks(t)); }
  assert.equal(calls.length, 24);
}
// tokenize delegates to scripted
assert.deepEqual(mk().tokenize(T), scripted.tokenize(T));
globalThis.fetch = real;
console.log('cloud.check ok');
