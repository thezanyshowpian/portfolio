// Run: node src/admin/md-actions.check.ts
import assert from 'node:assert/strict';
import { attrValue, checkEmbedLink, embedMarkdown, insertEmbed, EMBEDS } from './md-actions.ts';

assert.deepEqual(EMBEDS.map((e) => e.kind), ['youtube', 'video', 'x', 'gist', 'card', 'quote']);
assert.equal(embedMarkdown('youtube', ' https://youtu.be/dQw4w9WgXcQ '), '::youtube[https://youtu.be/dQw4w9WgXcQ]');
assert.equal(embedMarkdown('gist', 'https://gist.github.com/u/abcdef12'), '::gist[https://gist.github.com/u/abcdef12]');
assert.equal(embedMarkdown('x', 'https://x.com/jack/status/20'), '::x[https://x.com/jack/status/20]');
assert.equal(embedMarkdown('video', 'https://vimeo.com/123'), '::video[https://vimeo.com/123]');
assert.equal(embedMarkdown('video', 'https://vimeo.com/123', { poster: '/media/x.webp' }), '::video[https://vimeo.com/123]', 'poster only for own media');
assert.equal(embedMarkdown('video', '/media/posts/s/1.mp4', { poster: '/media/posts/s/2.webp' }), '::video[/media/posts/s/1.mp4]{poster="/media/posts/s/2.webp"}');
assert.equal(embedMarkdown('video', '/media/posts/s/1.mp4'), '::video[/media/posts/s/1.mp4]');
assert.equal(embedMarkdown('card', 'https://e.com'), '::card[https://e.com]');
assert.equal(embedMarkdown('card', 'https://e.com', { title: 'T', desc: 'D' }), '::card[https://e.com]{title="T" desc="D"}');
assert.equal(embedMarkdown('quote', 'https://o.blog/p', { body: 'Hi' }), ':::quote[https://o.blog/p]\nHi\n:::');
assert.equal(embedMarkdown('quote', 'https://o.blog/p', { title: 'T', author: 'A', site: 'S', body: 'a\nb\n' }), ':::quote[https://o.blog/p]{title="T" author="A" site="S"}\na\nb\n:::');
assert.equal(embedMarkdown('quote', 'https://o.blog/p'), ':::quote[https://o.blog/p]\nQuoted text\n:::');
// attr escaping
assert.equal(attrValue('say "hi"\nthere {x} \\'), "say 'hi' there x");
assert.equal(embedMarkdown('card', 'https://e.com', { title: 'a"b\nc', desc: '"' }), `::card[https://e.com]{title="a'b c" desc="'"}`);
assert.equal(attrValue('x'.repeat(400)).length, 300);
// quote body cannot close the container or open a directive
assert.equal(embedMarkdown('quote', 'https://o.blog/p', { body: 'a\n:::\n::youtube[x]' }), ':::quote[https://o.blog/p]\na\n\\:::\n\\::youtube[x]\n:::');
// selection handling
let r = insertEmbed({ text: 'before\nsel\nafter', start: 7, end: 10 }, 'quote', 'https://o.blog/p');
assert.equal(r.text, 'before\n\n:::quote[https://o.blog/p]\nsel\n:::\n\nafter');
r = insertEmbed({ text: 'a b', start: 1, end: 2 }, 'quote', 'https://o.blog/p');
assert.equal(r.text.slice(r.start, r.end), 'Quoted text');
r = insertEmbed({ text: 'abc', start: 3, end: 3 }, 'youtube', 'https://youtu.be/dQw4w9WgXcQ');
assert.equal(r.text, 'abc\n\n::youtube[https://youtu.be/dQw4w9WgXcQ]\n');
r = insertEmbed({ text: 'x SEL y', start: 2, end: 5 }, 'x', 'https://x.com/a/status/1');
assert.equal(r.text, 'x \n\n::x[https://x.com/a/status/1]\n\n y', 'selection replaced for non-quote');
r = insertEmbed({ text: '', start: 0, end: 0 }, 'gist', 'https://gist.github.com/u/abcdef12');
assert.equal(r.text, '::gist[https://gist.github.com/u/abcdef12]\n');
// link validation
const ok = (k: Parameters<typeof checkEmbedLink>[0], l: string) => assert.equal(checkEmbedLink(k, l).ok, true, `${k} ${l}`);
const no = (k: Parameters<typeof checkEmbedLink>[0], l: string) => assert.equal(checkEmbedLink(k, l).ok, false, `${k} ${l}`);
for (const l of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?t=3', 'https://youtube.com/shorts/dQw4w9WgXcQ', 'https://www.youtube.com/live/dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ']) ok('youtube', l);
for (const l of ['', 'dQw4w9WgXcQ', 'https://vimeo.com/123', 'https://youtube.com/watch?v=short', 'javascript:alert(1)', 'https://youtu.be/dQw4w9WgXcQ ]x']) no('youtube', l);
for (const l of ['https://vimeo.com/123456', 'https://vimeo.com/123456/abcdef12', 'https://player.vimeo.com/video/123456?h=abcdef12', '/media/posts/my-post/12.mp4', '/media/posts/my-post/12.webm']) ok('video', l);
for (const l of ['https://youtube.com/watch?v=dQw4w9WgXcQ', 'https://vimeo.com/abc', '/media/posts/x/1.webp', '/media/../etc/1.mp4', 'ftp://vimeo.com/1']) no('video', l);
for (const l of ['https://x.com/jack/status/20', 'https://twitter.com/jack/status/20', 'https://mobile.twitter.com/jack/status/20', 'https://www.x.com/jack/status/20?s=1']) ok('x', l);
for (const l of ['https://x.com/jack', 'https://x.com/jack/status/abc', 'https://instagram.com/p/abc', 'https://evil.com/jack/status/20']) no('x', l);
ok('gist', 'https://gist.github.com/user/abcdef123456');
for (const l of ['https://gist.github.com/abcdef123456', 'https://github.com/user/abcdef123456', 'http://gist.github.com/u/abcdef12']) no('gist', l);
for (const k of ['card', 'quote'] as const) {
  ok(k, 'https://other.blog/post');
  ok(k, 'http://other.blog/post');
  for (const l of ['', 'other.blog', 'javascript:alert(1)', 'data:text/html,x', '/relative']) no(k, l);
}
console.log('md-actions.check ok');
