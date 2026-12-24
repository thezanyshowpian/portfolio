import { expect, test } from '@playwright/test';
import { PORTS, call, jwtHeader, newPost, rawRequest } from './helpers.ts';

const P = PORTS.prod;

test.describe('auth (prod-like, Access JWT)', () => {
  test('no header => 401 on GET and POST', async ({ request }) => {
    for (const [m, p] of [['GET', '/api/admin/me'], ['GET', '/api/admin/posts'], ['POST', '/api/admin/posts'], ['PUT', '/api/admin/posts/1'], ['DELETE', '/api/admin/posts/1?expected_version=1']] as const) {
      const r = await call(request, P, m, p, { json: m === 'GET' ? undefined : newPost() });
      expect(r.status(), `${m} ${p}`).toBe(401);
      expect(await r.json()).toEqual({ error: 'unauthorized' });
      expect(r.headers()['cache-control']).toBe('no-store');
    }
  });

  test('invalid, expired, wrong-aud, wrong-iss, bad-signature and alg-confusion JWTs => 401', async ({ request }) => {
    const bad = [
      { 'Cf-Access-Jwt-Assertion': 'garbage' },
      jwtHeader({ exp: Math.floor(Date.now() / 1000) - 3600 }),
      jwtHeader({ aud: ['someone-else'] }),
      jwtHeader({ iss: 'https://evil.cloudflareaccess.com' }),
      jwtHeader({ rogue: true }),
      jwtHeader({ alg: 'HS256' }),
      jwtHeader({ kid: 'unknown-kid' }),
    ];
    for (const headers of bad) {
      const r = await call(request, P, 'GET', '/api/admin/posts', { headers });
      expect(r.status(), JSON.stringify(headers).slice(0, 60)).toBe(401);
    }
  });

  test('valid JWT => 200 and works for writes', async ({ request }) => {
    const me = await call(request, P, 'GET', '/api/admin/me', { headers: jwtHeader({ email: 'owner@example.com' }) });
    expect(me.status()).toBe(200);
    expect(await me.json()).toEqual({ email: 'owner@example.com', dev: false, r2: false });
    const c = await call(request, P, 'POST', '/api/admin/posts', { headers: jwtHeader(), json: newPost() });
    expect(c.status(), await c.text()).toBe(201);
  });

  test('valid JWT but bad Origin => 403 bad_origin; wrong content type => 415', async ({ request }) => {
    const r = await call(request, P, 'POST', '/api/admin/posts', { headers: jwtHeader(), origin: 'https://evil.example', json: newPost() });
    expect(r.status()).toBe(403);
    expect((await r.json()).error).toBe('bad_origin');
    const none = await call(request, P, 'POST', '/api/admin/posts', { headers: jwtHeader(), origin: null, json: newPost() });
    expect(none.status()).toBe(403);
    const ct = await call(request, P, 'POST', '/api/admin/posts', { headers: { ...jwtHeader(), 'Content-Type': 'text/plain' }, raw: '{}' });
    expect(ct.status()).toBe(415);
  });

  test('server-side order: auth failure beats a malformed body', async ({ request }) => {
    const r = await call(request, P, 'POST', '/api/admin/posts', { raw: '{not json' });
    expect(r.status()).toBe(401);
  });
});

test.describe('auth (ACCESS_* unset)', () => {
  test('403 admin_disabled on all methods incl. GET, even with a token', async ({ request }) => {
    for (const [m, p] of [['GET', '/api/admin/me'], ['GET', '/api/admin/posts'], ['POST', '/api/admin/posts'], ['PUT', '/api/admin/posts/1'], ['DELETE', '/api/admin/posts/1']] as const) {
      const r = await call(request, PORTS.prodOff, m, p, { headers: { 'Cf-Access-Jwt-Assertion': 'x.y.z' }, json: m === 'GET' ? undefined : {} });
      expect(r.status(), `${m} ${p}`).toBe(403);
      expect(await r.json()).toEqual({ error: 'admin_disabled' });
    }
  });
});

test.describe('dev bypass', () => {
  test('works on localhost, ignored for a non-localhost Host', async ({ request }) => {
    const ok = await call(request, PORTS.devNoR2, 'GET', '/api/admin/me');
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toEqual({ email: 'dev@localhost', dev: true, r2: false });
    const spoof = await rawRequest(PORTS.devNoR2, '/api/admin/me', 'evil.example');
    expect(spoof.status).toBe(403);
    expect(JSON.parse(spoof.body).error).toBe('admin_disabled');
    const spoofPost = await rawRequest(PORTS.devNoR2, '/api/admin/posts', 'admin.mysite.dev', 'POST');
    expect(spoofPost.status).toBe(403);
  });

  test('bad Origin => 403 even with dev bypass', async ({ request }) => {
    const r = await call(request, PORTS.devNoR2, 'POST', '/api/admin/posts', { origin: 'https://evil.example', json: newPost() });
    expect(r.status()).toBe(403);
    expect((await r.json()).error).toBe('bad_origin');
  });
});
