// Authors: validation (pure) and D1 access. Every write also writes an audit row and bumps content_version
// because author names/links are rendered on cached public pages.
import type { D1Like } from './types.ts';
import type { Invalid, Valid } from './validate.ts';
import { validateHttpUrl } from './validate.ts';

export type AuthorInput = { name: string; social_url: string | null; avatar_asset_id: number | null };
export type AuthorRow = { id: number; name: string; social_url: string | null; avatar_asset_id: number | null; created_at: number };
export type AuthorListItem = { id: number; name: string; social_url: string | null; avatar_url: string | null; post_count: number };

const bad = (detail: string): Invalid => ({ ok: false, status: 422, error: 'invalid', detail });

export function validateAuthorInput(b: unknown): Valid<AuthorInput> | Invalid {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return bad('body must be a JSON object');
  const o = b as Record<string, unknown>;
  if (typeof o.name !== 'string' || o.name.trim().length < 1 || o.name.trim().length > 100) return bad('name is required (max 100 characters)');
  let social_url: string | null = null;
  if (o.social_url !== undefined && o.social_url !== null && o.social_url !== '') {
    if (typeof o.social_url !== 'string' || o.social_url.length > 2000 || !validateHttpUrl(o.social_url)) return bad('social_url must be an http(s) URL');
    social_url = o.social_url;
  }
  let avatar_asset_id: number | null = null;
  if (o.avatar_asset_id !== undefined && o.avatar_asset_id !== null) {
    if (typeof o.avatar_asset_id !== 'number' || !Number.isInteger(o.avatar_asset_id) || o.avatar_asset_id < 1) return bad('avatar_asset_id must be an asset id');
    avatar_asset_id = o.avatar_asset_id;
  }
  return { ok: true, value: { name: o.name.trim(), social_url, avatar_asset_id } };
}

const bump = (db: D1Like) => db.prepare(`UPDATE site_meta SET value=CAST(value AS INTEGER)+1 WHERE key='content_version'`);

export async function listAuthors(db: D1Like): Promise<AuthorListItem[]> {
  const { results } = await db
    .prepare(
      `SELECT au.id,au.name,au.social_url,a.r2_key AS avatar_key,(SELECT COUNT(*) FROM post_authors pa WHERE pa.author_id=au.id) AS post_count
       FROM authors au LEFT JOIN assets a ON a.id=au.avatar_asset_id ORDER BY au.name COLLATE NOCASE, au.id`,
    )
    .all<{ id: number; name: string; social_url: string | null; avatar_key: string | null; post_count: number }>();
  return results.map(({ avatar_key, ...r }) => ({ ...r, avatar_url: avatar_key ? `/media/${avatar_key}` : null }));
}

export const getAuthor = (db: D1Like, id: number) => db.prepare('SELECT id,name,social_url,avatar_asset_id,created_at FROM authors WHERE id=?').bind(id).first<AuthorRow>();

/** True when the asset id exists (or is null). */
export async function assetExists(db: D1Like, id: number | null): Promise<boolean> {
  return id === null || !!(await db.prepare('SELECT 1 AS x FROM assets WHERE id=?').bind(id).first());
}

export async function createAuthor(db: D1Like, a: AuthorInput, actor: string, now: number): Promise<AuthorRow> {
  const res = await db.batch([
    db.prepare('INSERT INTO authors (name,social_url,avatar_asset_id,created_at) VALUES (?,?,?,?)').bind(a.name, a.social_url, a.avatar_asset_id, now),
    db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES ('create','author',last_insert_rowid(),?,?,?)`).bind(`create author "${a.name}"`, actor, now),
    bump(db),
  ]);
  const id = res[0].meta?.last_row_id as number;
  return (await getAuthor(db, id)) as AuthorRow;
}

export async function updateAuthor(db: D1Like, id: number, a: AuthorInput, actor: string, now: number): Promise<AuthorRow | null> {
  const res = await db.batch([
    db.prepare('UPDATE authors SET name=?,social_url=?,avatar_asset_id=? WHERE id=?').bind(a.name, a.social_url, a.avatar_asset_id, id),
    db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT 'update','author',id,?,?,? FROM authors WHERE id=?`).bind(`update author "${a.name}"`, actor, now, id),
    bump(db),
  ]);
  return res[0].meta?.changes ? getAuthor(db, id) : null;
}

export async function deleteAuthor(db: D1Like, id: number, actor: string, now: number): Promise<'ok' | 'not_found' | 'in_use'> {
  const cur = await getAuthor(db, id);
  if (!cur) return 'not_found';
  const used = await db.prepare('SELECT COUNT(*) AS n FROM post_authors WHERE author_id=?').bind(id).first<{ n: number }>();
  if (used && used.n > 0) return 'in_use';
  try {
    await db.batch([
      db.prepare('DELETE FROM authors WHERE id=?').bind(id),
      db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES ('delete','author',?,?,?,?)`).bind(id, `delete author "${cur.name}"`, actor, now),
      bump(db),
    ]);
  } catch (e) {
    if (/FOREIGN KEY/i.test(String((e as Error)?.message ?? e))) return 'in_use'; // linked between the check and the delete
    throw e;
  }
  return 'ok';
}
