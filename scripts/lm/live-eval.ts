// Live + replay eval for /api/predict.
// node --experimental-strip-types scripts/lm/live-eval.ts <--live|--replay raw.json|--from saved.json|--selftest> [opts]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import indexJson from '../../src/lm/data/index.ts';
import { retrieve } from '../../src/lm/bm25.ts';
import { groundingVocab, sanitise } from '../../src/lm/guard.ts';
import { fallbackWords, handlePredict, __resetForTests } from '../../src/lm/predict.ts';

type Saved = { tagline: string; picked: string[]; status: number; ms: number; body: any };
type Row = {
  tagline: string; picked: string[]; status: number; ms: number; source: string;
  kept: number | null; mismatch: boolean; top3: string[]; tokens: string[]; error?: string;
};

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const o: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const nx = argv[i + 1];
    if (nx !== undefined && !nx.startsWith('--')) { o[a.slice(2)] = nx; i++; } else o[a.slice(2)] = true;
  }
  return o;
}

const readJson = (p: string): any => JSON.parse(readFileSync(p, 'utf8'));
const sameArr = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function score(s: Saved): Row {
  const row: Row = { tagline: s.tagline, picked: s.picked, status: s.status, ms: s.ms, source: '-', kept: null, mismatch: false, top3: [], tokens: [] };
  const b = s.body;
  if (s.status !== 200 || !b || typeof b !== 'object') { row.source = 'error'; row.error = 'status ' + s.status; return row; }
  if (!b.ok) { row.source = b.refused ? 'refused' : 'error'; row.error = b.refused ?? b.error; return row; }
  const resp: string[] = b.candidates.map((c: { token: string }) => c.token);
  row.source = b.source; row.tokens = resp; row.top3 = resp.slice(0, 3);
  const san = sanitise(s.tagline);
  if (!san.ok) { row.mismatch = true; return row; }
  const chunks = retrieve(indexJson as any, san.text);
  const W = groundingVocab(chunks.map((c) => c.text));
  if (b.source === 'model') { row.kept = resp.length; return row; } // nothing to verify: no fill
  // source bounds k: fallback -> 0, mixed -> 1..9 (k = 10 always "matches", so it must not be searched for mixed)
  const [k0, k1] = b.source === 'fallback' ? [0, 0] : [1, Math.min(9, resp.length - 1)];
  for (let k = k0; k <= k1; k++) {
    const lead = resp.slice(0, k);
    const full = [...lead, ...fallbackWords(chunks, { W, tagline: san.text, picked: s.picked }, lead)].slice(0, 10);
    if (sameArr(full, resp)) { row.kept = k; return row; }
  }
  row.mismatch = true;
  return row;
}

const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : 0);

export function summarise(rows: Row[], liveCalls: number) {
  const ok = rows.filter((r) => r.source === 'model' || r.source === 'mixed' || r.source === 'fallback');
  const n = ok.length;
  const c = (s: string) => ok.filter((r) => r.source === s).length;
  const kr = ok.filter((r) => r.kept !== null);
  const top3Model = ok.filter((r) => r.kept !== null && r.kept >= 3).length;
  return {
    n, rows: rows.length,
    pctModel: pct(c('model'), n), pctMixed: pct(c('mixed'), n), pctFallback: pct(c('fallback'), n),
    pctModelOrMixed: pct(c('model') + c('mixed'), n),
    nFallback: c('fallback'), nMixed: c('mixed'), nModel: c('model'),
    meanKept: kr.length ? Math.round((100 * kr.reduce((a, r) => a + (r.kept as number), 0)) / kr.length) / 100 : null,
    pctKeptGe5: pct(kr.filter((r) => (r.kept as number) >= 5).length, n),
    pctTop3AllModel: pct(top3Model, n),
    codeMismatch: rows.filter((r) => r.mismatch).length,
    liveCalls, errors: rows.filter((r) => r.source === 'error' || r.source === 'refused').length,
  };
}

function write(out: string, label: string, rows: Row[], sum: ReturnType<typeof summarise>, extra: Record<string, unknown>) {
  mkdirSync(out, { recursive: true });
  const target = resolve(join(out, label + '.json'));
  const inputs = process.argv.filter((a) => a.endsWith('.json')).map((a) => resolve(a));
  if (inputs.includes(target)) throw new Error(`refusing to overwrite input ${target}; pick another --label or --out`);
  writeFileSync(join(out, label + '.json'), JSON.stringify({ label, ...extra, summary: sum, rows }, null, 1));
  const md = [
    `# ${label}`, '', '| metric | value |', '|---|---|',
    ...Object.entries(sum).map(([k, v]) => `| ${k} | ${v} |`), '',
    '| tagline | source | kept | top-3 | all 10 | quality (top-3) |', '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.tagline} | ${r.source}${r.mismatch ? ' (code mismatch)' : ''}${r.error ? ' ' + r.error : ''} | ${r.kept ?? 'null'} | ${r.top3.join(', ')} | ${r.tokens.join(', ')} | |`),
  ].join('\n');
  writeFileSync(join(out, label + '.md'), md + '\n');
}

function summaryLine(label: string, s: ReturnType<typeof summarise>): string {
  return `${label}: n=${s.n} model=${s.nModel} mixed=${s.nMixed} fallback=${s.nFallback} (%model ${s.pctModel}, %mixed ${s.pctMixed}, %fallback ${s.pctFallback}, %model-or-mixed ${s.pctModelOrMixed}) meanKept=${s.meanKept} kept>=5 ${s.pctKeptGe5}% top3-all-model ${s.pctTop3AllModel}% mismatch=${s.codeMismatch} liveCalls=${s.liveCalls} errors=${s.errors}`;
}

// ---- modes ----
async function runLive(taglines: string[], url: string, maxCalls: number, delayMs: number): Promise<{ saved: Saved[]; calls: number; stop: string }> {
  const origin = new URL(url).origin;
  const saved: Saved[] = [];
  let calls = 0, stop = '';
  for (const tagline of taglines) {
    if (calls >= maxCalls) { stop = 'max-calls'; break; }
    if (calls > 0 && delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    calls++;
    const t0 = Date.now();
    let status = 0; let body: any = null; let text = '';
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ v: 1, tagline, picked: [] }) });
      status = res.status; text = await res.text();
      try { body = JSON.parse(text); } catch { body = null; }
    } catch (e) { status = 0; body = null; text = String(e); }
    saved.push({ tagline, picked: [], status, ms: Date.now() - t0, body });
    if (status === 429 || status === 503 || body === null) { stop = `stopped at status ${status}${body === null ? ' (non-JSON)' : ''}`; break; }
  }
  return { saved, calls, stop };
}

async function runReplay(taglines: string[], raw: Record<string, string[]>): Promise<Saved[]> {
  __resetForTests();
  const out: Saved[] = [];
  for (const tagline of taglines) {
    const env = { PREDICT_ENABLED: '1', AI: { run: async () => ({ choices: [{ message: { content: JSON.stringify({ words: raw[tagline] ?? [] }) } }] }) } };
    const req = new Request('http://local.test/api/predict', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://local.test' }, body: JSON.stringify({ v: 1, tagline, picked: [] }) });
    const t0 = Date.now();
    const res = await handlePredict(req, env as any, { cache: null, log: () => {} });
    out.push({ tagline, picked: [], status: res.status, ms: Date.now() - t0, body: await res.json() });
  }
  return out;
}

function compareSaved(a: Saved[], b: Saved[]): number {
  const m = new Map(b.map((x) => [x.tagline, x]));
  let n = 0;
  for (const s of a) {
    const o = m.get(s.tagline);
    if (!o || !s.body?.candidates || !o.body?.candidates) continue;
    const ta = s.body.candidates.map((c: any) => c.token), tb = o.body.candidates.map((c: any) => c.token);
    if (sameArr(ta, tb) && s.body.source === o.body.source) n++;
  }
  return n;
}

async function selftest(): Promise<void> {
  const seen: { origin: string | undefined; ct: string | undefined }[] = [];
  let hits = 0;
  const ok = { v: 1, ok: true, candidates: ['and', 'with', 'for', 'to', 'in', 'of', 'the', 'on', 'by', 'at'].map((token, i) => ({ token, id: i, p: 0.05 })), other: 0.5, source: 'fallback', model: 'stub' };
  const srv = createServer((req, res) => {
    hits++;
    seen.push({ origin: req.headers.origin, ct: req.headers['content-type'] });
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (hits === 4) { res.statusCode = 503; res.end(JSON.stringify({ v: 1, ok: false, error: 'busy' })); } else res.end(JSON.stringify(ok));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/api/predict`;
  const tl = ['a', 'b', 'c', 'd', 'e', 'f'];
  const assert = (c: boolean, m: string) => { if (!c) { srv.close(); throw new Error('selftest failed: ' + m); } };
  const r1 = await runLive(tl, url, 2, 0);
  assert(r1.calls === 2 && hits === 2 && r1.stop === 'max-calls', 'max-calls respected');
  assert(seen.every((s) => s.origin === `http://127.0.0.1:${port}` && /application\/json/.test(s.ct ?? '')), 'Origin + content-type sent');
  const r2 = await runLive(tl, url, 20, 0);
  assert(hits === 2 + 2 && r2.saved.length === 2 && r2.saved[1].status === 503 && /503/.test(r2.stop), 'stops on 503');
  // hits==4 was the 503 (2 earlier + 2 now): 1 ok then 503
  srv.close();
  console.log(`selftest ok: max-calls respected (2 calls), Origin sent, stopped on 503 after ${r2.calls} calls, total stub hits ${hits}`);
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (a.selftest) return selftest();
  const modes = ['live', 'replay', 'from'].filter((m) => a[m] !== undefined);
  if (modes.length !== 1) throw new Error('exactly one of --live, --replay <raw.json>, --from <saved.json>, --selftest');
  const mode = modes[0];
  const out = String(a.out ?? '');
  if (!out) throw new Error('--out <dir> required');
  const label = String(a.label ?? mode);
  let saved: Saved[]; let calls = 0; let stop = '';
  if (mode === 'from') saved = readJson(String(a.from)).results;
  else {
    if (!a.set || a.set === true) throw new Error('--set <live-set.json> required');
    const taglines: string[] = readJson(String(a.set)).taglines;
    if (mode === 'replay') saved = await runReplay(taglines, readJson(String(a.replay)).raw);
    else {
      const url = typeof a.url === 'string' ? a.url : 'https://adnankhalid.pages.dev/api/predict';
      const r = await runLive(taglines, url, Number(a['max-calls'] ?? 20), Number(a['delay-ms'] ?? 2000));
      saved = r.saved; calls = r.calls; stop = r.stop;
    }
  }
  const rows = saved.map(score);
  const sum = summarise(rows, calls);
  write(out, label, rows, sum, { mode, stop, results: mode === 'live' ? saved : undefined });
  console.log(summaryLine(label, sum));
  if (stop) console.log('live stop: ' + stop);
  if (typeof a.compare === 'string') {
    const base: Saved[] = readJson(a.compare).results;
    console.log(`matches baseline: ${compareSaved(saved, base)}/${base.length}`);
  }
}

main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1); });
