// Turns a downloaded backup (manifest line + part lines) into SQL for a freshly migrated database. Runs on the
// owner's machine only (workers/backup/restore.ts) and in tests; no Function imports it.
//
// D1 limits one statement to 100 KB, while a post can be 2 MB. So values are written as hex (no quoting or statement
// splitting problems) and large ones are first assembled piece by piece in a staging table, then inserted in one go
// (appending to the real row would break CHECK constraints such as json_valid half way).
import type { Manifest, TableInfo } from './backup.ts';

export const MAX_STATEMENT = 100_000;
const STATEMENT_BUDGET = 90_000;
const PIECE_BYTES = 40_000;

type Value = null | number | string | { b: string };

const ident = (s: string) => `"${s.replaceAll('"', '""')}"`;
const toHex = (s: string) => Buffer.from(s, 'utf8').toString('hex');
const literal = (v: Value): string => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : typeof v === 'string' ? (v ? `CAST(X'${toHex(v)}' AS TEXT)` : "''") : `X'${v.b}'`);

export function parseBackup(text: string): { manifest: Manifest; rows: Map<string, Value[][]> } {
  const lines = text.split('\n').filter(Boolean);
  const manifest = JSON.parse(lines[0] ?? 'null') as Manifest;
  if (manifest?.v !== 1 || !Array.isArray(manifest.tables)) throw new Error('this file does not start with a backup manifest');
  const byKey = new Map<string, Map<string, Value[]>>(manifest.tables.map((t) => [t.name, new Map()]));
  let big: Value[] | null = null;
  let pieces = new Map<number, string[]>();
  const flush = () => {
    if (big) for (const [c, p] of pieces) big[c] = p[0].startsWith('\0b') ? { b: p.map((x) => x.slice(2)).join('') } : p.join('');
    pieces = new Map();
    big = null;
  };
  let n = 0;
  for (const line of lines.slice(1)) {
    const o = JSON.parse(line) as { t?: string; v?: Value[]; big?: unknown[]; c?: number; s?: string | { b: string } };
    if (o.c !== undefined) {
      if (!big) throw new Error('a piece without its row');
      const list = pieces.get(o.c) ?? [];
      list.push(typeof o.s === 'string' ? o.s : '\0b' + o.s!.b);
      pieces.set(o.c, list);
      continue;
    }
    flush();
    const rows = byKey.get(o.t!);
    if (!rows) throw new Error(`row for unknown table ${o.t}`);
    // A large row that changed during the backup appears twice (the second time maybe as a small one): by primary
    // key, the later copy wins.
    const t = manifest.tables.find((x) => x.name === o.t)!;
    rows.set(t.pk.length ? JSON.stringify(t.pk.map((k) => o.v![t.cols.indexOf(k)])) : o.big ? JSON.stringify(o.big) : `#${n++}`, o.v!);
    if (o.big) big = o.v!;
  }
  flush();
  const rows = new Map([...byKey].map(([t, m]) => [t, [...m.values()]]));
  // The manifest records the size of all parts together, so a truncated or partial download is refused.
  const got = Buffer.byteLength(text.slice(text.indexOf('\n') + 1));
  if (got !== manifest.bytes) throw new Error(`the parts are ${got} bytes but the manifest says ${manifest.bytes}: a part is missing or damaged`);
  return { manifest, rows };
}

/** Parents before children. A nullable column that would have to point forward is filled in afterwards. */
function order(tables: TableInfo[]): { table: TableInfo; later: string[] }[] {
  const names = new Set(tables.map((t) => t.name));
  const placed = new Set<string>();
  const out: { table: TableInfo; later: string[] }[] = [];
  let todo = [...tables];
  while (todo.length) {
    const open = (t: TableInfo) => t.fks.filter((f) => names.has(f.table) && !placed.has(f.table));
    const free = todo.find((t) => !open(t).length) ?? todo.find((t) => open(t).every((f) => !t.notNull.includes(f.from) && !t.pk.includes(f.from)));
    if (!free) throw new Error(`required foreign keys form a cycle: ${todo.map((t) => t.name).join(', ')}`);
    out.push({ table: free, later: [...new Set(open(free).map((f) => f.from))] });
    placed.add(free.name);
    todo = todo.filter((t) => t !== free);
  }
  return out;
}

export function restoreSql(text: string): { statements: string[]; warnings: string[]; rows: number; manifest: Manifest } {
  const { manifest, rows } = parseBackup(text);
  const warnings: string[] = [];
  if (!manifest.consistent) warnings.push('the data was edited while this backup was taken; check recent changes after restoring');
  const plan = order(manifest.tables);
  const byName = new Map(manifest.tables.map((t) => [t.name, t]));

  // Rows whose parent is not in the backup (only possible if it was edited during the backup).
  for (const { table: t } of plan) {
    for (const f of t.fks) {
      const parent = byName.get(f.table);
      if (!parent) continue;
      const to = parent.cols.indexOf(f.to ?? parent.pk[0]);
      const have = new Set((rows.get(f.table) ?? []).map((r) => r[to]));
      const from = t.cols.indexOf(f.from);
      const kept = (rows.get(t.name) ?? []).filter((r) => {
        if (r[from] === null || have.has(r[from])) return true;
        warnings.push(`${t.name}.${f.from}=${String(r[from])} has no ${f.table} row`);
        if (t.notNull.includes(f.from) || t.pk.includes(f.from)) return false;
        r[from] = null;
        return true;
      });
      rows.set(t.name, kept);
    }
  }

  const out: string[] = ['DROP TABLE IF EXISTS _restore_stage;', 'CREATE TABLE _restore_stage (id INTEGER PRIMARY KEY, v BLOB);'];
  // Clear what the migrations seeded, children first.
  for (const { table: t, later } of plan) for (const c of later) out.push(`UPDATE ${ident(t.name)} SET ${ident(c)}=NULL;`);
  for (const { table: t } of [...plan].reverse()) out.push(`DELETE FROM ${ident(t.name)};`);

  let count = 0;
  let stageId = 0;
  const staged = (parts: string[]): boolean => {
    // Moves the largest literals of one statement into the staging table until the statement is small enough.
    let used = false;
    for (;;) {
      const total = parts.reduce((a, p) => a + p.length + 2, 0);
      if (total <= STATEMENT_BUDGET) return used;
      let i = 0;
      for (let j = 1; j < parts.length; j++) if (parts[j].length > parts[i].length) i = j;
      const m = parts[i].match(/^(?:CAST\()?X'([0-9a-f]*)'/);
      if (!m) throw new Error('row too wide to restore');
      const id = ++stageId;
      const hex = m[1];
      for (let at = 0; at < hex.length; at += PIECE_BYTES * 2) {
        const piece = `X'${hex.slice(at, at + PIECE_BYTES * 2)}'`;
        out.push(at === 0 ? `INSERT OR REPLACE INTO _restore_stage (id,v) VALUES (${id}, ${piece});` : `UPDATE _restore_stage SET v=CAST(v || ${piece} AS BLOB) WHERE id=${id};`);
      }
      const sub = `(SELECT v FROM _restore_stage WHERE id=${id})`;
      parts[i] = parts[i].startsWith('CAST(') ? `CAST(${sub} AS TEXT)` : sub;
      used = true;
    }
  };
  const fill: string[][] = [];
  for (const { table: t, later } of plan) {
    const cols = t.cols.map(ident).join(',');
    for (const r of rows.get(t.name) ?? []) {
      const parts = t.cols.map((c, i) => (later.includes(c) ? 'NULL' : literal(r[i])));
      const used = staged(parts);
      out.push(`INSERT INTO ${ident(t.name)} (${cols}) VALUES (${parts.join(',')});`);
      if (used) out.push('DELETE FROM _restore_stage;');
      count++;
      for (const c of later) {
        const v = r[t.cols.indexOf(c)];
        if (v === null) continue;
        const where = (t.pk.length ? t.pk : t.cols).map((k) => `${ident(k)} IS ${literal(r[t.cols.indexOf(k)])}`).join(' AND ');
        fill.push([`UPDATE ${ident(t.name)} SET ${ident(c)}=${literal(v)} WHERE ${where};`]);
      }
    }
  }
  for (const [s] of fill) out.push(s);
  // AUTOINCREMENT high-water marks, so that deleted ids are never handed out again.
  for (const [name, seq] of manifest.sequences) {
    out.push(`DELETE FROM sqlite_sequence WHERE name=${literal(name)};`);
    out.push(`INSERT INTO sqlite_sequence (name,seq) VALUES (${literal(name)},${Number(seq)});`);
  }
  for (const f of manifest.fts) out.push(`INSERT INTO ${ident(f)} (${ident(f)}) VALUES ('rebuild');`);
  out.push('DROP TABLE _restore_stage;');
  const long = out.find((s) => Buffer.byteLength(s) > MAX_STATEMENT);
  if (long) throw new Error(`a statement is over ${MAX_STATEMENT} bytes: ${long.slice(0, 80)}`);
  return { statements: out, warnings, rows: count, manifest };
}
