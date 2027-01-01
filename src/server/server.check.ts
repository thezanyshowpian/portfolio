// Node checks for preview tokens, html safety, slug/validation and cache keys. Run: node src/server/server.check.ts
import assert from 'node:assert/strict';
import { cacheKey, indexCacheKey } from './cache.ts';
import { signPreviewToken, verifyPreviewToken } from './preview.ts';
import { isValidSlug, slugify } from './slug.ts';
import { findUnsafeHtml, isWebp, validatePostInput } from './validate.ts';
import { devBypassActive, getPreviewSecret } from './auth.ts';

// preview tokens
const NOW = 1_800_000_000_000;
const tok = await signPreviewToken('s3cret', 'my-post', NOW + 1000);
assert.equal(await verifyPreviewToken('s3cret', 'my-post', tok, NOW), true);
assert.equal(await verifyPreviewToken('s3cret', 'other', tok, NOW), false, 'slug bound');
assert.equal(await verifyPreviewToken('wrong', 'my-post', tok, NOW), false, 'secret bound');
assert.equal(await verifyPreviewToken('s3cret', 'my-post', tok, NOW + 2000), false, 'expired');
assert.equal(await verifyPreviewToken(undefined, 'my-post', tok, NOW), false, 'no secret');
const [exp, mac] = tok.split('.');
assert.equal(await verifyPreviewToken('s3cret', 'my-post', `${Number(exp) + 99999}.${mac}`, NOW), false, 'exp tamper');
for (const t of ['', 'x', '.', 'abc.def', '1.', `${exp}.%%%`]) assert.equal(await verifyPreviewToken('s3cret', 'my-post', t, NOW), false);

// html safety
for (const bad of ['<script>x</script>', '<SCRIPT src=a>', '<iframe src=x>', '<object data=x>', '<embed src=x>', '<form action=x>', '<a href="javascript:alert(1)">', '<a href="JaVaScRiPt :x">', '<a href="data:text/html;base64,AA">', '<img src=x onerror=alert(1)>', '<p ONCLICK = "x">', '<img\nonload=1>', '<a href="x" OnClick = "y">', '<svg/onload=x>', '<a href="java&#x73;cript:alert(1)">', '<a href="java&#115;cript&colon;x">', '<a href="java\tscript:x">', '<a href="java&Tab;script:x">', '<a href="&#106;avascript:x">', '<a xlink:href="javascript:x">', '<form action="x">', '<img src=x onerror=1', '<a title=">" onclick=x>', '<img src="x"onerror=1>', '<a href="data:text/html,x">']) {
  assert.ok(findUnsafeHtml(bad), `should reject ${bad}`);
}
for (const ok of ['<p>hello <strong>world</strong></p>', '<img src="/media/posts/a/1.webp" width="10" height="10" alt="x">', '<a href="https://example.com">x</a>', '<pre><code>if (a) { once() }</code></pre>', '<p>once = 5</p>', '<p>button = 3 and on = off, x.once=1</p>', '<pre><code>&lt;img src=x onerror=1&gt; once = 5</code></pre>', '<p>a &lt; b once = 5 &gt; c</p>', '<a href="/x?once=5" title="on onclick = no">x</a>', '<p>see javascript: the language</p>']) {
  assert.equal(findUnsafeHtml(ok), null, `should allow ${ok}`);
}

// a browser runs script in each of these although no quoted value holds it, or loads something the blog never does
const X = '<img src=x onerror=alert(1)>';
for (const bad of [`<!--"-->${X}<!--"-->`, `</p ">${X}">`, `<p a=b">${X}">`, `<p a=b'>${X}'>`, `<p "a="">${X}`, `<!--">--><p>x</p>`, '<meta http-equiv="refresh" content="0;url=https://evil.example">', '<base href="https://evil.example/">', '<style>*{display:none}</style>', '<link rel="stylesheet" href="https://evil.example/x.css">', '<svg><style><img title="</style><img src=x onerror=alert(1)>"></style></svg>', '<template><p>x</p></template>', `<title><img alt="</title>${X}"></title>`, `<textarea><p title="</textarea>${X}"></p></textarea>`, `<xmp><p title="</xmp>${X}"></p></xmp>`, `<noembed><p title="</noembed>${X}"></p></noembed>`, '<noscript><p>x</p></noscript>', '<IMG src="x">', '<p>1 < 2</p>', '<p', '<p title="x', '<p title="a"class="b">x</p>', '<br/>']) {
  assert.ok(findUnsafeHtml(bad), `should reject ${bad}`);
}
// the plain form is linear, whatever the input
const slow = Date.now();
for (const s of ['<p' + ' a=""'.repeat(200_000), '<p title="'.repeat(100_000), '<'.repeat(1_000_000), '<p>'.repeat(300_000)]) findUnsafeHtml(s);
assert.ok(Date.now() - slow < 3000, `html check took ${Date.now() - slow} ms`);

// slugs
assert.equal(slugify('Hello, World! Ünï'), 'hello-world-uni');
assert.equal(slugify('!!!'), '');
for (const s of ['a', 'a-b-1', '9x']) assert.equal(isValidSlug(s), true, s);
for (const s of ['', '-a', 'A', 'a_b', 'a b', 'a'.repeat(81), 'a/b', 3 as unknown as string]) assert.equal(isValidSlug(s), false, String(s));

// validation
const base = { title: 'T', slug: 'a-b', markdown: '# x', html: '<h1>x</h1>' };
assert.equal(validatePostInput(base, NOW).ok, true);
assert.equal(validatePostInput({ title: 'Hello There' }, NOW).ok && (validatePostInput({ title: 'Hello There' }, NOW) as { value: { slug: string } }).value.slug, 'hello-there');
const inv = (b: unknown, status = 422) => { const r = validatePostInput(b, NOW); assert.equal(r.ok, false, JSON.stringify(b)); assert.equal((r as { status: number }).status, status); return r as { error: string }; };
inv({ ...base, title: '' });
inv({ ...base, slug: 'Bad Slug' });
inv({ ...base, kind: 'x' });
inv({ ...base, status: 'scheduled' });
inv({ ...base, kind: 'reference' });
inv({ ...base, kind: 'reference', ref_url: 'javascript:alert(1)' });
inv({ ...base, tags: new Array(13).fill('a') });
inv({ ...base, excerpt: 'x'.repeat(501) });
assert.equal(inv({ ...base, html: '<script>1</script>' }).error, 'unsafe_html');
inv({ ...base, markdown: 'x'.repeat(1_000_001) }, 413);
inv({ ...base, html: 'x'.repeat(2_000_001) }, 413);
const pub = validatePostInput({ ...base, status: 'published' }, NOW);
assert.ok(pub.ok && pub.value.publish_at === NOW && pub.value.status === 'published');
const fut = validatePostInput({ ...base, status: 'published', publish_at: NOW + 5000 }, NOW);
assert.ok(fut.ok && fut.value.status === 'scheduled');
assert.equal(validatePostInput({ ...base, kind: 'reference', ref_url: 'https://codingclub.in' }, NOW).ok, true);

// webp magic
const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
assert.equal(isWebp(webp), true);
assert.equal(isWebp(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), false);
assert.equal(isWebp(new Uint8Array(3)), false);

// cache keys include version and build id
const k1 = cacheKey('https://x.dev', 'p', 3, 'bid1');
assert.ok(k1.includes('v=3') && k1.includes('b=bid1'));
assert.notEqual(k1, cacheKey('https://x.dev', 'p', 4, 'bid1'));
assert.notEqual(k1, cacheKey('https://x.dev', 'p', 3, 'bid2'));
assert.ok(indexCacheKey('https://x.dev', 7, 'bid1').includes('cv=7'));

// dev bypass only on localhost
const u = (h: string) => new URL(`http://${h}/api/admin/me`);
assert.equal(devBypassActive({ ADMIN_DEV: '1' }, u('localhost:8788')), true);
assert.equal(devBypassActive({ ADMIN_DEV: '1' }, u('127.0.0.1:1')), true);
assert.equal(devBypassActive({ ADMIN_DEV: '1' }, u('evil.example')), false);
assert.equal(devBypassActive({}, u('localhost')), false);
assert.equal(getPreviewSecret({}, u('evil.example')), undefined);
assert.ok(getPreviewSecret({ ADMIN_DEV: '1' }, u('localhost')));
await import('./blog.check.ts');
console.log('server.check ok');
