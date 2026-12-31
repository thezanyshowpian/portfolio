// Track A owns this file. /api/admin/docs on workerd with a real local D1 (the node check covers the behaviour in depth).
import { expect, test } from '@playwright/test';
import { PORTS, call, jwtHeader, peek, uid } from './helpers.ts';

const P = PORTS.prod;
const h = () => ({ headers: jwtHeader() });

test('needs a session', async ({ request }) => {
  expect((await call(request, P, 'GET', '/api/admin/docs')).status()).toBe(401);
  expect((await call(request, P, 'POST', '/api/admin/docs', { json: { title: 't', text: 'x' } })).status()).toBe(401);
});

test('seed, create, search, retrieve, delete and restore on D1', async ({ request }) => {
  const api = async (method: string, p: string, json?: unknown) => {
    const r = await call(request, P, method, `/api/admin${p}`, { ...h(), json });
    return { status: r.status(), body: await r.json() };
  };
  expect((await api('POST', '/docs/seed', {})).status).toBe(200);
  expect((await api('POST', '/docs/seed', {})).body.created).toBe(0);
  const word = uid('zq').slice(0, 9);
  const made = await api('POST', '/docs', { title: 'edge doc', text: `I build ${word} gliders.\n\nA second passage.` });
  expect(made.status).toBe(201);
  const id = made.body.id as number;
  expect((await api('GET', `/docs?q=${word}`)).body.docs.map((d: { id: number }) => d.id)).toEqual([id]);
  const t = (await api('POST', '/docs/test', { tagline: `I like ${word}` })).body;
  expect([t.source, t.hits[0].title, t.hits[0].matched]).toEqual(['documents', 'edge doc', [word]]);
  expect((await api('PUT', `/docs/${id}`, { expected_version: 9, title: 'x' })).status).toBe(409);
  expect((await api('DELETE', `/docs/${id}?expected_version=1`)).status).toBe(200);
  expect(peek(P, 'SELECT id FROM doc_passages WHERE doc_id=?', id)).toEqual([]);
  const revs = (await api('GET', `/docs/${id}/revisions`)).body;
  const back = await api('POST', `/docs/revisions/${revs[0].id}/restore`, {});
  expect([back.status, back.body.id, back.body.enabled, back.body.version]).toEqual([201, id, 0, 3]);
});
