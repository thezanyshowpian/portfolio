// Cross-track limits: the documents caps over HTTP, with nothing written on a refusal.
import { expect, test, type APIRequestContext } from '@playwright/test';
import { createDoc, DOC_LIMITS, enabledTotals, getDoc, updateDoc } from '../../src/server/docs.ts';
import { openTestDb } from '../../src/server/testdb.ts';
import { call, peek } from './helpers.ts';
import { startServer, type Server } from './qa2-server.ts';

test.describe.configure({ mode: 'default' });
let s: Server;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  s = await startServer();
});
test.afterAll(() => s?.stop());
// every test starts with no documents
test.beforeEach(async ({ request }) => {
  for (const d of (await api(request, 'GET', '/docs')).body.docs) await api(request, 'DELETE', `/docs/${d.id}?expected_version=${d.version}`);
});

async function api(request: APIRequestContext, method: string, p: string, json?: unknown) {
  const r = await call(request, s.port, method, `/api/admin${p}`, { json });
  return { status: r.status(), body: await r.json() };
}
const written = () => ['docs', 'doc_passages', 'revisions', 'audit', 'site_meta'].map((t) => peek(s.port, `SELECT * FROM ${t}`));
const words = (n: number) => Array.from({ length: n }, (_, i) => (i % 40 === 39 ? 'kite.' : 'kite')).join(' ');
const doc = (text: string, more = {}) => ({ title: 'cap', text, ...more });

async function refused(request: APIRequestContext, method: string, p: string, json: unknown, error: string) {
  const before = written();
  const r = await api(request, method, p, json);
  expect([r.status, r.body.error], `${method} ${p}`).toEqual([413, error]);
  expect(written(), `${method} ${p} wrote something`).toEqual(before);
}

test('one document over the size cap: create and edit are refused', async ({ request }) => {
  const small = (await api(request, 'POST', '/docs', doc('small'))).body;
  for (const text of ['a'.repeat(DOC_LIMITS.text + 1), 'a'.repeat(DOC_LIMITS.text * 2 + 1)]) {
    await refused(request, 'POST', '/docs', doc(text), 'too_large');
    await refused(request, 'PUT', `/docs/${small.id}`, { expected_version: 1, text }, 'too_large');
    await refused(request, 'POST', '/docs', doc(text, { enabled: false }), 'too_large');
  }
});

test('switched-on totals: create, enable, edit and revision restore cannot exceed them', async ({ request }) => {
  const a = (await api(request, 'POST', '/docs', doc(words(3000)))).body;
  expect(a.words).toBe(3000);
  await refused(request, 'POST', '/docs', doc(words(1001)), 'corpus_full');
  const b = await api(request, 'POST', '/docs', doc(words(1001), { enabled: false }));
  expect(b.status).toBe(201);
  await refused(request, 'PUT', `/docs/${b.body.id}`, { expected_version: 1, enabled: true }, 'corpus_full');
  await refused(request, 'PUT', `/docs/${a.id}`, { expected_version: 1, text: words(DOC_LIMITS.enabledWords + 1) }, 'corpus_full');
  // shrink, fill the room, then restore the big old version
  expect((await api(request, 'PUT', `/docs/${a.id}`, { expected_version: 1, text: words(10) })).status).toBe(200);
  expect((await api(request, 'PUT', `/docs/${b.body.id}`, { expected_version: 1, enabled: true })).status).toBe(200);
  const first = (await api(request, 'GET', `/docs/${a.id}/revisions`)).body.at(-1).id;
  await refused(request, 'POST', `/docs/revisions/${first}/restore`, {}, 'corpus_full');
  // passages
  await refused(request, 'POST', '/docs', doc(Array(DOC_LIMITS.enabledPassages).fill('one two').join('\n\n')), 'corpus_full');
});

test('switched-on totals: the character cap on its own', async ({ request }) => {
  const long = 'k'.repeat(15_000);
  const a = await api(request, 'POST', '/docs', doc(long));
  expect(a.status).toBe(201);
  expect(a.body.words, 'far under the word cap').toBeLessThan(100);
  await refused(request, 'POST', '/docs', doc(long), 'corpus_full');
});

async function fillTo(request: APIRequestContext, n: number) {
  const ids: number[] = [];
  for (let i = 0; i < n; i++) ids.push((await api(request, 'POST', '/docs', doc(`doc ${i}`, { enabled: false }))).body.id);
  return ids;
}

test('the number of documents: the 51st is refused', async ({ request }) => {
  await fillTo(request, DOC_LIMITS.docs);
  await refused(request, 'POST', '/docs', doc('one too many', { enabled: false }), 'corpus_full');
});

test('restoring a deleted document does not go past the number cap', async ({ request }) => {
  const [first] = await fillTo(request, DOC_LIMITS.docs);
  expect((await api(request, 'DELETE', `/docs/${first}?expected_version=1`)).status).toBe(200);
  await fillTo(request, 1);
  const rev = (await api(request, 'GET', `/docs/${first}/revisions`)).body[0].id;
  await api(request, 'POST', `/docs/revisions/${rev}/restore`, {});
  expect((await api(request, 'GET', '/docs')).body.docs.length).toBeLessThanOrEqual(DOC_LIMITS.docs);
});

// Needs the one-time seed marker to be absent, so it runs on a database of its own (node, the same code).
test('seeding cannot push the switched-on totals past the cap', async () => {
  const { seed } = await import('../../src/server/docs.ts');
  const db = openTestDb();
  await createDoc(db, { title: 'full', text: words(DOC_LIMITS.enabledWords) }, 'a@b', 1);
  await seed(db, 'a@b', 2).catch(() => {});
  expect((await enabledTotals(db)).words).toBeLessThanOrEqual(DOC_LIMITS.enabledWords);
});

test('two saves at the same moment cannot exceed the totals together', async () => {
  const db = openTestDb();
  await Promise.allSettled([0, 1].map(() => createDoc(db, { title: 'c', text: words(3000) }, 'a@b', 1)));
  expect((await enabledTotals(db)).words).toBeLessThanOrEqual(DOC_LIMITS.enabledWords);
});

// The same race over HTTP on local D1: one is stored, the other is refused as a cap, not a 500.
test('two creates at the same moment over HTTP: one is stored, one refused', async ({ request }) => {
  for (let i = 0; i < 5; i++) {
    const out = await Promise.all([0, 1].map(() => api(request, 'POST', '/docs', doc(words(3000)))));
    expect(out.map((r) => r.status).sort()).toEqual([201, 413]);
    console.log('refusal:', out.find((r) => r.status === 413)!.body.detail);
    const { docs } = (await api(request, 'GET', '/docs')).body;
    expect(docs.length).toBe(1);
    await api(request, 'DELETE', `/docs/${docs[0].id}?expected_version=1`);
  }
});

// The in-batch guard itself, whatever the timing: the checks before the batch are made to see an empty database.
test('a write that passes the early checks is still rolled back by the batch', async () => {
  const db = openTestDb();
  await createDoc(db, { title: 'full', text: words(3000) }, 'a@b', 1);
  const off = await createDoc(db, { title: 'off', text: words(3000), enabled: false }, 'a@b', 1);
  const blind = { batch: db.batch, prepare: (q: string) => (q.startsWith('SELECT COALESCE(SUM(p.words),0) AS words') ? db.prepare('SELECT 0 AS words, 0 AS chars, 0 AS passages, 0 AS docs WHERE ? IS NOT NULL') : db.prepare(q)) };
  const rows = () => ['docs', 'doc_passages', 'revisions', 'audit'].map((t) => db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n);
  const before = rows();
  await expect(createDoc(blind, { title: 'c', text: words(3000) }, 'a@b', 2)).rejects.toMatchObject({ status: 413 });
  await expect(updateDoc(blind, off.id, 1, { enabled: true }, 'a@b', 2)).rejects.toMatchObject({ status: 413 });
  expect(rows()).toEqual(before);
  expect((await getDoc(db, off.id))!.enabled).toBe(0);
});

test('seeding over a nearly full set adds its documents switched off, once', async () => {
  const { seed, listDocs } = await import('../../src/server/docs.ts');
  const db = openTestDb();
  await createDoc(db, { title: 'full', text: words(DOC_LIMITS.enabledWords) }, 'a@b', 1);
  expect(await seed(db, 'a@b', 2)).toBe(2);
  expect((await listDocs(db)).map((d) => d.enabled)).toEqual([1, 0, 0]);
  expect(await seed(db, 'a@b', 3)).toBe(0);
});
