// Local latency/CPU measurement for the public blog route: node scripts/dev/cpu-blog.mjs [N=5] [port=4478]
// Each round starts a FRESH local wrangler dev server (cold isolate), seeds posts, then measures the first request
// (cold MISS), warm MISSes (new slugs) and HITs. Reports total TTFB (fetch resolves on headers) and the x-render-ms header
// (performance.now() inside the Function; ~1 ms resolution under workerd). Local numbers are NOT Cloudflare-metered CPU.
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { SITE, makeProject } from './make-wrangler-test.mjs';

const N = Number(process.argv[2] ?? 5);
const port = Number(process.argv[3] ?? 4478);
const O = `http://127.0.0.1:${port}`;
const wrangler = path.join(SITE, 'node_modules', '.bin', 'wrangler');
const para = 'Training small models is mostly about getting the data pipeline, the optimiser and the evaluation loop right, in that order. '.repeat(6);
let html = '';
for (let i = 1; i <= 8; i++) html += `<h2>Section ${i}</h2><p>${para}</p><pre><code class="hljs language-python"><span class="hljs-keyword">def</span> <span class="hljs-title">step</span>(x):\n    <span class="hljs-keyword">return</span> x * <span class="hljs-number">2</span></code></pre><ul><li>one</li><li>two</li></ul>`;
const create = (slug) =>
  fetch(`${O}/api/admin/posts`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: O }, body: JSON.stringify({ title: `Post ${slug}`, slug, tags: ['ml'], markdown: 'x', html, excerpt: 'cpu measurement', status: 'published' }) }).then((r) => {
    if (r.status !== 201) throw new Error(`create ${r.status}`);
  });
async function timed(p) {
  const t = performance.now();
  const r = await fetch(`${O}${p}`);
  const ttfb = performance.now() - t;
  await r.arrayBuffer();
  return { ttfb, render: Number(r.headers.get('x-render-ms')), cache: r.headers.get('x-cache'), bytes: html.length };
}
const stat = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const q = (f) => s[Math.min(s.length - 1, Math.floor(s.length * f))];
  return `n=${s.length} min=${s[0].toFixed(1)} p50=${q(0.5).toFixed(1)} max=${s[s.length - 1].toFixed(1)}`;
};

const cold = [], missW = [], hitW = [], coldI = [], missI = [], hitI = [];
for (let round = 0; round < N * 2; round++) {
  const indexFirst = round >= N; // first N servers: cold request is a post; the rest: cold request is /blog
  const proj = makeProject(port, 'dev-nor2');
  const mig = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', proj.persist], { cwd: proj.dir, env: proj.env, encoding: 'utf8' });
  if (mig.status) throw new Error(mig.stderr);
  const child = spawn(wrangler, ['pages', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', proj.persist, ...proj.bindings.flatMap((b) => ['--binding', b])], { cwd: proj.dir, env: proj.env, stdio: 'ignore' });
  try {
    for (let i = 0; i < 90; i++) {
      if (await fetch(`${O}/blog-shell/`).then((r) => r.ok, () => false)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    const slugs = Array.from({ length: 7 }, (_, i) => `cpu-${round}-${i}`);
    for (const s of slugs) await create(s);
    if (indexFirst) coldI.push(await timed('/blog')); // first request to a fresh isolate: shell fetch + D1 + splice
    else cold.push(await timed(`/blog/${slugs[0]}`));
    for (const s of indexFirst ? slugs : slugs.slice(1)) missW.push(await timed(`/blog/${s}`));
    if (!indexFirst) missI.push(await timed('/blog')); // warm isolate, cold cache
    for (const t of ['tag=ml', 'page=1']) missI.push(await timed(`/blog?${t}`));
    await new Promise((r) => setTimeout(r, 300)); // cache.put runs via waitUntil
    for (const s of slugs) {
      const r = await timed(`/blog/${s}`);
      if (r.cache === 'HIT') hitW.push(r);
    }
    for (let k = 0; k < 4; k++) {
      const ri = await timed('/blog');
      if (ri.cache === 'HIT') hitI.push(ri);
      const r = await timed(`/blog/${slugs[1]}`);
      if (r.cache === 'HIT') hitW.push(r);
    }
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
const line = (name, a) => console.log(`${name.padEnd(14)} ttfb ms: ${stat(a.map((x) => x.ttfb))} | x-render-ms: ${stat(a.map((x) => x.render))}`);
console.log(`post html ${html.length} bytes, ${N * 2} fresh servers (local workerd, not edge-metered)`);
line('cold MISS', cold);
line('warm MISS', missW);
line('HIT', hitW);
console.log('--- /blog index (10 cards per page)');
line('cold MISS', coldI);
line('warm MISS', missI);
line('HIT', hitI);
