// The résumé on a private local server (real D1 and R2): round trip, privacy of old versions, and the database stopped at
// 0009, which must keep the site and the comments working.
import { expect, test, type APIRequestContext } from '@playwright/test';
import { base, call, createPost } from './helpers.ts';
import { startServer, type Server } from './qa2-server.ts';

const pdf = (text: string) => Buffer.from(`%PDF-1.4\n${text}\n%%EOF`);
const upload = (request: APIRequestContext, s: Server, buffer: Buffer, name = 'cv.pdf') =>
  request.post(`${base(s.port)}/api/admin/resume`, { headers: { Origin: base(s.port) }, multipart: { file: { name, mimeType: 'application/pdf', buffer } }, failOnStatusCode: false });

test.setTimeout(180_000);
test.describe('migrated', () => {
  let s: Server;
  test.beforeAll(async () => {
    test.setTimeout(180_000);
    s = await startServer();
  });
  test.afterAll(async () => s?.stop());

  test('upload, second upload, restore, reset: the public address follows at once', async ({ request, page }) => {
    const O = base(s.port);
    const open = (headers: Record<string, string> = {}) => request.get(`${O}/resume.pdf`, { headers, failOnStatusCode: false });
    const original = await open();
    expect(original.status()).toBe(200);
    expect((await original.body()).length).toBeGreaterThan(10_000);

    let r = await upload(request, s, pdf('version one'));
    expect(r.status(), await r.text()).toBe(201);
    expect(await r.json()).toMatchObject({ ready: true, r2: true, current: 1, versions: [{ id: 1, original_name: 'cv.pdf' }] });
    let o = await open(original.headers().etag ? { 'If-None-Match': original.headers().etag } : {});
    expect([o.status(), (await o.body()).toString()]).toEqual([200, pdf('version one').toString()]);
    const first = o.headers().etag;
    expect((await open({ 'If-None-Match': first })).status()).toBe(304);

    expect((await upload(request, s, pdf('version two is longer'))).status()).toBe(201);
    o = await open({ 'If-None-Match': first });
    expect([o.status(), (await o.body()).toString()]).toEqual([200, pdf('version two is longer').toString()]);
    const part = await open({ Range: 'bytes=0-4' });
    expect([part.status(), (await part.body()).toString()]).toEqual([206, '%PDF-']);
    const head = await request.fetch(`${O}/resume.pdf`, { method: 'HEAD' });
    expect([head.status(), head.headers()['content-type']]).toEqual([200, 'application/pdf']);

    // a browser that has the page open gets the new file without clearing anything
    await page.goto(`${O}/`);
    const inPage = () => page.evaluate(() => fetch('/resume.pdf').then((x) => x.text()));
    expect(await inPage()).toContain('version two');
    r = await call(request, s.port, 'POST', '/api/admin/resume/1/restore', { json: {} });
    expect([r.status(), (await r.json()).current]).toEqual([200, 1]);
    expect(await inPage()).toContain('version one');

    const file = await request.get(`${O}/api/admin/resume/2/file`);
    expect([file.status(), (await file.body()).toString(), file.headers()['cache-control']]).toEqual([200, pdf('version two is longer').toString(), 'no-store']);

    r = await call(request, s.port, 'POST', '/api/admin/resume/reset', { json: {} });
    expect([r.status(), (await r.json()).current]).toEqual([200, null]);
    expect((await (await open()).body()).equals(await original.body())).toBe(true);

    const audit = (await (await call(request, s.port, 'GET', '/api/admin/audit')).json()) as { entity: string; action: string }[];
    expect(audit.filter((a) => a.entity === 'resume').map((a) => a.action)).toEqual(['reset', 'restore', 'upload', 'upload']);
  });

  test('refusals', async ({ request }) => {
    let r = await upload(request, s, Buffer.from('<html>not a pdf'));
    expect([r.status(), (await r.json()).error]).toEqual([422, 'not_pdf']);
    r = await upload(request, s, Buffer.concat([pdf(''), Buffer.alloc(5 * 1024 * 1024)]));
    expect([r.status(), (await r.json()).error]).toEqual([413, 'too_large']);
    r = await upload(request, s, Buffer.concat([pdf(''), Buffer.alloc(8 * 1024 * 1024)]));
    expect([r.status(), (await r.json()).error]).toEqual([413, 'too_large']);
  });

  test('a stored version has no public address', async ({ request }) => {
    expect((await upload(request, s, pdf('private old version'))).status()).toBe(201);
    const state = await (await call(request, s.port, 'GET', '/api/admin/resume')).json();
    expect(JSON.stringify(state)).not.toMatch(/resume\/|r2_key/);
    let key = '';
    await test.step('even when its key is known', async () => {
      const { DatabaseSync } = await import('node:sqlite');
      const fs = await import('node:fs');
      const dir = `${process.cwd()}/.wrangler/test-${s.port}/v3/d1/miniflare-D1DatabaseObject`;
      const db = new DatabaseSync(`${dir}/${fs.readdirSync(dir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite')}`, { readOnly: true });
      key = String(db.prepare('SELECT r2_key FROM resume_versions ORDER BY id DESC LIMIT 1').get()!.r2_key);
      db.close();
      expect(key).toMatch(/^resume\/[0-9a-f-]{36}\.pdf$/);
      await call(request, s.port, 'POST', '/api/admin/resume/reset', { json: {} });
      for (const p of [`/media/${key}`, `/media/posts/../${key}`, `/media/posts/%2e%2e/${key}`, `/media/posts%2F..%2F${key}`, `/media/${key.replace('/', '%2F')}`, `/${key}`, `/resume.pdf?v=3`, `/resume.pdf?key=${key}`]) {
        expect(await (await request.get(base(s.port) + p, { failOnStatusCode: false })).text(), p).not.toContain('private old version');
      }
    });
  });
});

test('database stopped at 0009: bundled résumé, not_ready, and the rest of the site as usual', async ({ request }) => {
  const s = await startServer({ upTo: 9 });
  try {
    const r = await request.get(`${base(s.port)}/resume.pdf`);
    expect([r.status(), (await r.body()).subarray(0, 5).toString()]).toEqual([200, '%PDF-']);
    expect(await (await call(request, s.port, 'GET', '/api/admin/resume')).json()).toEqual({ ready: false, r2: true, max_bytes: 5 * 1024 * 1024, current: null, versions: [] });
    for (const x of [await upload(request, s, pdf('x')), await call(request, s.port, 'POST', '/api/admin/resume/reset', { json: {} })]) expect([x.status(), (await x.json()).error]).toEqual([503, 'not_ready']);

    const p = await createPost(request, s.port, { status: 'published' });
    for (const path of ['/', '/blog', `/blog/${p.slug}`, '/rss.xml', '/api/blog/posts', '/api/admin/dashboard']) expect((await request.get(base(s.port) + path)).status(), path).toBe(200);
    expect((await call(request, s.port, 'PUT', `/api/admin/comments/posts/${p.id}`, { json: { closed: true } })).status()).toBe(200);
    // delete, undo: still closed
    await call(request, s.port, 'DELETE', `/api/admin/posts/${p.id}?expected_version=${p.version}`);
    const revs = await (await call(request, s.port, 'GET', `/api/admin/posts/${p.id}/revisions`)).json();
    expect((await call(request, s.port, 'POST', `/api/admin/revisions/${revs[0].id}/restore`, { json: {} })).status()).toBe(201);
    const settings = await (await call(request, s.port, 'GET', '/api/admin/comments/settings')).json();
    expect(settings.posts.find((x: { id: number }) => x.id === p.id).closed).toBeTruthy();
    // restoring the version from before the next edit keeps it published
    const back = await call(request, s.port, 'POST', `/api/admin/revisions/${revs.at(-1).id}/restore`, { json: {} });
    expect((await back.json()).status).toBe('published');
    const link = await (await call(request, s.port, 'POST', `/api/admin/posts/${p.id}/preview-link`, { json: {} })).json();
    expect((await request.get(link.url)).headers()['x-cache']).toBe('BYPASS');
  } finally {
    await s.stop();
  }
});
