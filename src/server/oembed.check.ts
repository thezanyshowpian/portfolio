// Unit tests for the X oEmbed proxy with an injected fetch (no network). Run: node src/server/oembed.check.ts
import assert from 'node:assert/strict';
import { handleOembed, xStatusRef } from './oembed.ts';

const REAL = { url: 'https://x.com/nerd/status/20', author_name: 'nerd', author_url: 'https://x.com/nerd', html: '<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">hello from the mocked upstream</p>&mdash; nerd (@nerd) <a href="https://x.com/nerd/status/20?ref_src=twsrc%5Etfw">March 21, 2006</a></blockquote>\n\n', width: 550, height: null, type: 'embed', provider_name: 'X' };
const ep = (u: string) => new URL(`https://adnankhalid.pages.dev/api/admin/oembed?url=${encodeURIComponent(u)}`);
const jr = (b: unknown, status = 200, h: Record<string, string> = {}) => new Response(typeof b === 'string' ? b : JSON.stringify(b), { status, headers: { 'content-type': 'application/json', ...h } });
let n = 0;

// ---- URL parsing ----
for (const [raw, want] of [
  ['https://x.com/jack/status/20', 'https://x.com/jack/status/20'],
  ['https://twitter.com/jack/status/20/', 'https://x.com/jack/status/20'],
  ['https://mobile.twitter.com/jack/status/20?s=1#h', 'https://x.com/jack/status/20'],
  ['https://www.x.com/Jack_1/status/1234567890123456789', 'https://x.com/Jack_1/status/1234567890123456789'],
  ['http://x.com/jack/status/20', 'https://x.com/jack/status/20'],
  ['HTTPS://X.COM/jack/status/20', 'https://x.com/jack/status/20'],
] as const) assert.equal(xStatusRef(raw)?.url, want, raw);
for (const bad of [
  '', 'x.com/jack/status/20', 'ftp://x.com/jack/status/20', 'javascript:alert(1)', 'https://x.com.evil.com/jack/status/20', 'https://evil.com/x.com/jack/status/20',
  'https://u:p@x.com/jack/status/20', 'https://x.com@evil.com/jack/status/20', 'https://x.com:8443/jack/status/20', 'https://notx.com/jack/status/20',
  'https://x.com/jack', 'https://x.com/jack/status/', 'https://x.com/jack/status/abc', 'https://x.com/jack/status/20/photo/1', 'https://x.com/a b/status/20',
  'https://x.com/jack/status/' + '9'.repeat(26), 'https://x.com/' + 'a'.repeat(16) + '/status/20', 'https://x.com/i/web/status/20/extra', 'https://x.com//status/20',
]) assert.equal(xStatusRef(bad), null, bad);
n += 25;

// ---- 400 never calls upstream ----
let calls = 0;
const never = (async () => { calls++; return jr(REAL); }) as typeof fetch;
for (const bad of ['https://evil.com/a/status/1', 'https://x.com.evil.com/jack/status/20', 'https://x.com/jack', 'https://x.com/jack/status/' + '1'.repeat(30), '']) {
  const r = await handleOembed(ep(bad), never);
  assert.equal(r.status, 400, bad);
  assert.equal((await r.json()).error, 'invalid');
}
assert.equal((await handleOembed(new URL('https://a.b/api/admin/oembed'), never)).status, 400);
assert.equal(calls, 0);
n += 7;

// ---- happy path: exact upstream request ----
{
  let seen: { url: string; init?: RequestInit } | null = null;
  const f = (async (u: string, init?: RequestInit) => { seen = { url: String(u), init }; return jr(REAL); }) as unknown as typeof fetch;
  const r = await handleOembed(ep('https://twitter.com/jack/status/20/?s=20&evil=1'), f);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.match(r.headers.get('content-type') ?? '', /^application\/json/);
  const b = await r.json();
  assert.deepEqual(Object.keys(b).sort(), ['author_name', 'author_url', 'html', 'url']);
  assert.equal(b.url, 'https://x.com/jack/status/20');
  assert.equal(b.author_name, 'nerd');
  assert.match(b.html, /hello from the mocked upstream/);
  const up = new URL(seen!.url);
  assert.equal(`${up.origin}${up.pathname}`, 'https://publish.x.com/oembed');
  assert.equal(up.searchParams.get('url'), 'https://x.com/jack/status/20');
  assert.equal(up.searchParams.get('omit_script'), '1');
  assert.equal(up.searchParams.get('dnt'), 'true');
  assert.deepEqual([...up.searchParams.keys()].sort(), ['dnt', 'omit_script', 'url']);
  assert.equal(seen!.init?.redirect, 'manual');
  assert.ok(seen!.init?.signal instanceof AbortSignal);
  n += 12;
}

// ---- upstream failures ----
const code = async (f: typeof fetch) => {
  const r = await handleOembed(ep('https://x.com/jack/status/20'), f);
  return [r.status, (await r.json()).error] as const;
};
const fx = (fn: () => Response | Promise<Response>) => (async () => fn()) as unknown as typeof fetch;
assert.deepEqual(await code(fx(() => new Response(null, { status: 301, headers: { location: 'https://publish.x.com/oembed' } }))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => new Response(null, { status: 307 }))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => jr({ error: 'nope' }, 404))), [404, 'x_unavailable']);
assert.deepEqual(await code(fx(() => jr({ error: 'nope' }, 403))), [404, 'x_unavailable']);
assert.deepEqual(await code(fx(() => jr('x', 500))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => jr('x', 429))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => jr('<html>not json</html>'))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => jr(''))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => jr('null'))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => jr('[]'))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => jr({ author_name: 'a' }))), [502, 'x_upstream']); // wrong content: no html
assert.deepEqual(await code(fx(() => jr({ html: 5 }))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => jr({ html: { a: 1 } }))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => { throw new TypeError('network'); })), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => Promise.reject(new DOMException('aborted', 'AbortError')))), [502, 'x_upstream']);
// oversize: by content-length and by streaming without it
assert.deepEqual(await code(fx(() => jr({ html: 'a'.repeat(200_000) }))), [502, 'x_upstream']);
assert.deepEqual(await code(fx(() => { const r = jr('{}'); Object.defineProperty(r.headers, 'get', { value: (k: string) => (k.toLowerCase() === 'content-length' ? '999999' : null) }); return r; })), [502, 'x_upstream']);
{
  const big = new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(40_000).fill(97)); } }), { status: 200 });
  assert.deepEqual(await code(fx(() => big)), [502, 'x_upstream']);
}
n += 20;

// ---- timeout: a fetch that never answers must abort via the signal ----
{
  const hang = (async (_u: string, init?: RequestInit) => new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason)))) as unknown as typeof fetch;
  const keep = setTimeout(() => {}, 9000); // AbortSignal.timeout is unref'd in Node; keep the loop alive
  const t0 = Date.now();
  const r = await handleOembed(ep('https://x.com/jack/status/20'), hang);
  clearTimeout(keep);
  assert.equal(r.status, 502);
  assert.ok(Date.now() - t0 >= 5000 && Date.now() - t0 < 9000, `timeout took ${Date.now() - t0} ms`);
  n++;
}

// ---- caps ----
{
  const r = await handleOembed(ep('https://x.com/jack/status/20'), fx(() => jr({ html: 'h'.repeat(19_000), author_name: 'n'.repeat(900), author_url: 7, url: 'https://evil.example/' })));
  const b = await r.json();
  assert.equal(r.status, 200);
  assert.equal(b.html.length, 19_000);
  assert.equal(b.author_name.length, 500);
  assert.equal(b.author_url, '');
  assert.equal(b.url, 'https://x.com/jack/status/20');
  n++;
}
console.log(`oembed checks ok (${n} assertions groups)`);
