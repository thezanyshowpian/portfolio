// Node checks for the blog backend: derived text, FTS, write path, public read layer. Imported by server.check.ts.
import assert from 'node:assert/strict';
import { createAuthor, deleteAuthor, listAuthors, updateAuthor, validateAuthorInput } from './authors.ts';
import { UnknownAuthorError, createPost, deletePost, getPostAuthorIds, getPostRow, recreatePost, rowToInput, toApiPost, updatePost } from './db.ts';
import { reindexChunk } from './maintenance.ts';
import { PLAIN_CAP, countWords, derive, htmlToPlain, readingMinutes, toFtsQuery } from './plain.ts';
import { feedItems, getPostGate, getPostPage, listLive, liveSignature, sitemapItems } from './public.ts';
import { openTestDb } from './testdb.ts';
import type { PostInput, PostRow } from './types.ts';
import { validatePostInput } from './validate.ts';

const NOW = 1_800_000_000_000;

// ---- htmlToPlain ----
assert.equal(htmlToPlain('<p>a</p><p>b</p>'), 'a b', 'block tags separate words');
assert.equal(htmlToPlain('<h2 id="x"><a class="anchor" href="#x">#</a>Title</h2><p>Hello <strong>big</strong> &amp; bold &lt;3 &#233; &nbsp;x</p>'), 'Title Hello big & bold <3 é x');
assert.equal(htmlToPlain('<p>t <span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">x</annotation></semantics></math></span><span class="katex-html" aria-hidden="true"><span class="base"><span class="mord">x</span></span></span></span> u</p>'), 't u', 'math (mathml + visual copy) dropped');
assert.equal(htmlToPlain('<p>a</p><script>alert(1)</script><style>p{}</style><!-- c --><p>b</p>'), 'a b');
assert.equal(htmlToPlain('<img src="x" alt="a cat"><div class="code"><div class="code-bar"><span>t</span></div><pre><code>x = 1</code></pre></div>'), 'a cat x = 1');
assert.equal(htmlToPlain('<span class="katex-html">never closed <span>x'), '', 'unterminated skip');
assert.equal(htmlToPlain('<p title="a > b">in</p>'), 'in', 'quoted > in attribute');
assert.equal(countWords('hello world # -- 42 é'), 4);
assert.deepEqual([readingMinutes(0), readingMinutes(200), readingMinutes(201), readingMinutes(1000)], [1, 1, 2, 5]);
const dv = derive('<p>' + 'word '.repeat(450) + '</p>');
assert.equal(dv.word_count, 450);
assert.equal(dv.reading_min, 3);
{
  // CPU guard: admin writes run under the same CPU cap, so extraction of a 2 MB document must stay fast and linear.
  const big = '<p>lorem <b>ipsum</b> dolor &amp; sit <span class="katex"><span class="katex-html"><span>x</span></span></span></p>'.repeat(20_000);
  const t0 = performance.now();
  const d = derive(big);
  const ms = performance.now() - t0;
  assert.ok(big.length > 2_000_000 && d.word_count > 50_000 && ms < 1000, `2 MB derive took ${ms.toFixed(0)} ms`);
  assert.ok(d.plain.length <= PLAIN_CAP);
  console.log(`derive(${(big.length / 1e6).toFixed(1)} MB html) = ${ms.toFixed(0)} ms`);
}

// ---- toFtsQuery ----
assert.equal(toFtsQuery('hello world'), '"hello" "world"*');
assert.equal(toFtsQuery('foo OR bar NEAR(x) "q" title:z -a* ^b'), '"foo" "OR" "bar" "NEAR" "x" "q" "title" "z"*', 'operators become quoted literals, max 8 terms');
assert.equal(toFtsQuery('()"*:^-'), null);
assert.equal(toFtsQuery('   '), null);
assert.equal(toFtsQuery('café 日本語'), '"café" "日本語"*');

// ---- validation ----
const base = { title: 'T', slug: 'a-b', markdown: '# x', html: '<h1>x</h1>' };
const okv = (o: Record<string, unknown>) => validatePostInput({ ...base, ...o }, NOW);
const inv = (o: Record<string, unknown>) => { const r = okv(o); assert.equal(r.ok, false, JSON.stringify(o)); assert.equal((r as { status: number }).status, 422); };
{
  const r = okv({ authors: [3, 1], toc: [{ id: 'a-1', text: 'A', level: 2, extra: 'x' }], series_name: ' S ', series_part: 2, og_asset_id: 5, status: 'published' });
  assert.ok(r.ok);
  assert.deepEqual(r.value.authors, [3, 1]);
  assert.deepEqual(r.value.toc, [{ id: 'a-1', text: 'A', level: 2 }], 'toc normalised to the three keys');
  assert.equal(r.value.series_name, 'S');
  const d = okv({});
  assert.ok(d.ok && d.value.authors.length === 0 && d.value.toc.length === 0 && d.value.series_name === null && d.value.og_asset_id === null);
  assert.ok(okv({ series_name: 'S' }).ok, 'draft may have a series name without a part (duplicates)');
}
inv({ authors: [1, 1] });
inv({ authors: ['1'] });
inv({ authors: new Array(11).fill(0).map((_, i) => i + 1) });
inv({ series_part: 2 });
inv({ series_name: 'S', series_part: 0 });
inv({ series_name: 'S', series_part: 1.5 });
inv({ series_name: 'S', status: 'published' });
inv({ og_asset_id: 0 });
inv({ toc: 'x' });
inv({ toc: [{ id: 'bad id', text: 'a', level: 2 }] });
inv({ toc: [{ id: 'a', text: 'a', level: 9 }] });
inv({ toc: new Array(101).fill({ id: 'a', text: 'a', level: 2 }) });
assert.equal(validateAuthorInput({ name: 'A', social_url: 'javascript:alert(1)' }).ok, false);
assert.equal(validateAuthorInput({ name: 'A', social_url: 'ftp://x.y' }).ok, false);
assert.equal(validateAuthorInput({ name: '  ' }).ok, false);
assert.equal(validateAuthorInput({ name: 'x'.repeat(101) }).ok, false);
assert.ok(validateAuthorInput({ name: ' A ', social_url: 'https://x.com/a' }).ok);

// ---- database ----
const db = openTestDb();
const input = (o: Partial<PostInput> & { slug: string }): PostInput => {
  const r = validatePostInput({ title: o.slug, html: '<p>x</p>', status: 'published', publish_at: NOW - 1000, ...o }, NOW);
  assert.ok(r.ok, JSON.stringify(r));
  return r.value;
};
const mk = (o: Partial<PostInput> & { slug: string }) => createPost(db, input(o), 'me', NOW);
const q = (sql: string, ...p: unknown[]) => db.raw.prepare(sql).all(...(p as never[])) as Array<Record<string, unknown>>;
const slugs = (r: { items: Array<{ slug: string }> }) => r.items.map((i) => i.slug);

const ann = await createAuthor(db, { name: 'Ann', social_url: 'https://x.com/ann', avatar_asset_id: null }, 'me', NOW);
const bob = await createAuthor(db, { name: 'Bob', social_url: null, avatar_asset_id: null }, 'me', NOW);
{
  const p = await mk({ slug: 'first', html: '<h2 id="a">Hi</h2><p>one two three</p>', authors: [bob.id, ann.id], tags: ['ml'] });
  assert.deepEqual(await getPostAuthorIds(db, p.id), [bob.id, ann.id], 'author order kept');
  assert.equal(p.word_count, 4);
  assert.equal(p.reading_min, 1);
  assert.equal(q('SELECT plain FROM posts WHERE id=?', p.id)[0].plain, 'Hi one two three');
  const snap = JSON.parse(q('SELECT snapshot FROM revisions WHERE entity_id=?', p.id)[0].snapshot as string);
  assert.deepEqual(snap.authors, [bob.id, ann.id], 'snapshot carries ordered authors as a real array');
  assert.equal(snap.plain, 'Hi one two three');
  assert.equal(typeof snap.toc, 'string');
  // stale update: guard fails, authors must NOT change
  await assert.rejects(updatePost(db, p.id, 9, input({ slug: 'first', authors: [ann.id] }), 'update', 'me', NOW), /version_conflict/);
  assert.deepEqual(await getPostAuthorIds(db, p.id), [bob.id, ann.id], 'stale write leaves authors alone');
  const u = await updatePost(db, p.id, 1, input({ slug: 'first', authors: [ann.id], tags: ['ml'], html: '<p>changed text</p>' }), 'update', 'me', NOW);
  assert.deepEqual(await getPostAuthorIds(db, p.id), [ann.id]);
  assert.equal(u.word_count, 2);
  assert.equal(JSON.parse(q('SELECT snapshot FROM revisions WHERE entity_id=? AND version=2', p.id)[0].snapshot as string).authors[0], ann.id);
  await assert.rejects(createPost(db, input({ slug: 'bad-author', authors: [999] }), 'me', NOW), /Unknown|unknown/, 'unknown author');
  assert.equal(q("SELECT 1 FROM posts WHERE slug='bad-author'").length, 0, 'failed create rolled back');
  // api shape
  const api = toApiPost(u, await getPostAuthorIds(db, p.id));
  assert.deepEqual([api.authors, api.toc, api.tags], [[ann.id], [], ['ml']]);
  assert.equal('plain' in api, false, 'plain is not part of the post API row');
}

// author in use / list
assert.equal(await deleteAuthor(db, ann.id, 'me', NOW), 'in_use');
assert.equal(await deleteAuthor(db, bob.id, 'me', NOW), 'ok');
assert.equal(await deleteAuthor(db, bob.id, 'me', NOW), 'not_found');
assert.deepEqual((await listAuthors(db)).map((a) => [a.name, a.post_count]), [['Ann', 1]]);
assert.equal((await updateAuthor(db, ann.id, { name: 'Anne', social_url: null, avatar_asset_id: null }, 'me', NOW))?.name, 'Anne');
assert.equal(await updateAuthor(db, 4242, { name: 'x', social_url: null, avatar_asset_id: null }, 'me', NOW), null);

// ---- FTS ----
await mk({ slug: 'title-hit', title: 'Quantum widgets', html: '<p>nothing relevant here</p>' });
await mk({ slug: 'body-hit', title: 'Something else', html: '<p>' + 'a long text about quantum widgets '.repeat(3) + '</p>' });
await mk({ slug: 'cafe', title: 'Visiting a café', html: '<p>strolling</p>' });
await mk({ slug: 'running', title: 'Runners', html: '<p>we were running fast</p>', tags: ['sport'] });
{
  const r = await listLive(db, { q: 'quantum widgets', now: NOW });
  assert.deepEqual(slugs(r).slice(0, 2), ['title-hit', 'body-hit'], 'bm25: title match ranks above body match');
  assert.equal(r.total, 2);
  assert.deepEqual(slugs(await listLive(db, { q: 'cafe', now: NOW })), ['cafe'], 'diacritics folded');
  assert.deepEqual(slugs(await listLive(db, { q: 'café', now: NOW })), ['cafe']);
  assert.deepEqual(slugs(await listLive(db, { q: 'run', now: NOW })), ['running'], 'last term is a prefix');
  assert.deepEqual(slugs(await listLive(db, { q: 'runs', now: NOW })), ['running'], 'porter stemming (runs -> run, running -> run)');
  for (const evil of ['"', 'quantum OR', 'NEAR(', 'title:quantum', '* ^ -', 'a AND NOT b', '"unterminated', "'; DROP TABLE posts; --", '(((', 'quantum*widgets', '\\']) {
    const r2 = await listLive(db, { q: evil, now: NOW });
    assert.equal(r2.searchUnavailable, undefined, `no fts error for ${evil}`);
  }
  assert.deepEqual(slugs(await listLive(db, { q: 'title:nothing', now: NOW })), [], 'column filter syntax is neutralised (matches the word "title" only)');
  assert.deepEqual(slugs(await listLive(db, { q: '"', now: NOW })), []);
  assert.deepEqual(slugs(await listLive(db, { q: '日本語', now: NOW })), []);
  // sync on update / delete
  const row = (await db.prepare("SELECT id,version FROM posts WHERE slug='running'").first<{ id: number; version: number }>())!;
  await updatePost(db, row.id, row.version, input({ slug: 'running', title: 'Zebras', html: '<p>stripes</p>' }), 'update', 'me', NOW);
  assert.deepEqual(slugs(await listLive(db, { q: 'running', now: NOW })), [], 'old text gone from the index');
  assert.deepEqual(slugs(await listLive(db, { q: 'zebras', now: NOW })), ['running']);
  assert.deepEqual(slugs(await listLive(db, { q: 'stripes', now: NOW })), ['running'], 'plain is indexed');
  await deletePost(db, row.id, row.version + 1, 'me', NOW);
  assert.deepEqual(slugs(await listLive(db, { q: 'zebras', now: NOW })), [], 'purge removes the index row');
  assert.equal(q("SELECT count(*) AS n FROM posts_fts WHERE posts_fts MATCH 'zebras'")[0].n, 0);
  // integrity-check: index equals content table
  db.raw.exec("INSERT INTO posts_fts(posts_fts, rank) VALUES ('integrity-check', 1)");
}

// ---- trash / visibility ----
{
  const t = await mk({ slug: 'to-trash', title: 'Trashable unique', tags: ['t1'], series_name: 'Sx', series_part: 1 });
  assert.ok(slugs(await listLive(db, { q: 'trashable', now: NOW })).includes('to-trash'));
  const cur = (await getPostRow(db, t.id))!;
  const trashed = await updatePost(db, t.id, cur.version, input({ slug: 'to-trash', status: 'draft', publish_at: null, title: 'Trashable unique' }), 'trash', 'me', NOW, { deleted_at: NOW });
  assert.equal(trashed.deleted_at, NOW);
  assert.equal(trashed.status, 'draft');
  for (const r of [await listLive(db, { now: NOW, perPage: 50 }), await listLive(db, { q: 'trashable', now: NOW }), await listLive(db, { tag: 't1', now: NOW })]) assert.ok(!slugs(r).includes('to-trash'));
  assert.equal(await getPostPage(db, 'to-trash', { now: NOW }), null);
  assert.equal(await getPostPage(db, 'to-trash', { now: NOW, preview: true }), null, 'preview never shows trashed');
  assert.equal((await getPostGate(db, 'to-trash', NOW))!.live, false);
  assert.ok(!(await sitemapItems(db, NOW)).some((s) => s.slug === 'to-trash'));
  assert.ok(!(await feedItems(db, { now: NOW })).some((s) => s.slug === 'to-trash'));
  // a trashed-but-status-published row (hand edited) is still hidden
  db.raw.exec("UPDATE posts SET status='published', publish_at=1 WHERE slug='to-trash'");
  assert.equal(await getPostPage(db, 'to-trash', { now: NOW }), null);
  assert.ok(!slugs(await listLive(db, { now: NOW, perPage: 50 })).includes('to-trash'));
  // slug stays reserved
  await assert.rejects(mk({ slug: 'to-trash' }), /slug_taken/);
}

// ---- list / pagination / tags / signature ----
{
  for (let i = 0; i < 5; i++) await mk({ slug: `pg-${i}`, publish_at: NOW - 100_000 - i * 1000, tags: i % 2 ? ['odd', 'all'] : ['even', 'all'] });
  const p1 = await listLive(db, { page: 1, perPage: 2, now: NOW, tag: 'all' });
  const p3 = await listLive(db, { page: 3, perPage: 2, now: NOW, tag: 'all' });
  assert.deepEqual(slugs(p1), ['pg-0', 'pg-1']);
  assert.deepEqual(slugs(p3), ['pg-4']);
  assert.equal(p1.total, 5);
  assert.deepEqual(p1.tags.find((t) => t.tag === 'all'), { tag: 'all', count: 5 });
  assert.deepEqual(slugs(await listLive(db, { tag: 'odd', now: NOW })), ['pg-1', 'pg-3']);
  assert.equal((await listLive(db, { tag: 'nope', now: NOW })).total, 0);
  assert.deepEqual((await listLive(db, { page: 999, now: NOW })).items, []);
  const item = (await listLive(db, { now: NOW, perPage: 50 })).items.find((i) => i.slug === 'first')!;
  assert.deepEqual([item.authors, item.cover, item.reading_min], [[{ name: 'Anne', social_url: null, avatar_url: null }], null, 1]);
  // scheduled
  await mk({ slug: 'sched', status: 'scheduled', publish_at: NOW + 5000 });
  const s0 = await liveSignature(db, NOW);
  assert.equal((await liveSignature(db, NOW + 6000)).dueCount, s0.dueCount + 1, 'dueCount rises when a scheduled post becomes due, with no write');
  assert.ok(!slugs(await listLive(db, { now: NOW, perPage: 50 })).includes('sched'));
  assert.ok(slugs(await listLive(db, { now: NOW + 6000, perPage: 50 })).includes('sched'));
  const g = (await getPostGate(db, 'sched', NOW))!;
  assert.deepEqual([g.live, g.status, g.dueCount, g.contentVersion > 0], [false, 'scheduled', s0.dueCount, true]);
  assert.equal((await getPostGate(db, 'sched', NOW + 6000))!.live, true);
  assert.equal(await getPostGate(db, 'missing', NOW), null);
  assert.equal(await getPostPage(db, 'sched', { now: NOW }), null);
  assert.ok(await getPostPage(db, 'sched', { now: NOW, preview: true }));
  assert.ok(await getPostPage(db, 'sched', { now: NOW + 6000 }));
  await mk({ slug: 'draft-x', status: 'draft', publish_at: null });
  assert.equal(await getPostPage(db, 'draft-x', { now: NOW }), null);
  assert.ok(await getPostPage(db, 'draft-x', { now: NOW, preview: true }), 'draft preview works');
}

// ---- post page: prev/next, series, related ----
{
  const a = await mk({ slug: 's-1', series_name: 'Ser', series_part: 1, tags: ['k1', 'k2'], publish_at: NOW - 3000, toc: [{ id: 'h', text: 'H', level: 2 }] });
  await mk({ slug: 's-2', series_name: 'Ser', series_part: 2, tags: ['k1'], publish_at: NOW - 2000 });
  await mk({ slug: 's-3', series_name: 'Ser', series_part: 3, tags: ['k1', 'k2'], publish_at: NOW - 1500 });
  const page = (await getPostPage(db, 's-2', { now: NOW }))!;
  assert.deepEqual([page.prev?.slug, page.next?.slug], ['s-1', 's-3']);
  assert.deepEqual(page.series, { name: 'Ser', parts: [{ slug: 's-1', title: 's-1', part: 1 }, { slug: 's-2', title: 's-2', part: 2 }, { slug: 's-3', title: 's-3', part: 3 }] });
  assert.deepEqual(page.related.map((r) => [r.slug, r.shared]), [['s-3', 1], ['s-1', 1]], 'related excludes self, ordered by shared tags then date');
  const p1 = (await getPostPage(db, 's-1', { now: NOW }))!;
  assert.deepEqual(p1.related.map((r) => [r.slug, r.shared]), [['s-3', 2], ['s-2', 1]]);
  assert.deepEqual(p1.toc, [{ id: 'h', text: 'H', level: 2 }]);
  assert.equal(p1.series?.parts.length, 3);
  assert.equal((await getPostPage(db, 'pg-0', { now: NOW }))!.series, null);
  assert.equal(a.series_part, 1);
}

// ---- feed / sitemap ----
{
  const f = await feedItems(db, { limit: 3, now: NOW });
  assert.equal(f.length, 3);
  assert.ok(f.every((x) => x.html === undefined));
  assert.ok((await feedItems(db, { limit: 1, now: NOW, includeHtml: true }))[0].html);
  const sm = await sitemapItems(db, NOW);
  assert.ok(sm.length >= 8 && sm.every((s) => typeof s.lastmod === 'number'));
}

// ---- restore: old snapshots, re-link authors, deleted post ----
{
  const au = await createAuthor(db, { name: 'Cy', social_url: null, avatar_asset_id: null }, 'me', NOW);
  const au2 = await createAuthor(db, { name: 'Di', social_url: null, avatar_asset_id: null }, 'me', NOW);
  const p = await mk({ slug: 'restore-me', authors: [au.id, au2.id], html: '<p>v1 words</p>' });
  const oldSnap = JSON.parse(q('SELECT snapshot FROM revisions WHERE entity_id=?', p.id)[0].snapshot as string) as PostRow;
  await deleteAuthor(db, au2.id, 'me', NOW).then((r) => assert.equal(r, 'in_use'));
  // purge, then recreate from the new-format snapshot with one author gone
  await deletePost(db, p.id, 1, 'me', NOW);
  assert.equal(await deleteAuthor(db, au2.id, 'me', NOW), 'ok');
  const last = (q('SELECT MAX(version) AS v FROM revisions WHERE entity_id=?', p.id)[0].v as number);
  const back = await recreatePost(db, oldSnap, last, 'me', NOW, [au.id, au2.id]);
  assert.deepEqual(await getPostAuthorIds(db, back.id), [au.id], 'only authors that still exist are re-linked');
  assert.equal(back.version, last + 1);
  assert.equal(back.word_count, 2);
  // OLD snapshot (c7e5858 shape: none of the new keys) restores with defaults
  const legacy = { id: 77, slug: 'legacy', title: 'Legacy', kind: 'post', status: 'published', publish_at: NOW - 1, excerpt: '', cover_asset_id: null, html: '<p>old body here</p>', markdown: 'old', tags: '["z"]', ref_url: null, ref_source: null, version: 3, created_at: NOW - 9, updated_at: NOW - 5 } as unknown as PostRow;
  const rec = await recreatePost(db, legacy, 3, 'me', NOW);
  assert.deepEqual([rec.id, rec.version, rec.toc, rec.series_name, rec.og_asset_id, rec.deleted_at, rec.word_count], [77, 4, '[]', null, null, null, 3]);
  assert.deepEqual(slugs(await listLive(db, { q: 'old body', now: NOW })), ['legacy']);
  const inp = validatePostInput(rowToInput(legacy, []), NOW);
  assert.ok(inp.ok, 'old snapshot passes current validation via rowToInput');
  const upd = await updatePost(db, 77, 4, inp.value, 'restore', 'me', NOW);
  assert.equal(upd.version, 5);
}

// ---- reindex ----
{
  db.raw.exec("UPDATE posts SET plain='', word_count=0, reading_min=1 WHERE slug='legacy'");
  assert.deepEqual(slugs(await listLive(db, { q: 'old body', now: NOW })), []);
  let after = 0, n = 0, chunks = 0;
  for (;;) {
    const r = await reindexChunk(db, { after, limit: 5 }, 'me', NOW);
    n += r.processed;
    chunks++;
    if (r.done) { assert.equal(r.fts, 'rebuilt'); break; }
    after = r.next_after!;
  }
  assert.ok(chunks > 1 && n === (q('SELECT COUNT(*) AS c FROM posts')[0].c as number));
  assert.deepEqual(slugs(await listLive(db, { q: 'old body', now: NOW })), ['legacy'], 'reindex restores plain + FTS rows');
  assert.equal(q("SELECT word_count FROM posts WHERE slug='legacy'")[0].word_count, 3);
  assert.ok(q("SELECT 1 FROM audit WHERE action='reindex'").length === chunks);
}

// ---- search unavailable: the FTS table is missing (not-yet-migrated DB) ----
{
  const old = openTestDb(2);
  await createPost(old, input({ slug: 'only-live' }), 'me', NOW).catch(() => {});
  const r = await listLive(old, { q: 'anything', now: NOW });
  assert.deepEqual([r.items.length, r.total, r.searchUnavailable], [0, 0, true]);
  const plain = await listLive(old, { now: NOW });
  assert.equal(plain.searchUnavailable, undefined, 'non-search listing never depends on posts_fts');
}
assert.ok(UnknownAuthorError);
console.log('blog.check ok');
