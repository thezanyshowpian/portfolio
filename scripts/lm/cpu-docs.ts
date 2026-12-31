// node scripts/lm/cpu-docs.ts [samples=15] : CPU that retrieval over D1 documents adds to one /api/predict request.
// Cold = a fresh Node process per sample (parse the D1 rows, build the search index, first retrieval, grounding set);
// warm = the same with the index memoised. Local Node numbers, NOT Cloudflare-metered CPU.
import { spawnSync } from 'node:child_process';
import { BUNDLED } from '../../src/lm/predict-docs.ts';
import { buildSearchIndex, retrieve } from '../../src/lm/bm25.ts';
import { groundingVocab } from '../../src/lm/guard.ts';
import { words } from '../../src/lm/text.ts';

const TAG = 'I build things that';

/** At least n words: the real shipped passages repeated, each copy with its own extra terms. */
function corpus(n: number): { doc_id: number; pos: number; text: string; title: string }[] {
  const rows = [];
  for (let at = 0, i = 0; at < n; i++) {
    const text = `${BUNDLED.chunks[i % BUNDLED.chunks.length].text} term${i} topic${i % 40} item${i * 7}`;
    rows.push({ doc_id: 1, pos: i, text, title: 'big' });
    at += words(text).length;
  }
  return rows;
}
const seeded = () => BUNDLED.chunks.map((c, i) => ({ doc_id: 1, pos: i, text: c.text, title: 'seed' }));

function once(rows: ReturnType<typeof corpus>, warmRuns: number): { cold: number; warm: number } {
  const wire = JSON.stringify(rows);
  const t0 = process.cpuUsage();
  const parsed = JSON.parse(wire) as ReturnType<typeof corpus>;
  const index = buildSearchIndex(parsed.map((r) => ({ id: `${r.doc_id}#${r.pos}`, text: r.text })));
  groundingVocab(retrieve(index, TAG).map((c) => c.text));
  const cold = process.cpuUsage(t0);
  for (let i = 0; i < 200; i++) groundingVocab(retrieve(index, TAG).map((c) => c.text)); // warm the JIT
  const t1 = process.cpuUsage();
  for (let i = 0; i < warmRuns; i++) groundingVocab(retrieve(index, TAG).map((c) => c.text));
  const warm = process.cpuUsage(t1);
  return { cold: (cold.user + cold.system) / 1000, warm: (warm.user + warm.system) / 1000 / warmRuns };
}

const SIZES = ['seed', '1500', '3000', '6000', '12000', '24000'];
if (process.argv[2] === '--one') {
  const size = process.argv[3];
  console.log(JSON.stringify(once(size === 'seed' ? seeded() : corpus(Number(size)), 500)));
} else {
  const samples = Number(process.argv[2] ?? 15);
  const q = (a: number[], f: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * f))];
  console.log('corpus  passages  chars   cold p50 / max ms   warm p50 ms');
  for (const size of SIZES) {
    const rows = size === 'seed' ? seeded() : corpus(Number(size));
    const runs = Array.from({ length: samples }, () => JSON.parse(spawnSync(process.execPath, [import.meta.filename, '--one', size], { encoding: 'utf8' }).stdout) as { cold: number; warm: number });
    const cold = runs.map((r) => r.cold);
    console.log(`${size.padEnd(8)}${String(rows.length).padEnd(10)}${String(rows.reduce((a, r) => a + r.text.length, 0)).padEnd(8)}${q(cold, 0.5).toFixed(2)} / ${q(cold, 1).toFixed(2)}`.padEnd(48) + q(runs.map((r) => r.warm), 0.5).toFixed(3));
  }
}
