import { test, expect, type Page, type Route } from '@playwright/test';

// E2E for the custom-tagline cloud predictor (spec hero-lm-cloud v3 s2, s8) with a mocked /api/predict.
// Timing is deliberately loose: P4 is changing when the request fires (ruling 21).

const CUSTOM = 'Building quiet little machines'; // <= 40 chars (input maxlength)
const TOKENS = ['Zorbax', 'Quill', 'Mango', 'Delta7', 'Orbit', 'Pixel', 'Ember', 'Nimbus', 'Tundra', 'Vortex'];
const TOKEN_RE = /^[A-Za-z0-9]{1,9}$/;

function okBody() {
  const ps = [0.3, 0.14, 0.1, 0.08, 0.06, 0.05, 0.04, 0.03, 0.02, 0.01]; // strictly decreasing, sum 0.83
  const candidates = TOKENS.map((token, i) => ({ token, id: 1000 + i, p: ps[i] }));
  const other = Math.round((1 - ps.reduce((a, b) => a + b, 0)) * 1e4) / 1e4;
  return { v: 1, ok: true, candidates, other, source: 'model', model: '@cf/google/gemma-4-26b-a4b-it', plan: [TOKENS[0], TOKENS[1]] };
}

type Seen = { method: string; body: any; raw: string | null };

async function mock(page: Page, handler: (route: Route, seen: Seen) => Promise<void>) {
  const seen: Seen[] = [];
  await page.route('**/api/predict', async route => {
    const req = route.request();
    const raw = req.postData();
    let body: any = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { /* keep null */ }
    const s = { method: req.method(), body, raw };
    seen.push(s);
    await handler(route, s).catch(() => {}); // page may close while a slow mock is pending
  });
  return seen;
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function enterCustom(page: Page) {
  const inp = page.locator('#inp');
  await expect(inp).toBeVisible();
  await inp.fill(CUSTOM);
  await inp.press('Enter');
}

function collectErrors(page: Page) {
  const errs: string[] = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  return errs;
}

test.describe('cloud predictor @hero', () => {
  test('no /api/predict request on load or for the default tagline', async ({ page }) => {
    test.setTimeout(45000);
    const seen = await mock(page, (r) => json(r, 200, okBody()));
    await page.goto('/');
    await expect(page.locator('#tf')).toBeVisible();
    await page.waitForTimeout(10_000); // autoplay of the default tagline runs meanwhile
    expect(seen).toHaveLength(0);
  });

  test('Enter with custom tagline posts a valid body and surfaces the mocked top token', async ({ page }) => {
    const seen = await mock(page, (r) => json(r, 200, okBody()));
    await page.goto('/');
    await expect(page.locator('#tf')).toBeVisible();
    expect(seen).toHaveLength(0);
    await enterCustom(page);
    await expect.poll(() => seen.length, { timeout: 15000 }).toBeGreaterThan(0);
    const first = seen[0];
    expect(first.method).toBe('POST');
    expect(Object.keys(first.body).sort()).toEqual(['picked', 'tagline', 'v']);
    expect(first.body.v).toBe(1);
    expect(first.body.tagline).toBe(CUSTOM);
    expect(Array.isArray(first.body.picked)).toBe(true);
    expect(first.body.picked.length).toBeLessThanOrEqual(7);
    expect(Buffer.byteLength(first.raw ?? '')).toBeLessThanOrEqual(1024);
    for (const seenReq of seen) {
      expect(seenReq.body.tagline).toBe(CUSTOM);
      for (const w of seenReq.body.picked) expect(w).toMatch(TOKEN_RE);
    }
    expect(first.body.picked).toEqual([]); // step 1
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', new RegExp(`Most likely next token: "${TOKENS[0]}"`), { timeout: 15000 });
  });

  test('503 disables the cloud: hero still works with scripted words, no further requests', async ({ page }) => {
    test.setTimeout(60000);
    const errs = collectErrors(page);
    const seen = await mock(page, (r) => json(r, 503, { v: 1, ok: false, error: 'disabled' }));
    await page.goto('/');
    await expect(page.locator('#tf')).toBeVisible();
    const before = await page.locator('#tf').getAttribute('aria-label');
    await enterCustom(page);
    await expect.poll(() => seen.length, { timeout: 15000 }).toBeGreaterThan(0);
    // hero re-renders for the custom tagline with scripted words
    await expect(page.locator('#tf')).not.toHaveAttribute('aria-label', before!, { timeout: 10000 });
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', /Most likely next token: "[^"]+"/);
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', /quiet little/i);
    const n = seen.length;
    expect(n).toBe(1);
    await page.waitForTimeout(8000);
    expect(seen.length).toBe(n);
    // a second submission in the same session must not re-try the cloud
    await enterCustom(page);
    await page.waitForTimeout(3000);
    expect(seen.length).toBe(n);
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', /Most likely next token: "[^"]+"/);
    expect(errs.filter(e => !/503/.test(e))).toEqual([]); // the browser's own "Failed to load resource: 503" line is tolerated
  });

  test('slow (5 s) response: hero shows fallback, no console errors', async ({ page }) => {
    test.setTimeout(60000);
    const errs = collectErrors(page);
    const seen = await mock(page, async (r) => {
      await new Promise(res => setTimeout(res, 5000));
      await json(r, 200, okBody());
    });
    await page.goto('/');
    await expect(page.locator('#tf')).toBeVisible();
    const before = await page.locator('#tf').getAttribute('aria-label');
    await enterCustom(page);
    await expect.poll(() => seen.length, { timeout: 15000 }).toBeGreaterThan(0);
    // fallback (scripted) rendering of the custom tagline while the mock is still pending
    await expect(page.locator('#tf')).not.toHaveAttribute('aria-label', before!, { timeout: 8000 });
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', /quiet little/i);
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', /Most likely next token: "[^"]+"/);
    await page.waitForTimeout(7000); // let the late answer land
    await expect(page.locator('#tf')).toHaveAttribute('aria-label', /Most likely next token: "[^"]+"/);
    expect(errs).toEqual([]);
  });
});
