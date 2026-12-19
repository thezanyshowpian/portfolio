import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const OG = 'https://adnankhalid.pages.dev/og.png';
const metas = (html: string) => [...html.matchAll(/<meta\s+([^>]*?)\/?>/g)].map(m => {
  const a: Record<string, string> = {};
  for (const x of m[1].matchAll(/([\w:-]+)="([^"]*)"/g)) a[x[1]] = x[2];
  return a;
});
const get = (ms: Record<string, string>[], key: 'property' | 'name', v: string) => ms.filter(m => m[key] === v).map(m => m.content);

test.describe('open graph card', () => {
  test('served page carries absolute og:image / twitter:image and summary_large_image', async ({ request }) => {
    const html = await (await request.get('/')).text();
    const ms = metas(html);
    expect(get(ms, 'property', 'og:image')).toEqual([OG]);
    expect(get(ms, 'name', 'twitter:image')).toEqual([OG]);
    expect(get(ms, 'name', 'twitter:card')).toEqual(['summary_large_image']);
    expect(get(ms, 'property', 'og:image:width')).toEqual(['1200']);
    expect(get(ms, 'property', 'og:image:height')).toEqual(['630']);
    expect(get(ms, 'property', 'og:image:alt')[0]?.length).toBeGreaterThan(10);
  });

  test('negative: no relative or protocol-less image URL in any og/twitter image tag', async ({ request }) => {
    const ms = metas(await (await request.get('/')).text());
    const urls = ms.filter(m => /^(og:image|twitter:image)$/.test(m.property ?? m.name ?? '')).map(m => m.content);
    expect(urls.length).toBe(2);
    for (const u of urls) { expect(u).toMatch(/^https:\/\//); expect(u).not.toMatch(/^\/|localhost/); }
  });

  test('built dist/index.html matches the served page', async ({ request }) => {
    const f = path.resolve('dist/index.html');
    test.skip(!fs.existsSync(f), 'dist/index.html missing (webServer build not in this cwd)');
    const ms = metas(fs.readFileSync(f, 'utf8'));
    expect(get(ms, 'property', 'og:image')).toEqual([OG]);
    expect(get(ms, 'name', 'twitter:image')).toEqual([OG]);
    expect(get(ms, 'name', 'twitter:card')).toEqual(['summary_large_image']);
  });

  test('/og.png is a 200 image/png of exactly 1200x630', async ({ request }) => {
    const r = await request.get('/og.png');
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toMatch(/^image\/png/);
    const b = await r.body();
    expect([...b.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(b.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect([b.readUInt32BE(16), b.readUInt32BE(20)]).toEqual([1200, 630]);
    expect(b.length).toBeLessThan(600 * 1024); // link-preview crawlers drop heavy images
  });

  test('negative: a wrong card path is not served as an image', async ({ request }) => {
    const r = await request.get('/og-missing.png');
    expect(r.headers()['content-type'] ?? '').not.toMatch(/^image\/png/);
  });
});
