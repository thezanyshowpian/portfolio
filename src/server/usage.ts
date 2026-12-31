// Per-visitor AI limit and the usage counters behind the dashboard.
//
// Rules for the caller (the /api/predict handler):
//  - Never fail a request because of D1: binding missing, query error, missing table, slow D1 => allow (the global
//    DAILY_CAP still applies). Neither function throws.
//  - Call checkVisitor only right before the model is actually called: not for refused taglines, cache hits or a
//    request already stopped by the global cap. allowed=false means: do not call the model.
//  - A visitor already over the limit causes no write at all (D1 free tier write budget).
//  - Call recordPredict once after each model call, with what happened. It is safe to hand it to waitUntil.
//  - Raw IPs are never stored. The visitor key is an HMAC of the client IP (request header CF-Connecting-IP, IPv6
//    cut to its /64) with a random salt per UTC day kept in D1; rows are purged within 2 days (by the first call of
//    the next day and by the nightly backup Worker).
//
// Write budget (D1 free tier: 100,000 rows written per day, shared with everything else). Per counted call:
// visitor row 1 + daily row 1 (checkVisitor) + daily row 1 (recordPredict) = 3. Both counters stop writing at a
// global daily ceiling, so whatever the traffic (many IPs, many data centres) a day costs at most
// 2*CHECK_CEILING + RECORD_CEILING writes + CHECK_CEILING purge deletes + a few salt/daily rows = about 12,000.
// Past CHECK_CEILING new calls are allowed without being counted (visitors already at the limit stay refused).
import type { D1Like } from './types.ts';

/**
 * What one model call ended as. The first three are PredictOk['source'] (a 200 answer); the rest are the handler's
 * error codes for a call that was made and failed: its own timeout, Workers AI 3036 (daily allocation used up),
 * 3040 (capacity), and anything else.
 */
export type PredictOutcome = 'model' | 'mixed' | 'fallback' | 'upstream_timeout' | 'daily_cap' | 'busy' | 'upstream';
export const OUTCOMES: readonly PredictOutcome[] = ['model', 'mixed', 'fallback', 'upstream_timeout', 'daily_cap', 'busy', 'upstream'];

export type VisitorCheck = {
  allowed: boolean;
  /** Calls this visitor has left today after this one; null when unknown (no D1, error, timeout, over the ceiling). */
  remaining: number | null;
};

/**
 * Model calls one visitor may cause per UTC day. A page load makes at most 40 (src/lm/cloud.ts), so this is three
 * full sessions, leaves room for people sharing one address (campus, office), and is about a tenth of DAILY_CAP.
 */
export const VISITOR_DAILY_LIMIT = 120;
export const CHECK_CEILING = 3000;
export const RECORD_CEILING = 3000;
export const D1_TIMEOUT_MS = 600;
const KEEP_DAILY_DAYS = 30;

export const dayOf = (now: number): number => Math.floor(now / 86_400_000);

const UNKNOWN: VisitorCheck = { allowed: true, remaining: null };

/** Resolves to `fallback` when the work fails or takes too long. A late rejection is swallowed. */
async function bounded<T>(work: () => Promise<T>, fallback: T, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = Promise.resolve().then(work).catch(() => fallback);
  try {
    return await Promise.race([run, new Promise<T>((ok) => (timer = setTimeout(() => ok(fallback), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** IPv4 as is; IPv6 cut to the first four groups, since one client usually holds a whole /64. */
export function visitorNetwork(ip: string): string {
  const s = ip.trim().toLowerCase().split('%')[0];
  if (!s.includes(':')) return s;
  const v4 = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) return v4[1];
  const [head, tail] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}

const hex = (b: ArrayBuffer | Uint8Array): string => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

/** HMAC-SHA256 of `message` under the day's salt, 32 hex characters. Give every use its own message prefix. */
export async function saltedHash(salt: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(message))).slice(0, 32);
}

/** Drops salts and visitor rows of earlier days (nothing reads them after midnight UTC), and daily counters older than 30 days. Throws on D1 errors. */
export async function purgeUsage(db: D1Like, now: number): Promise<void> {
  const day = dayOf(now);
  await db.batch([
    db.prepare('DELETE FROM usage_visitors WHERE day < ?').bind(day),
    db.prepare('DELETE FROM usage_salt WHERE day < ?').bind(day),
    db.prepare('DELETE FROM usage_daily WHERE day < ?').bind(day - KEEP_DAILY_DAYS),
  ]);
}

/**
 * Today's salt. `known` is the value the caller already read. When there is none, it is created and the rows of earlier
 * days are purged, so whichever feature needs the salt first also does the purge. Throws on D1 errors.
 */
export async function daySalt(db: D1Like, now: number, known?: string | null): Promise<string | null> {
  if (known) return known;
  const day = dayOf(now);
  // INSERT OR IGNORE then SELECT: concurrent first calls end up with the same salt.
  await db.prepare('INSERT OR IGNORE INTO usage_salt (day,salt) VALUES (?,?)').bind(day, hex(crypto.getRandomValues(new Uint8Array(32)))).run();
  const salt = (await db.prepare('SELECT salt FROM usage_salt WHERE day=?').bind(day).first<{ salt: string }>())?.salt;
  if (!salt) return null;
  await purgeUsage(db, now);
  return salt;
}

async function check(db: D1Like, ip: string, now: number): Promise<VisitorCheck> {
  const day = dayOf(now);
  const head = await db
    .prepare('SELECT (SELECT salt FROM usage_salt WHERE day=?) AS salt, (SELECT checks FROM usage_daily WHERE day=?) AS checks')
    .bind(day, day)
    .first<{ salt: string | null; checks: number | null }>();
  const salt = await daySalt(db, now, head?.salt);
  if (!salt) return UNKNOWN;
  const visitor = await saltedHash(salt, visitorNetwork(ip));
  const used = () => db.prepare('SELECT n FROM usage_visitors WHERE day=? AND visitor=?').bind(day, visitor).first<{ n: number }>();
  const verdict = async (): Promise<VisitorCheck> => (((await used())?.n ?? 0) >= VISITOR_DAILY_LIMIT ? { allowed: false, remaining: 0 } : UNKNOWN);
  if ((head?.checks ?? 0) >= CHECK_CEILING) return verdict();
  // One transaction. The visitor upsert changes nothing at the limit or the ceiling, and the daily counter moves only
  // if it did change something.
  const [hit] = await db.batch([
    db
      .prepare(
        `INSERT INTO usage_visitors (day,visitor,n) SELECT ?,?,1 WHERE COALESCE((SELECT checks FROM usage_daily WHERE day=?),0) < ?
         ON CONFLICT(day,visitor) DO UPDATE SET n=n+1 WHERE n < ? RETURNING n`,
      )
      .bind(day, visitor, day, CHECK_CEILING, VISITOR_DAILY_LIMIT),
    db.prepare('INSERT INTO usage_daily (day,checks) SELECT ?,1 WHERE changes() > 0 ON CONFLICT(day) DO UPDATE SET checks=checks+1').bind(day),
  ]);
  const n = (hit.results?.[0] as { n: number } | undefined)?.n;
  return n === undefined ? verdict() : { allowed: true, remaining: Math.max(0, VISITOR_DAILY_LIMIT - n) };
}

export async function checkVisitor(db: D1Like | undefined, request: Request, now: number, timeoutMs = D1_TIMEOUT_MS): Promise<VisitorCheck> {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!db || !ip) return UNKNOWN;
  return bounded(() => check(db, ip, now), UNKNOWN, timeoutMs);
}

export async function recordPredict(db: D1Like | undefined, outcome: PredictOutcome, now: number, timeoutMs = D1_TIMEOUT_MS): Promise<void> {
  if (!db || !OUTCOMES.includes(outcome)) return; // the column name below comes from this fixed list only
  await bounded(
    async () => {
      await db
        .prepare(`INSERT INTO usage_daily (day,${outcome}) VALUES (?,1) ON CONFLICT(day) DO UPDATE SET ${outcome}=${outcome}+1 WHERE ${OUTCOMES.join('+')} < ?`)
        .bind(dayOf(now), RECORD_CEILING)
        .run();
    },
    undefined,
    timeoutMs,
  );
}
