// D1 access for site content. One write = row + revision + audit + site_version in one batch, as for posts (db.ts).
import type { Checked } from './content-validate.ts';
import type { ContentRow, Kind } from './content-types.ts';
import type { Override } from './content-render.ts';
import { ConflictError } from './db.ts';
import type { D1Like } from './types.ts';

type Raw = Omit<ContentRow, 'data'> & { data: string | null };
const COLS = 'id,kind,slug,data,markdown,html,version,updated_at';
const toRow = (r: Raw): ContentRow => ({ ...r, data: r.data === null ? null : JSON.parse(r.data) });

export async function listContent(db: D1Like): Promise<ContentRow[]> {
  return (await db.prepare(`SELECT ${COLS} FROM site_content ORDER BY id`).all<Raw>()).results.map(toRow);
}
export async function getContent(db: D1Like, id: number): Promise<ContentRow | null> {
  const r = await db.prepare(`SELECT ${COLS} FROM site_content WHERE id=?`).bind(id).first<Raw>();
  return r && toRow(r);
}

/** `value` null = back to the original. `expected` 0 = the section has never been saved. Throws ConflictError. */
export async function saveContent(
  db: D1Like,
  s: { id: number; kind: Kind; slug: string | null },
  expected: number,
  value: Checked | null,
  action: 'update' | 'reset' | 'restore' | 'add' | 'remove' | 'show',
  actor: string,
  now: number,
): Promise<ContentRow> {
  const cur = await db
    .prepare(`SELECT (SELECT version FROM site_content WHERE id=?) AS v, (SELECT MAX(version) FROM revisions WHERE entity='content' AND entity_id=?) AS last`)
    .bind(s.id, s.id)
    .first<{ v: number | null; last: number | null }>();
  if ((cur?.v ?? 0) !== expected) throw new ConflictError('version_conflict', cur?.v ?? 0);
  const next = (cur?.v ?? cur?.last ?? 0) + 1;
  const data = value ? JSON.stringify(value.data) : null;
  const md = value?.markdown ?? null;
  const html = value?.html ?? null;
  try {
    // If another write got in between, the unique (entity, entity_id, version) index of revisions rolls all of this back.
    await db.batch([
      db
        .prepare(
          `INSERT INTO site_content (${COLS}) VALUES (?,?,?,?,?,?,?,?)
           ON CONFLICT(id) DO UPDATE SET data=excluded.data,markdown=excluded.markdown,html=excluded.html,version=excluded.version,updated_at=excluded.updated_at WHERE site_content.version=excluded.version-1`,
        )
        .bind(s.id, s.kind, s.slug, data, md, html, next, now),
      db
        .prepare(
          `INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at)
           VALUES ('content',?,?,?,json_object('id',?,'kind',?,'slug',?,'data',json(?),'markdown',?,'html',?),?)`,
        )
        .bind(s.id, next, action, s.id, s.kind, s.slug, data, md, html, now),
      db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES (?,'content',?,?,?,?)`).bind(action, s.id, `${action} site content: ${s.slug ?? s.kind}`, actor, now),
      db.prepare(`UPDATE site_meta SET value=CAST(value AS INTEGER)+1 WHERE key='site_version'`),
    ]);
  } catch (e) {
    if (!/UNIQUE/i.test(String((e as Error)?.message ?? e))) throw e;
    throw new ConflictError('version_conflict', (await getContent(db, s.id))?.version ?? 0);
  }
  return (await getContent(db, s.id))!;
}

/** Rows (edited ones only) as the renderer takes them. */
export const toOverrides = (rows: ContentRow[]): Override[] => rows.filter((r) => r.data !== null).map((r) => ({ kind: r.kind, slug: r.slug, data: r.data, html: r.html }) as Override);

/** Cheap probe for the home page: the cache version, and whether anything is edited at all. */
export async function siteState(db: D1Like): Promise<{ version: number; edited: boolean }> {
  const r = await db.prepare(`SELECT (SELECT value FROM site_meta WHERE key='site_version') AS v, EXISTS(SELECT 1 FROM site_content WHERE data IS NOT NULL) AS e`).first<{ v: string | null; e: number }>();
  return { version: Number(r?.v ?? 0), edited: r?.e === 1 };
}

/** Version and edited rows read together, so a page is never stored under a version newer than its text. */
export async function siteOverrides(db: D1Like): Promise<{ version: number; overrides: Override[] }> {
  const [v, rows] = await db.batch([db.prepare(`SELECT value FROM site_meta WHERE key='site_version'`), db.prepare(`SELECT ${COLS} FROM site_content WHERE data IS NOT NULL`)]);
  return { version: Number((v.results as { value: string }[])[0]?.value ?? 0), overrides: toOverrides((rows.results as Raw[]).map(toRow)) };
}
