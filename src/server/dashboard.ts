// Numbers for the admin Dashboard tab. Every section is read on its own, so that a missing table (another feature not
// migrated yet) or a failed query blanks one card and not the page.
import { LIVE } from './public.ts';
import { OUTCOMES, RECORD_CEILING, VISITOR_DAILY_LIMIT, dayOf } from './usage.ts';
import type { D1Like, Env } from './types.ts';

export const AI_DAYS = 14;
export const STALE_BACKUP_MS = 48 * 3600_000;
const DEFAULT_CAP = 1100; // the same default as src/lm/predict.ts

export type RunSummary = { id: number; name: string; source: string; status: string; started_at: number; finished_at: number | null; parts: number; rows: number; bytes: number; consistent: number; error: string | null };
export const RUN_COLS = 'id,name,source,status,started_at,finished_at,parts,rows,bytes,consistent,error';

export type Overview = {
  now: number;
  posts: { draft: number; scheduled: number; published: number; trashed: number; next: { id: number; title: string; publish_at: number } | null } | null;
  /** null = the documents feature has no table yet. */
  documents: { total: number; enabled: number } | null;
  storage: { media_bytes: number | null; media_files: number | null; db_bytes: number | null; backup_bytes: number | null };
  /** count_ceiling: the daily counters stop there. */
  ai: { today: number; count_ceiling: number; cap: number; enabled: boolean; visitor_limit: number; days: { day: string; calls: number; answered: number }[] } | null;
  /** null = the comment tables are not there yet. */
  comments: { pending: number; approved: number } | null;
  audit: { id: number; action: string; entity: string; summary: string; actor: string; at: number }[] | null;
  backup: { r2: boolean; ready: boolean; last: RunSummary | null; last_ok: RunSummary | null; stale: boolean; runs: RunSummary[] };
};

const attempt = async <T>(f: () => Promise<T>): Promise<T | null> => {
  try {
    return await f();
  } catch {
    return null;
  }
};

export async function overview(db: D1Like, env: Env, now: number): Promise<Overview> {
  const posts = attempt(async () => {
    const c = await db
      .prepare(
        `SELECT COALESCE(SUM(p.deleted_at IS NOT NULL),0) AS trashed,
           COALESCE(SUM(${LIVE}),0) AS published,
           COALESCE(SUM(p.deleted_at IS NULL AND p.status='draft'),0) AS draft,
           COALESCE(SUM(p.deleted_at IS NULL AND p.status='scheduled' AND p.publish_at>?),0) AS scheduled
         FROM posts p`,
      )
      .bind(now, now)
      .first<{ trashed: number; published: number; draft: number; scheduled: number }>();
    const next = await db
      .prepare("SELECT id,title,publish_at FROM posts WHERE deleted_at IS NULL AND status='scheduled' AND publish_at>? ORDER BY publish_at, id LIMIT 1")
      .bind(now)
      .first<{ id: number; title: string; publish_at: number }>();
    return { ...c!, next };
  });
  const documents = attempt(async () => {
    const r = await db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(enabled=1),0) AS enabled FROM docs').first<{ total: number; enabled: number }>();
    return r!;
  });
  const media = attempt(async () => (await db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(bytes),0) AS b FROM assets').first<{ n: number; b: number }>())!);
  // D1 reports the database size with every result; the local test double does not.
  const dbBytes = attempt(async () => ((await db.prepare('SELECT 1').all()) as { meta?: { size_after?: number } }).meta?.size_after ?? null);
  const ai = attempt(async () => {
    const today = dayOf(now);
    const { results } = await db
      .prepare(`SELECT day, ${OUTCOMES.join('+')} AS calls, model+mixed+fallback AS answered FROM usage_daily WHERE day>? ORDER BY day`)
      .bind(today - AI_DAYS)
      .all<{ day: number; calls: number; answered: number }>();
    const days = Array.from({ length: AI_DAYS }, (_, i) => {
      const day = today - AI_DAYS + 1 + i;
      const r = results.find((x) => x.day === day);
      return { day: new Date(day * 86_400_000).toISOString().slice(0, 10), calls: r?.calls ?? 0, answered: r?.answered ?? 0 };
    });
    const cap = Number(env.DAILY_CAP);
    return { today: days[AI_DAYS - 1].calls, count_ceiling: RECORD_CEILING, cap: env.DAILY_CAP && Number.isFinite(cap) ? cap : DEFAULT_CAP, enabled: env.PREDICT_ENABLED === '1', visitor_limit: VISITOR_DAILY_LIMIT, days };
  });
  const comments = attempt(async () => (await db.prepare("SELECT COALESCE(SUM(status='pending'),0) AS pending, COALESCE(SUM(status='approved'),0) AS approved FROM comments WHERE status IN ('pending','approved')").first<{ pending: number; approved: number }>())!);
  const audit = attempt(async () => (await db.prepare('SELECT id,action,entity,summary,actor,at FROM audit ORDER BY id DESC LIMIT 10').all<NonNullable<Overview['audit']>[number]>()).results);
  const runs = attempt(async () => (await db.prepare(`SELECT ${RUN_COLS} FROM backup_runs WHERE status<>'pruned' ORDER BY id DESC LIMIT 40`).all<RunSummary>()).results);
  const lastOk = attempt(async () => db.prepare(`SELECT ${RUN_COLS} FROM backup_runs WHERE status='ok' ORDER BY finished_at DESC, id DESC LIMIT 1`).first<RunSummary>());
  const kept = attempt(async () => (await db.prepare("SELECT COALESCE(SUM(bytes),0) AS b FROM backup_runs WHERE status='ok'").first<{ b: number }>())!.b);

  const [p, d, m, size, a, au, r, ok, bk, co] = await Promise.all([posts, documents, media, dbBytes, ai, audit, runs, lastOk, kept, comments]);
  return {
    now,
    posts: p,
    documents: d,
    storage: { media_bytes: m?.b ?? null, media_files: m?.n ?? null, db_bytes: size, backup_bytes: bk },
    ai: a,
    comments: co,
    audit: au,
    backup: { r2: !!env.ASSETS_BUCKET, ready: r !== null, last: r?.[0] ?? null, last_ok: ok, stale: !ok || now - (ok.finished_at ?? 0) > STALE_BACKUP_MS, runs: r ?? [] },
  };
}
