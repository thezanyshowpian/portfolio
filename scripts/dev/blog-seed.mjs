// Local demo server with realistic blog content: node scripts/dev/blog-seed.mjs [port=4479]
// Starts a fresh `wrangler pages dev` (local D1 + R2 only, ADMIN_DEV bypass), uploads real WebP images, renders the
// pipeline kitchen-sink with the real renderer (jsdom) and creates a long post plus several others (authors, tags, series,
// a reference post). Prints READY and stays up until killed. Used for screenshots, Lighthouse and CPU numbers.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { chromium } from '@playwright/test';
import { SITE, makeProject } from './make-wrangler-test.mjs';

const { renderPost } = await import('../../src/admin/pipeline/index.ts');

export async function webps(count) {
  const b = await chromium.launch();
  try {
    const page = await b.newPage();
    return await page.evaluate(async (n) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const w = 1200, h = 675;
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const g = c.getContext('2d');
        const grad = g.createLinearGradient(0, 0, w, h);
        grad.addColorStop(0, `hsl(${(i * 67) % 360} 55% 38%)`);
        grad.addColorStop(1, `hsl(${(i * 67 + 90) % 360} 60% 22%)`);
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(255,255,255,.18)';
        for (let k = 0; k < 18; k++) g.fillRect(((k * 97 + i * 31) % w), ((k * 53) % h), 120, 8 + (k % 5) * 10);
        const blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.6));
        const buf = new Uint8Array(await blob.arrayBuffer());
        let s = '';
        for (const x of buf) s += String.fromCharCode(x);
        out.push({ w, h, b64: btoa(s) });
      }
      return out;
    }, count);
  } finally {
    await b.close();
  }
}

export async function seed(O, opts = {}) {
  const api = (method, p, body) =>
    fetch(`${O}${p}`, { method, headers: { 'Content-Type': 'application/json', Origin: O }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => {
      const t = await r.text();
      if (r.status >= 300) throw new Error(`${method} ${p} ${r.status} ${t.slice(0, 300)}`);
      return t ? JSON.parse(t) : {};
    });
  const imgs = await webps(6);
  const upload = async (slug, i, alt) => {
    const f = new FormData();
    f.set('file', new Blob([Buffer.from(imgs[i].b64, 'base64')], { type: 'image/webp' }), 'a.webp');
    f.set('slug', slug); f.set('alt', alt); f.set('width', String(imgs[i].w)); f.set('height', String(imgs[i].h));
    const r = await fetch(`${O}/api/admin/assets`, { method: 'POST', headers: { Origin: O }, body: f });
    if (r.status !== 201) throw new Error(`upload ${r.status} ${await r.text()}`);
    return r.json();
  };
  const author1 = await api('POST', '/api/admin/authors', { name: 'Adnan Khalid', social_url: 'https://github.com/example' });
  const author2 = await api('POST', '/api/admin/authors', { name: 'Guest Author', social_url: 'https://www.linkedin.com/in/example' });
  const win = new JSDOM('<!doctype html><html><body></body></html>').window;

  // The long showcase post: kitchen sink + filler sections, real images.
  const slug = opts.longSlug ?? 'attention-from-scratch';
  const a = [await upload(slug, 0, 'Attention heat map'), await upload(slug, 1, 'Wide figure'), await upload(slug, 2, 'Third figure')];
  const cover = await upload(slug, 3, 'Cover art');
  let md = fs.readFileSync(path.join(SITE, 'tests/pipeline/kitchen-sink.md'), 'utf8').replace('[link](https://example.com)', '[the example site](https://example.com)').replace('<https://arxiv.org/abs/1706.03762>', '[arXiv abstract](https://arxiv.org/abs/1706.03762)'); // descriptive link text (Lighthouse SEO)
  md = md.replaceAll('/media/posts/demo/12.webp', a[0].url).replaceAll('/media/posts/demo/13.webp', a[1].url).replaceAll('/media/posts/demo/14.webp', a[2].url);
  const filler = Array.from({ length: 6 }, (_, i) => `## Section ${i + 1}: notes on training\n\n${'Training small models is mostly about getting the data pipeline, the optimiser and the evaluation loop right, in that order. '.repeat(4)}\n\n### Detail ${i + 1}\n\n${'A longer paragraph explaining one more detail so that the page scrolls and the table of contents has something to track. '.repeat(3)}\n`).join('\n');
  md = `Intro paragraph for the long showcase post. It has math, code, callouts, figures, a gallery, a table and footnotes.\n\n${md}\n\n${filler}`;
  const assets = new Map(a.map((x, i) => [x.url, { id: x.id, width: x.width, height: x.height, alt: ['Attention heat map', 'Wide figure', 'Third figure'][i] }]));
  const r = await renderPost(md, { window: win, assets, fetchGist: () => Promise.reject(new Error('offline')) });
  await api('POST', '/api/admin/posts', { title: 'Attention from scratch: a long showcase post', slug, markdown: md, html: r.html, toc: r.toc, excerpt: 'A long post with code, math, callouts, figures and footnotes, used to measure the reader.', tags: ['ml', 'transformers', 'math'], status: 'published', cover_asset_id: cover.id, authors: [author1.id, author2.id], series_name: 'Transformers 101', series_part: 1 });
  const others = [
    ['Training small models fast', ['ml', 'training'], 'post', 1],
    ['Notes on data pipelines', ['ml', 'data'], 'post', 2],
    ['A reference to a long read', ['ml', 'reading'], 'reference', null],
    ['Why mechanical engineers should learn ML', ['career'], 'post', 4],
    ['Evaluating language models honestly', ['ml', 'eval'], 'post', 5],
    ['Series part two: positional encodings', ['ml', 'transformers'], 'post', 0],
  ];
  let n = 0;
  for (const [title, tags, kind, ci] of others) {
    const s = `demo-${++n}`;
    const c = ci === null ? null : await upload(s, ci, `Cover ${n}`);
    const body = `## Overview\n\n${'Some prose about the topic that is long enough to wrap onto several lines in the card summary. '.repeat(5)}\n\n## Details\n\nMore text.\n`;
    const rr = await renderPost(body, { window: win });
    await api('POST', '/api/admin/posts', {
      title, slug: s, markdown: body, html: rr.html, toc: rr.toc, tags, status: 'published', kind, cover_asset_id: c?.id ?? null,
      excerpt: `${title}: a short summary that is deliberately long enough to be clamped to two lines on the index card when the viewport is narrow, so we can see the clamp working.`,
      authors: [author1.id], ...(kind === 'reference' ? { ref_url: 'https://codingclub.in/example', ref_source: 'codingclub.in' } : {}),
      ...(n === 6 ? { series_name: 'Transformers 101', series_part: 2 } : {}),
    });
  }
  return { slug };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? 4479);
  const O = `http://127.0.0.1:${port}`;
  const proj = makeProject(port, 'dev-r2');
  const wrangler = path.join(SITE, 'node_modules', '.bin', 'wrangler');
  const mig = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', proj.persist], { cwd: proj.dir, env: proj.env, encoding: 'utf8' });
  if (mig.status) throw new Error(mig.stderr);
  const child = spawn(wrangler, ['pages', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', proj.persist, ...proj.bindings.flatMap((b) => ['--binding', b])], { cwd: proj.dir, env: proj.env, stdio: 'ignore' });
  const stop = () => { child.kill('SIGTERM'); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  for (let i = 0; i < 120; i++) {
    if (await fetch(`${O}/blog-shell/`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const { slug } = await seed(O);
  console.log(`READY ${O} long=/blog/${slug}`);
  await new Promise(() => {});
}
