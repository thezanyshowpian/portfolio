// Cross-track: auth, Origin and Content-Type on every route added by documents, site content and dashboard.
import { expect, test, type APIRequestContext } from '@playwright/test';
import { PORTS, base, call, jwtHeader, mintJwt, peek, uid } from './helpers.ts';

const PROD = PORTS.prod;
const OFF = PORTS.prodOff;
const MARK = `qa2secret${uid('m')}`;
let doc = { id: 0, version: 0 };
let rev = { doc: 0, content: 0 };
let contentVersionNo = 0;

const routes = (): [method: string, path: string, body?: Record<string, unknown>][] => [
  ['GET', '/docs'],
  ['GET', `/docs?q=${MARK}`],
  ['POST', '/docs', { title: 'intruder', text: 'intruder text' }],
  ['POST', '/docs/seed', {}],
  ['POST', '/docs/test', { tagline: `I like ${MARK}` }],
  ['GET', `/docs/${doc.id}`],
  ['PUT', `/docs/${doc.id}`, { expected_version: doc.version, title: 'intruder' }],
  ['DELETE', `/docs/${doc.id}?expected_version=${doc.version}`],
  ['GET', `/docs/${doc.id}/revisions`],
  ['GET', `/docs/revisions/${rev.doc}`],
  ['POST', `/docs/revisions/${rev.doc}/restore`, {}],
  ['GET', '/content'],
  ['PUT', '/content/1', { expected_version: contentVersionNo, data: { subtitle: 'intruder' } }],
  ['POST', '/content/preview', { id: 1, data: { subtitle: 'intruder' } }],
  ['POST', '/content/1/reset', { expected_version: contentVersionNo }],
  ['GET', '/content/1/revisions'],
  ['GET', `/content/revisions/${rev.content}`],
  ['POST', `/content/revisions/${rev.content}/restore`, {}],
  ['GET', '/dashboard'],
  ['POST', '/dashboard/backup', {}],
  ['POST', '/dashboard/backup', { run: 1 }],
  ['GET', '/dashboard/backups/1/manifest'],
  ['GET', '/dashboard/backups/1/parts/1'],
];

async function api(request: APIRequestContext, method: string, p: string, json?: unknown) {
  const r = await call(request, PROD, method, `/api/admin${p}`, { headers: jwtHeader(), json });
  expect(r.status(), `${method} ${p} ${await r.text()}`).toBeLessThan(300);
  return r.json();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  doc = await api(request, 'POST', '/docs', { title: `doc ${MARK}`, text: `Private passage ${MARK}.` });
  const cur = ((await api(request, 'GET', '/content')) as { id: number; version: number }[]).find((r) => r.id === 1);
  contentVersionNo = (await api(request, 'PUT', '/content/1', { expected_version: cur?.version ?? 0, data: { subtitle: MARK } })).version;
  rev = { doc: (await api(request, 'GET', `/docs/${doc.id}/revisions`))[0].id, content: (await api(request, 'GET', '/content/1/revisions'))[0].id };
});

test.afterAll(async ({ request }) => {
  await api(request, 'POST', '/content/1/reset', { expected_version: contentVersionNo });
  await api(request, 'DELETE', `/docs/${doc.id}?expected_version=${doc.version}`);
});

const state = () => ({
  doc: peek(PROD, 'SELECT title, version, enabled FROM docs WHERE id=?', doc.id),
  content: peek(PROD, 'SELECT version, data FROM site_content WHERE id=1'),
  intruder: peek(PROD, "SELECT id FROM revisions WHERE snapshot LIKE '%intruder%'"),
});

test('prod-like: no session or a bad token is refused with nothing but the error, and nothing changes', async ({ request }) => {
  const before = state();
  const bad: [string, Record<string, string>][] = [
    ['none', {}],
    ['rogue key', jwtHeader({ rogue: true })],
    ['expired', jwtHeader({ exp: Math.floor(Date.now() / 1000) - 3600 })],
    ['wrong audience', jwtHeader({ aud: 'other' })],
    ['wrong issuer', jwtHeader({ iss: 'https://evil.cloudflareaccess.com' })],
    ['a good token, but only as a cookie', { Cookie: `CF_Authorization=${mintJwt()}` }],
  ];
  for (const [who, headers] of bad) {
    for (const [m, p, body] of routes()) {
      const r = await call(request, PROD, m, `/api/admin${p}`, { headers, json: body });
      expect([r.status(), await r.text()], `${who}: ${m} ${p}`).toEqual([401, '{"error":"unauthorized"}']);
    }
  }
  expect(state()).toEqual(before);
});

test('Access unset: everything answers 403 admin_disabled, even with a token that prod accepts', async ({ request }) => {
  for (const headers of [{}, jwtHeader()] as Record<string, string>[]) {
    for (const [m, p, body] of routes()) {
      const r = await call(request, OFF, m, `/api/admin${p}`, { headers, json: body });
      expect([r.status(), await r.text()], `${m} ${p}`).toEqual([403, '{"error":"admin_disabled"}']);
    }
  }
  for (const t of ['docs', 'site_content', 'revisions', 'audit', 'backup_runs']) expect(peek(OFF, `SELECT COUNT(*) AS n FROM ${t}`), t).toEqual([{ n: 0 }]);
});

test('other spellings of the paths and other methods are refused before any handler', async ({ request }) => {
  for (const [server, status] of [[PROD, 401], [OFF, 403]] as const) {
    for (const p of ['/api/admin/docs/', '/api/admin/dashboard/', '/api/admin/docs/%31']) expect((await call(request, server, 'GET', p)).status(), p).toBe(status);
    // a doubled slash does not reach the Function at all: the static site answers, with no data
    for (const p of ['/api/admin//docs', '//api/admin/docs', '/api/admin/content//1/revisions']) {
      const r = await call(request, server, 'GET', p);
      expect(r.headers()['content-type'], p).toContain('text/html');
      expect(await r.text(), p).not.toContain(MARK);
    }
    for (const m of ['HEAD', 'OPTIONS', 'PATCH', 'PUT']) {
      const r = await call(request, server, m, '/api/admin/dashboard', { json: m === 'HEAD' || m === 'OPTIONS' ? undefined : {} });
      expect(r.status(), m).toBe(status);
      expect(await r.text(), m).not.toContain(MARK);
    }
  }
});

test('signed in: every write needs this origin and application/json', async ({ request }) => {
  const before = state();
  const writes = routes().filter(([m]) => m !== 'GET');
  for (const [m, p, body] of writes) {
    for (const origin of [null, 'null', 'https://evil.example', `${base(PROD)}.evil.example`]) {
      const headers = { ...jwtHeader(), ...(origin === 'null' ? { Origin: 'null' } : {}) };
      const r = await call(request, PROD, m, `/api/admin${p}`, { headers, origin: origin === 'null' ? undefined : origin, json: body });
      expect([r.status(), await r.text()], `${origin}: ${m} ${p}`).toEqual([403, '{"error":"bad_origin"}']);
    }
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'text/json']) {
      const r = await call(request, PROD, m, `/api/admin${p}`, { headers: { ...jwtHeader(), 'Content-Type': type }, raw: JSON.stringify(body ?? {}) });
      expect([r.status(), (await r.json()).error], `${type}: ${m} ${p}`).toEqual([415, 'unsupported_media_type']);
    }
  }
  expect(state()).toEqual(before);
});

test('signed in: the same reads work, so the refusals above were not missing routes', async ({ request }) => {
  for (const [m, p] of routes().filter(([m, p]) => m === 'GET' && !p.startsWith('/dashboard/backups'))) {
    const r = await call(request, PROD, m, `/api/admin${p}`, { headers: jwtHeader() });
    expect(r.status(), p).toBe(200);
  }
});
