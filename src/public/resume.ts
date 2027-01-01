// GET /resume.pdf: the version uploaded in the admin, else the file bundled with the site. Whatever goes wrong (no D1, no
// R2, migration 0010 missing, an error, a slow answer) the bundled file is served.
import { PDF_CSP, currentFile } from '../server/resume.ts';
import type { Env } from './env.ts';
import { parseRange } from './handlers.ts';

/** Longest the lookup and the first byte from R2 may take together. */
export const RESUME_BUDGET_MS = 1500;

// no-cache: the browser asks every time, so that an upload shows on the next load.
const HEADERS = { 'Content-Type': 'application/pdf', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': PDF_CSP };

const same = (list: string | null, etag: string) => !!list && list.split(',').some((t) => t.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''));

type R2Ranged = { get(key: string, o?: { range?: { offset: number; length: number } }): Promise<{ body: ReadableStream; size: number } | null> };

/** null = serve the bundled file. */
async function uploaded(request: Request, env: Env): Promise<Response | null> {
  const bucket = env.ASSETS_BUCKET;
  if (!env.DB || !bucket) return null;
  const file = await currentFile(env.DB);
  if (!file) return null;
  // The key is random per upload, so a copy of another version, or of the bundled file, never matches.
  const etag = `"${file.r2_key.replace(/^.*\/|\.pdf$/g, '')}"`;
  const headers: Record<string, string> = { ...HEADERS, ETag: etag, 'Accept-Ranges': 'bytes' };
  if (same(request.headers.get('If-None-Match'), etag)) return new Response(null, { status: 304, headers });
  if (request.method === 'HEAD') {
    const o = await bucket.head(file.r2_key);
    return o && new Response(null, { headers: { ...headers, 'Content-Length': String(o.size) } });
  }
  const ifRange = request.headers.get('If-Range');
  const range = ifRange && ifRange !== etag ? 'full' : parseRange(request.headers.get('Range'), file.bytes);
  if (range === 'bad') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${file.bytes}` } });
  const o = await (bucket as unknown as R2Ranged).get(file.r2_key, range === 'full' ? undefined : { range });
  if (!o) return null;
  if (range === 'full') return new Response(o.body, { headers: { ...headers, 'Content-Length': String(o.size) } });
  return new Response(o.body, { status: 206, headers: { ...headers, 'Content-Length': String(range.length), 'Content-Range': `bytes ${range.offset}-${range.offset + range.length - 1}/${file.bytes}` } });
}

async function bundled(request: Request, env: Env): Promise<Response> {
  // Without the visitor's query string and conditional headers.
  const res = await env.ASSETS!.fetch(new URL('/resume.pdf', request.url).toString());
  if (res.status !== 200) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  const headers = new Headers(HEADERS);
  for (const k of ['ETag', 'Content-Length']) {
    const v = res.headers.get(k);
    if (v) headers.set(k, v);
  }
  const etag = res.headers.get('ETag');
  const fresh = !!etag && same(request.headers.get('If-None-Match'), etag);
  if (!fresh && request.method !== 'HEAD') return new Response(res.body, { headers });
  void res.body?.cancel().catch(() => {});
  if (fresh) headers.delete('Content-Length');
  return new Response(null, { status: fresh ? 304 : 200, headers });
}

export async function handleResume({ request, env }: { request: Request; env: Env }, budgetMs = RESUME_BUDGET_MS): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8' } });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let late = false;
  const found = uploaded(request, env).catch((e) => {
    console.warn('resume: serving the bundled file:', String((e as Error)?.message ?? e));
    return null;
  });
  void found.then((r) => (late ? r?.body?.cancel() : undefined)).catch(() => {});
  const res = await Promise.race([found, new Promise<null>((ok) => (timer = setTimeout(() => ((late = true), ok(null)), budgetMs)))]);
  clearTimeout(timer);
  return res ?? bundled(request, env);
}
