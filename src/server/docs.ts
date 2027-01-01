// Documents: validation and the write path. One write = one batch: the row, its passages, a revision, an audit row and
// docs_version. content_version is never touched.
import indexJson from '../lm/data/index.ts';
import { words } from '../lm/text.ts';
import { ConflictError } from './db.ts';
import { HttpError } from './http.ts';
import { looksBinary, normaliseText, splitPassages, type Passage } from './docs-passages.ts';
import type { D1Like, D1Stmt } from './types.ts';

/** At these caps a cold reload added about 2 ms to a request in local Node (scripts/lm/cpu-docs.ts; not Cloudflare-metered). */
export const DOC_LIMITS = {
  title: 120,
  /** Characters in one document. */
  text: 28_000,
  /** Across all enabled documents. */
  enabledWords: 4_000,
  enabledChars: 28_000,
  enabledPassages: 150,
  /** Stored documents, enabled or not. */
  docs: 50,
} as const;

export const DOC_SOURCES = ['txt', 'md', 'pdf', 'typed', 'seed'] as const;
export type DocSource = (typeof DOC_SOURCES)[number];

export type DocRow = {
  id: number; title: string; source: DocSource; text: string; enabled: number; words: number; passages: number;
  version: number; created_at: number; updated_at: number;
};

const LIST_COLS = 'id,title,source,enabled,words,passages,version,created_at,updated_at';
const COLS = `${LIST_COLS},text`;
const SNAPSHOT = `json_object('id',id,'title',title,'source',source,'text',text,'enabled',enabled,'version',version)`;

export function cleanTitle(v: unknown): string {
  const t = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (!t || t.length > DOC_LIMITS.title) throw new HttpError(422, 'invalid', `a document name is required (max ${DOC_LIMITS.title} characters)`);
  return t;
}

export function cleanText(v: unknown): { text: string; passages: Passage[] } {
  if (typeof v !== 'string') throw new HttpError(422, 'invalid', 'text is required');
  if (v.length > DOC_LIMITS.text * 2) throw new HttpError(413, 'too_large', `one document can hold ${DOC_LIMITS.text} characters`);
  // before normalising, which would turn the control characters into spaces
  if (looksBinary(v)) throw new HttpError(422, 'invalid', 'this is not a text file');
  const text = normaliseText(v);
  if (!text) throw new HttpError(422, 'invalid', 'the document has no text');
  if (text.length > DOC_LIMITS.text) throw new HttpError(413, 'too_large', `one document can hold ${DOC_LIMITS.text} characters`);
  return { text, passages: splitPassages(text) };
}

const sum = (p: Passage[]) => ({ words: p.reduce((a, x) => a + x.words, 0), chars: p.reduce((a, x) => a + x.text.length, 0), count: p.length });

/** Totals over enabled documents, optionally leaving one document out. */
export async function enabledTotals(db: D1Like, except = 0): Promise<{ words: number; chars: number; passages: number; docs: number }> {
  const r = await db
    .prepare(`SELECT COALESCE(SUM(p.words),0) AS words, COALESCE(SUM(length(p.text)),0) AS chars, COUNT(*) AS passages, COUNT(DISTINCT d.id) AS docs FROM doc_passages p JOIN docs d ON d.id=p.doc_id WHERE d.enabled=1 AND d.id<>?`)
    .bind(except)
    .first<{ words: number; chars: number; passages: number; docs: number }>();
  return r ?? { words: 0, chars: 0, passages: 0, docs: 0 };
}

type Size = { words: number; chars: number; count: number };

// The same caps in SQL, evaluated inside the write batch: the checks before it cannot see a write that runs at the same time.
const ENABLED = 'FROM doc_passages p JOIN docs d ON d.id=p.doc_id WHERE d.enabled=1';
const FITS = `(SELECT COALESCE(SUM(p.words),0)<=${DOC_LIMITS.enabledWords} AND COALESCE(SUM(length(p.text)),0)<=${DOC_LIMITS.enabledChars} AND COUNT(*)<=${DOC_LIMITS.enabledPassages} ${ENABLED})`;
const COUNT_FITS = `(SELECT COUNT(*) FROM docs)<=${DOC_LIMITS.docs}`;
/** Last statement(s) of a batch: invalid JSON raises when `ok` is false, so the whole batch rolls back. */
const capGuard = (db: D1Like, ok: string) => db.prepare(`SELECT json(CASE WHEN ${ok} THEN '1' ELSE 'over_cap' END)`);
const overCap = (e: unknown) => /malformed JSON/i.test(String((e as Error)?.message ?? e));
const raced = () => new HttpError(413, 'corpus_full', 'another change was saved at the same moment and together they are over the document limits; reload and try again');

async function assertRoom(db: D1Like): Promise<void> {
  const count = await db.prepare('SELECT COUNT(*) AS n FROM docs').first<{ n: number }>();
  if ((count?.n ?? 0) >= DOC_LIMITS.docs) throw new HttpError(413, 'corpus_full', `there can be at most ${DOC_LIMITS.docs} documents`);
}

/** Refuses (413) to enable more text than one request can afford to index. */
async function assertFits(db: D1Like, id: number, add: Size): Promise<void> {
  const have = await enabledTotals(db, id);
  if (have.words + add.words > DOC_LIMITS.enabledWords || have.chars + add.chars > DOC_LIMITS.enabledChars || have.passages + add.count > DOC_LIMITS.enabledPassages) {
    throw new HttpError(413, 'corpus_full', `switched-on documents can hold ${DOC_LIMITS.enabledWords} words, ${DOC_LIMITS.enabledChars} characters and ${DOC_LIMITS.enabledPassages} passages together; with this one it would be ${have.words + add.words} words, ${have.chars + add.chars} characters, ${have.passages + add.count} passages`);
  }
}

export async function getDoc(db: D1Like, id: number): Promise<DocRow | null> {
  return db.prepare(`SELECT ${COLS} FROM docs WHERE id=?`).bind(id).first<DocRow>();
}

export async function listDocs(db: D1Like, q?: string | null): Promise<Omit<DocRow, 'text'>[]> {
  const terms = words(q ?? '').slice(0, 8);
  if (!terms.length) return (await db.prepare(`SELECT ${LIST_COLS} FROM docs ORDER BY id`).all<DocRow>()).results;
  // Search box of the document list (retrieval for predictions does not use this index).
  const match = terms.map((t) => `"${t}"*`).join(' ');
  return (await db
    .prepare(`SELECT ${LIST_COLS} FROM docs WHERE id IN (SELECT p.doc_id FROM doc_passages_fts f JOIN doc_passages p ON p.id=f.rowid WHERE doc_passages_fts MATCH ?) ORDER BY id`)
    .bind(match)
    .all<DocRow>()).results;
}

export type DeletedDoc = { id: number; title: string; revision_id: number; deleted_at: number };

export async function listDeleted(db: D1Like): Promise<DeletedDoc[]> {
  return (await db
    .prepare(
      `SELECT r.entity_id AS id, json_extract(r.snapshot,'$.title') AS title, r.id AS revision_id, r.created_at AS deleted_at FROM revisions r
       WHERE r.entity='doc' AND r.action='delete' AND NOT EXISTS (SELECT 1 FROM docs d WHERE d.id=r.entity_id)
         AND r.version=(SELECT MAX(version) FROM revisions m WHERE m.entity='doc' AND m.entity_id=r.entity_id)
       ORDER BY r.id DESC LIMIT 50`,
    )
    .all<DeletedDoc>()).results;
}

// ---- write path ----
const GUARD = 'EXISTS (SELECT 1 FROM docs WHERE id=? AND version=?)';
const bump = (db: D1Like, guard: string, ...b: unknown[]) => db.prepare(`UPDATE site_meta SET value=CAST(value AS INTEGER)+1 WHERE key='docs_version' AND ${guard}`).bind(...b);
const audit = (db: D1Like, action: string, title: string, actor: string, now: number, from: string, ...b: unknown[]) =>
  db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) SELECT ?,'doc',id,?,?,? FROM docs WHERE ${from}`).bind(action, `${action} "${title}"`, actor, now, ...b);
const revision = (db: D1Like, action: string, now: number, from: string, ...b: unknown[]) =>
  db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'doc',id,version,?,${SNAPSHOT},? FROM docs WHERE ${from}`).bind(action, now, ...b);
/** All passages of the document named by `where` in one statement (json_each), inside the same batch. */
const insertPassages = (db: D1Like, passages: Passage[], where: string, ...b: unknown[]) =>
  db
    .prepare(`INSERT INTO doc_passages (doc_id,pos,text,words) SELECT d.id, j.key, json_extract(j.value,'$.text'), json_extract(j.value,'$.words') FROM docs d, json_each(?) j WHERE ${where}`)
    .bind(JSON.stringify(passages), ...b);

const clash = (e: unknown) => /UNIQUE/i.test(String((e as Error)?.message ?? e));

const NEWEST = 'id=(SELECT MAX(id) FROM docs)'; // AUTOINCREMENT: the row this batch has just inserted
const NEWEST_D = 'd.id=(SELECT MAX(id) FROM docs)';

export async function createDoc(db: D1Like, input: { title: unknown; text: unknown; source?: unknown; enabled?: unknown }, actor: string, now: number): Promise<DocRow> {
  const title = cleanTitle(input.title);
  const { text, passages } = cleanText(input.text);
  const source = DOC_SOURCES.includes(input.source as DocSource) && input.source !== 'seed' ? (input.source as DocSource) : 'typed';
  const enabled = input.enabled === false ? 0 : 1;
  await assertRoom(db);
  if (enabled) await assertFits(db, 0, sum(passages));
  const stmts = [
    db.prepare('INSERT INTO docs (title,source,text,enabled,words,passages,version,created_at,updated_at) VALUES (?,?,?,?,?,?,1,?,?)').bind(title, source, text, enabled, sum(passages).words, passages.length, now, now),
    insertPassages(db, passages, NEWEST_D),
    revision(db, 'create', now, NEWEST),
    audit(db, 'create', title, actor, now, NEWEST),
    bump(db, '1'),
    capGuard(db, enabled ? `${COUNT_FITS} AND ${FITS}` : COUNT_FITS),
  ];
  let out;
  try {
    out = await db.batch(stmts);
  } catch (e) {
    if (overCap(e)) throw raced();
    throw e;
  }
  const row = await getDoc(db, out[0].meta?.last_row_id as number);
  if (!row) throw new Error('create_failed');
  return row;
}

/** Fields left out keep their value. Passages are rewritten only when the text changes. */
export async function updateDoc(db: D1Like, id: number, expected: number, patch: { title?: unknown; text?: unknown; enabled?: unknown }, actor: string, now: number, action = 'update'): Promise<DocRow> {
  const cur = await getDoc(db, id);
  if (!cur) throw new ConflictError('not_found');
  if (cur.version !== expected) throw new ConflictError('version_conflict', cur.version);
  const title = patch.title === undefined ? cur.title : cleanTitle(patch.title);
  const fresh = patch.text === undefined ? null : cleanText(patch.text);
  const textChanged = !!fresh && fresh.text !== cur.text;
  const text = textChanged ? fresh.text : cur.text;
  if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') throw new HttpError(422, 'invalid', 'enabled must be true or false');
  const enabled = patch.enabled === undefined ? cur.enabled : patch.enabled ? 1 : 0;
  // unchanged text is not split again
  const size = textChanged ? sum(fresh.passages) : { words: cur.words, count: cur.passages, chars: 0 };
  const grows = !!enabled && (textChanged || !cur.enabled);
  if (grows) {
    if (!textChanged) size.chars = (await db.prepare('SELECT COALESCE(SUM(length(text)),0) AS n FROM doc_passages WHERE doc_id=?').bind(id).first<{ n: number }>())?.n ?? 0;
    await assertFits(db, id, size);
  }
  const next = expected + 1;
  const stmts: D1Stmt[] = [
    db.prepare('UPDATE docs SET title=?,text=?,enabled=?,words=?,passages=?,version=?,updated_at=? WHERE id=? AND version=?').bind(title, text, enabled, size.words, size.count, next, now, id, expected),
    ...(textChanged
      ? [db.prepare(`DELETE FROM doc_passages WHERE doc_id=? AND ${GUARD}`).bind(id, id, next), insertPassages(db, fresh.passages, 'd.id=? AND d.version=?', id, next)]
      : []),
    revision(db, action, now, 'id=? AND version=?', id, next),
    audit(db, action, title, actor, now, 'id=? AND version=?', id, next),
    bump(db, GUARD, id, next),
    ...(grows ? [capGuard(db, FITS)] : []),
  ];
  let changed: number | undefined;
  try {
    changed = (await db.batch(stmts))[0].meta?.changes;
  } catch (e) {
    if (overCap(e)) throw raced();
    // another write claimed this version first: the whole batch rolled back
    if (!clash(e)) throw e;
    changed = 0;
  }
  const row = await getDoc(db, id);
  if (!row) throw new ConflictError('not_found');
  if (!changed) throw new ConflictError('version_conflict', row.version);
  return row;
}

export async function deleteDoc(db: D1Like, id: number, expected: number, actor: string, now: number): Promise<void> {
  const cur = await getDoc(db, id);
  if (!cur) throw new ConflictError('not_found');
  if (cur.version !== expected) throw new ConflictError('version_conflict', cur.version);
  let changed: number | undefined;
  try {
    const out = await db.batch([
      // the snapshot keeps the last state under version+1, so a restore can continue from there
      db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) SELECT 'doc',id,version+1,'delete',${SNAPSHOT},? FROM docs WHERE id=? AND version=?`).bind(now, id, expected),
      audit(db, 'delete', cur.title, actor, now, 'id=? AND version=?', id, expected),
      bump(db, GUARD, id, expected),
      db.prepare(`DELETE FROM doc_passages WHERE doc_id=? AND ${GUARD}`).bind(id, id, expected),
      db.prepare('DELETE FROM docs WHERE id=? AND version=?').bind(id, expected),
    ]);
    changed = out[4].meta?.changes;
  } catch (e) {
    if (!clash(e)) throw e;
    changed = 0;
  }
  if (!changed) throw new ConflictError('version_conflict', (await getDoc(db, id))?.version);
}

export type Revision = { id: number; entity: string; entity_id: number; version: number; action: string; snapshot: string; created_at: number };

export async function getRevision(db: D1Like, revId: number): Promise<Revision | null> {
  return db.prepare(`SELECT id,entity,entity_id,version,action,snapshot,created_at FROM revisions WHERE id=? AND entity='doc'`).bind(revId).first<Revision>();
}
export async function listRevisions(db: D1Like, id: number): Promise<Omit<Revision, 'snapshot' | 'entity' | 'entity_id'>[]> {
  return (await db.prepare(`SELECT id,version,action,created_at FROM revisions WHERE entity='doc' AND entity_id=? ORDER BY version DESC LIMIT 100`).bind(id).all<Revision>()).results;
}

/**
 * Title and text of the revision become a new version. An existing document stays switched on or off as it is now; a
 * deleted one comes back under its old id, switched off, so nothing reappears publicly by itself.
 */
export async function restoreRevision(db: D1Like, revId: number, actor: string, now: number): Promise<{ row: DocRow; recreated: boolean }> {
  const rev = await getRevision(db, revId);
  if (!rev) throw new ConflictError('not_found');
  const snap = JSON.parse(rev.snapshot) as { title: string; text: string; source: DocSource };
  const cur = await getDoc(db, rev.entity_id);
  if (cur) return { row: await updateDoc(db, cur.id, cur.version, { title: snap.title, text: snap.text }, actor, now, 'restore'), recreated: false };
  await assertRoom(db);
  const { text, passages } = cleanText(snap.text);
  const last = await db.prepare(`SELECT MAX(version) AS v FROM revisions WHERE entity='doc' AND entity_id=?`).bind(rev.entity_id).first<{ v: number }>();
  const version = (last?.v ?? 0) + 1;
  const id = rev.entity_id;
  try {
    await db.batch([
      db.prepare('INSERT INTO docs (id,title,source,text,enabled,words,passages,version,created_at,updated_at) VALUES (?,?,?,?,0,?,?,?,?,?)').bind(id, snap.title, snap.source, text, sum(passages).words, passages.length, version, now, now),
      insertPassages(db, passages, 'd.id=?', id),
      revision(db, 'restore', now, 'id=?', id),
      audit(db, 'restore', snap.title, actor, now, 'id=?', id),
      bump(db, '1'),
      capGuard(db, COUNT_FITS),
    ]);
  } catch (e) {
    if (overCap(e)) throw raced();
    if (!clash(e)) throw e;
    throw new ConflictError('version_conflict', (await getDoc(db, id))?.version);
  }
  const row = await getDoc(db, id);
  if (!row) throw new Error('restore_failed');
  return { row, recreated: true };
}

// ---- seed ----
/** The documents the site shipped with, rebuilt from the bundled index (so there is no second copy to drift). */
export function seedDocs(): { title: string; text: string }[] {
  const by = new Map<string, string[]>();
  for (const c of (indexJson as { chunks: { id: string; text: string }[] }).chunks) {
    const stem = c.id.slice(0, c.id.lastIndexOf('#'));
    by.set(stem, [...(by.get(stem) ?? []), c.text]);
  }
  return [...by].map(([title, blocks]) => ({ title, text: blocks.join('\n\n') }));
}

export async function isSeeded(db: D1Like): Promise<boolean> {
  return !!(await db.prepare(`SELECT 1 AS x FROM site_meta WHERE key='docs_seeded'`).first());
}

/**
 * Once ever: the marker, not the presence of a document, decides. An edited or deleted seed document is therefore never
 * overwritten or brought back. All in one batch, so a second caller sees the marker. A document that would take the
 * switched-on set over its caps is added switched off. With no room under the document cap nothing is written and no
 * marker is set (not an error: the Documents tab calls this before it lists).
 */
export async function seed(db: D1Like, actor: string, now: number): Promise<number> {
  if (await isSeeded(db)) return 0;
  const unseeded = `NOT EXISTS (SELECT 1 FROM site_meta WHERE key='docs_seeded')`;
  const docs = seedDocs();
  const have = await db.prepare('SELECT COUNT(*) AS n FROM docs').first<{ n: number }>();
  if ((have?.n ?? 0) + docs.length > DOC_LIMITS.docs) return 0;
  // Evaluated row by row inside the batch, so the seed documents before this one are counted too.
  const fits = `(SELECT COALESCE(SUM(p.words),0)+?<=${DOC_LIMITS.enabledWords} AND COALESCE(SUM(length(p.text)),0)+?<=${DOC_LIMITS.enabledChars} AND COUNT(*)+?<=${DOC_LIMITS.enabledPassages} ${ENABLED})`;
  try {
    await db.batch([
      ...docs.flatMap(({ title, text }) => {
        const passages = splitPassages(text);
        const size = sum(passages);
        return [
          db.prepare(`INSERT INTO docs (title,source,text,enabled,words,passages,version,created_at,updated_at) SELECT ?,'seed',?,${fits},?,?,1,?,? WHERE ${unseeded}`).bind(title, text, size.words, size.chars, size.count, size.words, passages.length, now, now),
          insertPassages(db, passages, `${NEWEST_D} AND ${unseeded}`),
          revision(db, 'create', now, `${NEWEST} AND ${unseeded}`),
          audit(db, 'seed', title, actor, now, `${NEWEST} AND ${unseeded}`),
        ];
      }),
      bump(db, unseeded),
      capGuard(db, `NOT (${unseeded}) OR ${COUNT_FITS}`),
      db.prepare(`INSERT OR IGNORE INTO site_meta (key,value) VALUES ('docs_seeded','1')`),
    ]);
  } catch (e) {
    if (overCap(e)) return 0;
    throw e;
  }
  return docs.length;
}
