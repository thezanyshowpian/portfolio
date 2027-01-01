// D1 access: the single write path (batch = row change + revision + audit + content_version) and public read helpers.
import { derive } from './plain.ts';
import type { D1Like, D1Stmt, PostInput, PostRow, PublicListItem, PublicPost } from './types.ts';

export class ConflictError extends Error {
  code: 'version_conflict' | 'slug_taken' | 'not_found';
  currentVersion?: number;
  constructor(code: ConflictError['code'], currentVersion?: number) {
    super(code);
    this.code = code;
    this.currentVersion = currentVersion;
  }
}

/** Thrown when a write names an author id that does not exist (admin maps it to 422). */
export class UnknownAuthorError extends Error {
  ids: number[];
  constructor(ids: number[] = []) {
    super('unknown_author');
    this.ids = ids;
  }
}

// `plain` is derived and large, so API rows leave it out; revision snapshots keep it.
const COLS = 'id,slug,title,kind,status,publish_at,excerpt,cover_asset_id,html,markdown,tags,ref_url,ref_source,version,created_at,updated_at,word_count,reading_min,toc,series_name,series_part,og_asset_id,deleted_at';
const SNAPSHOT_SQL = `json_object('id',id,'slug',slug,'title',title,'kind',kind,'status',status,'publish_at',publish_at,'excerpt',excerpt,'cover_asset_id',cover_asset_id,'html',html,'markdown',markdown,'tags',tags,'ref_url',ref_url,'ref_source',ref_source,'version',version,'created_at',created_at,'updated_at',updated_at,'plain',plain,'word_count',word_count,'reading_min',reading_min,'toc',toc,'series_name',series_name,'series_part',series_part,'og_asset_id',og_asset_id,'deleted_at',deleted_at,'authors',json((SELECT json_group_array(author_id) FROM (SELECT author_id FROM post_authors WHERE post_id=posts.id ORDER BY position))))`;

const msg = (e: unknown) => String((e as Error)?.message ?? e);
const isUnique = (e: unknown) => /UNIQUE/i.test(msg(e));
/** A UNIQUE failure on revisions means another write already claimed that version: the whole batch rolled back. */
const isVersionClash = (e: unknown) => isUnique(e) && /revisions/i.test(msg(e));

async function conflictFor(db: D1Like, id: number, e: unknown): Promise<ConflictError | null> {
  if (isVersionClash(e)) {
    const cur = await db.prepare('SELECT version FROM posts WHERE id=?').bind(id).first<{ version: number }>();
    return cur ? new ConflictError('version_conflict', cur.version) : new ConflictError('not_found');
  }
  return isUnique(e) ? new ConflictError('slug_taken') : null;
}

/** Row as the admin API returns it: tags and toc parsed, authors attached (ordered ids). */
export function toApiPost(r: PostRow, authors?: number[]): Omit<PostRow, 'tags' | 'toc' | 'authors'> & { tags: string[]; toc: unknown[]; authors: number[] } {
  const parse = (s: unknown): unknown[] => {
    try {
      const v = JSON.parse(String(s));
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  };
  const { authors: snapAuthors, ...rest } = r;
  return { ...rest, tags: parse(r.tags) as string[], toc: parse(r.toc ?? '[]'), authors: authors ?? snapAuthors ?? [] };
}

/** Row (+ ordered author ids) back to the writable input shape; used by update-merge, publish, trash, duplicate, restore. */
export function rowToInput(r: Partial<PostRow>, authors: number[]): Record<string, unknown> {
  const parse = (s: unknown): unknown => {
    try {
      return JSON.parse(String(s));
    } catch {
      return [];
    }
  };
  const { plain: _p, tags, toc, ...rest } = r as PostRow;
  return { ...rest, tags: parse(tags ?? '[]'), toc: parse(toc ?? '[]'), authors };
}

export async function getPostAuthorIds(db: D1Like, postId: number): Promise<number[]> {
  const { results } = await db.prepare('SELECT author_id FROM post_authors WHERE post_id=? ORDER BY position').bind(postId).all<{ author_id: number }>();
  return results.map((r) => r.author_id);
}

/** Ids from `ids` that do not exist as authors. */
export async function missingAuthors(db: D1Like, ids: number[]): Promise<number[]> {
  if (!ids.length) return [];
  const { results } = await db.prepare(`SELECT id FROM authors WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all<{ id: number }>();
  const have = new Set(results.map((r) => r.id));
  return ids.filter((i) => !have.has(i));
}

export async function getPostRow(db: D1Like, id: number): Promise<PostRow | null> {
  return db.prepare(`SELECT ${COLS} FROM posts WHERE id=?`).bind(id).first<PostRow>();
}

const bump = (db: D1Like, guard: string, ...gb: unknown[]) =>
  db.prepare(`UPDATE site_meta SET value=CAST(value AS INTEGER)+1 WHERE key='content_version' AND ${guard}`).bind(...gb);

/** Referenced asset ids: cover plus /media/posts/<slug>/<id>.<ext> inside html. */
export function referencedAssetIds(p: Pick<PostInput, 'html' | 'cover_asset_id'>): number[] {
  const ids = new Set<number>();
  if (p.cover_asset_id) ids.add(p.cover_asset_id);
  for (const m of p.html.matchAll(/\/media\/posts\/[a-z0-9-]+\/(\d+)\.[a-z0-9]+/g)) ids.add(Number(m[1]));
  return [...ids].slice(0, 50);
}

function linkAssets(db: D1Like, postId: number, ids: number[], guard: string, ...gb: unknown[]): D1Stmt[] {
  if (!ids.length) return [];
  return [db.prepare(`UPDATE assets SET post_id=? WHERE post_id IS NULL AND id IN (${ids.map(() => '?').join(',')}) AND ${guard}`).bind(postId, ...ids, ...gb)];
}

const coverSql = '(SELECT id FROM assets WHERE id=?)';

const FK = (e: unknown) => /FOREIGN KEY/i.test(msg(e));

export async function createPost(db: D1Like, p: PostInput, actor: string, now: number, action = 'create'): Promise<PostRow> {
  const unknown = await missingAuthors(db, p.authors);
  if (unknown.length) throw new UnknownAuthorError(unknown);
  const ids = referencedAssetIds(p);
  const exists = 'EXISTS (SELECT 1 FROM posts WHERE slug=?)';
  const dv = derive(p.html);
  const stmts: D1Stmt[] = [
    db
      .prepare(
        `INSERT INTO posts (slug,title,kind,status,publish_at,excerpt,cover_asset_id,html,markdown,tags,ref_url,ref_source,version,created_at,updated_at,plain,word_count,reading_min,toc,series_name,series_part,og_asset_id)
         VALUES (?,?,?,?,?,?,${coverSql},?,?,?,?,?,1,?,?,?,?,?,?,?,?,${coverSql})`,
      )
      .bind(p.slug, p.title, p.kind, p.status, p.publish_at, p.excerpt, p.cover_asset_id, p.html, p.markdown, JSON.stringify(p.tags), p.ref_url, p.ref_source, now, now, dv.plain, dv.word_count, dv.reading_min, JSON.stringify(p.toc), p.series_name, p.series_part, p.og_asset_id),
    ...p.authors.map((aid, i) => db.prepare('INSERT INTO post_authors (post_id,author_id,position) SELECT p.id,a.id,? FROM posts p, authors a WHERE p.slug=? AND a.id=?').bind(i, p.slug, aid)),
    db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'post',id,version,?,${SNAPSHOT_SQL},? FROM posts WHERE slug=?`).bind(action, now, p.slug),
    db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT ?,'post',id,?,?,? FROM posts WHERE slug=?`).bind(action, `${action} "${p.title}"`, actor, now, p.slug),
    bump(db, exists, p.slug),
    ...(ids.length ? [db.prepare(`UPDATE assets SET post_id=(SELECT id FROM posts WHERE slug=?) WHERE post_id IS NULL AND id IN (${ids.map(() => '?').join(',')})`).bind(p.slug, ...ids)] : []),
  ];
  try {
    await db.batch(stmts);
  } catch (e) {
    if (isUnique(e)) throw new ConflictError('slug_taken');
    if (FK(e)) throw new UnknownAuthorError();
    throw e;
  }
  const row = await db.prepare(`SELECT ${COLS} FROM posts WHERE slug=?`).bind(p.slug).first<PostRow>();
  if (!row) throw new Error('create_failed');
  return row;
}

/**
 * Update guarded by expected version. Throws ConflictError on mismatch / slug clash.
 * `opts.deleted_at` (number = trash, null = untrash) is written only when given; ordinary edits never touch it.
 * Authors are replaced only when the version guard holds, and BEFORE the revision insert so the snapshot carries them.
 */
export async function updatePost(db: D1Like, id: number, expected: number, p: PostInput, action: string, actor: string, now: number, opts: { deleted_at?: number | null } = {}): Promise<PostRow> {
  const unknown = await missingAuthors(db, p.authors);
  if (unknown.length) throw new UnknownAuthorError(unknown);
  const next = expected + 1;
  const g = 'EXISTS (SELECT 1 FROM posts WHERE id=? AND version=?)';
  const ids = referencedAssetIds(p);
  const dv = derive(p.html);
  const setDeleted = opts.deleted_at !== undefined;
  const stmts: D1Stmt[] = [
    db
      .prepare(
        `UPDATE posts SET slug=?,title=?,kind=?,status=?,publish_at=?,excerpt=?,cover_asset_id=${coverSql},html=?,markdown=?,tags=?,ref_url=?,ref_source=?,plain=?,word_count=?,reading_min=?,toc=?,series_name=?,series_part=?,og_asset_id=${coverSql},${setDeleted ? 'deleted_at=?,' : ''}version=?,updated_at=?
         WHERE id=? AND version=?`,
      )
      .bind(p.slug, p.title, p.kind, p.status, p.publish_at, p.excerpt, p.cover_asset_id, p.html, p.markdown, JSON.stringify(p.tags), p.ref_url, p.ref_source, dv.plain, dv.word_count, dv.reading_min, JSON.stringify(p.toc), p.series_name, p.series_part, p.og_asset_id, ...(setDeleted ? [opts.deleted_at] : []), next, now, id, expected),
    db.prepare(`DELETE FROM post_authors WHERE post_id=? AND ${g}`).bind(id, id, next),
    ...p.authors.map((aid, i) => db.prepare(`INSERT INTO post_authors (post_id,author_id,position) SELECT ?,id,? FROM authors WHERE id=? AND ${g}`).bind(id, i, aid, id, next)),
    db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'post',id,version,?,${SNAPSHOT_SQL},? FROM posts WHERE id=? AND version=?`).bind(action, now, id, next),
    db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT ?,'post',id,?,?,? FROM posts WHERE id=? AND version=?`).bind(action, `${action} "${p.title}"`, actor, now, id, next),
    bump(db, g, id, next),
    ...linkAssets(db, id, ids, g, id, next),
  ];
  let res;
  try {
    res = await db.batch(stmts);
  } catch (e) {
    throw (await conflictFor(db, id, e)) ?? (FK(e) ? new UnknownAuthorError() : e);
  }
  if (!res[0].meta?.changes) {
    const cur = await db.prepare('SELECT version FROM posts WHERE id=?').bind(id).first<{ version: number }>();
    if (!cur) throw new ConflictError('not_found');
    throw new ConflictError('version_conflict', cur.version);
  }
  const row = await getPostRow(db, id);
  if (!row) throw new Error('update_failed');
  return row;
}

/** Delete: bumps version, snapshots the final state as a 'delete' revision, then removes the row (and, by cascade, its comments). */
export async function deletePost(db: D1Like, id: number, expected: number, actor: string, now: number): Promise<void> {
  const next = expected + 1;
  const g = 'EXISTS (SELECT 1 FROM posts WHERE id=? AND version=?)';
  const title = await db.prepare('SELECT title FROM posts WHERE id=?').bind(id).first<{ title: string }>();
  // Closed comments stay closed when the deletion is undone. Before migration 0009 there is nothing to remember.
  const hasComments = await db.prepare('SELECT COUNT(*) AS n FROM post_comment_state WHERE post_id=?').bind(id).first().then(() => true, () => false);
  const snapshot = hasComments ? `json_set(${SNAPSHOT_SQL},'$.comments_closed',COALESCE((SELECT closed FROM post_comment_state WHERE post_id=posts.id),0))` : SNAPSHOT_SQL;
  let res;
  try {
    res = await db.batch([
    db.prepare('UPDATE posts SET version=?,updated_at=? WHERE id=? AND version=?').bind(next, now, id, expected),
    db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'post',id,version,'delete',${snapshot},? FROM posts WHERE id=? AND version=?`).bind(now, id, next),
    db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT 'delete','post',id,?,?,? FROM posts WHERE id=? AND version=?`).bind(`delete "${title?.title ?? ''}"`, actor, now, id, next),
    bump(db, g, id, next),
    db.prepare('DELETE FROM posts WHERE id=? AND version=?').bind(id, next),
    ]);
  } catch (e) {
    throw (await conflictFor(db, id, e)) ?? e;
  }
  if (!res[0].meta?.changes) {
    const cur = await db.prepare('SELECT version FROM posts WHERE id=?').bind(id).first<{ version: number }>();
    if (!cur) throw new ConflictError('not_found');
    throw new ConflictError('version_conflict', cur.version);
  }
}

/** The state a deleted post was in when it was deleted, from its newest 'delete' revision. */
export async function lastDeleted(db: D1Like, id: number): Promise<{ state: Pick<PostRow, 'status' | 'publish_at' | 'deleted_at'>; commentsClosed: boolean } | null> {
  const r = await db
    .prepare(
      `SELECT json_extract(snapshot,'$.status') AS status, json_extract(snapshot,'$.publish_at') AS publish_at, json_extract(snapshot,'$.deleted_at') AS deleted_at, json_extract(snapshot,'$.comments_closed') AS closed
       FROM revisions WHERE entity='post' AND entity_id=? AND action='delete' ORDER BY id DESC LIMIT 1`,
    )
    .bind(id)
    .first<Pick<PostRow, 'status' | 'publish_at' | 'deleted_at'> & { closed: number | null }>();
  return r && { state: { status: r.status, publish_at: r.publish_at, deleted_at: r.deleted_at }, commentsClosed: r.closed === 1 };
}

/** Recreate a deleted post from its snapshot, keeping its id and continuing the version sequence. */
export async function recreatePost(db: D1Like, snap: PostRow, lastVersion: number, actor: string, now: number, authors: number[] = [], commentsClosed = false): Promise<PostRow> {
  const next = lastVersion + 1;
  const g = 'EXISTS (SELECT 1 FROM posts WHERE id=? AND version=?)';
  const ids = referencedAssetIds({ html: snap.html, cover_asset_id: snap.cover_asset_id });
  const dv = derive(snap.html);
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO posts (id,slug,title,kind,status,publish_at,excerpt,cover_asset_id,html,markdown,tags,ref_url,ref_source,version,created_at,updated_at,plain,word_count,reading_min,toc,series_name,series_part,og_asset_id,deleted_at)
           VALUES (?,?,?,?,?,?,?,${coverSql},?,?,?,?,?,?,?,?,?,?,?,?,?,?,${coverSql},?)`,
        )
        .bind(snap.id, snap.slug, snap.title, snap.kind, snap.status, snap.publish_at, snap.excerpt, snap.cover_asset_id, snap.html, snap.markdown, snap.tags, snap.ref_url, snap.ref_source, next, snap.created_at, now, dv.plain, dv.word_count, dv.reading_min, snap.toc ?? '[]', snap.series_name ?? null, snap.series_part ?? null, snap.og_asset_id ?? null, snap.deleted_at ?? null),
      ...authors.map((aid, i) => db.prepare('INSERT INTO post_authors (post_id,author_id,position) SELECT ?,id,? FROM authors WHERE id=?').bind(snap.id, i, aid)),
      db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'post',id,version,'restore',${SNAPSHOT_SQL},? FROM posts WHERE id=?`).bind(now, snap.id),
      db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES ('restore','post',?,?,?,?)`).bind(snap.id, `restore deleted "${snap.title}"`, actor, now),
      ...(commentsClosed ? [db.prepare('INSERT INTO post_comment_state (post_id,version,closed) VALUES (?,1,1)').bind(snap.id)] : []),
      bump(db, g, snap.id, next),
      ...linkAssets(db, snap.id, ids, g, snap.id, next),
    ]);
  } catch (e) {
    throw (await conflictFor(db, snap.id, e)) ?? e;
  }
  const row = await getPostRow(db, snap.id);
  if (!row) throw new Error('restore_failed');
  return row;
}

export async function latestRevisionVersion(db: D1Like, entityId: number): Promise<number> {
  const r = await db.prepare(`SELECT MAX(version) AS v FROM revisions WHERE entity='post' AND entity_id=?`).bind(entityId).first<{ v: number | null }>();
  return r?.v ?? 0;
}

// ---------- public reads (used by /blog routes) ----------

export async function getContentVersion(db: D1Like): Promise<number> {
  const r = await db.prepare(`SELECT value FROM site_meta WHERE key='content_version'`).first<{ value: string }>();
  return r ? Number(r.value) : 0;
}

/** Cheap probe for the cache-key step: no html. Null when the slug does not exist. */
export async function getPostMeta(db: D1Like, slug: string): Promise<{ id: number; version: number; status: PostRow['status']; publish_at: number | null; deleted_at: number | null } | null> {
  return db.prepare('SELECT id,version,status,publish_at,deleted_at FROM posts WHERE slug=?').bind(slug).first();
}

export const isLive = (m: { status: string; publish_at: number | null; deleted_at?: number | null }, now: number) =>
  m.deleted_at == null && (m.status === 'published' || (m.status === 'scheduled' && m.publish_at !== null && m.publish_at <= now));

type PublicRow = Omit<PublicPost, 'cover_url' | 'tags'> & { tags: string; status: string; deleted_at: number | null; cover_key: string | null };

/**
 * One post for public rendering. Drafts and not-yet-due scheduled posts return null unless `preview` is true.
 * Returns null on any DB problem is the caller's job (wrap in try/catch); a missing db is handled by callers via `if (!env.DB)`.
 */
export async function getPublicPost(db: D1Like, slug: string, opts: { preview?: boolean; now?: number } = {}): Promise<PublicPost | null> {
  const now = opts.now ?? Date.now();
  const r = await db
    .prepare(
      `SELECT p.id,p.slug,p.title,p.kind,p.excerpt,p.html,p.ref_url,p.ref_source,p.publish_at,p.version,p.updated_at,p.tags,p.status,p.deleted_at,a.r2_key AS cover_key
       FROM posts p LEFT JOIN assets a ON a.id=p.cover_asset_id WHERE p.slug=?`,
    )
    .bind(slug)
    .first<PublicRow>();
  if (!r || r.deleted_at !== null) return null;
  if (!opts.preview && !isLive(r, now)) return null;
  let tags: string[] = [];
  try {
    tags = JSON.parse(r.tags);
  } catch {
    /* empty */
  }
  const { cover_key, status: _s, tags: _t, deleted_at: _d, ...rest } = r;
  return { ...rest, tags, cover_url: cover_key ? `/media/${cover_key}` : null };
}

/** Published (or due) posts, newest first. */
export async function listPublished(db: D1Like, opts: { limit?: number; now?: number } = {}): Promise<PublicListItem[]> {
  const now = opts.now ?? Date.now();
  const limit = Math.max(1, Math.min(opts.limit ?? 20, 100));
  const { results } = await db
    .prepare(
      `SELECT p.slug,p.title,p.excerpt,p.kind,p.ref_url,p.ref_source,p.publish_at,a.r2_key AS cover_key
       FROM posts p LEFT JOIN assets a ON a.id=p.cover_asset_id
       WHERE p.deleted_at IS NULL AND (p.status='published' OR (p.status='scheduled' AND p.publish_at<=?))
       ORDER BY p.publish_at DESC, p.id DESC LIMIT ?`,
    )
    .bind(now, limit)
    .all<Omit<PublicListItem, 'cover_url'> & { cover_key: string | null }>();
  return results.map(({ cover_key, ...r }) => ({ ...r, cover_url: cover_key ? `/media/${cover_key}` : null }));
}
