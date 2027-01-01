// Old copies of the site (<hash>.adnankhalid.pages.dev) answer without touching D1, R2, AI or any setting; and the
// security headers every Function answer gets.  node src/server/host.check.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { onRequest } from '../../functions/_middleware.ts';
import { isOldCopy } from './host.ts';
import { DATA_CSP } from './secure.ts';

for (const h of ['3a663c18.adnankhalid.pages.dev', 'A.B.adnankhalid.pages.dev', 'x.ADNANKHALID.pages.dev', 'x.adnankhalid.pages.dev.', 'preview.adnankhalid.pages.dev']) assert.ok(isOldCopy(h), h);
for (const h of ['adnankhalid.pages.dev', 'adnankhalid.pages.dev.', 'localhost', '127.0.0.1', 'xadnankhalid.pages.dev', 'adnankhalid.pages.dev.evil.example', 'adnankhalid.dev']) assert.ok(!isOldCopy(h), h);

// every Function in the folder, with an env in which anything but the static files throws
const dir = path.resolve(import.meta.dirname, '../../functions');
const files = fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.ts') && !f.includes('_middleware'));
const urls = files.map((f) => `/${f.replace(/\.ts$/, '').replace(/(^|\/)index$/, '').replace(/\[\[?[^\]]+\]\]?/g, 'x')}`);
for (const p of ['/', '/resume.pdf', '/api/admin/x', '/api/predict', '/api/comments', '/api/blog/posts', '/blog', '/blog/x', '/media/x', '/rss.xml', '/sitemap.xml']) assert.ok(urls.includes(p), `${p} is a Function`);
let asked: string[] = [];
const ASSETS = { fetch: async (r: Request) => (asked.push(new URL(r.url).pathname), new Response('static', { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'" } })) };
const env = new Proxy({ ASSETS }, { get: (t, k) => { if (k === 'ASSETS') return t.ASSETS; throw new Error(`touched env.${String(k)}`); }, has: () => { throw new Error('looked into env'); }, ownKeys: () => { throw new Error('listed env'); } });
const run = (host: string, p: string, method: string, next: () => Promise<Response>) => onRequest({ request: new Request(`https://${host}${p}`, { method }), env: env as never, next });
const forbidden = async (): Promise<Response> => { throw new Error('the Function ran'); };
for (const p of [...urls, '/blog?q=a', '/media/posts/x/1.webp', '/api/admin/resume', '/api/unknown', '//', '/x/../']) {
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
    asked = [];
    const r = await run('3a663c18.adnankhalid.pages.dev', p, method, forbidden);
    const isStatic = ['/', '/resume.pdf'].includes(new URL(`https://x${p}`).pathname) && (method === 'GET' || method === 'HEAD');
    assert.equal(r.status, isStatic ? 200 : 404, `${method} ${p}`);
    assert.equal(asked.length, isStatic ? 1 : 0, `${method} ${p}`);
    assert.ok(r.headers.get('Content-Security-Policy'));
  }
}
// the same call on the real address and locally does reach the Function
for (const host of ['adnankhalid.pages.dev', 'localhost', '127.0.0.1']) for (const p of urls) await assert.rejects(run(host, p, 'GET', forbidden), /the Function ran/);

// headers
const headers = async (res: Response) => (await run('localhost', '/x', 'GET', async () => res)).headers;
let h = await headers(Response.json({}));
assert.deepEqual([h.get('X-Content-Type-Options'), h.get('Content-Security-Policy')], ['nosniff', DATA_CSP]);
assert.match(h.get('Permissions-Policy')!, /camera=\(\)/);
assert.match((await headers(new Response('x', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))).get('Content-Security-Policy')!, /frame-ancestors 'self'/);
assert.equal((await headers(new Response('x', { headers: { 'Content-Type': 'application/pdf' } }))).get('Content-Security-Policy'), "frame-ancestors 'self'");
assert.equal((await headers(new Response('x', { headers: { 'Content-Security-Policy': "default-src 'self'" } }))).get('Content-Security-Policy'), "default-src 'self'", 'a policy of its own is kept');
assert.equal((await headers(new Response(null, { status: 304 }))).get('Content-Security-Policy'), null);
const same = await run('localhost', '/x', 'GET', async () => new Response('part', { status: 206, headers: { 'Content-Range': 'bytes 0-3/9' } }));
assert.deepEqual([same.status, same.headers.get('Content-Range'), await same.text()], [206, 'bytes 0-3/9', 'part']);
console.log(`host.check ok (${urls.length} Functions)`);
