// Every area delegated to src/server/routes/* sits behind the same auth and CSRF checks as the rest of the admin API.
// Nothing here depends on what a route answers once a caller is allowed in.
import { expect, test } from '@playwright/test';
import { PORTS, base, call, jwtHeader } from './helpers.ts';

const AREAS = ['docs', 'content', 'dashboard'];
const PATHS = AREAS.flatMap((a) => [`/api/admin/${a}`, `/api/admin/${a}/1`, `/api/admin/${a}/1/revisions`]);
const METHODS = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'];

for (const [name, port, status, error] of [['prod-like', PORTS.prod, 401, 'unauthorized'], ['prod with Access unset', PORTS.prodOff, 403, 'admin_disabled']] as const) {
  test(`${name}: every method without a valid token is refused before any route module`, async ({ request }) => {
    for (const p of PATHS) {
      for (const method of METHODS) {
        for (const headers of [{}, { 'Cf-Access-Jwt-Assertion': 'a.b.c' }] as Record<string, string>[]) {
          const r = await request.fetch(`${base(port)}${p}`, { method, headers: { Origin: base(port), 'Content-Type': 'application/json', ...headers }, failOnStatusCode: false });
          expect(r.status(), `${method} ${p}`).toBe(status);
          if (method !== 'HEAD') expect((await r.json()).error, `${method} ${p}`).toBe(error);
        }
      }
    }
  });
}

test('writes by a signed-in caller still need the right Origin and Content-Type', async ({ request }) => {
  for (const a of AREAS) {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const p = `/api/admin/${a}/1`;
      for (const origin of ['https://evil.example', null]) {
        const r = await call(request, PORTS.prod, method, p, { headers: jwtHeader(), origin, json: {} });
        expect(r.status(), `${method} ${p} origin=${origin}`).toBe(403);
        expect((await r.json()).error).toBe('bad_origin');
      }
      const form = await call(request, PORTS.prod, method, p, { headers: { ...jwtHeader(), 'Content-Type': 'text/plain' }, raw: 'x' });
      expect(form.status(), `${method} ${p} text/plain`).toBe(415);
    }
  }
});
