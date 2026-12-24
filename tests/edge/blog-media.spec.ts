import { expect, test } from '@playwright/test';
import { PORTS, base, createPost, fakeWebp, uid } from './helpers.ts';

const P = PORTS.devR2;

test.describe('/media route (R2 present)', () => {
  test('serves an uploaded image with immutable cache, then from cache; rejects other keys', async ({ request }) => {
    const slug = uid('media');
    const up = await request.post(`${base(P)}/api/admin/assets`, {
      headers: { Origin: base(P) },
      multipart: { file: { name: 'a.webp', mimeType: 'image/webp', buffer: fakeWebp(200) }, slug, alt: 'alt', width: '800', height: '600' },
      failOnStatusCode: false,
    });
    expect(up.status(), await up.text()).toBe(201);
    const j = await up.json();
    const r = await request.get(`${base(P)}${j.url}`);
    expect(r.status()).toBe(200);
    expect(r.headers()['content-type']).toBe('image/webp');
    expect(r.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(r.headers()['x-content-type-options']).toBe('nosniff');
    expect((await r.body()).length).toBe(fakeWebp(200).length);
    await expect.poll(async () => (await request.get(`${base(P)}${j.url}`)).headers()['x-cache']).toBe('HIT');
    for (const bad of [`/media/posts/${slug}/999999.webp`, '/media/other/1.webp', `/media/posts/${slug}/../x.webp`, `/media/posts/${slug}/1.svg`, '/media/']) {
      const b = await request.get(`${base(P)}${bad}`, { failOnStatusCode: false });
      expect(b.status(), bad).toBe(404);
    }
  });

  test('a published post shows its cover and inline image through /media with width/height kept', async ({ request }) => {
    const slug = uid('cov');
    const up = await (
      await request.post(`${base(P)}/api/admin/assets`, {
        headers: { Origin: base(P) },
        multipart: { file: { name: 'a.webp', mimeType: 'image/webp', buffer: fakeWebp() }, slug, alt: 'cover alt', width: '640', height: '480' },
      })
    ).json();
    await createPost(request, P, { slug, status: 'published', cover_asset_id: up.id, html: `<p><img src="${up.url}" width="640" height="480" alt="cover alt"></p>` });
    const html = await (await request.get(`${base(P)}/blog/${slug}`)).text();
    expect(html).toContain(`<img src="${up.url}" width="640" height="480" alt="cover alt">`);
    expect(html).toContain(`<meta property="og:image" content="https://adnankhalid.pages.dev${up.url}">`);
    const list = await (await request.get(`${base(P)}/api/blog/posts`)).json();
    expect(list.find((x: { slug: string }) => x.slug === slug).cover_url).toBe(up.url);
  });
});
