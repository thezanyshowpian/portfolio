// Moderation: D1 reads and writes behind /api/admin/comments. A comment version bumps only when what the public page
// shows can change. Audit summaries name the comment and post, never the reader or the text, so that "delete forever"
// removes both.
import { LIMITS, STATUSES, type Action, type AdminComment, type CommentStatus, type Counts } from './comments.ts';
import { length, normalizeBody } from './comments-text.ts';
import { HttpError } from './http.ts';
import { SITE_NAME } from '../public/site.ts';
import type { D1Like, D1Stmt } from './types.ts';

export async function listComments(db: D1Like, status: CommentStatus, page: number): Promise<{ items: AdminComment[]; counts: Counts; page: number; pages: number }> {
  const [list, grouped] = await db.batch([
    db
      .prepare(
        `SELECT c.id,c.post_id,p.slug AS post_slug,p.title AS post_title,c.parent_id,pp.name AS parent_name,c.author_kind,c.name,c.body,c.status,c.version,c.created_at,c.decided_at
         FROM comments c JOIN posts p ON p.id=c.post_id LEFT JOIN comments pp ON pp.id=c.parent_id
         WHERE c.status=? ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(status, LIMITS.adminPage, (page - 1) * LIMITS.adminPage),
    db.prepare('SELECT status, COUNT(*) AS n FROM comments GROUP BY status'),
  ]);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Counts;
  for (const r of (grouped.results ?? []) as { status: CommentStatus; n: number }[]) counts[r.status] = r.n;
  return { items: (list.results ?? []) as AdminComment[], counts, page, pages: Math.max(1, Math.ceil(counts[status] / LIMITS.adminPage)) };
}

/** null when the comment tables are not there yet. */
export async function spamCount(db: D1Like): Promise<number | null> {
  try {
    return (await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status='spam'").first<{ n: number }>())!.n;
  } catch {
    return null;
  }
}

/** null when the comment tables are not there yet. */
export async function pendingCount(db: D1Like): Promise<number | null> {
  try {
    return (await db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status='pending'").first<{ n: number }>())!.n;
  } catch {
    return null;
  }
}

const bumpSql = 'ON CONFLICT(post_id) DO UPDATE SET version=version+1';
/** Bumps the comment version of these posts, only if the statement before changed something. */
const bump = (db: D1Like, postIds: number[]): D1Stmt =>
  db.prepare(`INSERT INTO post_comment_state (post_id,version,closed) SELECT value,1,0 FROM json_each(?) WHERE changes() > 0 ${bumpSql}`).bind(JSON.stringify(postIds));

const TRANSITIONS: Record<Action, { from: readonly CommentStatus[]; to: CommentStatus | null }> = {
  approve: { from: ['pending', 'spam'], to: 'approved' },
  spam: { from: ['pending', 'approved', 'trash'], to: 'spam' },
  trash: { from: ['pending', 'approved', 'spam'], to: 'trash' },
  restore: { from: ['spam', 'trash'], to: 'pending' },
  delete: { from: ['spam', 'trash'], to: null },
};
export const ACTIONS = Object.keys(TRANSITIONS) as Action[];

export type Item = { id: number; expected_version: number };
export type ActionResult = { done: number[]; failed: { id: number; error: 'version_conflict' | 'not_allowed' | 'not_found' }[] };

/**
 * One action on 1 to LIMITS.bulk comments with a fixed number of queries. The eligible ones change together in one
 * transaction: if any of them was changed meanwhile, none does and all report version_conflict.
 */
export async function moderate(db: D1Like, action: Action, items: Item[], actor: string, now: number): Promise<ActionResult> {
  const t = TRANSITIONS[action];
  const want = new Map(items.map((i) => [i.id, i.expected_version]));
  const { results } = await db
    .prepare('SELECT id,post_id,status,version FROM comments WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...want.keys()]))
    .all<{ id: number; post_id: number; status: CommentStatus; version: number }>();
  const rows = new Map(results.map((r) => [r.id, r]));
  const out: ActionResult = { done: [], failed: [] };
  const todo: typeof results = [];
  for (const [id, version] of want) {
    const r = rows.get(id);
    if (!r) out.failed.push({ id, error: 'not_found' });
    else if (r.version !== version) out.failed.push({ id, error: 'version_conflict' });
    else if (!t.from.includes(r.status)) out.failed.push({ id, error: 'not_allowed' });
    else todo.push(r);
  }
  if (!todo.length) return out;

  const pairs = JSON.stringify(todo.map((r) => [r.id, r.version]));
  const ids = JSON.stringify(todo.map((r) => r.id));
  const matching = `(id,version) IN (SELECT json_extract(value,'$[0]'), json_extract(value,'$[1]') FROM json_each(?))`;
  const stmts = [
    db
      .prepare(
        `INSERT INTO audit (action,entity,entity_id,summary,actor,at)
         SELECT ?, 'comment', c.id, ? || ' comment #' || c.id || ' on /blog/' || p.slug, ?, ? FROM comments c JOIN posts p ON p.id=c.post_id
         WHERE c.id IN (SELECT value FROM json_each(?)) AND (SELECT COUNT(*) FROM comments WHERE ${matching}) = ?`,
      )
      .bind(action, action, actor, now, ids, pairs, todo.length),
    t.to === null
      ? db.prepare(`DELETE FROM comments WHERE changes() > 0 AND ${matching} RETURNING id`).bind(pairs)
      : db.prepare(`UPDATE comments SET status=?, version=version+1, decided_at=? WHERE changes() > 0 AND ${matching} RETURNING id`).bind(t.to, t.to === 'pending' ? null : now, pairs),
  ];
  const shown = [...new Set(todo.filter((r) => r.status === 'approved' || t.to === 'approved').map((r) => r.post_id))];
  if (shown.length) stmts.push(bump(db, shown));
  const res = await db.batch(stmts);
  if (res[1].results?.length) out.done = todo.map((r) => r.id);
  else out.failed.push(...todo.map((r) => ({ id: r.id, error: 'version_conflict' as const })));
  return out;
}

function ownerText(raw: unknown): string {
  const body = typeof raw === 'string' ? normalizeBody(raw) : '';
  if (!body || length(body) > LIMITS.body) throw new HttpError(422, 'invalid', `comment must be 1 to ${LIMITS.body} characters`);
  return body;
}
const conflict = () => new HttpError(409, 'version_conflict');

type Row = { post_id: number; parent_id: number | null; author_kind: string; status: CommentStatus; version: number; slug: string };
async function find(db: D1Like, id: number): Promise<Row> {
  const r = await db.prepare('SELECT c.post_id,c.parent_id,c.author_kind,c.status,c.version,p.slug FROM comments c JOIN posts p ON p.id=c.post_id WHERE c.id=?').bind(id).first<Row>();
  if (!r) throw new HttpError(404, 'not_found');
  return r;
}

/** `id` is a comment's, or a post's when `entity` is 'post'. */
const auditOne = (db: D1Like, action: string, id: number, summary: string, actor: string, now: number, entity: 'comment' | 'post' = 'comment'): D1Stmt =>
  db.prepare('INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT ?,?,?,?,?,? WHERE changes() > 0').bind(action, entity, id, summary, actor, now);

/** Owner reply to a top-level reader comment: published at once, and the comment is approved with it. */
export async function reply(db: D1Like, id: number, expected: number, raw: unknown, actor: string, now: number): Promise<number> {
  const body = ownerText(raw);
  const parent = await find(db, id);
  if (parent.version !== expected) throw conflict();
  if (parent.parent_id !== null || parent.author_kind !== 'reader' || (parent.status !== 'pending' && parent.status !== 'approved')) throw new HttpError(409, 'not_allowed', 'only a pending or approved reader comment can be answered');
  const res = await db.batch([
    db.prepare("UPDATE comments SET status='approved', version=version+1, decided_at=COALESCE(decided_at,?) WHERE id=? AND version=? RETURNING id").bind(now, id, expected),
    db
      .prepare(
        `INSERT INTO comments (post_id,parent_id,author_kind,name,body,status,version,created_at,decided_at)
         SELECT post_id,id,'owner',?,?,'approved',1,?,? FROM comments WHERE id=? AND changes() > 0 RETURNING id`,
      )
      .bind(SITE_NAME, body, now, now, id),
    auditOne(db, 'reply', id, `reply to comment #${id} on /blog/${parent.slug}`, actor, now),
    bump(db, [parent.post_id]),
  ]);
  const made = res[1].results?.[0] as { id: number } | undefined;
  if (!made) throw conflict();
  return made.id;
}

export async function editReply(db: D1Like, id: number, expected: number, raw: unknown, actor: string, now: number): Promise<void> {
  const body = ownerText(raw);
  const c = await find(db, id);
  if (c.author_kind !== 'owner') throw new HttpError(409, 'not_allowed', 'only your own replies can be edited');
  if (c.version !== expected) throw conflict();
  const stmts = [
    db.prepare('UPDATE comments SET body=?, version=version+1 WHERE id=? AND version=? RETURNING id').bind(body, id, expected),
    auditOne(db, 'edit', id, `edit reply #${id} on /blog/${c.slug}`, actor, now),
  ];
  if (c.status === 'approved') stmts.push(bump(db, [c.post_id]));
  const res = await db.batch(stmts);
  if (!res[0].results?.length) throw conflict();
}

export type CommentSettings = { enabled: boolean; posts: { id: number; slug: string; title: string; closed: boolean; comments: number }[] };

export async function settings(db: D1Like): Promise<CommentSettings> {
  const [sw, posts] = await db.batch([
    db.prepare("SELECT value FROM site_meta WHERE key='comments_enabled'"),
    db.prepare(
      `SELECT p.id,p.slug,p.title,COALESCE(cs.closed,0) AS closed,(SELECT COUNT(*) FROM comments c WHERE c.post_id=p.id) AS comments
       FROM posts p LEFT JOIN post_comment_state cs ON cs.post_id=p.id
       WHERE p.deleted_at IS NULL AND p.kind='post' AND p.status<>'draft' ORDER BY p.publish_at DESC, p.id DESC LIMIT 500`,
    ),
  ]);
  return {
    enabled: (sw.results?.[0] as { value: string } | undefined)?.value === '1',
    posts: ((posts.results ?? []) as (CommentSettings['posts'][number] & { closed: number | boolean })[]).map((p) => ({ ...p, closed: !!p.closed })),
  };
}

export async function setEnabled(db: D1Like, enabled: boolean, actor: string, now: number): Promise<void> {
  const value = enabled ? '1' : '0';
  await db.batch([
    db
      .prepare("INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT ?,'comment',NULL,?,?,? WHERE COALESCE((SELECT value FROM site_meta WHERE key='comments_enabled'),'') <> ?")
      .bind(enabled ? 'open' : 'close', `comments ${enabled ? 'opened' : 'closed'} on the whole site`, actor, now, value),
    db.prepare("INSERT INTO site_meta (key,value) VALUES ('comments_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(value),
  ]);
}

export async function setClosed(db: D1Like, postId: number, closed: boolean, actor: string, now: number): Promise<void> {
  const post = await db
    .prepare('SELECT p.slug, COALESCE(cs.closed,0) AS closed FROM posts p LEFT JOIN post_comment_state cs ON cs.post_id=p.id WHERE p.id=?')
    .bind(postId)
    .first<{ slug: string; closed: number }>();
  if (!post) throw new HttpError(404, 'not_found');
  if (!!post.closed === closed) return;
  await db.batch([
    db.prepare(`INSERT INTO post_comment_state (post_id,version,closed) VALUES (?,1,?) ${bumpSql}, closed=excluded.closed`).bind(postId, closed ? 1 : 0),
    auditOne(db, closed ? 'close' : 'open', postId, `comments ${closed ? 'closed' : 'opened'} on /blog/${post.slug}`, actor, now, 'post'),
  ]);
}
