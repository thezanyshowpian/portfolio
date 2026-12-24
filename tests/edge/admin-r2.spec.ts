import { expect, test } from '@playwright/test';
import { PORTS, base, call, createPost, fakeWebp, peek, uid } from './helpers.ts';

async function upload(request: import('@playwright/test').APIRequestContext, port: number, f: { name?: string; buf: Buffer; mime?: string }, fields: Record<string, string>) {
  return request.post(`${base(port)}/api/admin/assets`, {
    headers: { Origin: base(port) },
    multipart: { file: { name: f.name ?? 'a.webp', mimeType: f.mime ?? 'image/webp', buffer: f.buf }, ...fields },
    failOnStatusCode: false,
  });
}
const fields = (slug: string, over: Record<string, string> = {}) => ({ slug, alt: 'an image', width: '800', height: '600', ...over });

test.describe('assets upload (R2 present)', () => {
  const P = PORTS.devR2;
  test('valid WebP => 201 with key posts/<slug>/<id>.webp and a row', async ({ request }) => {
    const slug = uid('img');
    const r = await upload(request, P, { buf: fakeWebp() }, fields(slug));
    expect(r.status(), await r.text()).toBe(201);
    const j = await r.json();
    expect(j.r2_key).toBe(`posts/${slug}/${j.id}.webp`);
    expect(j.url).toBe(`/media/${j.r2_key}`);
    expect([j.width, j.height]).toEqual([800, 600]);
    const row = peek<{ r2_key: string; mime: string; alt: string; post_id: number | null }>(P, 'SELECT r2_key,mime,alt,post_id FROM assets WHERE id=?', j.id)[0];
    expect(row).toMatchObject({ r2_key: j.r2_key, mime: 'image/webp', alt: 'an image', post_id: null });
    expect(peek(P, "SELECT 1 FROM assets WHERE r2_key LIKE 'pending/%'").length).toBe(0);
  });

  test('upload for an existing post links it; first save referencing an orphan asset links it', async ({ request }) => {
    const c = await createPost(request, P);
    const j = await (await upload(request, P, { buf: fakeWebp() }, fields(c.slug))).json();
    expect(peek<{ post_id: number }>(P, 'SELECT post_id FROM assets WHERE id=?', j.id)[0].post_id).toBe(c.id);
    const slug = uid('orph');
    const o = await (await upload(request, P, { buf: fakeWebp() }, fields(slug))).json();
    const p = await createPost(request, P, { slug, cover_asset_id: o.id, html: `<p><img src="${o.url}" width="800" height="600" alt="x"></p>` });
    expect(peek<{ post_id: number }>(P, 'SELECT post_id FROM assets WHERE id=?', o.id)[0].post_id).toBe(p.id);
    const full = await (await call(request, P, 'GET', `/api/admin/posts/${p.id}`)).json();
    expect(full.assets.map((a: { id: number }) => a.id)).toEqual([o.id]);
  });

  test('rejects non-WebP bytes, bad fields, missing alt; 413 over 1.5 MB', async ({ request }) => {
    const slug = uid('bad');
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    expect((await upload(request, P, { buf: png, mime: 'image/webp' }, fields(slug))).status()).toBe(422);
    expect((await upload(request, P, { buf: fakeWebp() }, fields('Bad Slug'))).status()).toBe(422);
    expect((await upload(request, P, { buf: fakeWebp() }, fields(slug, { alt: '' }))).status()).toBe(422);
    expect((await upload(request, P, { buf: fakeWebp() }, fields(slug, { width: '5000' }))).status()).toBe(422);
    expect((await upload(request, P, { buf: fakeWebp() }, fields(slug, { height: '0' }))).status()).toBe(422);
    expect((await upload(request, P, { buf: fakeWebp(1_600_000) }, fields(slug))).status()).toBe(413);
    expect(peek(P, "SELECT 1 FROM assets WHERE r2_key LIKE 'pending/%'").length).toBe(0);
  });

  test('upload needs the Origin header and multipart content type', async ({ request }) => {
    const r = await request.post(`${base(P)}/api/admin/assets`, { headers: { Origin: 'https://evil.example' }, multipart: { file: { name: 'a.webp', mimeType: 'image/webp', buffer: fakeWebp() }, ...fields(uid()) }, failOnStatusCode: false });
    expect(r.status()).toBe(403);
    const j = await call(request, P, 'POST', '/api/admin/assets', { json: {} });
    expect(j.status()).toBe(415);
  });
});

test.describe('R2 missing', () => {
  const P = PORTS.devNoR2;
  test('upload => 503 r2_unavailable; pages and the rest of the API still work', async ({ request }) => {
    const r = await upload(request, P, { buf: fakeWebp() }, fields(uid()));
    expect(r.status()).toBe(503);
    expect(await r.json()).toEqual({ error: 'r2_unavailable' });
    expect((await request.get(`${base(P)}/`)).status()).toBe(200);
    const me = await (await call(request, P, 'GET', '/api/admin/me')).json();
    expect(me.r2).toBe(false);
    await createPost(request, P);
    expect((await call(request, P, 'GET', '/api/admin/posts')).status()).toBe(200);
  });
});
