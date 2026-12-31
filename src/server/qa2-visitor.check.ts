// Cross-track limits: the per-visitor limit under concurrency.  node src/server/qa2-visitor.check.ts
import assert from 'node:assert/strict';
import { openTestDb } from './testdb.ts';
import { VISITOR_DAILY_LIMIT, checkVisitor } from './usage.ts';

const NOW = Date.UTC(2027, 0, 10, 12);
const db = openTestDb();
const req = (ip: string) => new Request('https://x.test/api/predict', { method: 'POST', headers: { 'CF-Connecting-IP': ip } });
const n = (sql: string) => (db.raw.prepare(sql).get() as { n: number }).n;
// a long time limit: a timeout answers "allowed" and would corrupt the count
const go = (ip: string) => checkVisitor(db, req(ip), NOW, 60_000);

// the very first calls of the day, all at once
const burst = await Promise.all(Array.from({ length: VISITOR_DAILY_LIMIT + 80 }, () => go('203.0.113.1')));
assert.equal(burst.filter((r) => r.allowed).length, VISITOR_DAILY_LIMIT, 'exactly the limit is allowed');
assert.deepEqual(burst.filter((r) => r.allowed).map((r) => r.remaining).sort((a, b) => a! - b!), Array.from({ length: VISITOR_DAILY_LIMIT }, (_, i) => i), 'each allowed call got its own slot');
assert.deepEqual([n('SELECT COUNT(*) AS n FROM usage_salt'), n('SELECT COUNT(*) AS n FROM usage_visitors'), n('SELECT MAX(n) AS n FROM usage_visitors'), n('SELECT checks AS n FROM usage_daily')], [1, 1, VISITOR_DAILY_LIMIT, VISITOR_DAILY_LIMIT]);

// many visitors at once do not share or lose counts
const many = await Promise.all(Array.from({ length: 300 }, (_, i) => go(`198.51.100.${i % 100}`)));
assert.ok(many.every((r) => r.allowed));
assert.deepEqual([n('SELECT COUNT(*) AS n FROM usage_visitors'), n('SELECT SUM(n) AS n FROM usage_visitors')], [101, VISITOR_DAILY_LIMIT + 300]);
console.log('qa2-visitor.check: ok');
