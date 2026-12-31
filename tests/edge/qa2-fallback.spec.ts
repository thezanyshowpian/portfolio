// Cross-track on workerd: home and blog with D1 unbound, unmigrated, or migrated only to 0004 / 0005.
// (Predict over these databases is in src/server/qa2-fallback.check.ts: the local servers have no AI binding.)
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { base, call, createPost } from './helpers.ts';
import { startServer } from './qa2-server.ts';

const file = () => fs.readFileSync(path.resolve(import.meta.dirname, '../../dist/index.html'), 'utf8');

for (const [name, opts, hasBlog] of [
  ['no D1 binding', { noDb: true }, false],
  ['nothing applied', { upTo: 0 }, false],
  ['migrated to 0004', { upTo: 4 }, true],
  ['migrated to 0005', { upTo: 5 }, true],
] as const) {
  test(`${name}: home is the static file${hasBlog ? ', the blog publishes and serves' : ', nothing answers 500'}`, async ({ request }) => {
    test.setTimeout(180_000);
    const s = await startServer(opts);
    try {
      const get = (p: string) => request.get(`${base(s.port)}${p}`);
      const slug = hasBlog ? (await createPost(request, s.port, { status: 'published' })).slug : 'none';
      const home = await get('/');
      expect([home.status(), await home.text()]).toEqual([200, file()]);
      for (const p of ['/blog', `/blog/${slug}`, '/rss.xml', '/sitemap.xml', '/api/blog/posts']) {
        const r = await get(p);
        if (hasBlog) {
          expect(r.status(), p).toBe(200);
          expect(await r.text(), p).toContain(slug === 'none' ? '' : p === '/blog' || p === '/rss.xml' ? `Post ${slug}` : slug);
        } else expect(r.status(), p).not.toBe(500);
      }
      const predict = await call(request, s.port, 'POST', '/api/predict', { json: { v: 1, tagline: 'I build', picked: [] } });
      expect(predict.headers()['content-type']).toContain('json');
      expect((await predict.json()).error).toBe('disabled');
    } finally {
      await s.stop();
    }
  });
}
