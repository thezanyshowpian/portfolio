// node scripts/lm/cpu-docs.ts [samples=15] : CPU that retrieval over D1 documents adds to one /api/predict request.
// Cold = a fresh Node process per sample (parse the D1 rows, build the search index, first retrieval, grounding set);
// warm = the same with the index memoised. Local Node numbers, NOT Cloudflare-metered CPU.
import { spawnSync } from 'node:child_process';
import { BUNDLED } from '../../src/lm/predict-docs.ts';
import { buildSearchIndex, retrieve } from '../../src/lm/bm25.ts';
import { groundingVocab } from '../../src/lm/guard.ts';
import { words } from '../../src/lm/text.ts';
import { handlePredict } from '../../src/lm/predict.ts';
import { DOC_LIMITS } from '../../src/server/docs.ts';
import type { D1Like } from '../../src/server/types.ts';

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

/** The most that can be switched on: DOC_LIMITS words, characters or passages, whichever comes first. */
function atCaps(): ReturnType<typeof corpus> {
  const rows: ReturnType<typeof corpus> = [];
  let w = 0, c = 0;
  for (const r of corpus(DOC_LIMITS.enabledWords)) {
    w += words(r.text).length;
    c += r.text.length;
    if (w > DOC_LIMITS.enabledWords || c > DOC_LIMITS.enabledChars || rows.length >= DOC_LIMITS.enabledPassages) break;
    rows.push(r);
  }
  return rows;
}

/** A whole handlePredict call: mocked AI, no cache, rows already in memory (database time is not CPU). */
async function request(size: string, picks: number, warmRuns: number): Promise<{ cold: number; warm: number }> {
  const rows = size === 'seed' ? seeded() : atCaps();
  const wire = JSON.stringify(rows);
  const stmt = (results: () => unknown[]) => ({ first: async () => results()[0], results });
  const db = {
    prepare: (sql: string) => stmt(() => (sql.includes('site_meta') ? [{ value: '2' }] : (JSON.parse(wire) as unknown[]))),
    batch: async (stmts: { results(): unknown[] }[]) => stmts.map((st) => ({ results: st.results() })),
  } as unknown as D1Like;
  const env = { PREDICT_ENABLED: '1', DAILY_CAP: '1000000', DB: db, AI: { run: async () => ({ response: { words: ['build', 'models', 'and', 'code', 'data', 'learn', 'tools', 'ship', 'test', 'solve'], endings: ['learn from data'] } }) } };
  const picked = ['and', 'the', 'with', 'for', 'that', 'from', 'into'].slice(0, picks);
  const once = async () => {
    const res = await handlePredict(new Request('https://x.test/api/predict', { method: 'POST', headers: { Origin: 'https://x.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ v: 1, tagline: TAG, picked }) }), env, { cache: null, log: () => {} });
    if (res.status !== 200) throw new Error('status ' + res.status);
    await res.text();
  };
  const t0 = process.cpuUsage();
  await once();
  const cold = process.cpuUsage(t0);
  for (let i = 0; i < 100; i++) await once();
  const t1 = process.cpuUsage();
  for (let i = 0; i < warmRuns; i++) await once();
  const warm = process.cpuUsage(t1);
  return { cold: (cold.user + cold.system) / 1000, warm: (warm.user + warm.system) / 1000 / warmRuns };
}

const SIZES = ['seed', '1500', '3000', '6000', '12000', '24000'];
if (process.argv[2] === '--request') {
  console.log(JSON.stringify(await request(process.argv[3], Number(process.argv[4]), 200)));
} else if (process.argv[2] === '--one') {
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

  console.log('\nwhole /api/predict request   picks   cold p50 / max ms   warm p50 ms');
  for (const size of ['seed', 'caps']) {
    for (const picks of [0, 7]) {
      const runs = Array.from({ length: samples }, () => JSON.parse(spawnSync(process.execPath, [import.meta.filename, '--request', size, String(picks)], { encoding: 'utf8' }).stdout) as { cold: number; warm: number });
      const cold = runs.map((r) => r.cold);
      console.log(`${(size === 'seed' ? 'seeded documents' : `at caps (${atCaps().length} passages)`).padEnd(29)}${String(picks).padEnd(8)}${`${q(cold, 0.5).toFixed(2)} / ${q(cold, 1).toFixed(2)}`.padEnd(20)}${q(runs.map((r) => r.warm), 0.5).toFixed(3)}`);
    }
  }
}
