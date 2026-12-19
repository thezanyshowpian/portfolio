import { readFileSync } from 'node:fs';
import { tokenize, candidates, attnWeights, attnMatrix, DEFAULT_TOKENS, maxN, runMax } from './model.ts';
import { layout, svgHeight, toSvgString } from './layout.ts';

type Cand = [string, number];
type Step = { toks: string[]; candidates: Cand[]; attn: number[][][] };
type Case = { text: string; tokens: string[]; base: string[]; candidates: Cand[]; attn: number[][][]; chain: Step[] };
const golden: Case[] = JSON.parse(readFileSync(new URL('./model.golden.json', import.meta.url), 'utf8'));

let checks = 0;
const fails: string[] = [];
const ok = (cond: boolean, msg: string) => { checks++; if (!cond) fails.push(msg); };
const eqArr = (a: string[], b: string[], m: string) => ok(a.length === b.length && a.every((v, i) => v === b[i]), `${m}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
const near = (a: number, b: number, m: string) => ok(Math.abs(a - b) < 1e-12, `${m}: ${a} vs ${b}`);
const cmpCands = (a: Cand[], b: Cand[], m: string) => {
  ok(a.length === b.length, `${m}: length`);
  a.forEach(([t, p], k) => { ok(t === b[k]?.[0], `${m}[${k}] token`); near(p, b[k]?.[1], `${m}[${k}] p`); });
};
const cmpAttn = (toks: string[], g: number[][][], m: string) => {
  for (let h = 0; h < 4; h++) {
    const mat = attnMatrix(toks, h);
    toks.forEach((_, i) => {
      const w = attnWeights(toks, i, h);
      ok(w.length === g[h][i].length, `${m} h${h} i${i} length`);
      w.forEach((v, j) => { near(v, g[h][i][j], `${m} h${h} i${i} j${j}`); near(mat[i][j], v, `${m} matrix h${h} i${i} j${j}`); });
      ok(mat[i].length === w.length, `${m} matrix row length`);
    });
  }
};

for (const c of golden) {
  const tag = JSON.stringify(c.text);
  const toks = tokenize(c.text);
  eqArr(toks, c.tokens, `tokenize ${tag}`);
  const base = toks.length ? toks : DEFAULT_TOKENS;
  eqArr(base, c.base, `base ${tag}`);
  cmpCands(candidates(base), c.candidates, `cands ${tag}`);
  cmpAttn(base, c.attn, `attn ${tag}`);
  let t = [...base];
  const target = maxN(base);
  let n = 0;
  while (t.length < target) {
    const st = c.chain[n++];
    ok(!!st, `chain step ${n} exists ${tag}`);
    if (!st) break;
    eqArr(t, st.toks, `chain toks ${tag}#${n}`);
    cmpCands(candidates(t), st.candidates, `chain cands ${tag}#${n}`);
    cmpAttn(t, st.attn, `chain attn ${tag}#${n}`);
    t = [...t, candidates(t)[0][0]].slice(-8);
  }
  ok(n === c.chain.length, `chain length ${tag}`);
}

const rb = ['I', 'train', 'models', 'that'];
ok(runMax(rb, 2) === 6 && runMax(rb) === maxN(rb) && runMax(rb, 0) === maxN(rb), 'runMax');
ok(svgHeight(4) === 342, 'svgHeight(4)');
ok(svgHeight(7) === 450, 'svgHeight(7)');
ok(svgHeight(8) === 486, 'svgHeight(8)');
const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const l8 = layout(eight);
ok(l8.H === 486, 'layout H(8)');
ok(l8.nodes.length <= 400, `node count ${l8.nodes.length} <= 400`);
for (const toks of [DEFAULT_TOKENS, eight, ['x', '<img', 'a&b"']]) {
  const a = toSvgString(layout(toks).nodes), b = toSvgString(layout(toks).nodes);
  ok(a === b, 'toSvgString deterministic');
  ok(!a.includes('#'), 'no # in svg string');
  ok(!/<img/.test(a), 'text escaped');
}
const s4 = toSvgString(layout(DEFAULT_TOKENS).nodes);
ok(s4.includes('data-g="tok"') && s4.includes('data-role="dot"') && s4.includes('data-row="0"') && s4.includes('data-k="8"'), 'data attrs present');
ok(s4.includes('aria-label="token 1: I, show its attention"'), 'tok aria-label');

const sOther = toSvgString(layout(DEFAULT_TOKENS).nodes);
ok(['olabel', 'obar', 'opct'].every(r => sOther.includes(`data-role="${r}"`)), 'other-row nodes present');
ok(!sOther.includes('data-role="cand" data-k="9"') && !sOther.includes('data-k="9"'), 'other row does not use k=9');
const full: [string, number][] = [['a', .5], ['b', .25]];
const oth = layout(DEFAULT_TOKENS, full).nodes;
ok(oth.find(n => n.role === 'opct')?.text === '25.0%', 'other pct = 1 - sum shown');
ok(oth.find(n => n.role === 'cand' && n.k === 0)?.text === 'a' && oth.find(n => n.role === 'cand' && n.k === 5)?.text === '', 'idle cands used; unused rows blank');
ok(layout(DEFAULT_TOKENS).nodes.find(n => n.role === 'opct')?.text === '0.0%', 'scripted other = 0');
ok(layout(eight, full).H === 486, 'viewBox unchanged with cands');

if (fails.length) {
  console.error(`FAIL ${fails.length}/${checks}`);
  for (const f of fails.slice(0, 20)) console.error('  ' + f);
  process.exit(1);
}
console.log(`ok: ${checks} checks, ${golden.length} golden cases, nodes(N=8)=${l8.nodes.length}, nodes(N=4)=${layout(DEFAULT_TOKENS).nodes.length}`);
