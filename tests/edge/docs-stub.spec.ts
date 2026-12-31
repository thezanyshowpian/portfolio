// Track A owns this file: it proves the stub route is reached. Replace it together with the stub.
import { expect, test } from '@playwright/test';
import { PORTS, call, jwtHeader } from './helpers.ts';

test('an authenticated request is delegated to routes/docs.ts', async ({ request }) => {
  for (const [method, p] of [['GET', '/api/admin/docs'], ['POST', '/api/admin/docs/1/anything']] as const) {
    const r = await call(request, PORTS.prod, method, p, { headers: jwtHeader(), json: method === 'GET' ? undefined : {} });
    expect(r.status()).toBe(404);
    expect(await r.json()).toEqual({ error: 'not_found', detail: 'docs_stub' });
  }
});
