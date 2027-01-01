// The résumé: uploaded versions (D1 table resume_versions, files in R2) and which one is live. Used by the admin routes
// (routes/resume.ts) and by the public /resume.pdf (src/public/resume.ts).
import { HttpError } from './http.ts';
import type { D1Like, R2Like } from './types.ts';

export const MAX_RESUME = 5 * 1024 * 1024;
/** What a multipart request may add around the file. */
export const MULTIPART_SLACK = 64 * 1024;
/** Old versions may hold private details: this prefix must never be served by a public route (/media/ takes posts/ only). */
export const RESUME_PREFIX = 'resume/';
/** A PDF gets no other directive: default-src or object-src would stop the browsers' built-in viewers. */
export const PDF_CSP = "frame-ancestors 'self'";

export type ResumeVersion = { id: number; original_name: string; bytes: number; uploaded_at: number; uploaded_by: string };
export type ResumeState = { ready: boolean; r2: boolean; max_bytes: number; current: number | null; versions: ResumeVersion[] };
export type ResumeFile = { r2_key: string; bytes: number };

const CURRENT = `(SELECT CAST(value AS INTEGER) FROM site_meta WHERE key='resume_current')`;
const missingTable = (e: unknown) => /no such table/i.test(String((e as Error)?.message ?? e));

/** Runs a D1 write or read for the admin: an unmigrated database answers 503 not_ready, any other failure 503 db_unavailable. */
async function d1<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    if (missingTable(e)) throw new HttpError(503, 'not_ready', 'migration 0010 has not been applied yet');
    console.error('resume: D1 failed', e instanceof Error ? e.message : e);
    throw new HttpError(503, 'db_unavailable');
  }
}

/** The uploaded file that is live, or null for the bundled one. Throws when D1 or the table is not there. */
export const currentFile = (db: D1Like): Promise<ResumeFile | null> => db.prepare(`SELECT r2_key,bytes FROM resume_versions WHERE id=${CURRENT}`).first<ResumeFile>();

export async function resumeState(db: D1Like, bucket: R2Like | undefined): Promise<ResumeState> {
  const state = (ready: boolean, rows: (ResumeVersion & { live: number })[]): ResumeState => ({
    ready, r2: !!bucket, max_bytes: MAX_RESUME, current: rows.find((r) => r.live)?.id ?? null, versions: rows.map(({ live: _, ...v }) => v),
  });
  try {
    return state(true, await d1(async () => (await db.prepare(`SELECT id,original_name,bytes,uploaded_at,uploaded_by,COALESCE(id=${CURRENT},0) AS live FROM resume_versions ORDER BY id DESC`).all<ResumeVersion & { live: number }>()).results));
  } catch (e) {
    if (e instanceof HttpError && e.code === 'not_ready') return state(false, []);
    throw e;
  }
}

const needBucket = (bucket: R2Like | undefined): R2Like => {
  if (!bucket) throw new HttpError(503, 'r2_unavailable');
  return bucket;
};
const audit = (db: D1Like, action: string, id: number | null, summary: string, actor: string, now: number) =>
  db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES (?,'resume',?,?,?,?)`).bind(action, id, summary, actor, now);
const SET_CURRENT = `INSERT INTO site_meta (key,value) VALUES ('resume_current',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`;

/** File name for display: the last path part, without control or direction characters. */
const displayName = (name: string): string => (name.split(/[\\/]/).pop() ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 200) || 'resume.pdf';

/** Stores a new version and makes it the live one. */
export async function uploadResume(db: D1Like, r2: R2Like | undefined, file: File, actor: string, now: number): Promise<void> {
  const bucket = needBucket(r2);
  if (file.size > MAX_RESUME) throw new HttpError(413, 'too_large', 'the file is over 5 MB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (new TextDecoder('latin1').decode(bytes.subarray(0, 5)) !== '%PDF-') throw new HttpError(422, 'not_pdf', 'the file is not a PDF');
  await d1(() => db.prepare('SELECT id FROM resume_versions LIMIT 1').first());
  // A random key: never reused (ids can be, after a database restore) and part of the ETag of /resume.pdf.
  const key = `${RESUME_PREFIX}${crypto.randomUUID()}.pdf`;
  const name = displayName(file.name);
  try {
    await bucket.put(key, bytes.buffer as ArrayBuffer, { httpMetadata: { contentType: 'application/pdf' } });
  } catch {
    throw new HttpError(503, 'r2_unavailable');
  }
  try {
    await db.batch([
      db.prepare('INSERT INTO resume_versions (r2_key,original_name,bytes,uploaded_at,uploaded_by) VALUES (?,?,?,?,?)').bind(key, name, bytes.length, now, actor),
      db.prepare(`INSERT INTO site_meta (key,value) SELECT 'resume_current',CAST(id AS TEXT) FROM resume_versions WHERE r2_key=? ON CONFLICT(key) DO UPDATE SET value=excluded.value`).bind(key),
      db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT 'upload','resume',id,?,?,? FROM resume_versions WHERE r2_key=?`).bind(`upload résumé "${name}"`, actor, now, key),
    ]);
  } catch (e) {
    // Only when the write certainly did not happen: a lost answer must not leave a live version without its file.
    const row = await db.prepare('SELECT id FROM resume_versions WHERE r2_key=?').bind(key).first().catch(() => undefined);
    if (row === null) await bucket.delete(key).catch(() => {});
    if (!row) await d1(() => Promise.reject(e));
  }
}

async function versionRow(db: D1Like, id: number): Promise<ResumeFile & { original_name: string }> {
  const row = await d1(() => db.prepare('SELECT r2_key,bytes,original_name FROM resume_versions WHERE id=?').bind(id).first<ResumeFile & { original_name: string }>());
  if (!row) throw new HttpError(404, 'not_found');
  return row;
}

export async function restoreResume(db: D1Like, r2: R2Like | undefined, id: number, actor: string, now: number): Promise<void> {
  const row = await versionRow(db, id);
  const found = await needBucket(r2).head(row.r2_key).catch(() => {
    throw new HttpError(503, 'r2_unavailable');
  });
  if (!found) throw new HttpError(404, 'not_found', 'the file of this version is gone');
  await d1(() => db.batch([db.prepare(SET_CURRENT).bind(String(id)), audit(db, 'restore', id, `restore résumé "${row.original_name}"`, actor, now)]));
}

/** Back to the file bundled with the site. */
export async function resetResume(db: D1Like, actor: string, now: number): Promise<void> {
  await d1(() => db.prepare('SELECT id FROM resume_versions LIMIT 1').first());
  await d1(() => db.batch([db.prepare(SET_CURRENT).bind('0'), audit(db, 'reset', null, 'résumé back to the original file', actor, now)]));
}

/** One version's file, for the signed-in owner only. */
export async function versionFile(db: D1Like, r2: R2Like | undefined, id: number): Promise<Response> {
  const row = await versionRow(db, id);
  const o = await needBucket(r2).get(row.r2_key).catch(() => {
    throw new HttpError(503, 'r2_unavailable');
  });
  if (!o) throw new HttpError(404, 'not_found', 'the file of this version is gone');
  return new Response(o.body, {
    headers: {
      'Content-Type': 'application/pdf', 'Content-Length': String(o.size), 'Content-Disposition': `inline; filename="resume-${id}.pdf"`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': PDF_CSP,
    },
  });
}
