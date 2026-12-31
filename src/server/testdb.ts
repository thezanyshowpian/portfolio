// TEST-ONLY: a D1Like over node:sqlite so db.ts / public.ts can be exercised without wrangler.
// Not imported by any Function. Applies the real migrations/*.sql in order.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { D1Like, D1Stmt } from './types.ts';

const MIGRATIONS = path.resolve(import.meta.dirname, '../../migrations');

export function openTestDb(upTo = 99): D1Like & { raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys=ON');
  for (const f of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    if (Number(f.slice(0, 4)) <= upTo) raw.exec(fs.readFileSync(path.join(MIGRATIONS, f), 'utf8'));
  }
  const isRead = (sql: string) => /^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql);
  const mk = (sql: string, params: unknown[] = []): D1Stmt & { exec(): { results: unknown[]; meta: { changes: number; last_row_id: number } } } => {
    const exec = () => {
      const st = raw.prepare(sql);
      if (isRead(sql)) return { results: (st.all(...(params as never[])) as object[]).map((r) => ({ ...r })), meta: { changes: 0, last_row_id: 0 } };
      const r = st.run(...(params as never[]));
      return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    return {
      bind: (...v: unknown[]) => mk(sql, v.map((x) => (x === undefined ? null : x))),
      first: async <T>() => ((exec().results[0] as T) ?? null),
      all: async <T>() => ({ results: exec().results as T[] }),
      run: async () => ({ meta: exec().meta }),
      exec,
    } as never;
  };
  return {
    raw,
    prepare: (sql: string) => mk(sql),
    batch: async (stmts: D1Stmt[]) => {
      raw.exec('BEGIN');
      try {
        const out = stmts.map((s) => (s as unknown as { exec(): { results: unknown[]; meta: { changes: number; last_row_id: number } } }).exec());
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
