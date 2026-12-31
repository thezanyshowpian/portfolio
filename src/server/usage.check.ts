// Per-visitor limit and counters over node:sqlite.  node src/server/usage.check.ts
import assert from 'node:assert/strict';
import { openTestDb } from './testdb.ts';
import { CHECK_CEILING, RECORD_CEILING, VISITOR_DAILY_LIMIT, checkVisitor, dayOf, recordPredict, visitorNetwork } from './usage.ts';
import type { D1Like, D1Stmt } from './types.ts';

const NOW = Date.UTC(2027, 0, 10, 12);
const DAY = 86_400_000;
const req = (ip?: string) => new Request('https://x.test/api/predict', { method: 'POST', headers: ip ? { 'CF-Connecting-IP': ip } : {} });
const q = (db: ReturnType<typeof openTestDb>, sql: string) => db.raw.prepare(sql).all().map((r) => ({ ...r })) as Record<string, unknown>[];
const changes = (db: ReturnType<typeof openTestDb>) => Number(q(db, 'SELECT total_changes() AS c')[0].c);

const db = openTestDb();
// Rows written per call: visitor + daily, then daily once more for the outcome.
await checkVisitor(db, req('203.0.113.9'), NOW); // creates the salt
let c = changes(db);
assert.deepEqual(await checkVisitor(db, req('203.0.113.9'), NOW), { allowed: true, remaining: VISITOR_DAILY_LIMIT - 2 });
assert.equal(changes(db) - c, 2);
c = changes(db);
await recordPredict(db, 'model', NOW);
assert.equal(changes(db) - c, 1);

for (let i = 2; i < VISITOR_DAILY_LIMIT; i++) assert.equal((await checkVisitor(db, req('203.0.113.9'), NOW)).allowed, true);
c = changes(db);
for (let i = 0; i < 5; i++) assert.deepEqual(await checkVisitor(db, req('203.0.113.9'), NOW), { allowed: false, remaining: 0 });
assert.equal(changes(db), c, 'a visitor over the limit must cause no write');
assert.equal(q(db, 'SELECT checks FROM usage_daily')[0].checks, VISITOR_DAILY_LIMIT);
assert.equal((await checkVisitor(db, req('203.0.113.10'), NOW)).allowed, true, 'another visitor');

// No raw address anywhere, IPv6 counted per /64.
assert.equal(visitorNetwork('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2');
assert.equal(visitorNetwork('2001:0DB8:0001:0002::1'), '2001:db8:1:2');
assert.equal(visitorNetwork('2001:db8::1'), '2001:db8:0:0');
assert.equal(visitorNetwork('::ffff:198.51.100.7'), '198.51.100.7');
await checkVisitor(db, req('2001:db8:1:2::1'), NOW);
await checkVisitor(db, req('2001:db8:1:2:ffff::9'), NOW);
assert.equal(q(db, 'SELECT COUNT(*) AS n FROM usage_visitors')[0].n, 3);
assert.ok(!JSON.stringify([q(db, 'SELECT * FROM usage_visitors'), q(db, 'SELECT * FROM usage_salt')]).includes('203.0.113'));

// New day: new salt, same address gets a new key and a fresh allowance; rows older than yesterday are purged.
const saltA = q(db, 'SELECT salt FROM usage_salt')[0].salt;
assert.equal((await checkVisitor(db, req('203.0.113.9'), NOW + DAY)).allowed, true);
assert.equal(q(db, 'SELECT COUNT(*) AS n FROM usage_salt')[0].n, 2);
assert.equal((await checkVisitor(db, req('203.0.113.9'), NOW + 2 * DAY)).allowed, true);
assert.deepEqual(q(db, 'SELECT DISTINCT day FROM usage_visitors ORDER BY day').map((r) => r.day), [dayOf(NOW) + 1, dayOf(NOW) + 2]);
assert.ok(!q(db, 'SELECT salt FROM usage_salt').some((r) => r.salt === saltA));

// Global ceilings: past them nothing is written, new visitors are still allowed, limited visitors still refused.
db.raw.exec(`UPDATE usage_daily SET checks=${CHECK_CEILING - 1} WHERE day=${dayOf(NOW) + 2}`);
assert.equal((await checkVisitor(db, req('198.51.100.1'), NOW + 2 * DAY)).allowed, true); // the last counted one
c = changes(db);
for (let i = 0; i < 20; i++) assert.deepEqual(await checkVisitor(db, req(`198.51.100.${i + 2}`), NOW + 2 * DAY), { allowed: true, remaining: null });
assert.equal(changes(db), c);
db.raw.exec(`UPDATE usage_visitors SET n=${VISITOR_DAILY_LIMIT} WHERE day=${dayOf(NOW) + 2}`);
assert.equal((await checkVisitor(db, req('198.51.100.1'), NOW + 2 * DAY)).allowed, false);
db.raw.exec(`UPDATE usage_daily SET busy=${RECORD_CEILING - 1} WHERE day=${dayOf(NOW) + 2}`);
await recordPredict(db, 'busy', NOW + 2 * DAY);
c = changes(db);
for (const o of ['busy', 'model', 'daily_cap', 'upstream'] as const) await recordPredict(db, o, NOW + 2 * DAY);
assert.equal(changes(db), c, 'outcome counters are bounded');
await recordPredict(db, 'evil; DROP TABLE posts' as never, NOW);

// Never throws, never blocks: no binding, no address, no tables, errors, a hanging database.
const open = { allowed: true, remaining: null };
assert.deepEqual(await checkVisitor(undefined, req('1.2.3.4'), NOW), open);
assert.deepEqual(await checkVisitor(db, req(), NOW), open);
const old = openTestDb(5);
assert.deepEqual(await checkVisitor(old, req('1.2.3.4'), NOW), open);
await recordPredict(old, 'model', NOW);
await recordPredict(undefined, 'model', NOW);
const hang: D1Stmt = { bind: () => hang, first: () => new Promise(() => {}), all: () => new Promise(() => {}), run: () => new Promise(() => {}) };
const slow: D1Like = { prepare: () => hang, batch: () => new Promise(() => {}) };
const t = Date.now();
assert.deepEqual(await checkVisitor(slow, req('1.2.3.4'), NOW, 50), open);
await recordPredict(slow, 'model', NOW, 50);
assert.ok(Date.now() - t < 1000);
const bad: D1Like = { prepare: () => { throw new Error('boom'); }, batch: async () => { throw new Error('boom'); } };
assert.deepEqual(await checkVisitor(bad, req('1.2.3.4'), NOW), open);
await recordPredict(bad, 'model', NOW);
console.log('usage.check: ok');
