// The post revision routes stay post-only even though the revisions table also holds doc and content rows.
import assert from 'node:assert/strict';
import { handleAdmin } from './admin.ts';
import { openTestDb } from './testdb.ts';

const DB = openTestDb(5);
const env = { DB, ADMIN_DEV: '1' };
const O = 'http://localhost';
const call = (method: string, p: string) =>
  handleAdmin(new Request(`${O}/api/admin${p}`, { method, headers: { Origin: O, 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined }), env);

for (const [id, entity] of [[1, 'doc'], [2, 'content']] as const) {
  DB.raw.prepare("INSERT INTO revisions (id,entity,entity_id,version,action,snapshot,created_at) VALUES (?,?,1,1,'create','{\"secret\":1}',1)").run(id, entity);
  for (const r of [await call('GET', `/revisions/${id}`), await call('POST', `/revisions/${id}/restore`)]) {
    assert.equal(r.status, 404, `${entity} revision through the post routes`);
    assert.deepEqual(await r.json(), { error: 'not_found' });
  }
}
console.log('router: all checks passed');
