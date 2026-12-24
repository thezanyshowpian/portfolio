// Node checks for the post pipeline (jsdom DOM). Run: node src/admin/pipeline/pipeline.check.ts
// UPDATE_GOLDEN=1 rewrites tests/pipeline/golden/*.html from the current output (review the diff before committing).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { ASSETS, mockFetchGist, mockFetchX } from '../../../tests/pipeline/fixtures.ts';
import { assertSafe } from '../../../tests/pipeline/safety.ts';
import { XSS } from '../../../tests/pipeline/xss.ts';
import { findUnsafeHtml } from '../../server/validate.ts';
import { canonicalLang, parseInfo } from './code.ts';
import { safeUrl } from './dom.ts';
import { importMarkdown, lineDiff, renderPost } from './index.ts';
import { makeSlugger, slugifyHeading } from './slug.ts';
import { gistRef, ownVideo, vimeoRef, youtubeId } from './syntax.ts';
import type { RenderResult } from './types.ts';

const win = new JSDOM('<!doctype html><html><body></body></html>').window as unknown as Window & typeof globalThis;
const ctx = { window: win, assets: new Map(ASSETS), fetchGist: mockFetchGist, fetchX: mockFetchX };
const render = (md: string) => renderPost(md, ctx);
const GOLDEN = new URL('../../../tests/pipeline/golden/', import.meta.url);
let n = 0;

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
assert.ok(names.length >= 16, 'golden cases missing');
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
  assert.ok(!/alert\(1\)/.test(r.html.replace(/\s(?:alt|title|aria-label|href|cite)="[^"]*"/g, '').replace(/<annotation[^>]*>[\s\S]*?<\/annotation>/g, '').replace(/<(?:code|span class="katex-error")[^>]*>[\s\S]*?<\/(?:code|span)>/g, '').replace(/>[^<]*</g, '><')), `xss#${i}: alert(1) survives in markup: ${r.html}`);
  n++;
}

// ---- gist fetches are cached per fetcher; failures are retried ----
{
  let calls = 0;
  let fail = true;
  const counting = (u: string, id: string) => {
    calls++;
    if (fail) return Promise.reject(new Error('down'));
    return mockFetchGist(u, id);
  };
  const c2 = { ...ctx, fetchGist: counting };
  await renderPost('::gist[https://gist.github.com/octo/aaaaaa1]', c2);
  fail = false;
  const a = await renderPost('::gist[https://gist.github.com/octo/aaaaaa1]', c2);
  const b = await renderPost('::gist[https://gist.github.com/octo/aaaaaa1]\n\n::gist[https://gist.github.com/octo/aaaaaa1]', c2);
  assert.equal(calls, 2, 'one failed call, then one cached success');
  assert.match(a.html, /hello\.py/);
  assert.equal(b.html.split('hello.py').length - 1, 2);
  n++;
}

// ---- embeds (spec blog.md section 10) ----
{
  assert.deepEqual(vimeoRef('https://vimeo.com/76979871'), { id: '76979871', hash: '' });
  assert.deepEqual(vimeoRef('vimeo.com/1'), null); // needs a scheme
  assert.deepEqual(vimeoRef('http://www.vimeo.com/76979871/abcdef0123/'), { id: '76979871', hash: 'abcdef0123' });
  assert.deepEqual(vimeoRef('https://player.vimeo.com/video/5?h=abcdef'), { id: '5', hash: 'abcdef' });
  assert.deepEqual(vimeoRef('https://vimeo.com/5?h=abcdef'), { id: '5', hash: 'abcdef' });
  for (const bad of ['https://vimeo.com/1234567890123', 'https://vimeo.com/5/ABCDEF', 'https://vimeo.com/5/abc', 'https://vimeo.com/5/abcdef/x', 'https://vimeo.com/5?h=zz', 'https://vimeo.com/5/abcdef?h=abcdee', 'https://player.vimeo.com/5', 'https://vimeo.com.evil/5', 'https://u@vimeo.com/5', 'https://vimeo.com:81/5', 'ftp://vimeo.com/5', 'https://vimeo.com/channels/x/5']) assert.equal(vimeoRef(bad), null, bad);
  assert.equal(ownVideo('/media/posts/my-post/12.mp4')?.type, 'video/mp4');
  assert.equal(ownVideo('/media/posts/my-post/12.webm')?.type, 'video/webm');
  for (const bad of ['/media/posts/a/1.mov', '//evil/media/posts/a/1.mp4', '/media/posts/../a/1.mp4', '/media/posts/a/b/1.mp4', 'https://x.example/media/posts/a/1.mp4', '/media/posts/a/x.mp4', '/media/posts/A/1.mp4']) assert.equal(ownVideo(bad), null, bad);

  const v = await render('::video[https://vimeo.com/76979871/abcdef0123]');
  assert.equal(v.html, '<div class="embed embed-vimeo" data-vimeo="76979871" data-vimeo-h="abcdef0123"><a href="https://vimeo.com/76979871/abcdef0123" rel="noopener" target="_blank">Watch on Vimeo</a></div>');
  assert.deepEqual(v.warnings, []);

  const o = await render('![](/media/posts/demo/13.webp)\n\n::video[/media/posts/demo/20.mp4]{poster="/media/posts/demo/21.webp"}\n\n![](/media/posts/demo/12.webp)');
  assert.deepEqual(o.images, [13, 20, 21, 12], 'video and poster ids join images in document order');
  assert.doesNotMatch(o.html, /<iframe|autoplay|loop|muted|crossorigin|<track/);
  const u = await render('::video[/media/posts/demo/99.mp4]');
  assert.ok(u.warnings.includes('Video has no known size (upload it to get width/height): /media/posts/demo/99.mp4'));
  assert.doesNotMatch(u.html, /width=/);
  // asset map keyed by String(id)
  const byId = await renderPost('::video[/media/posts/demo/77.mp4]', { ...ctx, assets: new Map([['77', { id: 77, width: 640, height: 360 }]]) });
  assert.match(byId.html, /width="640" height="360"/);
  assert.deepEqual(byId.images, [77]);
  // raw user media is removed, even dressed up as ours
  const raw = await render('<video controls src="/media/posts/demo/20.mp4"></video><audio src="/media/posts/demo/20.mp4"></audio>\n\n<figure class="embed embed-video"><video controls preload="none"><source src="/media/posts/demo/20.mp4" type="video/mp4"></video></figure>');
  assert.doesNotMatch(raw.html, /<(video|audio|source|track)/);

  const x = await render('::x[https://twitter.com/jack/status/20/]');
  assert.equal(x.html, '<figure class="embed embed-x"><blockquote class="xpost"><p class="xp-text">just setting up my twttr</p><footer class="xp-by"><span class="xp-name">jack</span> <span class="xp-handle">@jack</span> <a class="xp-date" href="https://x.com/jack/status/20" rel="noopener" target="_blank">March 21, 2006</a></footer></blockquote><figcaption><a href="https://x.com/jack/status/20" rel="noopener" target="_blank">View on X</a></figcaption></figure>');
  const big = await render('::x[https://x.com/jack/status/43]');
  assert.ok((big.html.match(/long text/g) ?? []).length <= 121 && big.html.includes('…'), 'text capped at 1200 chars');
  const many = await render('::x[https://x.com/jack/status/44]');
  assert.equal(many.html.split('<a href="https://l').length - 1, 8, 'at most 8 links');
  assert.match(many.html, /link11/);
  const bad = await render('::x[https://x.com/jack/status/41]');
  assert.equal(bad.html.split('rel="noopener" target="_blank">ok</a>').length - 1, 1);
  assert.doesNotMatch(bad.html, /javascript|onclick|style=|evil\.example/i);
  const empty = await render('::x[https://x.com/jack/status/30]');
  assert.match(empty.html, /^<a class="linkcard" href="https:\/\/x.com\/jack\/status\/30"[^>]*><span class="lc-title">Post by @jack on X<\/span><span class="lc-host">x.com<\/span><\/a>$/);
  assert.deepEqual(empty.warnings, ['X post could not be fetched, stored as a link card: https://x.com/jack/status/30']);
  // no fetchX in ctx and no server => default fetcher fails => link card, never throws
  const dflt = await renderPost('::x[https://x.com/jack/status/20]', { window: win });
  assert.match(dflt.html, /^<a class="linkcard"/);

  // cached per fetcher; failures retried; at most 10 per post
  let calls = 0;
  let fail = true;
  const counting = (u: string, user: string, id: string) => {
    calls++;
    return fail ? Promise.reject(new Error('down')) : mockFetchX(u, user, id);
  };
  const cx = { ...ctx, fetchX: counting };
  await renderPost('::x[https://x.com/jack/status/20]', cx);
  fail = false;
  await renderPost('::x[https://x.com/jack/status/20]', cx);
  await renderPost('::x[https://x.com/jack/status/20]\n\n::x[https://twitter.com/jack/status/20]', cx);
  assert.equal(calls, 2, 'one failure then one cached success');
  calls = 0;
  fail = false;
  const twelve = await renderPost(Array.from({ length: 12 }, (_, i) => `::x[https://x.com/jack/status/${100 + i}]`).join('\n\n'), cx);
  assert.equal(calls, 10);
  assert.ok(twelve.warnings.some((w) => w.startsWith('Only the first 10 X posts')));
  let seenUrl = '';
  await renderPost('::x[https://mobile.twitter.com/Jack_/status/55?s=1]', { ...ctx, fetchX: (u) => ((seenUrl = u), Promise.reject(new Error('x'))) });
  assert.equal(seenUrl, 'https://x.com/Jack_/status/55', 'fetchX gets the canonical url');

  const q = await render(':::quote[https://other.blog/post]{title="T" author="A" site="S"}\nline **one**\n\nline two\n:::');
  assert.equal(q.html, '<figure class="embed embed-quote"><blockquote cite="https://other.blog/post"><p>line <strong>one</strong></p><p>line two</p></blockquote><figcaption>A, <cite><a href="https://other.blog/post" rel="noopener" target="_blank">T</a></cite>, S</figcaption></figure>');
  const q2 = await render(':::quote[https://www.other.blog/post]\nx\n:::');
  assert.match(q2.html, /<figcaption><cite><a href="https:\/\/www.other.blog\/post"[^>]*>other.blog<\/a><\/cite><\/figcaption>/);
  const lone = await render('::quote[https://other.blog/post]');
  assert.equal(lone.html, '<p>::quote[https://other.blog/post]</p>');
  assert.ok(lone.warnings[0].includes('use :::quote[...] ... :::'));
  // the quote body is never trusted: sizes are enforced, style/data/on* stripped, only the shell carries cite
  const hostile = await render(':::quote[https://other.blog/post]\n<div style="x:y" data-vimeo="1" onclick="alert(1)" class="embed embed-vimeo">z</div> <img src="javascript:alert(1)"> ![a](/media/posts/demo/14.webp)\n:::');
  assert.doesNotMatch(hostile.html, /style=|data-vimeo|onclick|javascript/);
  assert.match(hostile.html, /<img src="\/media\/posts\/demo\/14.webp"[^>]*width="1600" height="600"/);
  assert.equal(hostile.html.split('cite="').length - 1, 1);
  n += 40;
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
