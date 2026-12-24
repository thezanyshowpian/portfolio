// X (Twitter) oEmbed proxy for the editor: GET /api/admin/oembed?url=<x status url>. Spec blog.md section 10.4.
// Same-origin, behind Access (the router in admin.ts dispatches here after authentication), SSRF-safe: the upstream URL is
// built from the parsed user/id only and points at one fixed host.
export type XOembed = { html: string; author_name?: string; author_url?: string; url?: string };

const UPSTREAM = 'https://publish.x.com/oembed';
const HOSTS = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const MAX_BODY = 100 * 1024;
const TIMEOUT_MS = 6000;
const CAP_HTML = 20_000;
const CAP_OTHER = 500;

/** `https?://(www.|mobile.)?(x|twitter).com/<user>/status/<id>` (optional trailing slash; query and hash ignored) -> canonical parts, else null. */
export function xStatusRef(raw: string): { user: string; id: string; url: string } | null {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!HOSTS.has(u.hostname.toLowerCase()) || u.username || u.password || u.port) return null;
  const m = u.pathname.match(/^\/(\w{1,15})\/status\/(\d{1,25})\/?$/);
  return m ? { user: m[1], id: m[2], url: `https://x.com/${m[1]}/status/${m[2]}` } : null;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const upstreamFail = () => json(502, { error: 'x_upstream' });

/** Reads at most `max` bytes; null when the body is bigger. */
async function readCapped(r: Response, max: number): Promise<string | null> {
  const len = Number(r.headers.get('content-length'));
  if (Number.isFinite(len) && len > max) return null;
  if (!r.body) return '';
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

export async function handleOembed(url: URL, fetchImpl: typeof fetch = fetch): Promise<Response> {
  const ref = xStatusRef(url.searchParams.get('url') ?? '');
  if (!ref) return json(400, { error: 'invalid', detail: 'url must be https://x.com/<user>/status/<id> (twitter.com also works)' });
  const up = `${UPSTREAM}?omit_script=1&dnt=true&url=${encodeURIComponent(ref.url)}`;
  let r: Response;
  try {
    r = await fetchImpl(up, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return upstreamFail();
  }
  if (r.status === 404 || r.status === 403) return json(404, { error: 'x_unavailable' });
  if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400) || r.status < 200 || r.status >= 300) return upstreamFail();
  let text: string | null;
  try {
    text = await readCapped(r, MAX_BODY);
  } catch {
    return upstreamFail();
  }
  if (text === null) return upstreamFail();
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return upstreamFail();
  }
  if (!j || typeof j !== 'object' || Array.isArray(j) || typeof (j as { html?: unknown }).html !== 'string') return upstreamFail();
  const o = j as Record<string, unknown>;
  const s = (v: unknown, cap: number) => (typeof v === 'string' ? v.slice(0, cap) : '');
  return json(200, { html: s(o.html, CAP_HTML), author_name: s(o.author_name, CAP_OTHER), author_url: s(o.author_url, CAP_OTHER), url: ref.url });
}
