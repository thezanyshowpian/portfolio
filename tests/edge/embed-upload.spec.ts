// Video upload through POST /api/admin/assets (blog spec 10.5).
import { expect, test, type APIRequestContext } from '@playwright/test';
import { PORTS, base, fakeWebp, peek, uid } from './helpers.ts';
import { fixture } from './embed-fixtures.ts';

const P = PORTS.devR2;
const fields = (slug: string, over: Record<string, string> = {}) => ({ slug, alt: 'A clip', width: '640', height: '360', ...over });
function up(request: APIRequestContext, port: number, f: { name: string; mime: string; buf: Buffer }, fl: Record<string, string>) {
  return request.post(`${base(port)}/api/admin/assets`, { headers: { Origin: base(port) }, multipart: { file: { name: f.name, mimeType: f.mime, buffer: f.buf }, ...fl }, failOnStatusCode: false });
}
const pending = () => peek(P, "SELECT 1 FROM assets WHERE r2_key LIKE 'pending/%'").length;

test.describe('video upload', () => {
  for (const kind of ['mp4', 'webm'] as const) {
    test(`${kind}: 201, key, mime, size, asset row, revision, audit; declared type is ignored`, async ({ request }) => {
      const slug = uid('vu');
      const buf = fixture(kind, 20_000);
      const r = await up(request, P, { name: 'whatever.bin', mime: 'application/octet-stream', buf }, fields(slug));
      expect(r.status(), await r.text()).toBe(201);
      const j = await r.json();
      expect(j.r2_key).toBe(`posts/${slug}/${j.id}.${kind}`);
      expect(j.url).toBe(`/media/${j.r2_key}`);
      expect(j.mime).toBe(`video/${kind}`);
      expect([j.width, j.height]).toEqual([640, 360]);
      const row = peek<{ mime: string; bytes: number; alt: string }>(P, 'SELECT mime,bytes,alt FROM assets WHERE id=?', j.id)[0];
      expect(row).toEqual({ mime: `video/${kind}`, bytes: 20_000, alt: 'A clip' });
      expect(peek(P, "SELECT 1 FROM revisions WHERE entity='asset' AND entity_id=?", j.id).length).toBe(1);
      expect(peek(P, "SELECT 1 FROM audit WHERE entity='asset' AND entity_id=? AND action='upload'", j.id).length).toBe(1);
      expect(pending()).toBe(0);
      const g = await request.get(`${base(P)}${j.url}`);
      expect(Buffer.compare(await g.body(), buf)).toBe(0);
    });
  }

  test('422: renamed exe, renamed png, empty, truncated, webp-as-video fields, missing alt/dims/slug; no rows left', async ({ request }) => {
    const slug = uid('vbad');
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 1)]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const before = peek(P, 'SELECT COUNT(*) AS n FROM assets')[0] as { n: number };
    for (const [name, mime, buf] of [
      ['a.mp4', 'video/mp4', exe],
      ['a.webm', 'video/webm', png],
      ['empty.mp4', 'video/mp4', Buffer.alloc(0)],
      ['trunc.mp4', 'video/mp4', fixture('mp4', 8)],
      ['trunc.webm', 'video/webm', fixture('webm', 3)],
    ] as const) {
      const r = await up(request, P, { name, mime, buf }, fields(slug));
      expect(r.status(), name).toBe(422);
      expect((await r.json()).error).toBe('invalid');
    }
    const v = fixture('mp4');
    expect((await up(request, P, { name: 'a.mp4', mime: 'video/mp4', buf: v }, fields(slug, { alt: '' }))).status()).toBe(422);
    expect((await up(request, P, { name: 'a.mp4', mime: 'video/mp4', buf: v }, fields(slug, { width: '5000' }))).status()).toBe(422);
    expect((await up(request, P, { name: 'a.mp4', mime: 'video/mp4', buf: v }, fields(slug, { height: '0' }))).status()).toBe(422);
    expect((await up(request, P, { name: 'a.mp4', mime: 'video/mp4', buf: v }, fields('Bad Slug'))).status()).toBe(422);
    expect(pending()).toBe(0);
    expect((peek(P, 'SELECT COUNT(*) AS n FROM assets')[0] as { n: number }).n).toBe(before.n);
    // images are unchanged: webp still ok, still capped at 1.5 MB
    expect((await up(request, P, { name: 'a.webp', mime: 'image/webp', buf: fakeWebp() }, fields(slug))).status()).toBe(201);
    expect((await up(request, P, { name: 'a.webp', mime: 'image/webp', buf: fakeWebp(1_600_000) }, fields(slug))).status()).toBe(413);
  });

  test('413 by Content-Length before the body is parsed (an invalid multipart body would be 422 if it were read)', async ({ request }) => {
    // wrangler's proxy drains the request body before answering, so a body-less oversize request cannot be tested here; the body is zeros, not multipart.
    const r = await request.post(`${base(P)}/api/admin/assets`, {
      headers: { Origin: base(P), 'Content-Type': 'multipart/form-data; boundary=x' },
      data: Buffer.alloc(52_428_800 + 1_048_576 + 1),
      failOnStatusCode: false,
    });
    expect(r.status()).toBe(413);
    expect(await r.json()).toEqual({ error: 'too_large', detail: 'upload is over 50 MB' });
  });

  test('413 for a real upload just over 50 MB', async ({ request }) => {
    test.setTimeout(60_000);
    const buf = fixture('mp4', 52_428_800 + 1);
    const t0 = Date.now();
    const r = await up(request, P, { name: 'big.mp4', mime: 'video/mp4', buf }, fields(uid('big')));
    expect(r.status()).toBe(413);
    expect((await r.json()).error).toBe('too_large');
    expect(Date.now() - t0).toBeLessThan(20_000);
    expect(pending()).toBe(0);
  });

  test('exactly 50 MB is accepted (streamed to R2, not buffered by the handler)', async ({ request }) => {
    test.setTimeout(90_000);
    const buf = fixture('webm', 52_428_800);
    const r = await up(request, P, { name: 'max.webm', mime: 'video/webm', buf }, fields(uid('max')));
    expect(r.status(), await r.text()).toBe(201);
    const j = await r.json();
    const hd = await request.head(`${base(P)}${j.url}`);
    expect(hd.headers()['content-length']).toBe('52428800');
  });

  test('no R2 => 503 r2_unavailable', async ({ request }) => {
    const r = await up(request, PORTS.devNoR2, { name: 'a.mp4', mime: 'video/mp4', buf: fixture('mp4') }, fields(uid()));
    expect(r.status()).toBe(503);
    expect(await r.json()).toEqual({ error: 'r2_unavailable' });
  });
});
