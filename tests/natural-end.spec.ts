import { test, expect, type Page, type Route } from '@playwright/test';
import { record } from './helpers/hero';

// p4-14 natural end (hero-lm-cloud Amendment p4-14): custom prompt, mocked /api/predict, `end` flag.
// Added words are read from the sentence (#sent .gen) by the in-page recorder; hard cap = min(8, base+3) = 3 added words here.
const CUSTOM = 'I build small tools'; // 4 tokens -> maxN = min(8, 4+3) = 7 -> up to 3 added words
const LONG = 'Building quiet little machines'; // 6 tokens -> maxN = min(8, 6+3) = 8 -> only 2 added words
const TOKENS = ['Zorbax', 'Quill', 'Mango', 'Delta7', 'Orbit', 'Pixel', 'Ember', 'Nimbus', 'Tundra', 'Vortex'];
const PS = [0.3, 0.14, 0.1, 0.08, 0.06, 0.05, 0.04, 0.03, 0.02, 0.01];

const body = (extra: Record<string, unknown>) => ({
  v: 1, ok: true,
  candidates: TOKENS.map((token, i) => ({ token, id: 1000 + i, p: PS[i] })),
  other: 0.17, source: 'model', model: '@cf/google/gemma-4-26b-a4b-it', ...extra,
});

async function setup(page: Page, endFor: (picked: number) => Record<string, unknown>, prompt = CUSTOM) {
  const picks: number[] = [];
  const errs: string[] = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.route('**/api/predict', async (route: Route) => {
    const b = JSON.parse(route.request().postData() ?? '{}');
    picks.push(b.picked.length);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body(endFor(b.picked.length))) });
  });
  await record(page);
  await page.goto('/');
  await expect(page.locator('#tf')).toBeVisible();
  const inp = page.locator('#inp');
  await inp.fill(prompt);
  await inp.press('Enter');
  return { picks, errs };
}

const rec = (page: Page) => page.evaluate(() => ({ max: (window as any).__R.genMax as number, gens: (window as any).__R.gens as string[] }));
// the run finished once the sentence reset to the bare prompt after having shown generated words
const resetSeen = (page: Page) => async () => { const r = await rec(page); const i = r.gens.findIndex(g => g !== ''); return i >= 0 && r.gens.slice(i).includes(''); };

test.describe('natural end @hero', () => {
  test.setTimeout(120000);

  test('end:true after each step -> stops at exactly 2 added words (never 1, never 3)', async ({ page }) => {
    const { picks, errs } = await setup(page, () => ({ end: true }));
    await expect.poll(resetSeen(page), { timeout: 90000 }).toBe(true);
    const r = await rec(page);
    expect(r.max).toBe(2);
    expect(r.gens.filter(g => g !== '').map(g => g.split(' ').length)).toEqual([1, 2]);
    expect(Math.max(...picks)).toBe(1); // third word was never requested
    expect(errs).toEqual([]);
  });

  test('end:false -> continues to the hard cap of 3 added words', async ({ page }) => {
    const { picks, errs } = await setup(page, () => ({ end: false }));
    await expect.poll(resetSeen(page), { timeout: 110000 }).toBe(true);
    const r = await rec(page);
    expect(r.max).toBe(3);
    expect(r.gens.filter(g => g !== '').map(g => g.split(' ').length)).toEqual([1, 2, 3]);
    expect(Math.max(...picks)).toBe(2);
    expect(errs).toEqual([]);
  });

  test('hard cap is min(8, base+3): a 6-token prompt gets only 2 added words even with end:false', async ({ page }) => {
    const { picks, errs } = await setup(page, () => ({ end: false }), LONG);
    await expect.poll(resetSeen(page), { timeout: 110000 }).toBe(true);
    const r = await rec(page);
    expect(r.max).toBe(2);
    expect(Math.max(...picks)).toBe(1);
    expect(errs).toEqual([]);
  });

  test('end absent / malformed / true-at-one-word -> treated as not ended, no crash, cap 3', async ({ page }) => {
    // step 1: end:true but only 1 word added so far (must not stop); step 2: end:"yes" (not boolean true); step 3 irrelevant
    const { errs } = await setup(page, n => (n === 0 ? { end: true } : n === 1 ? { end: 'yes' } : { end: 1 }));
    await expect.poll(resetSeen(page), { timeout: 110000 }).toBe(true);
    const r = await rec(page);
    expect(r.max).toBe(3);
    expect(errs).toEqual([]);
    await expect(page.locator('#tf')).toBeVisible();
  });

  test('end omitted entirely -> cap 3, no crash', async ({ page }) => {
    const { errs } = await setup(page, () => ({}));
    await expect.poll(resetSeen(page), { timeout: 110000 }).toBe(true);
    expect((await rec(page)).max).toBe(3);
    expect(errs).toEqual([]);
  });
});
