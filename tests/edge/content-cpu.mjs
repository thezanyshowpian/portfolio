// CPU time of GET / in Node with every section edited: node tests/edge/content-cpu.mjs (needs dist/). Workers Free allows 10 ms per request.
import fs from 'node:fs';
import path from 'node:path';
import { handleHome, resetHome } from '../../src/server/content-home.ts';
import { readProjects, spliceHome } from '../../src/server/content-render.ts';
import { openTestDb } from '../../src/server/testdb.ts';

const dist = path.resolve(import.meta.dirname, '../../dist');
const page = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const shell = fs.readFileSync(path.join(dist, 'blog-shell/index.html'), 'utf8');
const a = page.indexOf('<!--c:projects-->') + 17;
const projects = readProjects(page.slice(a, page.indexOf('<!--/c:projects-->')));
const db = openTestDb();
const add = (id, kind, slug, data, html = null) => db.raw.prepare('INSERT INTO site_content VALUES (?,?,?,?,?,?,1,1)').run(id, kind, slug, JSON.stringify(data), html === null ? null : 'x', html);
const ASSETS = { fetch: async (r) => new Response(new URL(typeof r === 'string' ? r : r.url).pathname === '/' ? page : shell) };
const env = { DB: db, ASSETS };
const get = async () => (await handleHome({ request: new Request('https://x.example/'), env, waitUntil() {} })).arrayBuffer();
async function measure(name, before) {
  const t = [];
  for (let i = 0; i < 300; i++) {
    before?.();
    const c = process.cpuUsage();
    await get();
    const d = process.cpuUsage(c);
    t.push((d.user + d.system) / 1000);
  }
  const first = t[0];
  t.sort((x, y) => x - y);
  console.log(`${name}: first ${first.toFixed(2)} ms, p50 ${t[150].toFixed(2)}, p95 ${t[285].toFixed(2)}`);
}
await measure('nothing edited');
add(1, 'subtitle', null, { subtitle: 'Edited' });
add(2, 'about', null, { about: Array(12).fill('text '.repeat(200)), photo: { alt: 'a', caption: 'b' } });
add(4, 'skills', null, { groups: [{ folder: 'a', items: ['b'] }] });
projects.forEach((p, i) => add(1000 + i, 'project', p.slug, { num: '1', meta: 'm', title: 'Edited', summary: 's', result: 'r', tags: [], highlights: [], gallery: [] }, '<p>text</p>'.repeat(2000)));
console.log(`page ${page.length} bytes, with edits ${spliceHome(page, []).length === page.length ? new TextDecoder().decode(await get()).length : NaN} bytes`);
await measure('edited, nothing cached', resetHome);
await measure('edited, page kept in memory');
