// Deploy order: the new code on a database migrated only up to 0008.
import { expect, test } from '@playwright/test';
import { base, call } from './helpers.ts';
import { admin, body, post, startComments, submit, view, type CommentServer } from './qa3-comments-server.ts';

let s: CommentServer;
test.beforeAll(async () => {
  s = await startComments({ upTo: 8 });
});
test.afterAll(async () => {
  await s?.stop();
});

test('posts, predict, admin and dashboard behave without the comment tables', async ({ page, request }) => {
  const p = await post(request, s);
  for (let i = 0; i < 2; i++) {
    const r = await view(request, s, `/blog/${p.slug}`);
    expect(r.status).toBe(200);
    expect(r.text).not.toContain('class="cm"');
  }
  expect((await view(request, s, '/blog')).status).toBe(200);
  const sent = await submit(request, s, body(p.slug));
  expect([sent.status(), (await sent.json()).error]).toEqual([503, 'unavailable']);
  expect(s.asked).toEqual([]);
  const predict = await call(request, s.port, 'POST', '/api/predict', { json: { text: 'he likes' } });
  expect(predict.status(), await predict.text()).not.toBe(500);

  expect(await (await admin(request, s, 'GET', '/pending')).json()).toEqual({ pending: null });
  const list = await admin(request, s, 'GET', '');
  expect(list.status()).toBe(500);
  expect(await list.text()).not.toContain('post_comment_state');
  const dash = await call(request, s.port, 'GET', '/api/admin/dashboard');
  expect(dash.status()).toBe(200);
  expect((await dash.json()).comments).toBeNull();

  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${base(s.port)}/admin`);
  await expect(page.locator('#tab-comments')).toHaveText('Comments');
  await page.locator('#tab-comments').click();
  await expect(page.locator('#comments-list')).toContainText('could not be loaded');
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.waitForTimeout(500);
  expect(errors).toEqual([]);
  // Removing a post still works.
  expect((await call(request, s.port, 'DELETE', `/api/admin/posts/${p.id}?expected_version=${p.version}`, { json: {} })).status()).toBeLessThan(300);
});
