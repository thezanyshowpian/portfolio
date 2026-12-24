// X oEmbed route: only the cases that can never reach upstream (the wrangler servers must not call X).
// Upstream behaviour is covered by the injected-fetch unit tests in src/server/oembed.check.ts.
import { expect, test } from '@playwright/test';
import { PORTS, call, jwtHeader } from './helpers.ts';

const PROD = PORTS.prod;
const DEV = PORTS.devR2;
const OK_URL = 'https://x.com/jack/status/20';
const route = (u: string) => `/api/admin/oembed?url=${encodeURIComponent(u)}`;

test.describe('oembed route (never reaches upstream)', () => {
  test('no or bad Access JWT => 401, even for a valid X url', async ({ request }) => {
    for (const headers of [undefined, { 'Cf-Access-Jwt-Assertion': 'garbage' }, jwtHeader({ rogue: true }), jwtHeader({ aud: ['someone-else'] })]) {
      for (const p of [route(OK_URL), '/api/admin/oembed', route('https://evil.example/a/status/1')]) {
        const r = await call(request, PROD, 'GET', p, { headers });
        expect([401, 403], p).toContain(r.status());
        expect(r.headers()['cache-control']).toBe('no-store');
      }
    }
  });

  test('valid JWT but bad url => 400 invalid (nothing is fetched)', async ({ request }) => {
    const bad = [
      '', 'not a url', 'javascript:alert(1)', 'https://evil.example/jack/status/20', 'https://x.com.evil.example/jack/status/20', 'https://x.com@evil.example/jack/status/20',
      'https://u:p@x.com/jack/status/20', 'https://x.com/jack', 'https://x.com/jack/status/abc', 'https://x.com/jack/status/' + '9'.repeat(40), 'ftp://x.com/jack/status/20',
      'http://127.0.0.1/jack/status/20', 'https://x.com/jack/status/20/../../evil',
    ];
    for (const u of bad) {
      const r = await call(request, PROD, 'GET', route(u), { headers: jwtHeader() });
      expect(r.status(), u).toBe(400);
      const j = await r.json();
      expect(j.error).toBe('invalid');
      expect(typeof j.detail).toBe('string');
      expect(r.headers()['cache-control']).toBe('no-store');
    }
    expect((await call(request, PROD, 'GET', '/api/admin/oembed', { headers: jwtHeader() })).status()).toBe(400);
    expect((await call(request, DEV, 'GET', route('https://evil.example/a/status/1'))).status()).toBe(400);
  });

  test('other methods => 405', async ({ request }) => {
    for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) {
      const r = await call(request, PROD, m, route('https://evil.example/a/status/1'), { headers: jwtHeader(), json: {} });
      expect(r.status(), m).toBe(405);
      expect(await r.json()).toEqual({ error: 'method_not_allowed' });
    }
    expect((await call(request, DEV, 'POST', '/api/admin/oembed', { json: {} })).status()).toBe(405);
  });
});
