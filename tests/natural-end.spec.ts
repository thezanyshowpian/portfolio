import { test, expect, type Page, type Route } from '@playwright/test';
import { record } from './helpers/hero';

// Custom prompt, mocked /api/predict: the first reply carries `plan`, the words that finish the sentence.
// The hero must reveal exactly those words and stop there; without a usable plan it uses a local ending.
const CUSTOM = 'I build small tools';
const LONG = 'Building quiet little machines'; // 6 tokens: the sentence outgrows the 8-row diagram
const LOCAL = ['and', 'keep', 'building'];
const TOKENS = ['Zorbax', 'Quill', 'Mango', 'Delta7', 'Orbit', 'Pixel', 'Ember', 'Nimbus', 'Tundra', 'Vortex'];
const PS = [0.3, 0.14, 0.1, 0.08, 0.06, 0.05, 0.04, 0.03, 0.02, 0.01];

const body = (extra: Record<string, unknown>) => ({
  v: 1, ok: true,
  candidates: TOKENS.map((token, i) => ({ token, id: 1000 + i, p: PS[i] })),
  other: 0.17, source: 'model', model: '@cf/google/gemma-4-26b-a4b-it', ...extra,
});

async function setup(page: Page, extraFor: (picked: number) => Record<string, unknown>, prompt = CUSTOM) {
  const picks: number[] = [];
  const errs: string[] = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.route('**/api/predict', async (route: Route) => {
    const b = JSON.parse(route.request().postData() ?? '{}');
    picks.push(b.picked.length);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body(extraFor(b.picked.length))) });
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

const steps = (ws: string[]) => ws.map((_, i) => ws.slice(0, i + 1).join(' '));

test.describe('natural end @hero', () => {
  test.setTimeout(150000);

  for (const [name, prompt, plan] of [
    ['one-word ending', CUSTOM, ['daily']],
    ['four-word ending goes past the old 3-word cap', CUSTOM, ['that', 'make', 'work', 'easy']],
    ['long prompt: the sentence is not cut at 8 tokens', LONG, ['that', 'solve', 'hard', 'problems']],
  ] as const) {
    test(name, async ({ page }) => {
      const { picks, errs } = await setup(page, n => (n === 0 ? { plan } : {}), prompt);
      await expect.poll(resetSeen(page), { timeout: 130000 }).toBe(true);
      const r = await rec(page);
      expect(r.gens.filter(g => g !== '').slice(0, plan.length)).toEqual(steps([...plan]));
      expect(r.max).toBe(plan.length);
      expect(Math.max(...picks)).toBe(plan.length - 1);
      await expect(page.locator('#sent')).toContainText(prompt);
      await expect(page.locator('#hlive')).toHaveText(`Model continues: ${prompt} ${plan.join(' ')}`);
      expect(await page.locator('#tf [data-g="tok"]').count()).toBeLessThanOrEqual(8);
      expect(errs).toEqual([]);
    });
  }

  test('no plan / malformed plan -> local ending, still a full sentence', async ({ page }) => {
    const { errs } = await setup(page, () => ({ plan: 'nope' }));
    await expect.poll(resetSeen(page), { timeout: 130000 }).toBe(true);
    expect((await rec(page)).gens.filter(g => g !== '').slice(0, 3)).toEqual(steps(LOCAL));
    expect(errs).toEqual([]);
  });

  test('reduced motion shows the whole sentence at once', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await setup(page, () => ({ plan: ['that', 'make', 'work', 'easy'] }));
    await expect(page.locator('#sent .gen')).toHaveText('that make work easy');
  });
});
