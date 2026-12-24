// Video serving from local R2 (dev server 4398): headers, Range cases, HEAD (blog spec 10.5).
import { expect, test } from '@playwright/test';
import { PORTS, base, uid } from './helpers.ts';
import { fixture } from './embed-fixtures.ts';

const P = PORTS.devR2;
async function put(request: import('@playwright/test').APIRequestContext, kind: 'mp4' | 'webm') {
  const buf = fixture(kind);
  const slug = uid('vid');
  const r = await request.post(`${base(P)}/api/admin/assets`, {
    headers: { Origin: base(P) },
    multipart: { file: { name: `c.${kind}`, mimeType: `video/${kind}`, buffer: buf }, slug, alt: 'A clip', width: '640', height: '360' },
    failOnStatusCode: false,
  });
  expect(r.status(), await r.text()).toBe(201);
  const j = await r.json();
  return { buf, url: `${base(P)}${j.url}` as string, key: j.r2_key as string };
}

for (const kind of ['mp4', 'webm'] as const) {
  test.describe(`media range (${kind})`, () => {
    test('full response headers, then Range a-b, a-, -n, 416, malformed, HEAD', async ({ request }) => {
      const { buf, url } = await put(request, kind);
      const size = buf.length;
      const full = await request.get(url);
      expect(full.status()).toBe(200);
      const h = full.headers();
      expect(h['content-type']).toBe(`video/${kind}`);
      expect(h['accept-ranges']).toBe('bytes');
      expect(h['cache-control']).toBe('public, max-age=31536000, immutable');
      expect(h['x-content-type-options']).toBe('nosniff');
      expect(h['content-length']).toBe(String(size));
      expect(Buffer.compare(await full.body(), buf)).toBe(0);

      const ab = await request.get(url, { headers: { Range: 'bytes=100-199' } });
      expect(ab.status()).toBe(206);
      expect(ab.headers()['content-range']).toBe(`bytes 100-199/${size}`);
      expect(ab.headers()['content-length']).toBe('100');
      expect(ab.headers()['content-type']).toBe(`video/${kind}`);
      expect(ab.headers()['accept-ranges']).toBe('bytes');
      expect(Buffer.compare(await ab.body(), buf.subarray(100, 200))).toBe(0);

      const open = await request.get(url, { headers: { Range: 'bytes=4000-' } });
      expect(open.status()).toBe(206);
      expect(open.headers()['content-range']).toBe(`bytes 4000-${size - 1}/${size}`);
      expect(Buffer.compare(await open.body(), buf.subarray(4000))).toBe(0);

      const tail = await request.get(url, { headers: { Range: 'bytes=-50' } });
      expect(tail.status()).toBe(206);
      expect(tail.headers()['content-range']).toBe(`bytes ${size - 50}-${size - 1}/${size}`);
      expect(tail.headers()['content-length']).toBe('50');
      expect(Buffer.compare(await tail.body(), buf.subarray(size - 50))).toBe(0);

      const clamp = await request.get(url, { headers: { Range: `bytes=4090-99999` } });
      expect(clamp.status()).toBe(206);
      expect(clamp.headers()['content-range']).toBe(`bytes 4090-${size - 1}/${size}`);

      const big = await request.get(url, { headers: { Range: `bytes=-99999` } });
      expect(big.status()).toBe(206);
      expect(big.headers()['content-range']).toBe(`bytes 0-${size - 1}/${size}`);

      const bad = await request.get(url, { headers: { Range: `bytes=${size}-` } });
      expect(bad.status()).toBe(416);
      expect(bad.headers()['content-range']).toBe(`bytes */${size}`);
      expect((await request.get(url, { headers: { Range: 'bytes=-0' } })).status()).toBe(416);

      for (const m of ['bytes=abc', 'bytes=5-2', 'items=0-5', 'bytes=0-5,10-20', 'bytes=-', '']) {
        const r = await request.get(url, { headers: { Range: m } });
        expect(r.status(), m).toBe(200);
        expect((await r.body()).length, m).toBe(size);
      }

      const hd = await request.head(url);
      expect(hd.status()).toBe(200);
      expect(hd.headers()['content-length']).toBe(String(size));
      expect(hd.headers()['accept-ranges']).toBe('bytes');
      expect(hd.headers()['content-type']).toBe(`video/${kind}`);
      expect((await hd.body()).length).toBe(0);
      const hr = await request.head(url, { headers: { Range: 'bytes=0-9' } });
      expect(hr.status()).toBe(206);
      expect(hr.headers()['content-range']).toBe(`bytes 0-9/${size}`);
    });

    test('unknown key and wrong method', async ({ request }) => {
      expect((await request.get(`${base(P)}/media/posts/nope-${uid()}/9999.${kind}`)).status()).toBe(404);
      expect((await request.head(`${base(P)}/media/posts/nope-${uid()}/9999.${kind}`)).status()).toBe(404);
      const r = await request.post(`${base(P)}/media/posts/nope/1.${kind}`, { data: '', failOnStatusCode: false });
      expect(r.status()).toBe(405);
    });
  });
}
