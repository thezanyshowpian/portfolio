// Public blog handlers. Functions under functions/ are thin adapters around these.
import { cacheKey, getContentVersion, getPostMeta, getPreviewSecret, getPublicPost, indexCacheKey, isLive, listPublished, verifyPreviewToken } from '../server/index.ts';
import type { Ctx, Env } from './env.ts';
import { indexPage, postPage, splice, type Page } from './render.ts';
import { getShell } from './shell.ts';

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const HTML_CT = 'text/html; charset=utf-8';
export const POST_CC = 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800';
export const INDEX_CC = 'public, max-age=0, s-maxage=60, stale-while-revalidate=300';
const caches_ = (): Cache => (globalThis as unknown as { caches: { default: Cache } }).caches.default;

/** Always fresh headers: never copied from the ASSETS response (the shell carries X-Robots-Tag noindex). */
function head(extra: Record<string, string>, t0: number): Headers {
  const h = new Headers({ 'Content-Type': HTML_CT, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', ...extra });
  h.set('x-render-ms', (performance.now() - t0).toFixed(2));
  return h;
}
const notFound = (t0: number, shellHtml?: string): Response => {
  const body = shellHtml
    ? splice(shellHtml, { title: `Not found · Md Adnan Khalid`, desc: 'Page not found', canonical: '', ogImage: '', ogAlt: '', robots: 'noindex', body: '<section class="blog-index"><h1>Not found</h1><p class="blog-empty">That post does not exist. <a href="/blog">All posts</a></p></section>' })
    : 'Not found';
  return new Response(body, { status: 404, headers: head({ 'Cache-Control': 'no-store', ...(shellHtml ? {} : { 'Content-Type': 'text/plain; charset=utf-8' }) }, t0) });
};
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
    if (tok && (await verifyPreviewToken(getPreviewSecret(env, url), slug, tok))) {
      const p = await getPublicPost(env.DB, slug, { preview: true });
      if (!p) return notFound(t0, shell.html);
      const body = splice(shell.html, postPage(p, 'noindex,nofollow'));
      return new Response(body, { headers: head({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'x-cache': 'BYPASS' }, t0) });
    }

    const meta = await getPostMeta(env.DB, slug);
    if (!meta || !isLive(meta, Date.now())) return notFound(t0, shell.html);

    const key = cacheKey(url.origin, slug, meta.version, shell.buildId);
    const hit = await cached(key, t0);
    if (hit) return hit;

    const p = await getPublicPost(env.DB, slug);
    if (!p) return notFound(t0, shell.html);
    const res = new Response(splice(shell.html, postPage(p)), { headers: head({ 'Cache-Control': POST_CC, 'x-cache': 'MISS', 'x-cache-key': shortKey(key) }, t0) });
    waitUntil(caches_().put(new Request(key), res.clone()));
    return res;
  } catch {
    return unavailable(t0);
  }
}

export async function handleIndex({ request, env, waitUntil }: Ctx): Promise<Response> {
  const t0 = performance.now();
  if (!env.DB) return notFound(t0);
  const url = new URL(request.url);
  try {
    const shell = await getShell(env, request.url);
    if (!shell) return unavailable(t0);
    const key = indexCacheKey(url.origin, await getContentVersion(env.DB), shell.buildId);
    const hit = await cached(key, t0);
    if (hit) return hit;
    const page: Page = indexPage(await listPublished(env.DB, { limit: 50 }));
    const res = new Response(splice(shell.html, page), { headers: head({ 'Cache-Control': INDEX_CC, 'x-cache': 'MISS', 'x-cache-key': shortKey(key) }, t0) });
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

const MEDIA_KEY = /^posts\/[a-z0-9-]+\/\d+\.(webp|png|jpe?g|avif)$/;
const MIME: Record<string, string> = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', avif: 'image/avif' };

export async function handleMedia({ request, env, params, waitUntil }: Ctx): Promise<Response> {
  const raw = params.path;
  const key = Array.isArray(raw) ? raw.join('/') : String(raw ?? '');
  const nf = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } });
  if (!env.ASSETS_BUCKET || !MEDIA_KEY.test(key)) return nf();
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
