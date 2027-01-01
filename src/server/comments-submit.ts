// POST /api/comments. Every failure refuses: a comment is stored only after Turnstile has accepted the request.
//
// Order: method, origin, content type; size; fields; one read of the post, switch and queue state; the day's salt and
// this visitor's counters; siteverify; then one transaction that re-checks everything while it writes.
// Nothing is written before Turnstile succeeds, except the day's salt.
import { LIMITS, TURNSTILE_ACTION } from './comments.ts';
import { countLinks, length, looksReserved, normalizeBody, normalizeName } from './comments-text.ts';
import { HttpError, err, json } from './http.ts';
import { LIVE } from './public.ts';
import { daySalt, dayOf, saltedHash, visitorNetwork } from './usage.ts';
import type { D1Like, Env } from './types.ts';

export const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const VERIFY_TIMEOUT_MS = 5000;
export const ACCEPTED = 'Thanks. Comments appear after Adnan approves them.';
const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const FIELDS = new Set(['slug', 'name', 'body', 'token', 'website', 'elapsed_ms']);

type Submission = { slug: string; name: string; body: string; token: string; spam: boolean };

/** Reads at most LIMITS.requestBytes bytes, whatever Content-Length claims. */
async function readSmall(request: Request): Promise<string> {
  const tooLarge = new HttpError(413, 'too_large', 'request body is too large');
  if (Number(request.headers.get('content-length') ?? 0) > LIMITS.requestBytes) throw tooLarge;
  const reader = request.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > LIMITS.requestBytes) {
      void reader.cancel().catch(() => {});
      throw tooLarge;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(await new Blob(chunks as BlobPart[]).arrayBuffer());
}

function validate(raw: string): Submission {
  const bad = (detail: string) => new HttpError(422, 'invalid', detail);
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw);
  } catch {
    throw bad('body must be a JSON object');
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw bad('body must be a JSON object');
  if (Object.keys(o).some((k) => !FIELDS.has(k))) throw bad('unknown field');
  const { slug, name, body, token, website, elapsed_ms: elapsed } = o;
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw bad('slug');
  if (typeof name !== 'string' || typeof body !== 'string') throw bad('name and comment are required');
  if (typeof token !== 'string' || token.length > LIMITS.token) throw bad('token');
  if (website !== undefined && typeof website !== 'string') throw bad('website');
  if (typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < 0) throw bad('elapsed_ms');
  const cleanName = normalizeName(name);
  const cleanBody = normalizeBody(body);
  if (!cleanName || length(cleanName) > LIMITS.name) throw bad(`name must be 1 to ${LIMITS.name} characters`);
  if (!cleanBody || length(cleanBody) > LIMITS.body) throw bad(`comment must be 1 to ${LIMITS.body} characters`);
  if (looksReserved(cleanName)) throw bad('that name is reserved, please use another');
  const spam = !!website || elapsed < LIMITS.minFillMs || countLinks(`${cleanName} ${cleanBody}`) >= LIMITS.links;
  return { slug, name: cleanName, body: cleanBody, token, spam };
}

type Verdict = 'ok' | 'failed' | 'unavailable';

async function verify(env: Env, url: URL, token: string, doFetch: typeof fetch, timeoutMs: number): Promise<Verdict> {
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const endpoint = local && env.TURNSTILE_VERIFY_URL ? env.TURNSTILE_VERIFY_URL : SITEVERIFY;
  if (!token) return 'failed';
  try {
    // The signal also covers reading the answer.
    const res = await doFetch(endpoint, { method: 'POST', body: new URLSearchParams({ secret: env.TURNSTILE_SECRET!, response: token }), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return 'unavailable';
    const r = (await res.json()) as { success?: unknown; hostname?: unknown; action?: unknown; 'error-codes'?: unknown };
    if (r.success !== true) {
      const codes = Array.isArray(r['error-codes']) ? (r['error-codes'] as unknown[]) : [];
      return codes.some((c) => c === 'invalid-input-secret' || c === 'missing-input-secret' || c === 'internal-error') ? 'unavailable' : 'failed';
    }
    return r.hostname === url.hostname && r.action === TURNSTILE_ACTION ? 'ok' : 'failed';
  } catch {
    return 'unavailable';
  }
}

type State = { id: number; open: number; pending: number; salt: string | null };

/** The post, both switches, the size of the review queue and today's salt, in one read. */
async function readState(db: D1Like, slug: string, now: number): Promise<State> {
  const r = await db
    .prepare(
      `SELECT p.id,
         (COALESCE(cs.closed,0)=0 AND COALESCE((SELECT value FROM site_meta WHERE key='comments_enabled'),'0')='1') AS open,
         (SELECT COUNT(*) FROM (SELECT 1 FROM comments WHERE status='pending' LIMIT ${LIMITS.pending})) AS pending,
         (SELECT salt FROM usage_salt WHERE day=?) AS salt
       FROM posts p LEFT JOIN post_comment_state cs ON cs.post_id=p.id WHERE p.slug=? AND p.kind='post' AND ${LIVE}`,
    )
    .bind(dayOf(now), slug, now)
    .first<State>();
  if (!r) throw new HttpError(404, 'not_found');
  if (!r.open) throw new HttpError(403, 'comments_closed');
  if (r.pending >= LIMITS.pending) throw new HttpError(503, 'paused');
  return r;
}

/** Counter keys. `wide` is the IPv6 /48 around the visitor's /64; IPv4 has none. */
type Visitor = { hour: string; day: string; wide: string | null };

async function visitorKeys(salt: string, ip: string, now: number): Promise<Visitor> {
  const net = visitorNetwork(ip);
  const site = net.includes(':') ? net.split(':').slice(0, 3).join(':') : null;
  const [hour, day, wide] = await Promise.all([saltedHash(salt, `comment-hour|${Math.floor(now / 3_600_000)}|${net}`), saltedHash(salt, `comment-day|${net}`), site === null ? null : saltedHash(salt, `comment-wide-day|${site}`)]);
  return { hour: `c:${hour}`, day: `c:${day}`, wide: wide && `c:${wide}` };
}

async function checkLimit(db: D1Like, v: Visitor, now: number): Promise<void> {
  const { results } = await db.prepare('SELECT visitor,n FROM usage_visitors WHERE day=? AND visitor IN (?,?,?)').bind(dayOf(now), v.hour, v.day, v.wide).all<{ visitor: string; n: number }>();
  if (results.some((r) => r.n >= (r.visitor === v.hour ? LIMITS.perHour : r.visitor === v.day ? LIMITS.perDay : LIMITS.perWideDay))) throw new HttpError(429, 'rate_limited');
}

/**
 * One transaction. The first statement is the gate: it counts the submission for this hour only if the post, the
 * switches, the queue and all limits still allow it. Everything after it is chained on changes(), so concurrent
 * requests cannot pass a limit. Returns false when the gate refused.
 */
async function store(db: D1Like, postId: number, s: Submission, v: Visitor, now: number): Promise<boolean> {
  const day = dayOf(now);
  const status = s.spam ? 'spam' : 'pending';
  const [gate] = await db.batch([
    db
      .prepare(
        `INSERT INTO usage_visitors (day,visitor,n) SELECT ?,?,1
         WHERE EXISTS (SELECT 1 FROM posts p LEFT JOIN post_comment_state cs ON cs.post_id=p.id WHERE p.id=? AND p.kind='post' AND ${LIVE} AND COALESCE(cs.closed,0)=0)
           AND (SELECT value FROM site_meta WHERE key='comments_enabled')='1'
           AND (SELECT COUNT(*) FROM (SELECT 1 FROM comments WHERE status='pending' LIMIT ${LIMITS.pending})) < ${LIMITS.pending}
           AND COALESCE((SELECT n FROM usage_visitors WHERE day=? AND visitor=?),0) < ${LIMITS.perDay}
           AND COALESCE((SELECT n FROM usage_visitors WHERE day=? AND visitor=?),0) < ${LIMITS.perWideDay}
         ON CONFLICT(day,visitor) DO UPDATE SET n=n+1 WHERE n < ${LIMITS.perHour} RETURNING n`,
      )
      .bind(day, v.hour, postId, now, day, v.day, day, v.wide),
    ...[v.day, v.wide].filter((k) => k !== null).map((k) => db.prepare('INSERT INTO usage_visitors (day,visitor,n) SELECT ?,?,1 WHERE changes() > 0 ON CONFLICT(day,visitor) DO UPDATE SET n=n+1').bind(day, k)),
    // A repeat of a stored comment is not stored again, and a full spam folder drops new spam. Both look accepted.
    db
      .prepare(
        `INSERT INTO comments (post_id,parent_id,author_kind,name,body,status,version,created_at)
         SELECT ?,NULL,'reader',?,?,?,1,? WHERE changes() > 0
           AND NOT EXISTS (SELECT 1 FROM comments WHERE post_id=? AND name=? AND body=?)
           AND (?<>'spam' OR (SELECT COUNT(*) FROM (SELECT 1 FROM comments WHERE status='spam' LIMIT ${LIMITS.spam})) < ${LIMITS.spam})`,
      )
      .bind(postId, s.name, s.body, status, now, postId, s.name, s.body, status),
  ]);
  return !!gate.results?.length;
}

export type SubmitOptions = { now?: number; fetch?: typeof fetch; timeoutMs?: number };

export async function handleComment(request: Request, env: Env, o: SubmitOptions = {}): Promise<Response> {
  const now = o.now ?? Date.now();
  try {
    const url = new URL(request.url);
    if (request.method !== 'POST') return new Response(JSON.stringify({ error: 'method_not_allowed' }), { status: 405, headers: { Allow: 'POST', 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
    if (request.headers.get('Origin') !== url.origin) return err(403, 'bad_origin');
    if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) return err(415, 'unsupported_media_type', 'use application/json');
    const s = validate(await readSmall(request));

    const db = env.DB;
    // No client address (never the case behind Cloudflare) means no way to limit: refuse.
    const ip = request.headers.get('CF-Connecting-IP');
    if (!db || !env.TURNSTILE_SITE_KEY || !env.TURNSTILE_SECRET || !ip) return err(503, 'unavailable');

    const state = await readState(db, s.slug, now);
    const salt = await daySalt(db, now, state.salt);
    if (!salt) return err(503, 'unavailable');
    const visitor = await visitorKeys(salt, ip, now);
    await checkLimit(db, visitor, now);

    const verdict = await verify(env, url, s.token, o.fetch ?? fetch, o.timeoutMs ?? VERIFY_TIMEOUT_MS);
    if (verdict === 'failed') return err(403, 'challenge_failed');
    if (verdict !== 'ok') return err(503, 'unavailable');

    if (!(await store(db, state.id, s, visitor, now))) {
      // Something changed while the challenge was checked: say what.
      await readState(db, s.slug, now);
      await checkLimit(db, visitor, now);
      return err(503, 'unavailable');
    }
    return json(202, { ok: true, message: ACCEPTED });
  } catch (e) {
    if (e instanceof HttpError) return err(e.status, e.code, e.detail);
    console.error('comment failed', e instanceof Error ? e.message : e);
    return err(503, 'unavailable');
  }
}
