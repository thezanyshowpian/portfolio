// Public read layer for the blog: pure D1 reads, no rendering. Every query excludes soft-deleted posts.
// "Live" = not trashed AND (published OR scheduled with publish_at <= now).
import { toFtsQuery } from './plain.ts';
import type { D1Like, PostKind } from './types.ts';

export const LIVE = `p.deleted_at IS NULL AND (p.status='published' OR (p.status='scheduled' AND p.publish_at<=?))`;

export type CoverRef = { url: string; width: number; height: number; alt: string };
export type AuthorRef = { name: string; social_url: string | null; avatar_url: string | null };

export type ListItem = {
  slug: string;
  title: string;
  excerpt: string;
  kind: PostKind;
  ref_url: string | null;
  ref_source: string | null;
  publish_at: number | null;
  cover: CoverRef | null;
  tags: string[];
  authors: AuthorRef[];
  reading_min: number;
};
export type ListResult = {
  items: ListItem[];
  total: number;
  tags: Array<{ tag: string; count: number }>;
  /** Present and true only when `q` was given and the FTS table could not be queried. */
  searchUnavailable?: true;
};

const parseJson = <T>(s: unknown, d: T): T => {
  try {
    const v = JSON.parse(String(s));
    return v ?? d;
  } catch {
    return d;
  }
};
const cover = (key: string | null, w: number | null, h: number | null, alt: string | null): CoverRef | null =>
  key && w && h ? { url: `/media/${key}`, width: w, height: h, alt: alt ?? '' } : null;

// Authors as ordered JSON in the same row (no second round trip).
const AUTHORS_SQL = `(SELECT json_group_array(json_object('name',n,'social_url',s,'avatar_key',k)) FROM
  (SELECT au.name AS n, au.social_url AS s, av.r2_key AS k FROM post_authors pa JOIN authors au ON au.id=pa.author_id LEFT JOIN assets av ON av.id=au.avatar_asset_id WHERE pa.post_id=p.id ORDER BY pa.position))`;
const authorsOf = (raw: unknown): AuthorRef[] =>
  parseJson<Array<{ name: string; social_url: string | null; avatar_key: string | null }>>(raw, []).map((a) => ({ name: a.name, social_url: a.social_url, avatar_url: a.avatar_key ? `/media/${a.avatar_key}` : null }));

type ListRow = { slug: string; title: string; excerpt: string; kind: PostKind; ref_url: string | null; ref_source: string | null; publish_at: number | null; tags: string; reading_min: number; ck: string | null; cw: number | null; ch: number | null; ca: string | null; authors: string };
const LIST_COLS = `p.slug,p.title,p.excerpt,p.kind,p.ref_url,p.ref_source,p.publish_at,p.tags,p.reading_min,c.r2_key AS ck,c.width AS cw,c.height AS ch,c.alt AS ca,${AUTHORS_SQL} AS authors`;
const toItem = (r: ListRow): ListItem => ({
  slug: r.slug, title: r.title, excerpt: r.excerpt, kind: r.kind, ref_url: r.ref_url, ref_source: r.ref_source, publish_at: r.publish_at,
  cover: cover(r.ck, r.cw, r.ch, r.ca), tags: parseJson<string[]>(r.tags, []), authors: authorsOf(r.authors), reading_min: r.reading_min,
});

/**
 * Index listing. Default order publish_at DESC, id DESC; with `q` the order is FTS5 bm25 relevance (title weighs most).
 * `tag` is an exact tag match (json_each). Only the `q` path touches posts_fts; if that fails the result is
 * `{items:[],total:0,tags:[],searchUnavailable:true}` instead of an error. Tag counts cover all live posts.
 */
export async function listLive(db: D1Like, o: { page?: number; perPage?: number; tag?: string; q?: string; now?: number } = {}): Promise<ListResult> {
  const now = o.now ?? Date.now();
  const perPage = Math.max(1, Math.min(Math.floor(o.perPage ?? 10), 50));
  const page = Math.max(1, Math.floor(o.page ?? 1) || 1);
  const offset = (page - 1) * perPage;
  const where = [LIVE];
  const wb: unknown[] = [now];
  if (o.tag) {
    where.push('EXISTS (SELECT 1 FROM json_each(p.tags) WHERE value=?)');
    wb.push(o.tag);
  }
  const tagsStmt = db
    .prepare(`SELECT je.value AS tag, COUNT(*) AS count FROM posts p, json_each(p.tags) je WHERE ${LIVE} AND typeof(je.value)='text' GROUP BY je.value ORDER BY count DESC, tag`)
    .bind(now);

  const q = o.q?.trim();
  if (q) {
    const fts = toFtsQuery(q);
    if (!fts) return { items: [], total: 0, tags: [] };
    const from = `FROM posts_fts f JOIN posts p ON p.id=f.rowid LEFT JOIN assets c ON c.id=p.cover_asset_id WHERE posts_fts MATCH ? AND ${where.join(' AND ')}`;
    try {
      const res = await db.batch([
        db.prepare(`SELECT ${LIST_COLS} ${from} ORDER BY bm25(posts_fts,10,4,1,3), p.publish_at DESC, p.id DESC LIMIT ? OFFSET ?`).bind(fts, ...wb, perPage, offset),
        db.prepare(`SELECT COUNT(*) AS n FROM posts_fts f JOIN posts p ON p.id=f.rowid WHERE posts_fts MATCH ? AND ${where.join(' AND ')}`).bind(fts, ...wb),
        tagsStmt,
      ]);
      return { items: (res[0].results as ListRow[]).map(toItem), total: (res[1].results as Array<{ n: number }>)[0]?.n ?? 0, tags: res[2].results as ListResult['tags'] };
    } catch {
      return { items: [], total: 0, tags: [], searchUnavailable: true };
    }
  }
  const res = await db.batch([
    db.prepare(`SELECT ${LIST_COLS} FROM posts p LEFT JOIN assets c ON c.id=p.cover_asset_id WHERE ${where.join(' AND ')} ORDER BY p.publish_at DESC, p.id DESC LIMIT ? OFFSET ?`).bind(...wb, perPage, offset),
    db.prepare(`SELECT COUNT(*) AS n FROM posts p WHERE ${where.join(' AND ')}`).bind(...wb),
    tagsStmt,
  ]);
  return { items: (res[0].results as ListRow[]).map(toItem), total: (res[1].results as Array<{ n: number }>)[0]?.n ?? 0, tags: res[2].results as ListResult['tags'] };
}

export type TocEntry = { id: string; text: string; level: number };
export type NavRef = { slug: string; title: string };
export type RelatedItem = { slug: string; title: string; excerpt: string; publish_at: number | null; reading_min: number; cover: CoverRef | null; shared: number };
export type PostPage = {
  id: number; slug: string; title: string; kind: PostKind; excerpt: string; html: string;
  ref_url: string | null; ref_source: string | null; publish_at: number | null; version: number; updated_at: number;
  tags: string[]; toc: TocEntry[]; word_count: number; reading_min: number;
  series_name: string | null; series_part: number | null;
  authors: AuthorRef[]; cover: CoverRef | null; og: CoverRef | null;
  /** next older / next newer live post by (publish_at, id). */
  prev: NavRef | null; next: NavRef | null;
  series: { name: string; parts: Array<{ slug: string; title: string; part: number }> } | null;
  related: RelatedItem[];
};

type PageRow = { id: number; slug: string; title: string; kind: PostKind; excerpt: string; html: string; ref_url: string | null; ref_source: string | null; publish_at: number | null; version: number; updated_at: number; tags: string; toc: string; word_count: number; reading_min: number; series_name: string | null; series_part: number | null; status: string; deleted_at: number | null; created_at: number; ck: string | null; cw: number | null; ch: number | null; ca: string | null; ok: string | null; ow: number | null; oh: number | null; oa: string | null; authors: string };

/**
 * One post for the reader page. null when missing, trashed, or not live (drafts / not-yet-due scheduled) unless `preview`
 * (preview never shows trashed posts). 2 round trips: the post row (authors, cover, og inline) + one batch for prev/next/series/related.
 */
export async function getPostPage(db: D1Like, slug: string, o: { preview?: boolean; now?: number } = {}): Promise<PostPage | null> {
  const now = o.now ?? Date.now();
  const r = await db
    .prepare(
      `SELECT p.id,p.slug,p.title,p.kind,p.excerpt,p.html,p.ref_url,p.ref_source,p.publish_at,p.version,p.updated_at,p.created_at,p.tags,p.toc,p.word_count,p.reading_min,p.series_name,p.series_part,p.status,p.deleted_at,
         c.r2_key AS ck,c.width AS cw,c.height AS ch,c.alt AS ca,og.r2_key AS ok,og.width AS ow,og.height AS oh,og.alt AS oa,${AUTHORS_SQL} AS authors
       FROM posts p LEFT JOIN assets c ON c.id=p.cover_asset_id LEFT JOIN assets og ON og.id=p.og_asset_id WHERE p.slug=?`,
    )
    .bind(slug)
    .first<PageRow>();
  if (!r || r.deleted_at !== null) return null;
  const live = r.status === 'published' || (r.status === 'scheduled' && r.publish_at !== null && r.publish_at <= now);
  if (!live && !o.preview) return null;
  const ord = r.publish_at ?? r.created_at;
  const tags = parseJson<string[]>(r.tags, []);
  const nav = (cmp: '<' | '>', dir: 'DESC' | 'ASC') =>
    db.prepare(`SELECT p.slug,p.title FROM posts p WHERE ${LIVE} AND p.id<>? AND (p.publish_at ${cmp} ? OR (p.publish_at = ? AND p.id ${cmp} ?)) ORDER BY p.publish_at ${dir}, p.id ${dir} LIMIT 1`).bind(now, r.id, ord, ord, r.id);
  const stmts = [
    nav('<', 'DESC'),
    nav('>', 'ASC'),
    r.series_name !== null
      ? db.prepare(`SELECT p.slug,p.title,p.series_part AS part FROM posts p WHERE ${LIVE} AND p.series_name=? AND p.series_part IS NOT NULL ORDER BY p.series_part, p.id`).bind(now, r.series_name)
      : db.prepare('SELECT 1 WHERE 0'),
    tags.length
      ? db
          .prepare(
            `SELECT p.slug,p.title,p.excerpt,p.publish_at,p.reading_min,c.r2_key AS ck,c.width AS cw,c.height AS ch,c.alt AS ca,COUNT(*) AS shared
             FROM posts p, json_each(p.tags) je LEFT JOIN assets c ON c.id=p.cover_asset_id
             WHERE ${LIVE} AND p.id<>? AND je.value IN (SELECT value FROM json_each(?)) GROUP BY p.id ORDER BY shared DESC, p.publish_at DESC, p.id DESC LIMIT 3`,
          )
          .bind(now, r.id, JSON.stringify(tags))
      : db.prepare('SELECT 1 WHERE 0'),
  ];
  const [prev, next, series, related] = (await db.batch(stmts)).map((x) => (x.results ?? []) as Array<Record<string, unknown>>);
  const ref = (x: Record<string, unknown> | undefined): NavRef | null => (x ? { slug: x.slug as string, title: x.title as string } : null);
  return {
    id: r.id, slug: r.slug, title: r.title, kind: r.kind, excerpt: r.excerpt, html: r.html, ref_url: r.ref_url, ref_source: r.ref_source,
    publish_at: r.publish_at, version: r.version, updated_at: r.updated_at, tags, toc: parseJson<TocEntry[]>(r.toc, []),
    word_count: r.word_count, reading_min: r.reading_min, series_name: r.series_name, series_part: r.series_part,
    authors: authorsOf(r.authors), cover: cover(r.ck, r.cw, r.ch, r.ca), og: cover(r.ok, r.ow, r.oh, r.oa),
    prev: ref(prev[0]), next: ref(next[0]),
    series: r.series_name !== null ? { name: r.series_name, parts: series.map((s) => ({ slug: s.slug as string, title: s.title as string, part: s.part as number })) } : null,
    related: related.map((x) => ({ slug: x.slug as string, title: x.title as string, excerpt: x.excerpt as string, publish_at: x.publish_at as number | null, reading_min: x.reading_min as number, cover: cover(x.ck as string | null, x.cw as number | null, x.ch as number | null, x.ca as string | null), shared: x.shared as number })),
  };
}

export type LiveSignature = { contentVersion: number; dueCount: number };
const SIG_SQL = `(SELECT CAST(value AS INTEGER) FROM site_meta WHERE key='content_version') AS contentVersion, (SELECT COUNT(*) FROM posts WHERE status='scheduled' AND deleted_at IS NULL AND publish_at<=?) AS dueCount`;

/** Cache-key ingredients shared by every public page. dueCount changes when a scheduled post becomes due, with no write. */
export async function liveSignature(db: D1Like, now: number = Date.now()): Promise<LiveSignature> {
  const r = await db.prepare(`SELECT ${SIG_SQL}`).bind(now).first<{ contentVersion: number | null; dueCount: number }>();
  return { contentVersion: r?.contentVersion ?? 0, dueCount: r?.dueCount ?? 0 };
}

/** `version` changes whenever the public comment list or this post's open/closed state does. `enabled` is the site switch. */
export type CommentGate = { enabled: boolean; closed: boolean; version: number };
/** `comments` is null when the comment tables cannot be read: the page is then served without the section. */
export type PostGate = { id: number; version: number; status: string; publish_at: number | null; deleted_at: number | null; live: boolean; comments: CommentGate | null } & LiveSignature;

type GateRow = Omit<PostGate, 'live' | 'contentVersion' | 'comments'> & { contentVersion: number | null; cEnabled?: string | null; cVersion?: number; cClosed?: number };
const GATE_COMMENTS = {
  cols: `,(SELECT value FROM site_meta WHERE key='comments_enabled') AS cEnabled,COALESCE(cs.version,0) AS cVersion,COALESCE(cs.closed,0) AS cClosed`,
  join: 'LEFT JOIN post_comment_state cs ON cs.post_id=p.id',
};

/** ONE round trip for the post route: row meta + contentVersion + dueCount + comment state. null when the slug does not exist. `live` already accounts for trash and schedule. */
export async function getPostGate(db: D1Like, slug: string, now: number = Date.now()): Promise<PostGate | null> {
  const query = (cols: string, join: string) =>
    db.prepare(`SELECT p.id,p.version,p.status,p.publish_at,p.deleted_at,${SIG_SQL}${cols} FROM posts p ${join} WHERE p.slug=?`).bind(now, slug).first<GateRow>();
  let r: GateRow | null;
  try {
    r = await query(GATE_COMMENTS.cols, GATE_COMMENTS.join);
  } catch {
    // Comment tables missing or unreadable: the post must still be served.
    r = await query('', '');
  }
  if (!r) return null;
  const { cEnabled, cVersion, cClosed, ...row } = r;
  const live = row.deleted_at === null && (row.status === 'published' || (row.status === 'scheduled' && row.publish_at !== null && row.publish_at <= now));
  const comments = cVersion === undefined ? null : { enabled: cEnabled === '1', closed: cClosed === 1, version: cVersion };
  return { ...row, contentVersion: row.contentVersion ?? 0, live, comments };
}

export type FeedItem = { slug: string; title: string; excerpt: string; kind: PostKind; ref_url: string | null; ref_source: string | null; publish_at: number | null; updated_at: number; tags: string[]; authors: string[]; html?: string };

/** Newest live posts for RSS. `includeHtml` adds the stored html (off by default: feeds usually carry the excerpt). */
export async function feedItems(db: D1Like, o: { limit?: number; now?: number; includeHtml?: boolean } = {}): Promise<FeedItem[]> {
  const now = o.now ?? Date.now();
  const limit = Math.max(1, Math.min(o.limit ?? 20, 100));
  const { results } = await db
    .prepare(
      `SELECT p.slug,p.title,p.excerpt,p.kind,p.ref_url,p.ref_source,p.publish_at,p.updated_at,p.tags,${o.includeHtml ? 'p.html,' : ''}${AUTHORS_SQL} AS authors
       FROM posts p WHERE ${LIVE} ORDER BY p.publish_at DESC, p.id DESC LIMIT ?`,
    )
    .bind(now, limit)
    .all<Record<string, unknown>>();
  return results.map((r) => ({
    slug: r.slug as string, title: r.title as string, excerpt: r.excerpt as string, kind: r.kind as PostKind, ref_url: r.ref_url as string | null, ref_source: r.ref_source as string | null,
    publish_at: r.publish_at as number | null, updated_at: r.updated_at as number, tags: parseJson<string[]>(r.tags, []), authors: authorsOf(r.authors).map((a) => a.name),
    ...(o.includeHtml ? { html: r.html as string } : {}),
  }));
}

export type SitemapItem = { slug: string; kind: PostKind; lastmod: number; publish_at: number | null };

/** Every live post (cap 5000) for the sitemap; lastmod = updated_at (ms). */
export async function sitemapItems(db: D1Like, now: number = Date.now()): Promise<SitemapItem[]> {
  const { results } = await db.prepare(`SELECT p.slug,p.kind,p.updated_at AS lastmod,p.publish_at FROM posts p WHERE ${LIVE} ORDER BY p.publish_at DESC, p.id DESC LIMIT 5000`).bind(now).all<SitemapItem>();
  return results;
}
