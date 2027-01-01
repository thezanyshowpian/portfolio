// Public blog handlers. Functions under functions/ are thin adapters around these.
// Request path = D1 reads + string splice. No markdown / sanitiser / highlight code here (10 ms CPU budget).
import { feedItems, getPostGate, getPostMeta, getPostPage, getPreviewSecret, listLive, listPublished, liveSignature, sitemapItems, verifyPreviewToken } from '../server/index.ts';
import { listPublicComments } from '../server/comments-public.ts';
import type { CommentGate } from '../server/public.ts';
import { commentsSection, type Section } from './comments-section.ts';
import type { Ctx, Env } from './env.ts';
import { PER_PAGE, indexPage, notFoundPage, postPage, rssXml, sitemapXml, splice, type IndexQuery, type Page } from './render.ts';
import { getShell, type Shell } from './shell.ts';

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const HTML_CT = 'text/html; charset=utf-8';
export const POST_CC = 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800';
export const INDEX_CC = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';
const caches_ = (): Cache => (globalThis as unknown as { caches: { default: Cache } }).caches.default;

/** Always fresh headers: of the ASSETS response only the policy is taken (the shell carries X-Robots-Tag noindex). */
function head(extra: Record<string, string>, t0: number, ct = HTML_CT): Headers {
  const h = new Headers({ 'Content-Type': ct, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', ...extra });
  h.set('x-render-ms', (performance.now() - t0).toFixed(2));
  return h;
}
const policy = (shell: Shell): Record<string, string> => (shell.csp ? { 'Content-Security-Policy': shell.csp } : {});
const notFound = (t0: number, shell?: Shell): Response =>
  new Response(shell ? splice(shell.html, notFoundPage()) : 'Not found', {
    status: 404,
    headers: head({ 'Cache-Control': 'no-store', ...(shell ? policy(shell) : { 'Content-Type': 'text/plain; charset=utf-8' }) }, t0),
  });
const unavailable = (t0: number): Response => new Response('Temporarily unavailable', { status: 503, headers: head({ 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' }, t0) });

async function cached(key: string, t0: number): Promise<Response | null> {
  const hit = await caches_().match(new Request(key));
  if (!hit) return null;
  const r = new Response(hit.body, hit);
  r.headers.set('x-cache', 'HIT');
  r.headers.set('x-render-ms', (performance.now() - t0).toFixed(2));
  return r;
}
const shortKey = (key: string) => key.replace(/^https?:\/\/[^/]+/, '');

/** Cache keys: every public page keys on contentVersion (any write), dueCount (a scheduled post became due: no write happens) and the build id. */
type Sig = { contentVersion: number; dueCount: number };
const sigPart = (s: Sig, buildId: string) => `cv=${s.contentVersion}&dc=${s.dueCount}&b=${encodeURIComponent(buildId)}`;
export const postKey = (origin: string, slug: string, version: number, s: Sig, buildId: string, c: CommentGate | null, siteKey: string) =>
  `${origin}/blog/${encodeURIComponent(slug)}?v=${version}&${sigPart(s, buildId)}&cm=${c ? `${+c.enabled}.${+c.closed}.${c.version}` : 'x'}&f=${encodeURIComponent(siteKey)}`;
export const indexKey = (origin: string, q: IndexQuery, s: Sig, buildId: string) =>
  `${origin}/blog?${q.tag ? `tag=${encodeURIComponent(q.tag)}&` : ''}page=${q.page}&${sigPart(s, buildId)}`;
export const feedKey = (origin: string, file: string, s: Sig, buildId: string) => `${origin}/${file}?${sigPart(s, buildId)}`;

export async function handlePost({ request, env, params, waitUntil }: Ctx): Promise<Response> {
  const t0 = performance.now();
  const slug = String(params.slug ?? '');
  if (!env.DB || !SLUG.test(slug)) return notFound(t0);
  const url = new URL(request.url);
  try {
    const shell = await getShell(env, request.url);
    if (!shell) return unavailable(t0);

    // Preview first: never reads or writes the cache.
    const tok = url.searchParams.get('preview');
    const target = tok ? await getPostMeta(env.DB, slug) : null;
    if (target && (await verifyPreviewToken(getPreviewSecret(env, url), target.id, tok))) {
      const p = await getPostPage(env.DB, slug, { preview: true });
      if (!p || p.id !== target.id) return notFound(t0, shell);
      return new Response(splice(shell.html, postPage(p, 'noindex,nofollow')), { headers: head({ ...policy(shell), 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'x-cache': 'BYPASS' }, t0) });
    }

    const now = Date.now();
    const gate = await getPostGate(env.DB, slug, now);
    if (!gate || !gate.live) return notFound(t0, shell);

    // The form needs both the widget key and its secret.
    const siteKey = env.TURNSTILE_SECRET ? (env.TURNSTILE_SITE_KEY ?? '') : '';
    const key = postKey(url.origin, slug, gate.version, gate, shell.buildId, gate.comments, siteKey);
    const hit = await cached(key, t0);
    if (hit) return hit;

    const p = await getPostPage(env.DB, slug, { now });
    if (!p) return notFound(t0, shell);
    let section: Section | null = null;
    let complete = true;
    if (gate.comments && p.kind === 'post') {
      try {
        const open = gate.comments.enabled && !gate.comments.closed;
        section = commentsSection({ ...(await listPublicComments(env.DB, p.id)), slug: p.slug, open, siteKey });
      } catch {
        // Serve the post without the section, and do not keep this copy.
        complete = false;
      }
    }
    const res = new Response(splice(shell.html, postPage(p, undefined, section)), { headers: head({ ...policy(shell), 'Cache-Control': complete ? POST_CC : 'no-store', 'x-cache': 'MISS', 'x-cache-key': shortKey(key) }, t0) });
    if (complete) waitUntil(caches_().put(new Request(key), res.clone()));
    return res;
  } catch {
    return unavailable(t0);
  }
}

/** Query params -> a normalised, bounded query (also the cache-key ingredients). */
export function parseIndexQuery(url: URL): IndexQuery {
  const n = Number(url.searchParams.get('page'));
  const page = Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 1;
  const tag = (url.searchParams.get('tag') ?? '').trim().slice(0, 50);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  return { page, tag, q };
}

export async function handleIndex({ request, env, waitUntil }: Ctx): Promise<Response> {
  const t0 = performance.now();
  if (!env.DB) return notFound(t0);
  const url = new URL(request.url);
  try {
    const shell = await getShell(env, request.url);
    if (!shell) return unavailable(t0);
    const query = parseIndexQuery(url);
    const now = Date.now();
    const list = (): Promise<Awaited<ReturnType<typeof listLive>>> => listLive(env.DB!, { page: query.page, perPage: PER_PAGE, tag: query.tag || undefined, q: query.q || undefined, now });
    // Search results are never cached (and never indexed).
    if (query.q) {
      const page: Page = indexPage(await list(), query);
      return new Response(splice(shell.html, page), { headers: head({ ...policy(shell), 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, follow' }, t0) });
    }
    const sig = await liveSignature(env.DB, now);
    const key = indexKey(url.origin, query, sig, shell.buildId);
    const hit = await cached(key, t0);
    if (hit) return hit;
    const data = await list();
    const res = new Response(splice(shell.html, indexPage(data, query)), { headers: head({ ...policy(shell), 'Cache-Control': data.items.length ? INDEX_CC : 'no-store', 'x-cache': 'MISS', 'x-cache-key': shortKey(key) }, t0) });
    // Empty pages (unknown tag, page past the end) are never stored: arbitrary query strings must not fill the cache.
    if (data.items.length || (!query.tag && query.page === 1)) waitUntil(caches_().put(new Request(key), res.clone()));
    return res;
  } catch {
    return unavailable(t0);
  }
}

const FEED_CC = 'public, max-age=0, s-maxage=300, stale-while-revalidate=600';

export async function handleRss({ request, env, waitUntil }: Ctx): Promise<Response> {
  const t0 = performance.now();
  const ct = 'application/rss+xml; charset=utf-8';
  if (!env.DB) return new Response(rssXml([], Date.now()), { headers: head({ 'Cache-Control': 'no-store' }, t0, ct) });
  const url = new URL(request.url);
  try {
    const now = Date.now();
    const shell = await getShell(env, request.url);
    const sig = await liveSignature(env.DB, now);
    const key = feedKey(url.origin, 'rss.xml', sig, shell?.buildId ?? '0');
    const hit = await cached(key, t0);
    if (hit) return hit;
    const res = new Response(rssXml(await feedItems(env.DB, { limit: 20, now }), now), { headers: head({ 'Cache-Control': FEED_CC, 'x-cache': 'MISS', 'x-cache-key': shortKey(key) }, t0, ct) });
    waitUntil(caches_().put(new Request(key), res.clone()));
    return res;
  } catch {
    return unavailable(t0);
  }
}

export async function handleSitemap({ request, env, waitUntil }: Ctx): Promise<Response> {
  const t0 = performance.now();
  const ct = 'application/xml; charset=utf-8';
  const url = new URL(request.url);
  if (!env.DB) return new Response(sitemapXml([]), { headers: head({ 'Cache-Control': 'no-store' }, t0, ct) });
  try {
    const now = Date.now();
    const shell = await getShell(env, request.url);
    const sig = await liveSignature(env.DB, now);
    const key = feedKey(url.origin, 'sitemap.xml', sig, shell?.buildId ?? '0');
    const hit = await cached(key, t0);
    if (hit) return hit;
    const res = new Response(sitemapXml(await sitemapItems(env.DB, now)), { headers: head({ 'Cache-Control': FEED_CC, 'x-cache': 'MISS', 'x-cache-key': shortKey(key) }, t0, ct) });
    waitUntil(caches_().put(new Request(key), res.clone()));
    return res;
  } catch {
    return unavailable(t0);
  }
}

/** JSON list for the home page. Empty on any problem: the home page must never see an error. */
export async function handleList({ env }: Pick<Ctx, 'env'>): Promise<Response> {
  const h = (cc: string) => ({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cc });
  if (!env.DB) return new Response('[]', { headers: h('no-store') });
  try {
    return new Response(JSON.stringify(await listPublished(env.DB, { limit: 20 })), { headers: h('public, max-age=0, s-maxage=60') });
  } catch {
    return new Response('[]', { headers: h('no-store') });
  }
}

const MEDIA_KEY = /^posts\/[a-z0-9-]+\/\d+\.(webp|png|jpe?g|avif|mp4|webm)$/;
const MIME: Record<string, string> = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', avif: 'image/avif', mp4: 'video/mp4', webm: 'video/webm' };

/** `bytes=a-b | a- | -n` against a known size. 'full' = malformed or multi-range (serve 200), 'bad' = unsatisfiable (416). */
export function parseRange(h: string | null, size: number): { offset: number; length: number } | 'full' | 'bad' {
  if (!h) return 'full';
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'full';
  let a: number, b: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (!Number.isSafeInteger(n)) return 'full';
    if (n === 0 || size === 0) return 'bad';
    a = Math.max(0, size - n);
    b = size - 1;
  } else {
    a = Number(m[1]);
    b = m[2] === '' ? size - 1 : Number(m[2]);
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return 'full';
    if (m[2] !== '' && b < a) return 'full';
    if (a >= size) return 'bad';
    b = Math.min(b, size - 1);
  }
  return { offset: a, length: b - a + 1 };
}

type R2Obj = { body: ReadableStream | null; size: number; httpMetadata?: { contentType?: string } };
type R2Video = { head(key: string): Promise<R2Obj | null>; get(key: string, o?: { range?: { offset: number; length: number } }): Promise<R2Obj | null> };

/** Videos: ranges, HEAD, never through the Cache API (large). Real R2 exposes head() and ranged get(). */
async function handleVideo(request: Request, env: Env, key: string, nf: () => Response): Promise<Response> {
  const bucket = env.ASSETS_BUCKET as unknown as R2Video;
  const head = request.method === 'HEAD';
  const meta = await bucket.head(key);
  if (!meta) return nf();
  const size = meta.size;
  const ext = key.slice(key.lastIndexOf('.') + 1);
  const base: Record<string, string> = { 'Content-Type': meta.httpMetadata?.contentType || MIME[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' };
  const r = parseRange(request.headers.get('range'), size);
  if (r === 'bad') return new Response(null, { status: 416, headers: { ...base, 'Content-Range': `bytes */${size}`, 'Content-Length': '0' } });
  const full = r === 'full';
  const h = full ? { ...base, 'Content-Length': String(size) } : { ...base, 'Content-Range': `bytes ${r.offset}-${r.offset + r.length - 1}/${size}`, 'Content-Length': String(r.length) };
  const status = full ? 200 : 206;
  if (head) return new Response(null, { status, headers: h });
  const o = await bucket.get(key, full ? undefined : { range: { offset: r.offset, length: r.length } });
  if (!o) return nf();
  return new Response(o.body, { status, headers: h });
}

export async function handleMedia({ request, env, params, waitUntil }: Ctx): Promise<Response> {
  const raw = params.path;
  const key = Array.isArray(raw) ? raw.join('/') : String(raw ?? '');
  const nf = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } });
  if (!env.ASSETS_BUCKET || !MEDIA_KEY.test(key)) return nf();
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } });
  if (/\.(mp4|webm)$/.test(key)) return handleVideo(request, env, key, nf);
  const ck = new Request(new URL(request.url).origin + '/media/' + key);
  const hit = await caches_().match(ck);
  if (hit) {
    const r = new Response(hit.body, hit);
    r.headers.set('x-cache', 'HIT');
    return r;
  }
  const obj = await env.ASSETS_BUCKET.get(key);
  if (!obj) return nf();
  const ext = key.slice(key.lastIndexOf('.') + 1);
  const res = new Response(obj.body, {
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'x-cache': 'MISS',
    },
  });
  waitUntil(caches_().put(ck, res.clone()));
  return res;
}
