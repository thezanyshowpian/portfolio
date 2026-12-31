// GET / : the static page, with the sections edited in the admin spliced in. Whatever goes wrong (no DB, an error, a slow
// D1, a page without markers) the visitor gets the last edited page this isolate made, or else the untouched static page.
import { getShell } from '../public/shell.ts';
import { siteOverrides, siteState } from './content-db.ts';
import { spliceHome } from './content-render.ts';
import type { Env } from './types.ts';

/**
 * Total time all D1 calls of one page view may take. A D1 read takes about 60 ms on the live site and 420 ms on a cold
 * start; at 500 ms some visitors got the original page instead of the edited one. Only a D1 that hangs costs this long.
 */
export const D1_BUDGET_MS = 1500;

export type HomeCtx = { request: Request; env: Env; waitUntil(p: Promise<unknown>): void };
type Static = { html: string; headers: Headers; buildId: string };

// The deployment, and so the static page, never changes within an isolate.
let page: Promise<Static> | null = null;
/** Last spliced page of this isolate. The Cache API may do nothing on *.pages.dev (Cloudflare documents it for custom domains), and this still saves the work. */
let last: { key: string; version: number; body: Uint8Array } | null = null;

/** The static home page as built, without the caller's conditional headers (a 304 has no body to splice). */
export function staticHome(env: Env, url: string): Promise<Static> {
  const p = (page ??= (async () => {
    const [res, shell] = await Promise.all([env.ASSETS!.fetch(new URL('/', url).toString()), getShell(env, url)]);
    if (res.status !== 200 || !shell) throw new Error('static page unavailable');
    return { html: await res.text(), headers: res.headers, buildId: shell.buildId };
  })());
  p.catch(() => page === p && (page = null)); // only a success is kept
  return p;
}
/** Tests only: forget everything kept between requests. */
export const resetHome = () => void (page = last = null);

function pageHeaders(from: Headers, etag: string, cache: string, t0: number): Headers {
  const h = new Headers(from);
  for (const k of ['etag', 'last-modified', 'content-length', 'content-encoding', 'transfer-encoding', 'age', 'date', 'cf-cache-status']) h.delete(k);
  h.set('ETag', etag);
  h.set('x-cache', cache);
  h.set('x-render-ms', (performance.now() - t0).toFixed(2));
  return h;
}

const matches = (inm: string | null, etag: string) => !!inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''));

export async function handleHome({ request, env, waitUntil }: HomeCtx): Promise<Response> {
  const t0 = performance.now();
  const original = () => env.ASSETS!.fetch(request);
  if (!env.DB || (request.method !== 'GET' && request.method !== 'HEAD')) return original();

  const answer = (st: Static, version: number, body: Uint8Array | null, cache: string): Response => {
    const etag = `W/"c${version}-${st.buildId}"`;
    const headers = pageHeaders(st.headers, etag, cache, t0);
    if (matches(request.headers.get('If-None-Match'), etag)) return new Response(null, { status: 304, headers });
    return new Response(request.method === 'HEAD' ? null : (body as BodyInit | null), { headers });
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error('D1 too slow')), D1_BUDGET_MS)));
  late.catch(() => {});
  const inTime = <T>(p: Promise<T>): Promise<T> => (p.catch(() => {}), Promise.race([p, late]));
  try {
    const state = await inTime(siteState(env.DB));
    if (!state.edited) {
      last = null; // after a reset the edited text must not come back
      return await original();
    }

    const st = await staticHome(env, request.url);
    const keyFor = (version: number) => `${new URL(request.url).origin}/?sv=${version}&b=${encodeURIComponent(st.buildId)}`;
    const key = keyFor(state.version);
    if (last?.key === key) return answer(st, state.version, last.body, 'MEM');

    const store = (globalThis as unknown as { caches?: { default: Cache } }).caches?.default;
    const hit = await store?.match(new Request(key));
    if (hit) {
      last = { key, version: state.version, body: new Uint8Array(await hit.arrayBuffer()) };
      return answer(st, state.version, last.body, 'HIT');
    }
    const { version, overrides } = await inTime(siteOverrides(env.DB));
    const body = new TextEncoder().encode(spliceHome(st.html, overrides));
    last = { key: keyFor(version), version, body };
    if (store) waitUntil(store.put(new Request(last.key), new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 's-maxage=86400' } })).catch(() => {}));
    return answer(st, version, body, 'MISS');
  } catch (e) {
    console.warn('home: D1 failed:', String((e as Error)?.message ?? e));
    // The last edited page is a better answer than the original one, when this isolate has it.
    if (last && page) {
      const st = await page.catch(() => null);
      if (st) return answer(st, last.version, last.body, 'STALE');
    }
    return original();
  } finally {
    clearTimeout(timer);
  }
}
