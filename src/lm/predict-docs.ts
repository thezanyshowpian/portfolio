// Where /api/predict gets its passages: the enabled documents in D1, memoised per isolate by docs_version, else the
// index bundled at build time. Also used by the admin retrieval tester, so both rank the same way. Never throws.
import indexJson from './data/index.ts';
import { buildSearchIndex } from './bm25.ts';
import type { Index } from './types.ts';
import type { D1Like } from '../server/types.ts';

export const BUNDLED = indexJson as unknown as Index;
/** Longest the D1 reads of one request may take, together. */
export const DOCS_TIMEOUT_MS = 500;
/** After a timeout, D1 is left alone this long, so a hanging database does not slow every request. */
export const DOCS_COOLDOWN_MS = 30_000;
const MAX_ROWS = 2000;

export type Corpus = {
  version: number;
  index: Index;
  /** chunk id -> where it came from (for the tester) */
  where: Map<string, { docId: number; title: string; pos: number }>;
};
export type DocsSource = 'documents' | 'no_db' | 'empty' | 'error' | 'timeout';
/** corpus is null whenever the bundled index must be used. */
export type Loaded = { corpus: Corpus | null; source: DocsSource };

type Row = { doc_id: number; pos: number; text: string; title: string };

// ---- module state (per isolate). Only finished results are kept: Workers may not share another request's I/O. ----
let memo: { version: number; corpus: Corpus | null } | null = null;
let previous: Corpus | null = null;
let skipUntil = 0;
export function __resetDocsForTests(): void { memo = null; previous = null; skipUntil = 0; }
/** The corpus this isolate served before the current one (accepts picks made just before an edit or an outage). */
export function previousCorpora(current: Corpus | null): Corpus[] {
  return [memo?.corpus, previous].filter((c): c is Corpus => !!c && c !== current);
}

const VERSION_SQL = `SELECT value FROM site_meta WHERE key='docs_version'`;
const PASSAGES_SQL = `SELECT p.doc_id, p.pos, p.text, d.title FROM doc_passages p JOIN docs d ON d.id=p.doc_id WHERE d.enabled=1 ORDER BY p.doc_id, p.pos LIMIT ${MAX_ROWS}`;

async function read(db: D1Like): Promise<Loaded> {
  const v = await db.prepare(VERSION_SQL).first<{ value: string }>();
  let version = Number(v?.value);
  if (!Number.isFinite(version)) return { corpus: null, source: 'empty' };
  if (!memo || memo.version !== version) {
    // one batch = one snapshot: the version and the passages cannot disagree
    const [vr, pr] = await db.batch([db.prepare(VERSION_SQL), db.prepare(PASSAGES_SQL)]);
    version = Number((vr.results?.[0] as { value: string } | undefined)?.value);
    const rows = (pr.results ?? []) as Row[];
    let corpus: Corpus | null = null;
    if (rows.length) {
      const chunks = rows.map((r) => ({ id: `${r.doc_id}#${r.pos}`, text: r.text }));
      const where = new Map(rows.map((r) => [`${r.doc_id}#${r.pos}`, { docId: r.doc_id, title: r.title, pos: r.pos }]));
      corpus = { version, index: buildSearchIndex(chunks), where };
    }
    // two requests may reload after one edit: the second must not push the older corpus out
    if (memo?.corpus && memo.version !== version) previous = memo.corpus;
    memo = { version, corpus };
  }
  return memo.corpus ? { corpus: memo.corpus, source: 'documents' } : { corpus: null, source: 'empty' };
}

export async function loadDocs(db: D1Like | undefined, opts: { timeoutMs?: number; now?: () => number } = {}): Promise<Loaded> {
  if (!db) return { corpus: null, source: 'no_db' };
  const now = opts.now ?? Date.now;
  if (now() < skipUntil) return { corpus: null, source: 'timeout' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = read(db);
    run.catch(() => {}); // a late failure after the time limit must not be unhandled
    const late = new Promise<null>((res) => { timer = setTimeout(() => res(null), opts.timeoutMs ?? DOCS_TIMEOUT_MS); });
    const got = await Promise.race([run, late]);
    if (got) return got;
    skipUntil = now() + DOCS_COOLDOWN_MS;
    return { corpus: null, source: 'timeout' };
  } catch {
    return { corpus: null, source: 'error' };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
