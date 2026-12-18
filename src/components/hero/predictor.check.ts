import assert from 'node:assert/strict';
import { candidates, tokenize } from './model.ts';
import { getPredictor, predictWithFallback, scripted, setPredictor, startPrediction } from './predictor.ts';

const T = ['I', 'build', 'things', 'that'];
assert.deepEqual(scripted.tokenize('I build things that').map(t => t.token), tokenize('I build things that'));

let r = await predictWithFallback(T);
assert.equal(r.source, 'scripted');
assert.deepEqual(r.c, candidates(T));

const many = Array.from({ length: 12 }, (_, i) => ({ token: 't' + i, id: i, p: ((i % 5) + 1) / 100 }));
setPredictor({ predictNext: async () => many });
r = await predictWithFallback(T);
assert.equal(r.source, 'hook');
assert.ok(r.c.length <= 9);
const top9 = [...many].sort((a, b) => b.p - a.p).slice(0, 9);
assert.deepEqual(r.c, top9.map(e => [e.token, e.p]));
assert.ok(r.c.reduce((a, b) => a + b[1], 0) < 1);
assert.ok(r.c.every((e, i) => i === 0 || r.c[i - 1][1] >= e[1]));
assert.equal(getPredictor().tokenize, scripted.tokenize);

setPredictor({ predictNext: () => new Promise(() => {}) });
const t0 = Date.now();
r = await predictWithFallback(T, 50);
const dt = Date.now() - t0;
assert.equal(r.source, 'scripted');
assert.ok(dt >= 40 && dt < 500, 'timeout ~50ms, got ' + dt);

const bad: Record<string, () => Promise<unknown>> = {
  reject: () => Promise.reject(new Error('x')),
  throws: () => { throw new Error('x'); },
  empty: async () => [],
  nan: async () => [{ token: 'a', id: 1, p: NaN }],
  neg: async () => [{ token: 'a', id: 1, p: -1 }],
  notarray: async () => ({}),
  over: async () => [{ token: 'a', id: 1, p: 0.7 }, { token: 'b', id: 2, p: 0.4 }],
  notoken: async () => [{ token: '', id: 1, p: 1 }],
};
for (const [k, f] of Object.entries(bad)) {
  setPredictor({ predictNext: f as never });
  r = await predictWithFallback(T, 50);
  assert.equal(r.source, 'scripted', k);
  assert.deepEqual(r.c, candidates(T), k);
}

setPredictor({ predictNext: async () => [{ token: 'a', id: 1, p: 0.6 }, { token: 'b', id: 2, p: 0.4 + 5e-7 }] });
r = await predictWithFallback(T, 50);
assert.equal(r.source, 'hook', 'sum within tolerance');
assert.deepEqual(r.c.map(e => e[1]), [0.6, 0.4 + 5e-7]);

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
let unhandled = 0;
const onU = () => { unhandled++; };
process.on('unhandledRejection', onU);
let calls = 0;
const hookOut = [{ token: 'a', id: 1, p: 0.6 }];
setPredictor({ predictNext: async () => { calls++; await sleep(120); return hookOut; } });
let h = startPrediction(T);
await sleep(0);
assert.equal(calls, 1, 'predictNext called at start');
await sleep(200);
let t1 = Date.now();
r = await h.settle(50);
assert.equal(r.source, 'hook');
assert.ok(Date.now() - t1 < 40, 'settle fast');
assert.equal(calls, 1, 'called once');
assert.deepEqual((await h.early).c, [['a', 0.6]]);

setPredictor({ predictNext: () => new Promise(() => {}) });
h = startPrediction(T);
await sleep(100);
t1 = Date.now();
r = await h.settle(50);
const d2 = Date.now() - t1;
assert.equal(r.source, 'scripted');
assert.ok(d2 >= 40 && d2 < 500, 'window starts at settle, got ' + d2);

for (const f of [() => Promise.reject(new Error('x')), () => { throw new Error('x'); }]) {
  setPredictor({ predictNext: f as never });
  h = startPrediction(T);
  await sleep(50);
  r = await h.settle(50);
  assert.equal(r.source, 'scripted');
  assert.deepEqual(r.c, candidates(T));
}
await sleep(20);
assert.equal(unhandled, 0, 'no unhandled rejection');
process.off('unhandledRejection', onU);

setPredictor(null);
t1 = Date.now();
h = startPrediction(T);
r = await h.settle(1500);
assert.equal(r.source, 'scripted');
assert.ok(Date.now() - t1 < 40, 'scripted no timer');
const e = await h.early;
assert.equal(e.source, 'scripted');
assert.deepEqual(e.c, candidates(T));
assert.equal(getPredictor(), scripted);
console.log('predictor.check ok');
