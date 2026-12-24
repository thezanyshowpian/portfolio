// Node checks for the post pipeline (jsdom DOM). Run: node src/admin/pipeline/pipeline.check.ts
// UPDATE_GOLDEN=1 rewrites tests/pipeline/golden/*.html from the current output (review the diff before committing).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { ASSETS, mockFetchGist } from '../../../tests/pipeline/fixtures.ts';
import { XSS } from '../../../tests/pipeline/xss.ts';
import { findUnsafeHtml } from '../../server/validate.ts';
import { canonicalLang, parseInfo } from './code.ts';
import { safeUrl } from './dom.ts';
import { importMarkdown, lineDiff, renderPost } from './index.ts';
import { makeSlugger, slugifyHeading } from './slug.ts';
import { gistRef, youtubeId } from './syntax.ts';
import type { RenderResult } from './types.ts';

const win = new JSDOM('<!doctype html><html><body></body></html>').window as unknown as Window & typeof globalThis;
const ctx = { window: win, assets: new Map(ASSETS), fetchGist: mockFetchGist };
const render = (md: string) => renderPost(md, ctx);
const GOLDEN = new URL('../../../tests/pipeline/golden/', import.meta.url);
let n = 0;

/** Structural safety assertions shared by every output. */
export function assertSafe(r: RenderResult, label: string): void {
  const html = r.html;
  assert.equal(findUnsafeHtml(html), null, `${label}: findUnsafeHtml rejects ${findUnsafeHtml(html)}\n${html}`);
  assert.ok(!/pp-[0-9a-f]{18}-/.test(html), `${label}: placeholder leaked`);
  const d = new JSDOM(`<body>${html}</body>`).window.document;
  for (const e of Array.from(d.body.querySelectorAll('*'))) {
    const tag = e.localName;
    const inKatex = !!e.closest('.katex, .katex-error');
    assert.ok(!['script', 'iframe', 'object', 'embed', 'form', 'style', 'link', 'meta', 'base', 'frame', 'button', 'textarea', 'select', 'template', 'noscript'].includes(tag), `${label}: <${tag}> in output`);
    if (e.namespaceURI !== 'http://www.w3.org/1999/xhtml') assert.ok(inKatex, `${label}: foreign <${tag}> outside KaTeX`);
    for (const a of Array.from(e.attributes)) {
      assert.ok(!/^on/i.test(a.name), `${label}: ${a.name} on <${tag}>`);
      if (a.name === 'style') assert.ok(inKatex, `${label}: style attribute outside KaTeX on <${tag}>`);
      if (a.name.startsWith('data-')) assert.ok((a.name === 'data-lang' && e.matches('div.code')) || (a.name === 'data-yt' && e.matches('div.embed-yt') && /^[\w-]{11}$/.test(a.value)), `${label}: ${a.name} on <${tag}>`);
      if (['href', 'src', 'xlink:href'].includes(a.name)) assert.ok(safeUrl(a.value), `${label}: unsafe ${a.name}=${a.value}`);
      assert.ok(!['srcset', 'action', 'formaction', 'ping', 'poster', 'background'].includes(a.name), `${label}: ${a.name}`);
      if (a.name === 'target') assert.equal(a.value, '_blank', `${label}: target`);
    }
  }
}

// ---- helpers ----
assert.equal(slugifyHeading('Café über naïve!'), 'cafe-uber-naive');
assert.equal(slugifyHeading('2024 results'), 'h-2024-results');
assert.equal(slugifyHeading('Fn 1'), 'h-fn-1');
assert.equal(slugifyHeading('!!!'), 'section');
const sl = makeSlugger(['footnotes']);
assert.deepEqual([sl('A'), sl('A'), sl('Footnotes'), sl('a')], ['a', 'a-1', 'footnotes-1', 'a-2']);
assert.equal(youtubeId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
assert.equal(youtubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3'), 'dQw4w9WgXcQ');
assert.equal(youtubeId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
for (const bad of ['https://evil.com/watch?v=dQw4w9WgXcQ', 'javascript:alert(1)', 'https://youtu.be/short', 'https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ', 'https://u:p@youtube.com/watch?v=dQw4w9WgXcQ']) assert.equal(youtubeId(bad), null, bad);
assert.deepEqual(gistRef('https://gist.github.com/octo/abc123/'), { url: 'https://gist.github.com/octo/abc123', user: 'octo', id: 'abc123' });
for (const bad of ['http://gist.github.com/a/abc123', 'https://gist.github.com/a/xyz', 'https://gist.github.com.evil/a/abc123']) assert.equal(gistRef(bad), null, bad);
for (const ok of ['https://a.b/c', 'http://a', '/media/x.webp', '#fn-1']) assert.ok(safeUrl(ok), ok);
for (const bad of ['javascript:x', 'data:image/png,AA', '//evil', '/\\evil', 'mailto:a@b', 'rel/ative.png', 'java\nscript:x', 'vbscript:x', '']) assert.ok(!safeUrl(bad), bad);
assert.deepEqual(parseInfo('python title="a b.py"'), { lang: 'python', title: 'a b.py' });
assert.deepEqual(parseInfo('title="x"'), { lang: '', title: 'x' });
assert.equal(canonicalLang('"><script>'), '');
assert.equal(canonicalLang('PY'), 'python');
n += 20;

// ---- golden HTML, one file per spec section-5 row ----
const update = process.env.UPDATE_GOLDEN === '1';
const names = readdirSync(GOLDEN).filter((f) => f.endsWith('.md')).sort();
assert.ok(names.length >= 12, 'golden cases missing');
for (const f of names) {
  const r = await render(readFileSync(new URL(f, GOLDEN), 'utf8'));
  assertSafe(r, f);
  const out = `${r.html}\n<!-- ${JSON.stringify({ toc: r.toc, wordCount: r.wordCount, images: r.images, missingAlt: r.missingAlt, warnings: r.warnings })} -->\n`;
  const gf = new URL(f.replace(/\.md$/, '.html'), GOLDEN);
  if (update) writeFileSync(gf, out);
  else assert.equal(out, readFileSync(gf, 'utf8'), `golden ${f} differs (UPDATE_GOLDEN=1 to rewrite, then review)`);
  n++;
}

// ---- contract specifics ----
{
  const r = await render('## Hello World\n\n### Sub $x$\n\n#### Deep');
  assert.match(r.html, /^<h2 id="hello-world"><a class="anchor" href="#hello-world" aria-label="Link to this section">#<\/a>Hello World<\/h2>/);
  assert.deepEqual(r.toc, [{ id: 'hello-world', text: 'Hello World', level: 2 }, { id: 'sub-x', text: 'Sub x', level: 3 }]);
  // stable: same input, same output
  assert.equal((await render('## Hello World\n\n### Sub $x$\n\n#### Deep')).html, r.html);
}
{
  const r = await render('```python title="x"\nprint(1)\n```');
  assert.match(r.html, /^<div class="code" data-lang="python"><div class="code-bar"><span class="code-title">x<\/span><\/div><pre><code class="hljs language-python"><span class="hljs-built_in">print<\/span>/);
}
{
  // KaTeX: inline style attributes SURVIVE in the final stored HTML; output is the HTML+MathML form
  const r = await render('Inline $\\frac{a}{b}$ and\n\n$$\\sqrt{x^2+1}$$');
  assert.match(r.html, /<span class="katex"><span class="katex-mathml"><math xmlns="http:\/\/www.w3.org\/1998\/Math\/MathML">/);
  assert.match(r.html, /<span class="katex-strut" style="height:/);
  assert.match(r.html, /<span class="vlist" style="height:/);
  assert.match(r.html, /<span class="katex-display"><span class="katex">/);
  assert.match(r.html, /<svg xmlns="http:\/\/www.w3.org\/2000\/svg"[^>]*><path d="/); // \sqrt draws an svg
  assert.equal(findUnsafeHtml(r.html), null);
  assert.equal(r.warnings.length, 0);
  const bad = await render('$\\frac{1}{$');
  assert.match(bad.html, /class="katex-error"[^>]*style="color:#cc0000"/);
  assert.ok(bad.warnings.some((w) => w.startsWith('Math:')));
}
{
  const r = await render('![](/media/posts/demo/12.webp "cap"){full}\n\n![x](/media/posts/demo/14.webp)\n\n![y](https://example.com/a.png)');
  assert.match(r.html, /^<figure class="fig fig-full"><img src="\/media\/posts\/demo\/12.webp" alt="Asset alt 12" width="1600" height="900" loading="lazy" decoding="async"><figcaption>cap<\/figcaption><\/figure>/);
  assert.deepEqual(r.images, [12, 14]);
  assert.deepEqual(r.missingAlt, []);
  assert.ok(r.warnings.some((w) => w.includes('no known size')));
  const m = await render('![](/media/posts/demo/14.webp)');
  assert.deepEqual(m.missingAlt, ['/media/posts/demo/14.webp']);
}
{
  const r = await render('::youtube[https://youtu.be/dQw4w9WgXcQ]');
  assert.equal(r.html, '<div class="embed embed-yt" data-yt="dQw4w9WgXcQ"><a href="https://www.youtube.com/watch?v=dQw4w9WgXcQ" rel="noopener" target="_blank">Watch on YouTube</a></div>');
  const c = await render('::card[https://example.com]{title="T" desc="D"}');
  assert.equal(c.html, '<a class="linkcard" href="https://example.com" rel="noopener" target="_blank"><span class="lc-title">T</span><span class="lc-desc">D</span><span class="lc-host">example.com</span></a>');
  const g = await render('::gist[https://gist.github.com/octo/aaaaaa1]');
  assert.match(g.html, /^<div class="code" data-lang="python"><div class="code-bar"><span class="code-title">hello.py<\/span><a class="code-src" href="https:\/\/gist.github.com\/octo\/aaaaaa1" rel="noopener" target="_blank">View gist<\/a><\/div>/);
  const gf = await render('::gist[https://gist.github.com/octo/bad0000]');
  assert.match(gf.html, /^<a class="linkcard" href="https:\/\/gist.github.com\/octo\/bad0000"/);
  assert.ok(gf.warnings.some((w) => w.includes('could not be fetched')));
}
{
  const r = await render('A[^1] b[^1].\n\n[^1]: text');
  assert.equal(r.html, '<p>A<sup class="fnref"><a href="#fn-1" id="fnref-1">1</a></sup> b<sup class="fnref"><a href="#fn-1">1</a></sup>.</p>\n<section class="footnotes"><h2 id="footnotes">Footnotes</h2><ol><li id="fn-1">text <a class="fnback" href="#fnref-1">↩</a></li></ol></section>');
  const c = await render('> [!WARNING]\n> hot');
  assert.equal(c.html, '<aside class="callout callout-warning" role="note"><p class="callout-title">Warning</p><p>hot</p>\n</aside>');
}
{
  // no executable code or iframe in any stored output; links get rel=noopener
  const r = await render('[a](https://x.example) [b](/blog)');
  assert.equal(r.html, '<p><a href="https://x.example" rel="noopener">a</a> <a href="/blog">b</a></p>\n');
  // server-blocklist false positives are defused, not failed
  const d = await render('```\ndata:text/html,<b>\n```');
  assert.equal(findUnsafeHtml(d.html), null);
  assert.ok(d.warnings.some((w) => w.includes('invisible space')));
  // never throws on junk
  for (const junk of ['', '\u0000', '$$', '$', ':::gallery\n:::', '[^', '> [!NOTE]', '```', '::youtube[]', 'x'.repeat(200_000)]) assertSafe(await render(junk), JSON.stringify(junk.slice(0, 20)));
  n += 12;
}

// ---- XSS corpus ----
for (const [i, md] of XSS.entries()) {
  const r = await render(md);
  assertSafe(r, `xss#${i} ${md.slice(0, 60)}`);
  assert.ok(!/alert\(1\)/.test(r.html.replace(/\s(?:alt|title|aria-label|href)="[^"]*"/g, '').replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, '').replace(/<(?:code|span class="katex-error")[^>]*>[\s\S]*?<\/(?:code|span)>/g, '').replace(/>[^<]*</g, '><')), `xss#${i}: alert(1) survives in markup: ${r.html}`);
  n++;
}

// ---- importMarkdown ----
{
  const r = importMarkdown('\ufeff---\ntitle: "Hello: world"\ntags: [ml, "deep learning"]\ndate: 2026-12-01\nslug: hello-world\nsummary: Short\n---\n\n# Body\n![a](./img/a.png) ![b](/media/posts/x/1.webp) ![c](https://x/y.png)\n<img src="pics/b.jpg">\n```\n![not](code.png)\n```\n');
  assert.deepEqual(r.meta, { title: 'Hello: world', tags: ['ml', 'deep learning'], date: Date.UTC(2026, 11, 1), slug: 'hello-world', excerpt: 'Short' });
  assert.equal(r.markdown.startsWith('# Body'), true);
  assert.deepEqual(r.localImages, ['./img/a.png', 'pics/b.jpg']);
  const b = importMarkdown('---\ntags:\n  - a\n  - b\n---\nx');
  assert.deepEqual(b.meta.tags, ['a', 'b']);
  assert.deepEqual(importMarkdown('no front matter').meta, {});
  n += 3;
}

// ---- lineDiff ----
{
  const d = await lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n');
  assert.deepEqual(d, [{ op: 'eq', text: 'a' }, { op: 'del', text: 'b' }, { op: 'add', text: 'B' }, { op: 'eq', text: 'c' }, { op: 'add', text: 'd' }]);
  assert.deepEqual(await lineDiff('', ''), []);
  n++;
}

console.log(`pipeline checks ok (${n} groups, ${XSS.length} xss cases, ${names.length} golden files)`);
