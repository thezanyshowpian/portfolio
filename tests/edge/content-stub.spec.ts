// Track B owns this file: it proves the stub route is reached. Replace it together with the stub.
import { expect, test } from '@playwright/test';
import { PORTS, base, call, jwtHeader } from './helpers.ts';

test('an authenticated request is delegated to routes/content.ts', async ({ request }) => {
  for (const [method, p] of [['GET', '/api/admin/content'], ['POST', '/api/admin/content/1/anything']] as const) {
    const r = await call(request, PORTS.prod, method, p, { headers: jwtHeader(), json: method === 'GET' ? undefined : {} });
    expect(r.status()).toBe(404);
    expect(await r.json()).toEqual({ error: 'not_found', detail: 'content_stub' });
  }
});

test('the stub tab mounts with its own CSS when revealed', async ({ page }) => {
  await page.goto(`${base(PORTS.devR2)}/admin?tabs=content`);
  await page.getByRole('button', { name: 'Site content', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Site content' })).toBeVisible();
  await expect(page.locator('style#css-content')).toBeAttached();
});
