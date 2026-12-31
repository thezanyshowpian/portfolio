// Cross-track: with seeded documents the admin tester (on workerd + D1) ranks like the bundled index, and seeding,
// using the dashboard and taking a backup leave the home page byte for byte the static file.
// Uses the plain home server, adding nothing but the seed documents (nothing there may be edited).
import { expect, test, type APIRequestContext } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { retrieveScored } from '../../src/lm/bm25.ts';
import { sanitise } from '../../src/lm/guard.ts';
import { BUNDLED } from '../../src/lm/predict-docs.ts';
import { PORTS, base, call } from './helpers.ts';

const P = PORTS.homePlain;
const file = () => fs.readFileSync(path.resolve(import.meta.dirname, '../../dist/index.html'), 'utf8');
const TAGLINES = [
  'I train models that', 'I build things that', 'Mechanical engineer who', 'Mechanical engineer turned', 'I am a',
  'From gears to', 'I love math and', 'I trade markets with', 'I write compilers in', 'Voice AI for',
  'Building world models that', 'I like course', 'A coder who', 'I enjoy maths', 'Weekends spent',
  'Quant by night', 'Student at IIT', 'I solve problems', 'Data tells me', 'Learning every day',
  'I ship code that', 'Probability is my', 'Competitive programming', 'I play with LLMs',
];

type Tested = { source: string; refused?: string; hits: { text: string; score: number; matched: string[] }[] };
const rank = async (request: APIRequestContext, tagline: string): Promise<Tested> =>
  (await call(request, P, 'POST', '/api/admin/docs/test', { json: { tagline } })).json();

test('seeded: the same passages, order, scores and matched words as the bundled index', async ({ request }) => {
  test.setTimeout(150_000);
  expect((await call(request, P, 'POST', '/api/admin/docs/seed', { json: {} })).status()).toBe(200);
  // one slow D1 read makes the isolate use the bundled index for 30 s, which would make this pass without proving it
  await expect.poll(async () => (await rank(request, TAGLINES[0])).source, { timeout: 75_000, intervals: [500, 2000, 5000] }).toBe('documents');
  let withHits = 0;
  const differences: string[] = [];
  for (const tagline of TAGLINES) {
    const got = await rank(request, tagline);
    expect([got.source, got.refused], tagline).toEqual(['documents', undefined]);
    const s = sanitise(tagline);
    if (!s.ok) throw new Error(`${tagline} refused`);
    const want = retrieveScored(BUNDLED, s.text).hits.map((h) => ({ text: h.chunk.text, score: h.score, matched: h.matched }));
    const have = got.hits.map((h) => ({ text: h.text, score: h.score, matched: h.matched }));
    if (JSON.stringify(want) !== JSON.stringify(have)) differences.push(`${tagline}: ${JSON.stringify(want)} != ${JSON.stringify(have)}`);
    if (have.length) withHits++;
  }
  expect(differences).toEqual([]);
  expect(withHits).toBeGreaterThan(5);
});

test('after seeding, the dashboard and a backup, the home page is still the static file', async ({ request }) => {
  expect((await call(request, P, 'POST', '/api/admin/docs/seed', { json: {} })).status()).toBe(200);
  const d = await (await call(request, P, 'GET', '/api/admin/dashboard')).json();
  expect(d.documents).not.toBeNull();
  let r = await (await call(request, P, 'POST', '/api/admin/dashboard/backup', { json: {} })).json();
  for (let i = 0; !r.done; i++) {
    expect(i).toBeLessThan(100);
    r = await (await call(request, P, 'POST', '/api/admin/dashboard/backup', { json: { run: r.run.id } })).json();
  }
  expect(r.run.status).toBe('ok');
  const home = await request.get(`${base(P)}/`);
  expect(home.status()).toBe(200);
  expect(await home.text()).toBe(file());
  expect(home.headers()['x-cache']).toBeUndefined();
});
