// Ways around the public comment form on a local server: refusals that must store nothing, limits under bursts, posts
// that take no comments, and hidden comment text on every public route, before and after caching.
import http from 'node:http';
import { expect, test } from '@playwright/test';
import { base, call, rawRequest, uid } from './helpers.ts';
import { restoreSql } from '../../src/server/backup-restore.ts';
import { openTestDb } from '../../src/server/testdb.ts';
import { act, admin, body, forgetVisitors, insert, post, startComments, submit, view, type CommentServer } from './qa3-comments-server.ts';

let s: CommentServer;
test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  s = await startComments();
});
test.afterAll(async () => {
  await s?.stop();
});
test.beforeEach(() => {
  forgetVisitors(s);
});

const stored = () => s.all<{ n: number }>('SELECT (SELECT COUNT(*) FROM comments) + (SELECT COUNT(*) FROM usage_visitors) AS n')[0].n;
const count = (sql: string) => s.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${sql}`)[0].n;

/** Raw HTTP: fetch clients will not send a false Content-Length or choose chunked encoding on request. */
function raw(headers: Record<string, string>, chunks: string[]): Promise<{ status: number; body: string }> {
  return new Promise((ok) => {
    let status = 0;
    let out = '';
    const req = http.request({ host: '127.0.0.1', port: s.port, path: '/api/comments', method: 'POST', headers: { Host: `localhost:${s.port}`, Origin: base(s.port), 'Content-Type': 'application/json', ...headers } }, (res) => {
      status = res.statusCode ?? 0;
      res.on('data', (c) => (out += c));
      res.on('end', () => ok({ status, body: out }));
    });
    req.on('error', () => ok({ status, body: out }));
    req.setTimeout(8000, () => req.destroy());
    for (const c of chunks) req.write(c);
    req.end();
  });
}

test('tokens, methods, origins, content types and fields: refused, nothing stored', async ({ request }) => {
  const p = await post(request, s);
  const before = stored();
  const refused = async (status: number, o: Parameters<typeof call>[4], method = 'POST') => {
    const r = await call(request, s.port, method, '/api/comments', o);
    expect(r.status(), `${method} ${JSON.stringify(o).slice(0, 160)}`).toBe(status);
  };
  const good = body(p.slug);
  const { token: _, ...noToken } = good;
  await refused(422, { json: noToken });
  await refused(403, { json: { ...good, token: '' } });
  await refused(422, { json: { ...good, token: 'ok'.repeat(1025) } });
  await refused(403, { json: { ...good, token: 'forged' } });
  for (const over of [{ status: 'approved' }, { author_kind: 'owner' }, { parent_id: 1 }]) await refused(422, { json: { ...good, ...over } });
  for (const method of ['GET', 'PUT', 'DELETE', 'PATCH']) await refused(405, {}, method);
  for (const origin of ['null', 'https://evil.example', `${base(s.port)}.evil.example`, `http://127.0.0.1:${s.port}`]) await refused(403, { json: good, origin });
  await refused(403, { json: good, origin: null });
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) await refused(415, { raw: JSON.stringify(good), headers: { 'Content-Type': type } });
  expect(stored()).toBe(before);
  // A token works once.
  expect((await submit(request, s, good)).status()).toBe(202);
  await refused(403, { json: { ...good, body: 'replayed' } });
  expect(count(`comments WHERE post_id=${p.id}`)).toBe(1);
});

test('the 16 KB cap holds without a truthful Content-Length', async ({ request }) => {
  const p = await post(request, s);
  const before = stored();
  const big = JSON.stringify(body(p.slug, { body: 'x'.repeat(300_000) }));
  expect((await raw({ 'Transfer-Encoding': 'chunked' }, [big.slice(0, 100), big.slice(100, 150_000), big.slice(150_000)])).status).toBe(413);
  expect((await raw({ 'Content-Length': String(Buffer.byteLength(big)) }, [big])).status).toBe(413);
  // A length that is too small cuts the body off: it must not be accepted as anything.
  const lied = await raw({ 'Content-Length': '40' }, [big]);
  expect([202, 201, 200]).not.toContain(lied.status);
  expect(stored()).toBe(before);
});

test('limits hold for bursts: hour, day, review queue and spam folder', async ({ request }) => {
  const p = await post(request, s);
  const burst = async (n: number, over: Record<string, unknown> = {}) => (await Promise.all(Array.from({ length: n }, () => submit(request, s, body(p.slug, over))))).map((r) => r.status()).sort();
  const hour = await burst(30);
  expect(hour.filter((x) => x === 202)).toHaveLength(5);
  expect(hour.filter((x) => x === 429)).toHaveLength(25);
  // Spam and duplicates use up the same allowance.
  forgetVisitors(s);
  expect((await burst(8, { website: 'bot' })).filter((x) => x === 202)).toHaveLength(5);
  forgetVisitors(s);
  expect((await burst(8, { name: 'Same', body: 'same text' })).filter((x) => x === 202)).toHaveLength(5);
  expect(count(`comments WHERE post_id=${p.id} AND name='Same'`)).toBe(1);

  // 18 already used today: two more, however many arrive together. The hour row and the day row cannot be told apart
  // by their keys, so both assignments are tried; with the hour row at 18 nothing passes.
  const results: number[] = [];
  for (const which of [0, 1]) {
    forgetVisitors(s);
    expect((await submit(request, s, body(p.slug))).status()).toBe(202);
    const keys = s.all<{ visitor: string }>("SELECT visitor FROM usage_visitors WHERE visitor LIKE 'c:%' ORDER BY visitor").map((r) => r.visitor);
    expect(keys).toHaveLength(2);
    s.sql(`UPDATE usage_visitors SET n=18 WHERE visitor='${keys[which]}'`);
    s.sql(`UPDATE usage_visitors SET n=0 WHERE visitor='${keys[1 - which]}'`);
    results.push((await burst(10)).filter((x) => x === 202).length);
  }
  expect(results.sort()).toEqual([0, 2]);

  const fill = (status: string, n: number) => {
    s.sql(`DELETE FROM comments WHERE status='${status}'`);
    s.sql(`WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM c WHERE i<${n}) INSERT INTO comments (post_id,author_kind,name,body,status,created_at) SELECT ${p.id},'reader','f','${status} '||i,'${status}',1 FROM c`);
  };
  forgetVisitors(s);
  fill('pending', 198);
  const full = await burst(5);
  expect(full).toEqual([202, 202, 503, 503, 503]);
  expect(count("comments WHERE status='pending'")).toBe(200);
  s.sql("DELETE FROM comments WHERE status='pending'");
  forgetVisitors(s);
  fill('spam', 198);
  expect(await burst(5, { website: 'bot' })).toEqual([202, 202, 202, 202, 202]);
  expect(count("comments WHERE status='spam'")).toBe(200);
  s.sql('DELETE FROM comments');
});

test('held, filtered, too fast, linked and repeated submissions get the same answer', async ({ request }) => {
  const p = await post(request, s);
  const seen = new Set<string>();
  for (const over of [{ name: 'A', body: 'x' }, { name: 'A', body: 'x' }, { website: 'bot' }, { elapsed_ms: 10 }, { body: 'http://a.example www.b.example https://c.example' }]) {
    const r = await submit(request, s, body(p.slug, over));
    const h = r.headers();
    seen.add(JSON.stringify([r.status(), await r.text(), h['content-type'], h['cache-control']]));
  }
  expect(seen.size).toBe(1);
});

test('drafts, trashed, scheduled, reference and missing posts, and closed comments', async ({ request }) => {
  const soon = Date.now() + 3_600_000;
  const draft = await post(request, s, { status: 'draft' });
  const later = await post(request, s, { status: 'scheduled', publish_at: soon });
  const ref = await post(request, s, { kind: 'reference', ref_url: 'https://example.org/a', ref_source: 'Example' });
  const gone = await post(request, s);
  expect((await call(request, s.port, 'DELETE', `/api/admin/posts/${gone.id}?expected_version=${gone.version}`, { json: {} })).status()).toBeLessThan(300);
  const before = stored();
  for (const slug of [draft.slug, later.slug, ref.slug, gone.slug, uid('nope')]) {
    const r = await submit(request, s, body(slug));
    expect([r.status(), (await r.json()).error], slug).toEqual([404, 'not_found']);
  }
  const shut = await post(request, s);
  expect((await admin(request, s, 'PUT', `/posts/${shut.id}`, { closed: true })).status()).toBe(200);
  expect((await submit(request, s, body(shut.slug))).status()).toBe(403);
  const page = (await view(request, s, `/blog/${shut.slug}`)).text;
  expect(page).toContain('Comments are closed.');
  expect(page).not.toContain('class="cm-form"');
  const open = await post(request, s);
  expect((await view(request, s, `/blog/${open.slug}`)).text).toContain('class="cm-form"');
  expect((await admin(request, s, 'PUT', '/settings', { enabled: false })).status()).toBe(200);
  const r = await submit(request, s, body(open.slug));
  expect([r.status(), (await r.json()).error]).toEqual([403, 'comments_closed']);
  expect((await view(request, s, `/blog/${open.slug}`)).text).not.toContain('class="cm-form"');
  expect((await admin(request, s, 'PUT', '/settings', { enabled: true })).status()).toBe(200);
  expect((await view(request, s, `/blog/${open.slug}`)).text).toContain('class="cm-form"');
  expect((await view(request, s, `/blog/${ref.slug}`)).text).not.toContain('class="cm"');
  expect(stored()).toBe(before);
  // A scheduled post whose time has come takes comments.
  const due = await post(request, s, { status: 'scheduled', publish_at: Date.now() - 1000 });
  expect((await submit(request, s, body(due.slug))).status()).toBe(202);
});

const HIDDEN = ['pending', 'spam', 'trash'] as const;

test('hidden comment text is on no public route; approval and removal show at once despite caching', async ({ request }) => {
  s.sql('DELETE FROM comments');
  const p = await post(request, s, { title: `zzmk ${uid('t')}`, tags: ['zzmk'] });
  const marks = HIDDEN.map((x) => `zzmk-${x}-${uid('m')}`);
  for (const [i, status] of HIDDEN.entries()) insert(s, p.id, status, `name-${marks[i]}`.slice(0, 60), marks[i]);
  const gone = insert(s, p.id, 'trash', 'zzmk-deleted-name', 'zzmk-deleted-body');
  await act(request, s, gone, 'delete');
  const orphanParent = insert(s, p.id, 'pending', 'parent', 'zzmk-parent');
  insert(s, p.id, 'approved', 'owner', 'zzmk-orphan-reply', orphanParent);

  const link = await call(request, s.port, 'POST', `/api/admin/posts/${p.id}/preview-link`, { json: {} });
  expect(link.status()).toBe(200);
  const preview = new URL((await link.json()).url);
  const routes = [`/blog/${p.slug}`, `/blog/${p.slug}`, preview.pathname + preview.search, '/blog', '/blog?tag=zzmk', '/blog?q=zzmk', '/api/blog/posts', '/rss.xml', '/sitemap.xml', '/', `/media/posts/${p.slug}/1.webp`, '/api/comments'];
  // A refused or empty answer would hide nothing, so each route must answer as it should and really list the post.
  const sweep = async (absent: string[]) => {
    for (const path of routes) {
      const r = await view(request, s, path);
      const want = path.startsWith('/media') ? 404 : path === '/api/comments' ? 405 : 200;
      expect(r.status, path).toBe(want);
      if (/^\/(blog|api\/blog|rss|sitemap)/.test(path) && !path.startsWith('/blog?q=m')) expect(r.text, path).toContain(p.slug);
      for (const m of absent) expect(r.text.includes(m), `${m} on ${path}`).toBe(false);
    }
  };
  await sweep([...marks, 'zzmk-deleted', 'zzmk-parent', 'zzmk-orphan-reply']);

  const mark = `zzmk-live-${uid('m')}`;
  const id = insert(s, p.id, 'pending', 'Live', mark);
  const shows = async (text: string, want: boolean, step: string) => {
    for (let i = 0; i < 2; i++) {
      const r = await view(request, s, `/blog/${p.slug}`);
      expect(r.text.includes(text), `${step}, view ${i + 1} (${r.headers['x-cache']})`).toBe(want);
    }
    return (await view(request, s, `/blog/${p.slug}`)).headers;
  };
  await shows(mark, false, 'pending');
  await act(request, s, id, 'approve');
  const headers = await shows(mark, true, 'approved');
  expect(headers['x-cache'], 'the third view comes from the cache').toBe('HIT');
  expect(headers['cache-control']).toContain('max-age=0');
  // The other public routes never carry comment text, approved or not.
  for (const path of routes.filter((r) => !r.startsWith(`/blog/${p.slug}`))) expect((await view(request, s, path)).text.includes(mark), path).toBe(false);
  expect((await view(request, s, preview.pathname + preview.search)).text).not.toContain(mark);
  for (const off of ['spam', 'trash'] as const) {
    await act(request, s, id, off);
    await shows(mark, false, off);
    if (off === 'trash') await act(request, s, id, 'restore');
    await shows(mark, false, 'back');
    await act(request, s, id, 'approve');
    await shows(mark, true, 'approved again');
  }
  // A reply goes with its parent.
  const [row] = s.all<{ version: number }>(`SELECT version FROM comments WHERE id=${id}`);
  const made = await admin(request, s, 'POST', `/${id}/reply`, { body: `${mark}-reply`, expected_version: row.version });
  expect(made.status()).toBe(201);
  const reply = (await made.json()).id as number;
  await shows(`${mark}-reply`, true, 'reply');
  const [r2] = s.all<{ version: number }>(`SELECT version FROM comments WHERE id=${reply}`);
  expect((await admin(request, s, 'PUT', `/${reply}`, { body: 'edited text', expected_version: r2.version })).status()).toBe(200);
  await shows(`${mark}-reply`, false, 'reply edited');
  await shows('edited text', true, 'reply edited');
  await act(request, s, id, 'trash');
  await shows('edited text', false, 'parent trashed');
  await act(request, s, id, 'delete');
  await shows('edited text', false, 'parent deleted');
  expect(count(`comments WHERE id=${reply}`)).toBe(0);
  const audit = JSON.stringify(s.all('SELECT summary FROM audit'));
  expect(audit).not.toContain('zzmk-live');
  expect(audit).not.toContain('edited text');
});

test('a real backup holds every comment, restores them, and /media does not serve it', async ({ page, request }) => {
  s.sql('DELETE FROM comments');
  const p = await post(request, s);
  const mark = uid('zzbk');
  for (const status of ['pending', 'approved', 'spam', 'trash']) insert(s, p.id, status, `n-${status}`, `${mark}-${status}`);
  const top = insert(s, p.id, 'approved', 'top', `${mark}-top`);
  insert(s, p.id, 'approved', 'owner', `${mark}-reply`, top);
  expect((await admin(request, s, 'PUT', `/posts/${p.id}`, { closed: true })).status()).toBe(200);
  expect((await admin(request, s, 'PUT', '/settings', { enabled: false })).status()).toBe(200);

  await page.goto(`${base(s.port)}/admin`);
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.getByRole('button', { name: 'Back up now' }).click();
  await expect(page.locator('#dashboard-progress')).toContainText('Backup finished', { timeout: 60_000 });
  const [run] = s.all<{ id: number; name: string; parts: number }>("SELECT id,name,parts FROM backup_runs WHERE status='ok'");
  const get = async (x: string) => (await call(request, s.port, 'GET', `/api/admin/dashboard/backups/${run.id}/${x}`)).text();
  let file = await get('manifest');
  for (let i = 1; i <= run.parts; i++) file += await get(`parts/${i}`);
  const db = openTestDb();
  for (const sql of restoreSql(file).statements) db.raw.exec(sql);
  const rows = (sql: string) => db.raw.prepare(sql).all().map((r) => ({ ...r }));
  for (const sql of ['SELECT * FROM comments ORDER BY id', 'SELECT * FROM post_comment_state ORDER BY post_id', "SELECT value FROM site_meta WHERE key='comments_enabled'"]) expect(rows(sql), sql).toEqual(s.all(sql));
  expect(rows('SELECT * FROM comments')).toHaveLength(6);
  expect(rows('SELECT * FROM usage_visitors')).toEqual([]);

  const keys = [`backups/${run.name}/manifest.json`, ...Array.from({ length: run.parts }, (_, i) => `backups/${run.name}/part-${String(i + 1).padStart(5, '0')}.jsonl`)];
  for (const key of keys) {
    for (const path of [`/media/${key}`, `/media/${encodeURIComponent(key)}`, `/media/posts/..%2F..%2F${key}`]) {
      const r = await rawRequest(s.port, path, `localhost:${s.port}`);
      expect(r.status, path).toBe(404);
      expect(r.body, path).not.toContain(mark);
    }
  }
  expect((await admin(request, s, 'PUT', '/settings', { enabled: true })).status()).toBe(200);
});

test('a browser that already saw a comment does not show it again after it is removed', async ({ page, request }) => {
  const p = await post(request, s);
  const id = insert(s, p.id, 'approved', 'Seen', 'removed-after-first-visit');
  await page.route('https://challenges.cloudflare.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto(`${base(s.port)}/blog/${p.slug}`);
  await expect(page.getByText('removed-after-first-visit')).toBeVisible();
  await act(request, s, id, 'spam');
  await page.goto(`${base(s.port)}/blog`);
  await page.goto(`${base(s.port)}/blog/${p.slug}`);
  await expect(page.getByText('removed-after-first-visit')).toHaveCount(0);
});

test('admin writes: foreign origin, wrong content type, bulk bounds and disallowed moves change nothing', async ({ request }) => {
  s.sql('DELETE FROM comments');
  const p = await post(request, s);
  const id = insert(s, p.id, 'pending', 'n', 'held');
  const snapshot = () => JSON.stringify([s.all('SELECT * FROM comments'), s.all('SELECT * FROM post_comment_state'), s.all("SELECT * FROM site_meta WHERE key='comments_enabled'")]);
  const before = snapshot();
  const writes: [string, string, unknown][] = [
    ['POST', `/${id}/approve`, { expected_version: 1 }],
    ['POST', `/${id}/reply`, { expected_version: 1, body: 'x' }],
    ['PUT', `/${id}`, { expected_version: 1, body: 'x' }],
    ['POST', '/bulk', { action: 'approve', items: [{ id, expected_version: 1 }] }],
    ['PUT', '/settings', { enabled: false }],
    ['PUT', `/posts/${p.id}`, { closed: true }],
  ];
  for (const [method, path, json] of writes) {
    const url = `/api/admin/comments${path}`;
    expect((await call(request, s.port, method, url, { json, origin: 'https://evil.example' })).status(), path).toBe(403);
    expect((await call(request, s.port, method, url, { json, origin: null })).status(), path).toBe(403);
    expect((await call(request, s.port, method, url, { raw: JSON.stringify(json), headers: { 'Content-Type': 'text/plain' } })).status(), path).toBe(415);
  }
  const status = async (expected: number, method: string, path: string, json?: unknown) => expect((await admin(request, s, method, path, json)).status(), `${method} ${path} ${JSON.stringify(json)?.slice(0, 80)}`).toBe(expected);
  await status(409, 'POST', `/${id}/approve`, { expected_version: 2 });
  await status(409, 'POST', `/${id}/delete`, { expected_version: 1 });
  await status(409, 'POST', `/${id}/restore`, { expected_version: 1 });
  await status(409, 'PUT', `/${id}`, { expected_version: 1, body: 'rewrite a reader' });
  for (const bad of [{}, { expected_version: '1' }, { expected_version: 0 }, { expected_version: 1.5 }]) await status(422, 'POST', `/${id}/approve`, bad);
  await status(422, 'POST', '/bulk', { action: 'approve', items: [] });
  await status(422, 'POST', '/bulk', { action: 'approve', items: Array.from({ length: 101 }, (_, i) => ({ id: i + 1, expected_version: 1 })) });
  await status(422, 'POST', '/bulk', { action: 'publish', items: [{ id, expected_version: 1 }] });
  await status(422, 'POST', '/bulk', { action: '__proto__', items: [{ id, expected_version: 1 }] });
  await status(422, 'PUT', '/settings', { enabled: 'no' });
  await status(404, 'PUT', '/posts/999999', { closed: true });
  await status(404, 'POST', `/${id}/publish`, { expected_version: 1 });
  await status(404, 'POST', '/999999/approve', { expected_version: 1 });
  await status(405, 'GET', `/bulk`);
  await status(405, 'DELETE', '');
  await status(422, 'GET', '?status=all');
  await status(200, 'GET', '?status=pending&page=-1');
  expect(snapshot()).toBe(before);
  const r = await admin(request, s, 'POST', '/bulk', { action: 'approve', items: Array.from({ length: 100 }, (_, i) => ({ id: id + i, expected_version: 1 })) });
  expect((await r.json()).done).toEqual([id]);
});
