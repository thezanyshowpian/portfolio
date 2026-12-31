// Upgrading a database that already has rows through 0005_entities.sql: nothing may be lost or renumbered.
// Only 0001-0005 are applied, so later migrations cannot change the result.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openTestDb } from './testdb.ts';

const sql = fs.readFileSync(path.resolve(import.meta.dirname, '../../migrations/0005_entities.sql'), 'utf8');
type Db = ReturnType<typeof openTestDb>['raw'];
const rows = (db: Db, q: string) => db.prepare(q).all().map((r) => ({ ...(r as object) }));
const state = (db: Db) => ({
  rows: rows(db, 'SELECT * FROM revisions ORDER BY id'),
  indexes: rows(db, "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='revisions' ORDER BY name"),
  seq: rows(db, "SELECT name, seq FROM sqlite_sequence WHERE name LIKE 'revisions%'"),
});
const add = (db: Db, entity: string, entityId: number, version: number) =>
  Number(db.prepare("INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) VALUES (?,?,?,'create','{\"a\":\"é\\n\"}',?)").run(entity, entityId, version, 1000 + version).lastInsertRowid);

// rows present, newest ones deleted (high-water mark above MAX(id)); all rows deleted; never had a row
for (const [name, inserted, deleteFrom] of [['gap', 6, 5], ['emptied', 3, 1], ['fresh', 0, 1]] as const) {
  const db = openTestDb(4).raw;
  for (let i = 1; i <= inserted; i++) add(db, i % 2 ? 'post' : 'asset', 7, i);
  db.prepare('DELETE FROM revisions WHERE id>=?').run(deleteFrom);
  assert.throws(() => add(db, 'doc', 1, 1), /CHECK/, 'doc is refused before 0005');
  const before = state(db);
  db.exec(sql);
  assert.deepEqual(state(db), before, `${name}: rows, index SQL and sqlite_sequence are unchanged`);
  assert.equal(before.indexes.length, 2);
  assert.equal(add(db, 'doc', 1, 1), inserted + 1, `${name}: ids are never reused`);
  add(db, 'content', 1, 1);
  assert.throws(() => add(db, 'content', 1, 1), /UNIQUE constraint failed: revisions\./, `${name}: unique version index`);
  assert.throws(() => add(db, 'other', 1, 1), /CHECK/);
  assert.deepEqual(rows(db, "SELECT key, value FROM site_meta ORDER BY key"), [
    { key: 'content_version', value: '1' }, { key: 'docs_version', value: '1' }, { key: 'site_version', value: '1' },
  ]);
}
console.log('migration 0005 upgrade: all checks passed');
