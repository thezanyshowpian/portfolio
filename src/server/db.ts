// D1 access: the single write path (batch = row change + revision + audit + content_version) and public read helpers.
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

const COLS = 'id,slug,title,kind,status,publish_at,excerpt,cover_asset_id,html,markdown,tags,ref_url,ref_source,version,created_at,updated_at';
const SNAPSHOT_SQL = `json_object('id',id,'slug',slug,'title',title,'kind',kind,'status',status,'publish_at',publish_at,'excerpt',excerpt,'cover_asset_id',cover_asset_id,'html',html,'markdown',markdown,'tags',tags,'ref_url',ref_url,'ref_source',ref_source,'version',version,'created_at',created_at,'updated_at',updated_at)`;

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

/** Row as the admin API returns it: tags parsed. */
export function toApiPost(r: PostRow): Omit<PostRow, 'tags'> & { tags: string[] } {
  let tags: string[] = [];
  try {
    tags = JSON.parse(r.tags);
  } catch {
    /* keep empty */
  }
  return { ...r, tags };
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

export async function createPost(db: D1Like, p: PostInput, actor: string, now: number, action = 'create'): Promise<PostRow> {
  const ids = referencedAssetIds(p);
  const exists = 'EXISTS (SELECT 1 FROM posts WHERE slug=?)';
  const stmts: D1Stmt[] = [
    db
      .prepare(
        `INSERT INTO posts (slug,title,kind,status,publish_at,excerpt,cover_asset_id,html,markdown,tags,ref_url,ref_source,version,created_at,updated_at)
         VALUES (?,?,?,?,?,?,${coverSql},?,?,?,?,?,1,?,?)`,
      )
      .bind(p.slug, p.title, p.kind, p.status, p.publish_at, p.excerpt, p.cover_asset_id, p.html, p.markdown, JSON.stringify(p.tags), p.ref_url, p.ref_source, now, now),
    db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'post',id,version,?,${SNAPSHOT_SQL},? FROM posts WHERE slug=?`).bind(action, now, p.slug),
    db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT ?,'post',id,?,?,? FROM posts WHERE slug=?`).bind(action, `${action} "${p.title}"`, actor, now, p.slug),
    bump(db, exists, p.slug),
    ...(ids.length ? [db.prepare(`UPDATE assets SET post_id=(SELECT id FROM posts WHERE slug=?) WHERE post_id IS NULL AND id IN (${ids.map(() => '?').join(',')})`).bind(p.slug, ...ids)] : []),
  ];
  try {
    await db.batch(stmts);
  } catch (e) {
    if (isUnique(e)) throw new ConflictError('slug_taken');
    throw e;
  }
  const row = await db.prepare(`SELECT ${COLS} FROM posts WHERE slug=?`).bind(p.slug).first<PostRow>();
  if (!row) throw new Error('create_failed');
  return row;
}

/** Update guarded by expected version. Throws ConflictError on mismatch / slug clash. */
export async function updatePost(db: D1Like, id: number, expected: number, p: PostInput, action: string, actor: string, now: number): Promise<PostRow> {
  const next = expected + 1;
  const g = 'EXISTS (SELECT 1 FROM posts WHERE id=? AND version=?)';
  const ids = referencedAssetIds(p);
  const stmts: D1Stmt[] = [
    db
      .prepare(
        `UPDATE posts SET slug=?,title=?,kind=?,status=?,publish_at=?,excerpt=?,cover_asset_id=${coverSql},html=?,markdown=?,tags=?,ref_url=?,ref_source=?,version=?,updated_at=?
         WHERE id=? AND version=?`,
      )
      .bind(p.slug, p.title, p.kind, p.status, p.publish_at, p.excerpt, p.cover_asset_id, p.html, p.markdown, JSON.stringify(p.tags), p.ref_url, p.ref_source, next, now, id, expected),
    db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'post',id,version,?,${SNAPSHOT_SQL},? FROM posts WHERE id=? AND version=?`).bind(action, now, id, next),
    db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT ?,'post',id,?,?,? FROM posts WHERE id=? AND version=?`).bind(action, `${action} "${p.title}"`, actor, now, id, next),
    bump(db, g, id, next),
    ...linkAssets(db, id, ids, g, id, next),
  ];
  let res;
  try {
    res = await db.batch(stmts);
  } catch (e) {
    throw (await conflictFor(db, id, e)) ?? e;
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

/** Delete: bumps version, snapshots the final state as a 'delete' revision, then removes the row. */
export async function deletePost(db: D1Like, id: number, expected: number, actor: string, now: number): Promise<void> {
  const next = expected + 1;
  const g = 'EXISTS (SELECT 1 FROM posts WHERE id=? AND version=?)';
  const title = await db.prepare('SELECT title FROM posts WHERE id=?').bind(id).first<{ title: string }>();
  let res;
  try {
    res = await db.batch([
    db.prepare('UPDATE posts SET version=?,updated_at=? WHERE id=? AND version=?').bind(next, now, id, expected),
    db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'post',id,version,'delete',${SNAPSHOT_SQL},? FROM posts WHERE id=? AND version=?`).bind(now, id, next),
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

/** Recreate a deleted post from its snapshot, keeping its id and continuing the version sequence. */
export async function recreatePost(db: D1Like, snap: PostRow, lastVersion: number, actor: string, now: number): Promise<PostRow> {
  const next = lastVersion + 1;
  const g = 'EXISTS (SELECT 1 FROM posts WHERE id=? AND version=?)';
  const ids = referencedAssetIds({ html: snap.html, cover_asset_id: snap.cover_asset_id });
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO posts (id,slug,title,kind,status,publish_at,excerpt,cover_asset_id,html,markdown,tags,ref_url,ref_source,version,created_at,updated_at)
           VALUES (?,?,?,?,?,?,?,${coverSql},?,?,?,?,?,?,?,?)`,
        )
        .bind(snap.id, snap.slug, snap.title, snap.kind, snap.status, snap.publish_at, snap.excerpt, snap.cover_asset_id, snap.html, snap.markdown, snap.tags, snap.ref_url, snap.ref_source, next, snap.created_at, now),
      db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'post',id,version,'restore',${SNAPSHOT_SQL},? FROM posts WHERE id=?`).bind(now, snap.id),
      db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES ('restore','post',?,?,?,?)`).bind(snap.id, `restore deleted "${snap.title}"`, actor, now),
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
export async function getPostMeta(db: D1Like, slug: string): Promise<{ id: number; version: number; status: PostRow['status']; publish_at: number | null } | null> {
  return db.prepare('SELECT id,version,status,publish_at FROM posts WHERE slug=?').bind(slug).first();
}

export const isLive = (m: { status: string; publish_at: number | null }, now: number) =>
  m.status === 'published' || (m.status === 'scheduled' && m.publish_at !== null && m.publish_at <= now);

type PublicRow = Omit<PublicPost, 'cover_url' | 'tags'> & { tags: string; status: string; cover_key: string | null };

/**
 * One post for public rendering. Drafts and not-yet-due scheduled posts return null unless `preview` is true.
 * Returns null on any DB problem is the caller's job (wrap in try/catch); a missing db is handled by callers via `if (!env.DB)`.
 */
export async function getPublicPost(db: D1Like, slug: string, opts: { preview?: boolean; now?: number } = {}): Promise<PublicPost | null> {
  const now = opts.now ?? Date.now();
  const r = await db
    .prepare(
      `SELECT p.id,p.slug,p.title,p.kind,p.excerpt,p.html,p.ref_url,p.ref_source,p.publish_at,p.version,p.updated_at,p.tags,p.status,a.r2_key AS cover_key
       FROM posts p LEFT JOIN assets a ON a.id=p.cover_asset_id WHERE p.slug=?`,
    )
    .bind(slug)
    .first<PublicRow>();
  if (!r) return null;
  if (!opts.preview && !isLive(r, now)) return null;
  let tags: string[] = [];
  try {
    tags = JSON.parse(r.tags);
  } catch {
    /* empty */
  }
  const { cover_key, status: _s, tags: _t, ...rest } = r;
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
       WHERE p.status='published' OR (p.status='scheduled' AND p.publish_at<=?)
       ORDER BY p.publish_at DESC, p.id DESC LIMIT ?`,
    )
    .bind(now, limit)
    .all<Omit<PublicListItem, 'cover_url'> & { cover_key: string | null }>();
  return results.map(({ cover_key, ...r }) => ({ ...r, cover_url: cover_key ? `/media/${cover_key}` : null }));
}
