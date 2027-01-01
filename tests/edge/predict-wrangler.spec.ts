// /api/predict with D1 on workerd (wrangler dev, port base+4): documents, the per-visitor limit and the counters. The
// model is a stub in predict-wrangler.entry.ts. Local only: isolated HOME, no login, nothing remote.
import { expect, test } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PORT_BASE, inspectorPort } from '../../scripts/dev/ports.mjs';

const SITE = path.resolve(import.meta.dirname, '../..');
const PORT = PORT_BASE + 4;
const URL_ = `http://127.0.0.1:${PORT}`;
const TAG = 'I build things that';
const LIMIT = 120;

let dir = '';
let server: ChildProcess | undefined;
let log = '';

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portfolio-predict-'));
  fs.mkdirSync(path.join(dir, 'home'));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: path.join(dir, 'home'), XDG_CONFIG_HOME: path.join(dir, 'home', '.config'), WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' };
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.CLOUDFLARE_ACCOUNT_ID;
  const compat = fs.readFileSync(path.join(SITE, 'wrangler.toml'), 'utf8').match(/^compatibility_date = .*$/m)![0];
  const config = path.join(dir, 'wrangler.toml');
  fs.writeFileSync(
    config,
    [
      'name = "predict-test"',
      `main = ${JSON.stringify(path.join(SITE, 'tests/edge/predict-wrangler.entry.ts'))}`,
      compat,
      '[vars]',
      'PREDICT_ENABLED = "1"',
      // A slow test machine must not turn a document read into the bundled answer.
      'DOCS_TIMEOUT_MS = "5000"',
      '[[d1_databases]]',
      'binding = "DB"',
      'database_name = "predict-test"',
      'database_id = "00000000-0000-0000-0000-000000000000"',
      `migrations_dir = ${JSON.stringify(path.join(SITE, 'migrations'))}`,
    ].join('\n'),
  );
  const wrangler = path.join(SITE, 'node_modules', '.bin', 'wrangler');
  const state = path.join(dir, 'state');
  const migrated = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', state, '-c', config], { cwd: dir, env, encoding: 'utf8' });
  expect(migrated.status, `${migrated.stdout}\n${migrated.stderr}`).toBe(0);
  server = spawn(wrangler, ['dev', '-c', config, '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', String(inspectorPort(PORT)), '--persist-to', state], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout!.on('data', (d) => (log += d));
  server.stderr!.on('data', (d) => (log += d));
  await expect.poll(() => /Ready on/.test(log), { timeout: 60_000, message: 'wrangler dev did not start' }).toBe(true);
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const gone = new Promise((r) => server!.once('exit', r));
    server.kill('SIGTERM');
    await gone;
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

async function predict(tagline: string, ip: string, extra: Record<string, string> = {}) {
  const res = await fetch(`${URL_}/api/predict`, {
    method: 'POST', headers: { Origin: URL_, 'Content-Type': 'application/json', 'X-Test-IP': ip, ...extra },
    body: JSON.stringify({ v: 1, tagline, picked: [] }),
  });
  return { status: res.status, retry: res.headers.get('Retry-After'), body: (await res.json()) as any };
}
const prompts = async () => (await (await fetch(`${URL_}/__test/prompts`)).json()) as string[];
const usage = async () => (await (await fetch(`${URL_}/__test/usage`)).json()) as { daily: Record<string, number>[]; visitors: { n: number }[] };
const addDoc = async (title: string, text: string, enabled: boolean) => {
  const res = await fetch(`${URL_}/__test/docs`, { method: 'POST', body: JSON.stringify({ title, text, enabled }) });
  expect(res.status, log).toBe(200);
};

test('an empty database answers from the built-in notes, the same as with no database', async () => {
  const empty = await predict(TAG, '198.51.100.1');
  expect(empty.status, log).toBe(200);
  expect(empty.body).toMatchObject({ ok: true, source: 'model' });
  const none = await predict(TAG, '198.51.100.1', { 'X-Test-No-DB': '1' });
  expect(none.status).toBe(200);
  expect(none.body).toEqual(empty.body);
  const [withDb, without] = await prompts();
  expect(withDb).toContain('\n- ');
  expect(withDb).toBe(without);
});

test('answers are built from the enabled documents only', async () => {
  await addDoc('one', 'I build zeppelins that glide.', true);
  await addDoc('two', 'I build lanterns that float.', true);
  await addDoc('off', 'I build catapults that fling.', false);
  const r = await predict(TAG, '198.51.100.1');
  expect(r.status, log).toBe(200);
  const last = (await prompts()).at(-1)!;
  expect(last).toContain('zeppelins that glide');
  expect(last).toContain('lanterns that float');
  expect(last).not.toContain('catapults');
});

test(`${LIMIT} calls by one visitor, then 429 with no model call, and the counts in D1 rise`, async () => {
  const before = await usage();
  const base = before.daily[0]?.checks ?? 0;
  expect(base).toBeGreaterThan(0);
  const calls = (await prompts()).length;
  // A different tagline each time: a repeat would be served from the cache and cost nothing.
  const first = ['small', 'quick', 'useful', 'simple', 'clever', 'quiet', 'bright', 'neat', 'tidy', 'bold', 'calm'];
  const second = ['tools', 'apps', 'models', 'robots', 'games', 'sites', 'charts', 'maps', 'bots', 'gears', 'pumps'];
  const taglines = first.flatMap((a) => second.map((b) => `I make ${a} ${b} that`));
  for (let i = 0; i < LIMIT; i++) expect((await predict(taglines[i], '203.0.113.5')).status, `call ${i + 1}: ${log}`).toBe(200);
  expect((await prompts()).length).toBe(calls + LIMIT);

  const refused = await predict(taglines[LIMIT], '203.0.113.5');
  expect(refused.status).toBe(429);
  expect(refused.body).toEqual({ v: 1, ok: false, error: 'daily_cap' });
  expect(Number(refused.retry)).toBeGreaterThan(0);
  expect((await prompts()).length).toBe(calls + LIMIT);
  // A cached answer still serves that visitor, and nobody else is affected.
  expect((await predict(taglines[0], '203.0.113.5')).status).toBe(200);
  expect((await prompts()).length).toBe(calls + LIMIT);
  expect((await predict(taglines[LIMIT], '203.0.113.6')).status).toBe(200);
  expect((await prompts()).length).toBe(calls + LIMIT + 1);

  // The outcome counters are written after the answer (waitUntil).
  // Two model calls came before (the first two tests). `checks` is taken from what D1 held: a first, cold check that
  // ran past its time limit is allowed without being counted.
  await expect.poll(async () => (await usage()).daily.map((d) => [d.checks, d.model]), { message: log }).toEqual([[base + LIMIT + 1, 2 + LIMIT + 1]]);
  expect((await usage()).visitors.map((v) => v.n).at(-1)).toBe(LIMIT);
});

test('a pick does not tell whether a number is in a document', async () => {
  await addDoc('contact', 'I build zeppelins that glide. Call 70000 12345 about zeppelins, room 4217.', true);
  const pick = async (word: string) => {
    const res = await fetch(`${URL_}/api/predict`, { method: 'POST', headers: { Origin: URL_, 'Content-Type': 'application/json', 'X-Test-IP': '198.51.100.9' }, body: JSON.stringify({ v: 1, tagline: 'I build zeppelins', picked: [word] }) });
    return { status: res.status, body: await res.text() };
  };
  const absent = await pick('70001');
  expect(absent.status).toBe(400);
  for (const there of ['70000', '12345', '4217']) expect(await pick(there), there).toEqual(absent);
});
