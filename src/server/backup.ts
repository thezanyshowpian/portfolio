// Nightly and on-demand backup of the D1 tables to R2, shared by workers/backup (cron) and the dashboard route.
//
// Free plan: 10 ms CPU and 50 subrequests per invocation. So one call of backupStep() does a small, bounded amount
// of work and writes one object, backups/<run>/part-NNNNN.jsonl; the cursor lives in backup_runs. manifest.json is
// written last, so a run without it is incomplete. Values are copied as they come (no parsing of posts). Rows larger
// than the step budget are cut into pieces with substr() and spread over several parts.
//
// Line formats in a part:
//   {"t":table,"v":[...]}                 a whole row, values in manifest column order (BLOB = {"b":hex})
//   {"t":table,"big":[...key],"v":[...]}  a large row; the large columns are null here
//   {"c":colIndex,"s":piece}              next piece of a large column of the last "big" row ({"b":hex} for BLOB)
import type { D1Like, R2Like } from './types.ts';

export const PREFIX = 'backups/';
/** Never backed up: the salt and visitor rows are purged after 2 days, which 14 daily copies would defeat. */
export const EXCLUDED = ['usage_salt', 'usage_visitors', 'backup_runs', '_restore_stage', 'd1_migrations'];
export const KEEP_DAYS = 14;
/** Manual backups are counted on their own: the newest this many are kept, whatever their age. */
export const KEEP_MANUAL = 5;
/** Approximate bytes of row data per step, hence per part. */
export const STEP_BYTES = 256 * 1024;
/** Characters of one large value per piece (up to 4 bytes each). */
const PIECE_CHARS = 64 * 1024;
/** A column this large in a large row is sent in pieces. */
const BIG_COLUMN = 16 * 1024;
const PAGE_ROWS = 200;
/** D1 round trips per step; leaves room under the 50-subrequest limit. */
const MAX_QUERIES = 30;
const LEASE_MS = 30_000;
const MAX_FAILURES = 5;
/** Smallest step tried after repeated failures. */
const MIN_STEP_BYTES = 32 * 1024;
const MAX_RESTARTS = 2;
/** A running backup older than this is given up and started again. */
const STALE_MS = 48 * 3600_000;

export type TableInfo = { name: string; cols: string[]; key: string[]; pk: string[]; notNull: string[]; fks: { from: string; table: string; to: string | null }[] };
export type Manifest = {
  v: 1;
  run: string;
  started_at: number;
  finished_at: number;
  consistent: boolean;
  parts: number;
  rows: number;
  bytes: number;
  migrations: string[];
  fts: string[];
  sequences: [string, number][];
  tables: TableInfo[];
};

type BigRow = { key: unknown[]; cols: number[]; ci: number; off: number; sizes: string };
type State = { tables: TableInfo[]; fts: string[]; migrations: string[]; ti: number; after: unknown[] | null; big: BigRow | null; mark: string; restarts: number };

export type Run = {
  id: number;
  name: string;
  source: 'cron' | 'manual';
  status: 'running' | 'ok' | 'failed' | 'pruned';
  started_at: number;
  updated_at: number;
  finished_at: number | null;
  parts: number;
  rows: number;
  bytes: number;
  consistent: number;
  failures: number;
  lease_until: number;
  error: string | null;
  state: string;
};

export const partKey = (name: string, n: number) => `${PREFIX}${name}/part-${String(n).padStart(5, '0')}.jsonl`;
export const manifestKey = (name: string) => `${PREFIX}${name}/manifest.json`;

export const getRun = (db: D1Like, id: number) => db.prepare('SELECT * FROM backup_runs WHERE id=?').bind(id).first<Run>();
export const runningRun = (db: D1Like) => db.prepare("SELECT * FROM backup_runs WHERE status='running' ORDER BY id DESC LIMIT 1").first<Run>();

const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;
const hex = (b: ArrayLike<number>) => Array.from(b, (x) => (x & 255).toString(16).padStart(2, '0')).join('');
/** D1 returns a BLOB as a number array (node:sqlite as Uint8Array). */
const encode = (v: unknown): unknown => (v instanceof ArrayBuffer ? { b: hex(new Uint8Array(v)) } : Array.isArray(v) || v instanceof Uint8Array ? { b: hex(v as ArrayLike<number>) } : v);

async function all<T = Record<string, unknown>>(db: D1Like, sql: string, ...params: unknown[]): Promise<T[]> {
  const st = db.prepare(sql);
  return (await (params.length ? st.bind(...params) : st).all<T>()).results;
}

/** Tables to copy, found at run time so that other features' tables are included without a change here. */
export async function discover(db: D1Like): Promise<{ tables: TableInfo[]; fts: string[]; migrations: string[] }> {
  const master = await all<{ name: string; sql: string | null }>(db, "SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name");
  const virtual = master.filter((t) => /^\s*create\s+virtual\s+table/i.test(t.sql ?? ''));
  const skip = new Set([...EXCLUDED, ...virtual.map((t) => t.name), ...virtual.flatMap((v) => ['data', 'idx', 'content', 'docsize', 'config'].map((s) => `${v.name}_${s}`))]);
  const names = master.filter((t) => !skip.has(t.name) && !/^(sqlite_|_cf_)/.test(t.name));
  const info = await db.batch(names.flatMap((t) => [db.prepare(`PRAGMA table_info(${ident(t.name)})`), db.prepare(`PRAGMA foreign_key_list(${ident(t.name)})`)]));
  const tables = names.map((t, i): TableInfo => {
    const cols = (info[2 * i].results ?? []) as { name: string; pk: number; notnull: number }[];
    const fks = (info[2 * i + 1].results ?? []) as { from: string; table: string; to: string | null }[];
    const pk = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    const withoutRowid = /\bwithout\s+rowid\b/i.test(t.sql ?? '');
    return { name: t.name, cols: cols.map((c) => c.name), key: withoutRowid ? pk : ['rowid'], pk, notNull: cols.filter((c) => c.notnull).map((c) => c.name), fks: fks.map((f) => ({ from: f.from, table: f.table, to: f.to })) };
  });
  const hasMig = master.some((t) => t.name === 'd1_migrations');
  const migrations = hasMig ? (await all<{ name: string }>(db, 'SELECT name FROM d1_migrations ORDER BY id')).map((r) => r.name) : [];
  return { tables, fts: virtual.filter((v) => /\bfts[345]\b/i.test(v.sql ?? '')).map((v) => v.name), migrations };
}

/** Changes whenever an admin write happens (audit row or new AUTOINCREMENT id). Readers posting comments is not one: it must not restart a running backup. */
async function writeMark(db: D1Like): Promise<string> {
  const r = await db.prepare('SELECT (SELECT MAX(id) FROM audit) AS a, (SELECT SUM(seq) FROM sqlite_sequence WHERE name NOT IN (\'backup_runs\',\'comments\')) AS s, (SELECT group_concat(value) FROM site_meta) AS m').first();
  return JSON.stringify(r);
}

export async function startRun(db: D1Like, source: Run['source'], now: number): Promise<Run> {
  const d = await discover(db);
  const state: State = { ...d, ti: 0, after: null, big: null, mark: await writeMark(db), restarts: 0 };
  const name = new Date(now).toISOString().slice(0, 19).replaceAll(':', '-') + '-' + Array.from(crypto.getRandomValues(new Uint8Array(3)), (x) => x.toString(16).padStart(2, '0')).join('');
  // Only one running backup: if the other caller got there first, its run is returned.
  await db
    .prepare("INSERT INTO backup_runs (name,source,status,started_at,updated_at,state) SELECT ?,?,'running',?,?,? WHERE NOT EXISTS (SELECT 1 FROM backup_runs WHERE status='running')")
    .bind(name, source, now, now, JSON.stringify(state))
    .run();
  return (await runningRun(db)) as Run;
}

type Chunk = { lines: string[]; size: number; rows: number; queries: number };

/** Reads the next rows into `out`, moving the cursor in `s`. Stops at the byte or query budget. */
async function collect(db: D1Like, s: State, out: Chunk, budget: number): Promise<void> {
  const push = (o: unknown) => {
    const line = JSON.stringify(o) + '\n';
    out.lines.push(line);
    out.size += line.length;
  };
  while (s.ti < s.tables.length && out.size < budget && out.queries < MAX_QUERIES) {
    const t = s.tables[s.ti];
    const keys = t.key.map((k) => (k === 'rowid' ? 'rowid' : ident(k)));
    const tuple = `(${keys.join(',')})`;
    const marks = `(${keys.map(() => '?').join(',')})`;
    const keySel = keys.map((k, i) => `${k} AS _k${i}`).join(',');
    const keyOf = (r: Record<string, unknown>) => keys.map((_, i) => r[`_k${i}`]);
    const rowOf = (r: Record<string, unknown>) => t.cols.map((c) => encode(r[c]));

    if (s.big) {
      const b = s.big;
      const where = `FROM ${ident(t.name)} WHERE ${tuple} = ${marks}`;
      if (b.ci < b.cols.length) {
        const col = ident(t.cols[b.cols[b.ci]]);
        out.queries++;
        const [r] = await all(db, `SELECT substr(${col}, ?, ?) AS s ${where}`, b.off + 1, PIECE_CHARS, ...b.key);
        const piece = r?.s as string | number[] | undefined;
        if (piece?.length) {
          push({ c: b.cols[b.ci], s: encode(piece) });
          b.off += PIECE_CHARS;
        }
        if (!piece || piece.length < PIECE_CHARS) (b.ci++, (b.off = 0));
        continue;
      }
      // All pieces are written. If the row changed meanwhile, the pieces may mix two versions: copy it again.
      out.queries++;
      const now = await columnSizes(db, t, keys, b.key);
      s.big = null;
      if (now === null || now.sizes === b.sizes) s.after = b.key;
      continue;
    }

    const size = t.cols.map((c) => `COALESCE(length(CAST(${ident(c)} AS BLOB)),0)`).join('+');
    const after = s.after ? `WHERE ${tuple} > ${marks}` : '';
    out.queries++;
    const page = await all(db, `SELECT ${keySel}, ${size} AS _b FROM ${ident(t.name)} ${after} ORDER BY ${keys.join(',')} LIMIT ${PAGE_ROWS}`, ...(s.after ?? []));
    if (!page.length) {
      s.ti++;
      s.after = null;
      continue;
    }
    let take = 0;
    let bytes = 0;
    while (take < page.length && out.size + bytes + Number(page[take]._b) <= budget) bytes += Number(page[take++]._b);
    if (take) {
      const to = keyOf(page[take - 1]);
      out.queries++;
      const rows = await all(db, `SELECT * FROM ${ident(t.name)} WHERE ${s.after ? `${tuple} > ${marks} AND ` : ''}${tuple} <= ${marks} ORDER BY ${keys.join(',')}`, ...(s.after ?? []), ...to);
      for (const r of rows) push({ t: t.name, v: rowOf(r) });
      out.rows += rows.length;
      s.after = to;
      continue;
    }
    if (out.size) break; // the next row starts the next part
    // One row alone is over the budget: copy its small columns now and its large ones in pieces.
    const key = keyOf(page[0]);
    out.queries += 2;
    const info = await columnSizes(db, t, keys, key);
    if (!info) continue;
    const sel = t.cols.map((c, i) => (info.large.includes(i) ? `NULL AS ${ident(c)}` : ident(c))).join(',');
    const [r] = await all(db, `SELECT ${sel} FROM ${ident(t.name)} WHERE ${tuple} = ${marks}`, ...key);
    if (!r) continue;
    push({ t: t.name, big: key, v: rowOf(r) });
    out.rows++;
    s.big = { key, cols: info.large, ci: 0, off: 0, sizes: info.sizes };
  }
}

/** Byte length of every column of one row, and which columns to send in pieces. A value with a NUL byte is never cut
 * (substr() stops at NUL). */
async function columnSizes(db: D1Like, t: TableInfo, keys: string[], key: unknown[]): Promise<{ sizes: string; large: number[] } | null> {
  const sel = t.cols.map((c, i) => `length(CAST(${ident(c)} AS BLOB)) AS s${i}, instr(CAST(${ident(c)} AS BLOB), X'00') AS z${i}`);
  // D1 allows 100 result columns, so very wide tables are asked in two goes.
  const row: Record<string, unknown> = {};
  for (let i = 0; i < sel.length; i += 50) {
    const [r] = await all(db, `SELECT ${sel.slice(i, i + 50).join(',')} FROM ${ident(t.name)} WHERE (${keys.join(',')}) = (${keys.map(() => '?').join(',')})`, ...key);
    if (!r) return null;
    Object.assign(row, r);
  }
  return {
    sizes: JSON.stringify(t.cols.map((_, i) => row[`s${i}`])),
    large: t.cols.map((_, i) => i).filter((i) => Number(row[`s${i}`]) > BIG_COLUMN && !Number(row[`z${i}`])),
  };
}

const deleteRun = async (bucket: R2Like, name: string, parts: number) => {
  const keys = [manifestKey(name), ...Array.from({ length: parts }, (_, i) => partKey(name, i + 1))];
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
};

/**
 * Keeps the newest good automatic run of each of the last KEEP_DAYS days that have one and, independently, the newest
 * KEEP_MANUAL manual runs. Only called after a success.
 */
export async function prune(db: D1Like, bucket: R2Like, now: number): Promise<number> {
  const runs = await all<{ id: number; name: string; parts: number; source: Run['source']; started_at: number }>(db, "SELECT id,name,parts,source,started_at FROM backup_runs WHERE status='ok' ORDER BY started_at DESC, id DESC");
  const days = new Set<number>();
  let manual = 0;
  const drop = runs.filter((r) => {
    if (r.source === 'manual') return ++manual > KEEP_MANUAL;
    const day = Math.floor(r.started_at / 86_400_000);
    if (days.has(day)) return true;
    days.add(day);
    return days.size > KEEP_DAYS;
  });
  for (const r of drop.slice(0, 5)) {
    await deleteRun(bucket, r.name, r.parts);
    await db.prepare("UPDATE backup_runs SET status='pruned' WHERE id=?").bind(r.id).run();
  }
  await db.prepare("DELETE FROM backup_runs WHERE status IN ('pruned','failed') AND started_at < ?").bind(now - 60 * 86_400_000).run();
  return drop.length;
}

export type StepResult = { run: Run; done: boolean; busy: boolean };

/** Does one bounded piece of work on a running backup. `busy` = another caller holds it right now. */
export async function backupStep(db: D1Like, bucket: R2Like, id: number, now: number, budget = STEP_BYTES): Promise<StepResult> {
  // The attempt is counted when it is claimed and cleared when it succeeds: a step that the platform kills (CPU or
  // subrequest limit) never reaches the catch below.
  const claim = await db.prepare("UPDATE backup_runs SET lease_until=?, failures=failures+1 WHERE id=? AND status='running' AND lease_until<=?").bind(now + LEASE_MS, id, now).run();
  const run = await getRun(db, id);
  if (!run) throw new Error('no such backup run');
  if (!claim.meta?.changes) return { run, done: run.status !== 'running', busy: run.status === 'running' };
  const giveUp = async (message: string) => {
    await db.prepare("UPDATE backup_runs SET status='failed', error=?, lease_until=0, updated_at=? WHERE id=?").bind(message, now, id).run();
    await deleteRun(bucket, run.name, run.parts + 1).catch(() => {});
    console.error('backup failed', message);
    return { run: (await getRun(db, id)) as Run, done: true, busy: false };
  };
  if (run.failures > MAX_FAILURES) return giveUp(run.error ?? 'every attempt was stopped by the platform limits');
  try {
    const s = JSON.parse(run.state) as State;
    let { parts, rows, bytes } = run;
    let status: Run['status'] = 'running';
    let consistent = 1;
    const out: Chunk = { lines: [], size: 0, rows: 0, queries: 0 };
    // Smaller and smaller steps after failed attempts, in case the step itself was too big.
    await collect(db, s, out, Math.max(Math.min(budget, MIN_STEP_BYTES), budget >> (run.failures - 1)));
    if (out.lines.length) {
      const body = new TextEncoder().encode(out.lines.join(''));
      await bucket.put(partKey(run.name, parts + 1), body.buffer as ArrayBuffer, { httpMetadata: { contentType: 'application/x-ndjson' } });
      parts++;
      rows += out.rows;
      bytes += body.length;
    }
    if (s.ti >= s.tables.length) {
      const mark = await writeMark(db);
      if (mark !== s.mark && s.restarts < MAX_RESTARTS) {
        // Something was edited while we were copying: start over so that the copy is one consistent state.
        await deleteRun(bucket, run.name, parts);
        Object.assign(s, { ti: 0, after: null, big: null, mark, restarts: s.restarts + 1 });
        parts = rows = bytes = 0;
      } else {
        consistent = mark === s.mark ? 1 : 0;
        const sequences = (await all<{ name: string; seq: number }>(db, 'SELECT name, seq FROM sqlite_sequence')).filter((r) => s.tables.some((t) => t.name === r.name)).map((r): [string, number] => [r.name, r.seq]);
        const manifest: Manifest = { v: 1, run: run.name, started_at: run.started_at, finished_at: now, consistent: consistent === 1, parts, rows, bytes, migrations: s.migrations, fts: s.fts, sequences, tables: s.tables };
        await bucket.put(manifestKey(run.name), JSON.stringify(manifest) + '\n', { httpMetadata: { contentType: 'application/json' } });
        status = 'ok';
      }
    }
    await db
      .prepare('UPDATE backup_runs SET status=?, state=?, parts=?, rows=?, bytes=?, consistent=?, failures=0, error=NULL, lease_until=0, updated_at=?, finished_at=? WHERE id=?')
      .bind(status, status === 'ok' ? '{}' : JSON.stringify(s), parts, rows, bytes, consistent, now, status === 'ok' ? now : null, id)
      .run();
    if (status === 'ok') await prune(db, bucket, now).catch((e) => console.error('backup prune failed', e));
    return { run: (await getRun(db, id)) as Run, done: status === 'ok', busy: false };
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 300);
    if (run.failures >= MAX_FAILURES) return giveUp(message);
    await db.prepare('UPDATE backup_runs SET error=?, lease_until=0, updated_at=? WHERE id=?').bind(message, now, id).run();
    console.error('backup step failed', message);
    return { run: (await getRun(db, id)) as Run, done: false, busy: false };
  }
}

/** Gives up a run that has not finished in STALE_MS and removes its parts. */
export async function abandonIfStale(db: D1Like, bucket: R2Like, run: Run | null, now: number): Promise<Run | null> {
  if (!run || now - run.started_at < STALE_MS) return run;
  await db.prepare("UPDATE backup_runs SET status='failed', error='did not finish in 48 hours', lease_until=0, updated_at=? WHERE id=?").bind(now, run.id).run();
  await deleteRun(bucket, run.name, run.parts + 1).catch(() => {});
  return null;
}

/** One cron tick: resume the running backup, or start tonight's, or do nothing (one cheap read or two). */
export async function cronTick(db: D1Like, bucket: R2Like, now: number): Promise<StepResult | null> {
  let run = await abandonIfStale(db, bucket, await runningRun(db), now);
  if (!run) {
    const today = now - (now % 86_400_000);
    const r = await db
      .prepare("SELECT SUM(status IN ('ok','pruned')) AS ok, SUM(status='failed') AS failed FROM backup_runs WHERE source='cron' AND started_at>=?")
      .bind(today)
      .first<{ ok: number | null; failed: number | null }>();
    if (r?.ok || (r?.failed ?? 0) >= 3) return null;
    // Finding the tables uses a good part of one invocation's budget: the first part is the next tick's work.
    return { run: await startRun(db, 'cron', now), done: false, busy: false };
  }
  return backupStep(db, bucket, run.id, now);
}
