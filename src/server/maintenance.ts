// Maintenance: re-derive plain/word_count/reading_min (and thereby the FTS rows, via the update trigger) for existing posts.
import { derive } from './plain.ts';
import type { D1Like } from './types.ts';

export type ReindexResult = { processed: number; next_after: number | null; done: boolean; fts: 'rebuilt' | 'skipped' | 'unavailable' };

/**
 * One chunk of the reindex, ordered by id. Plain UPDATEs: no per-post revision or version bump (content did not change).
 * The audit row is written per chunk; content_version is bumped once (reading time is shown on cached pages).
 * The final chunk also runs the FTS5 'rebuild' command, which repairs any drift between posts and posts_fts.
 */
export async function reindexChunk(db: D1Like, opts: { after?: number; limit?: number }, actor: string, now: number): Promise<ReindexResult> {
  const after = Math.max(0, opts.after ?? 0);
  const limit = Math.max(1, Math.min(opts.limit ?? 25, 100));
  const { results } = await db.prepare('SELECT id,html FROM posts WHERE id>? ORDER BY id LIMIT ?').bind(after, limit).all<{ id: number; html: string }>();
  const stmts = results.map((r) => {
    const d = derive(r.html);
    return db.prepare('UPDATE posts SET plain=?,word_count=?,reading_min=? WHERE id=?').bind(d.plain, d.word_count, d.reading_min, r.id);
  });
  const last = results.length ? results[results.length - 1].id : after;
  const done = results.length < limit;
  stmts.push(
    db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES ('reindex','post',NULL,?,?,?)`).bind(`reindex ${results.length} posts after id ${after}`, actor, now),
    db.prepare(`UPDATE site_meta SET value=CAST(value AS INTEGER)+1 WHERE key='content_version'`),
  );
  await db.batch(stmts);
  let fts: ReindexResult['fts'] = 'skipped';
  if (done) {
    try {
      await db.prepare(`INSERT INTO posts_fts(posts_fts) VALUES ('rebuild')`).run();
      fts = 'rebuilt';
    } catch {
      fts = 'unavailable';
    }
  }
  return { processed: results.length, next_after: done ? null : last, done, fts };
}
