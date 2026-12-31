// Cross-track: posts, documents and site content share the revisions and audit tables and must not reach each other;
// documents and content never bump content_version; a backup holds all three and never the usage tables.
//   node src/server/qa2-separation.check.ts
import assert from 'node:assert/strict';
import { handleAdmin } from './admin.ts';
import { restoreSql, parseBackup } from './backup-restore.ts';
import { openTestDb } from './testdb.ts';
import { checkVisitor } from './usage.ts';
import type { Env, R2Like } from './types.ts';

const O = 'http://localhost:8788';
const objects = new Map<string, string>();
const bucket = {
  put: async (k: string, v: string | ArrayBuffer) => void objects.set(k, typeof v === 'string' ? v : new TextDecoder().decode(v)),
  get: async (k: string) => (objects.has(k) ? { body: objects.get(k)!, text: async () => objects.get(k)!, arrayBuffer: async () => new TextEncoder().encode(objects.get(k)!).buffer } : null),
  head: async (k: string) => (objects.has(k) ? {} : null),
  delete: async (k: string | string[]) => [k].flat().forEach((x) => objects.delete(x)),
  list: async () => ({ objects: [], truncated: false }),
} as unknown as R2Like;
const db = openTestDb();
const env = { DB: db, ADMIN_DEV: '1', ASSETS_BUCKET: bucket } as unknown as Env;

async function api(method: string, path: string, json?: unknown): Promise<{ status: number; body: any; text: string }> {
  const headers: Record<string, string> = method === 'GET' ? {} : { Origin: O, 'Content-Type': 'application/json' };
  const r = await handleAdmin(new Request(`${O}/api/admin${path}`, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) }), env);
  const text = await r.text();
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* a download */ }
  return { status: r.status, body, text };
}
const ok = async (method: string, path: string, json?: unknown) => {
  const r = await api(method, path, json);
  assert.ok(r.status < 300, `${method} ${path}: ${r.status} ${r.text}`);
  return r.body;
};
const meta = () => Object.fromEntries((db.raw.prepare('SELECT key,value FROM site_meta').all() as { key: string; value: string }[]).map((r) => [r.key, Number(r.value)]));
const dump = () => JSON.stringify(['posts', 'docs', 'doc_passages', 'site_content', 'revisions', 'audit', 'site_meta'].map((t) => db.raw.prepare(`SELECT * FROM ${t}`).all()));

// one of each, all with entity_id 1
const post = await ok('POST', '/posts', { title: 'PostMarker', slug: 'qa2', markdown: 'post body', html: '<p>post body</p>', excerpt: 'e', tags: [] });
const afterPost = meta();
const doc = await ok('POST', '/docs', { title: 'DocMarker', text: 'DocMarker passage about zeppelins.' });
const content = await ok('PUT', '/content/1', { expected_version: 0, data: { subtitle: 'ContentMarker' } });
assert.deepEqual([post.id, doc.id, content.id], [1, 1, 1]);

const list = async (p: string) => (await ok('GET', p)) as { id: number }[];
const revs = { post: await list('/posts/1/revisions'), doc: await list('/docs/1/revisions'), content: await list('/content/1/revisions') };
for (const [k, r] of Object.entries(revs)) assert.equal(r.length, 1, `${k} lists only its own revision`);
const id = { post: revs.post[0].id, doc: revs.doc[0].id, content: revs.content[0].id };
assert.equal(new Set(Object.values(id)).size, 3);

const before = dump();
const crossed: [string, string][] = [
  ['/revisions', 'doc'], ['/revisions', 'content'], ['/docs/revisions', 'post'], ['/docs/revisions', 'content'], ['/content/revisions', 'post'], ['/content/revisions', 'doc'],
];
for (const [route, kind] of crossed) {
  const rev = id[kind as keyof typeof id];
  for (const [m, p] of [['GET', `${route}/${rev}`], ['POST', `${route}/${rev}/restore`]] as const) {
    const r = await api(m, p, m === 'GET' ? undefined : {});
    assert.equal(r.status, 404, `${kind} revision through ${m} ${p}`);
    assert.ok(!/Marker/.test(r.text), `${p} leaks`);
  }
}
assert.equal(dump(), before, 'refused cross-track requests write nothing');

// content_version moves for posts only
const step = async (name: string, key: 'docs_version' | 'site_version', run: () => Promise<unknown>) => {
  const a = meta();
  await run();
  const b = meta();
  assert.equal(b.content_version, a.content_version, `${name} must not bump content_version`);
  assert.equal(b[key], a[key] + 1, `${name} bumps ${key}`);
  assert.equal(b[key === 'docs_version' ? 'site_version' : 'docs_version'], a[key === 'docs_version' ? 'site_version' : 'docs_version'], `${name} leaves the other version`);
};
await step('doc edit', 'docs_version', () => ok('PUT', '/docs/1', { expected_version: 1, text: 'DocMarker passage about gliders.' }));
await step('doc toggle', 'docs_version', () => ok('PUT', '/docs/1', { expected_version: 2, enabled: false }));
await step('doc restore', 'docs_version', () => ok('POST', `/docs/revisions/${id.doc}/restore`, {}));
await step('doc delete', 'docs_version', () => ok('DELETE', '/docs/1?expected_version=4'));
await step('doc undelete', 'docs_version', async () => ok('POST', `/docs/revisions/${(await list('/docs/1/revisions'))[0].id}/restore`, {}));
await step('seed', 'docs_version', () => ok('POST', '/docs/seed', {}));
await step('content edit', 'site_version', () => ok('PUT', '/content/1', { expected_version: 1, data: { subtitle: 'ContentMarker two' } }));
await step('content reset', 'site_version', () => ok('POST', '/content/1/reset', { expected_version: 2 }));
await step('content restore', 'site_version', () => ok('POST', `/content/revisions/${id.content}/restore`, {}));
assert.ok(meta().content_version >= afterPost.content_version);

// deleting and bringing back post 1 is untouched by doc 1 / content 1 having the same id
await ok('POST', '/posts/1/trash', {});
await ok('DELETE', `/posts/1?expected_version=${(await ok('GET', '/posts/1')).version}`);
await ok('POST', `/revisions/${(db.raw.prepare("SELECT id FROM revisions WHERE entity='post' AND entity_id=1 ORDER BY version DESC LIMIT 1").get() as { id: number }).id}/restore`, {});
assert.equal((await ok('GET', '/posts/1')).title, 'PostMarker');
assert.equal((await ok('GET', '/docs/1')).title, 'DocMarker');
assert.equal((await ok('GET', '/content'))[0].data.subtitle, 'ContentMarker');

// backup: all three kinds, never the salt or the visitors
await checkVisitor(db, new Request(O, { headers: { 'CF-Connecting-IP': '203.0.113.77' } }), Date.now(), 30_000);
const count = (t: string) => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
assert.deepEqual([count('usage_salt'), count('usage_visitors')], [1, 1], 'there is something to leave out');
const salt = (db.raw.prepare('SELECT salt FROM usage_salt').get() as { salt: string }).salt;
const visitor = (db.raw.prepare('SELECT visitor FROM usage_visitors').get() as { visitor: string }).visitor;
let run = await ok('POST', '/dashboard/backup', {});
for (let i = 0; !run.done; i++) {
  assert.ok(i < 100);
  run = await ok('POST', '/dashboard/backup', { run: run.run.id });
}
assert.equal(run.run.status, 'ok');
let text = (await api('GET', `/dashboard/backups/${run.run.id}/manifest`)).text;
for (let i = 1; i <= run.run.parts; i++) text += (await api('GET', `/dashboard/backups/${run.run.id}/parts/${i}`)).text;
const { manifest, rows } = parseBackup(text);
const names = manifest.tables.map((t) => t.name);
for (const t of ['posts', 'docs', 'doc_passages', 'site_content', 'revisions', 'audit', 'site_meta', 'usage_daily']) assert.ok(names.includes(t), `backup has ${t}`);
for (const t of ['usage_salt', 'usage_visitors', 'backup_runs']) assert.ok(!names.includes(t) && !rows.has(t), `backup must not have ${t}`);
assert.ok(!text.includes(salt) && !text.includes(visitor) && !text.includes('203.0.113.77'));
for (const [t, mark] of [['posts', 'PostMarker'], ['docs', 'DocMarker'], ['site_content', 'ContentMarker']] as const) assert.ok(JSON.stringify(rows.get(t)).includes(mark), `${t} rows`);

// restore onto a fresh migrated database: every kept table is equal and documents are searchable again
const fresh = openTestDb();
for (const s of restoreSql(text).statements) fresh.raw.exec(s);
for (const t of ['posts', 'docs', 'doc_passages', 'site_content', 'revisions', 'site_meta']) {
  const sorted = (d: typeof db) => d.raw.prepare(`SELECT * FROM ${t}`).all().map((r) => JSON.stringify(r)).sort();
  assert.deepEqual(sorted(fresh), sorted(db), `${t} after restore`);
}
assert.ok(fresh.raw.prepare("SELECT 1 FROM doc_passages_fts WHERE doc_passages_fts MATCH 'zeppelins'").get(), 'FTS rebuilt');
console.log('qa2-separation.check: ok');
