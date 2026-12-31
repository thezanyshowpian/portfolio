// Cross-track: home, blog, predict and the usage calls with D1 absent or migrated only part way.
//   node src/server/qa2-fallback.check.ts
import assert from 'node:assert/strict';
import { __resetForTests, handlePredict } from '../lm/predict.ts';
import { handleRss, handleIndex, handlePost, handleSitemap } from '../public/handlers.ts';
import { handleHome, resetHome } from './content-home.ts';
import { createPost } from './db.ts';
import { openTestDb } from './testdb.ts';
import { checkVisitor, recordPredict } from './usage.ts';
import { validatePostInput } from './validate.ts';
import type { D1Like, Env } from './types.ts';

const O = 'https://site.test';
const PAGE = '<html><head><meta name="description" content="d"><meta property="og:description" content="d"><meta name="twitter:description" content="d"></head><body><h1><!--c:subtitle-->S<!--/c:subtitle--></h1></body></html>';
const SHELL = '<html><head><meta name="build-id" content="b1"><!--HEAD--></head><body><!--POST--></body></html>';
const assets = {
  fetch: async (input: Request | string) => {
    const p = new URL(typeof input === 'string' ? input : input.url).pathname;
    return new Response(p.startsWith('/blog-shell') ? SHELL : PAGE, { headers: { 'Content-Type': 'text/html' } });
  },
};
const waitUntil = (p: Promise<unknown>) => void p.catch(() => {});
const req = (p: string) => new Request(`${O}${p}`);

const partial = (n: number) => openTestDb(n);
const full = openTestDb();
const failingBatch: D1Like = { prepare: (s) => full.prepare(s), batch: async () => { throw new Error('D1_ERROR'); } };
const cases: [name: string, db: D1Like | undefined, hasBlog: boolean][] = [['no DB', undefined, false], ['nothing applied', partial(0), false], ['0004', partial(4), true], ['0005', partial(5), true]];
// the edge cache the blog handlers expect; always a miss
(globalThis as unknown as { caches: unknown }).caches = { default: { match: async () => undefined, put: async () => {} } };

const post = validatePostInput({ title: 'Hello', slug: 'hello', markdown: 'x', html: '<p>x</p>', excerpt: 'e', tags: [], status: 'published' }, Date.now() - 1000);
assert.ok(post.ok);

const ai = { calls: 0, async run() { this.calls++; return { response: { words: ['ship'], endings: [] } }; } };
const predict = async (DB: D1Like | undefined) => {
  __resetForTests();
  const r = await handlePredict(
    new Request(`${O}/api/predict`, { method: 'POST', headers: { Origin: O, 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.5' }, body: JSON.stringify({ v: 1, tagline: 'I build things that', picked: [] }) }),
    { AI: ai, PREDICT_ENABLED: '1', DB } as never,
    { cache: null, log: () => {}, waitUntil },
  );
  return { status: r.status, body: await r.json() };
};
const bundled = await predict(undefined);
assert.equal(bundled.status, 200);

for (const [name, db, hasBlog] of cases) {
  const env = { DB: db, ASSETS: assets } as unknown as Env;
  if (db && hasBlog) await createPost(db, post.value, 'a@b', Date.now() - 1000);

  resetHome();
  const home = await handleHome({ request: req('/'), env, waitUntil });
  assert.deepEqual([home.status, await home.text()], [200, PAGE], `home, ${name}`);

  const blog = await handleIndex({ request: req('/blog'), env, params: {}, waitUntil } as never);
  const one = await handlePost({ request: req('/blog/hello'), env, params: { slug: 'hello' }, waitUntil } as never);
  const feed = await handleRss({ request: req('/rss.xml'), env, params: {}, waitUntil } as never);
  const map = await handleSitemap({ request: req('/sitemap.xml'), env, params: {}, waitUntil } as never);
  if (hasBlog) {
    assert.deepEqual([blog.status, one.status, feed.status, map.status], [200, 200, 200, 200], `blog, ${name}`);
    for (const [r, what] of [[blog, 'index'], [one, 'post'], [feed, 'feed']] as const) assert.ok((await r.text()).includes('Hello'), `${what}, ${name}`);
    assert.ok((await map.text()).includes('/blog/hello'), `sitemap, ${name}`);
  } else {
    for (const r of [blog, one, feed, map]) assert.ok(r.status < 500 || r.status === 503, `blog without tables answers ${r.status}, ${name}`);
  }

  assert.deepEqual(await predict(db), bundled, `predict, ${name}`);
  const who = new Request(`${O}/api/predict`, { headers: { 'CF-Connecting-IP': '203.0.113.5' } });
  assert.deepEqual(await checkVisitor(db, who, Date.now()), { allowed: true, remaining: null }, `checkVisitor, ${name}`);
  await recordPredict(db, 'model', Date.now());
}

// Edited content in the database, then something goes wrong: the static page, never an error.
const put = (sql: string) => full.raw.exec(sql);
put("INSERT INTO site_content (id,kind,slug,data,version,updated_at) VALUES (1,'subtitle',NULL,'{\"subtitle\":\"Edited\"}',1,1)");
const homeOf = async (DB: D1Like) => {
  resetHome();
  const r = await handleHome({ request: req('/'), env: { DB, ASSETS: assets } as unknown as Env, waitUntil });
  return [r.status, await r.text()] as const;
};
assert.ok((await homeOf(full))[1].includes('Edited'), 'the control: an edit is served');
assert.deepEqual(await homeOf(failingBatch), [200, PAGE], 'the second read fails');
put("UPDATE site_content SET kind='about' WHERE id=1"); // a row whose data does not fit its section
assert.deepEqual(await homeOf(full), [200, PAGE], 'a row that cannot be rendered');
console.log('qa2-fallback.check: ok');
