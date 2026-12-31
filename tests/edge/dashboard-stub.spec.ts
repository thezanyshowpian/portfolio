// Track C owns this file: it proves the stub route is reached. Replace it together with the stub.
import { expect, test } from '@playwright/test';
import { PORTS, base, call, jwtHeader } from './helpers.ts';

test('an authenticated request is delegated to routes/dashboard.ts', async ({ request }) => {
  for (const [method, p] of [['GET', '/api/admin/dashboard'], ['POST', '/api/admin/dashboard/1/anything']] as const) {
    const r = await call(request, PORTS.prod, method, p, { headers: jwtHeader(), json: method === 'GET' ? undefined : {} });
    expect(r.status()).toBe(404);
    expect(await r.json()).toEqual({ error: 'not_found', detail: 'dashboard_stub' });
  }
});

test('the stub tab mounts with its own CSS when revealed', async ({ page }) => {
  await page.goto(`${base(PORTS.devR2)}/admin?tabs=dashboard`);
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.locator('style#css-dashboard')).toBeAttached();
});
