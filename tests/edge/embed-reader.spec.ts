// Reader behaviour of the embeds: Vimeo is click-to-load, X and own video make no third-party or media request on load.
import { expect, test, type Request } from '@playwright/test';
import { P } from './blog-helpers.ts';
import { base, createPost, uid } from './helpers.ts';

const html =
  '<p>Intro paragraph.</p>' +
  '<div class="embed embed-vimeo" data-vimeo="76979871" data-vimeo-h="abcdef0123"><a href="https://vimeo.com/76979871/abcdef0123" rel="noopener" target="_blank">Watch on Vimeo</a></div>' +
  '<div class="embed embed-vimeo" data-vimeo="12abc"><a href="https://vimeo.com/1" rel="noopener" target="_blank">Tampered id</a></div>' +
  '<div class="embed embed-vimeo" data-vimeo="5" data-vimeo-h="NOTHEX"><a href="https://vimeo.com/5" rel="noopener" target="_blank">Tampered hash</a></div>' +
  '<figure class="embed embed-video"><video controls preload="none" playsinline poster="/media/posts/s/2.webp" width="1280" height="720"><source src="/media/posts/s/1.mp4" type="video/mp4"></video></figure>' +
  '<figure class="embed embed-x"><blockquote class="xpost"><p class="xp-text">just setting up my twttr</p><footer class="xp-by"><span class="xp-name">jack</span> <span class="xp-handle">@jack</span> <a class="xp-date" href="https://x.com/jack/status/20" rel="noopener" target="_blank">March 21, 2006</a></footer></blockquote><figcaption><a href="https://x.com/jack/status/20" rel="noopener" target="_blank">View on X</a></figcaption></figure>' +
  '<figure class="embed embed-quote"><blockquote cite="https://other.blog/post"><p>Quoted text.</p></blockquote><figcaption>A, <cite><a href="https://other.blog/post" rel="noopener" target="_blank">Title</a></cite>, Site</figcaption></figure>' +
  '<p>Outro.</p>';

test('reader: vimeo loads only after a click; X, quote and own video stay local; own video does not preload', async ({ page, request }) => {
  const slug = uid('emb');
  await createPost(request, P, { slug, status: 'published', title: 'Embeds post', html });
  const outside: Request[] = [];
  const media: string[] = [];
  const vimeo: string[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.hostname !== 'localhost') outside.push(r);
    if (/\.(mp4|webm)(\?|$)/.test(u.pathname)) media.push(r.url());
  });
  await page.route('https://player.vimeo.com/**', (route) => {
    vimeo.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>stub</title>' });
  });
  await page.goto(`${base(P)}/blog/${slug}`, { waitUntil: 'load' });
  await page.waitForTimeout(500);

  // before any click: no third-party request at all, no media request, no iframe
  expect(outside.map((r) => r.url()), 'requests to other hosts before the click').toEqual([]);
  expect(media).toEqual([]);
  expect(await page.locator('.post-body iframe').count()).toBe(0);
  await expect(page.locator('.embed-vimeo[data-vimeo="76979871"] > button.yt-play')).toHaveCount(1);
  // tampered ids never get a play button
  await expect(page.locator('.embed-vimeo[data-vimeo="12abc"] button')).toHaveCount(0);
  await expect(page.locator('.embed-vimeo[data-vimeo-h="NOTHEX"] button')).toHaveCount(0);
  // own video: preload none, no autoplay, controls
  const v = page.locator('.embed-video video');
  expect(await v.evaluate((e: HTMLVideoElement) => ({ preload: e.preload, autoplay: e.autoplay, paused: e.paused, controls: e.controls }))).toEqual({ preload: 'none', autoplay: false, paused: true, controls: true });
  // X post and quote are plain static markup
  await expect(page.locator('.embed-x .xp-text')).toHaveText('just setting up my twttr');
  await expect(page.locator('.embed-quote blockquote')).toHaveText('Quoted text.');
  expect(await page.locator('.embed-x iframe, .embed-x script, .embed-x img, .embed-quote iframe').count()).toBe(0);

  // click: exactly one request to player.vimeo.com, with the validated id and hash
  await page.locator('.embed-vimeo[data-vimeo="76979871"] > button.yt-play').click();
  const frame = page.locator('.post-body iframe');
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveAttribute('src', 'https://player.vimeo.com/video/76979871?h=abcdef0123&dnt=1&autoplay=1');
  await expect(frame).toHaveAttribute('allow', 'autoplay; fullscreen; picture-in-picture');
  await expect(frame).toHaveAttribute('title', 'Vimeo video player');
  await expect.poll(() => vimeo.length).toBe(1);
  await page.waitForTimeout(300);
  expect(vimeo).toHaveLength(1);
  expect(outside.map((r) => new URL(r.url()).hostname).filter((h) => h !== 'player.vimeo.com')).toEqual([]);
  expect(media).toEqual([]);
});

test('reader: embeds at 320px do not overflow', async ({ page, request }) => {
  const slug = uid('emb');
  await createPost(request, P, { slug, status: 'published', title: 'Embeds narrow', html });
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(`${base(P)}/blog/${slug}`, { waitUntil: 'load' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  const box = await page.locator('.embed-vimeo').first().boundingBox();
  expect(box!.width / box!.height).toBeCloseTo(16 / 9, 1);
});
