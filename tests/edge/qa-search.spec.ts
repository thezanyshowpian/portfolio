// QA: search robustness and ranking, pagination boundaries.
import { expect, test } from '@playwright/test';
import { P, createPost, get, textOf, word } from './qa-helpers.ts';

const NASTY = ['"', '"unbalanced', 'unbalanced"', '""', '"" ""', 'a AND', 'AND OR NOT', 'NOT', 'NEAR(a b)', 'NEAR(', 'a NEAR/2 b', '*', '**', 'a*', '*a', '^a', 'title:x', 'title : x', '-x', '+x', '(', ')', '(a', 'a)', '{a}', "'", "a'b", 'a"b', '\\', '%', '%00', 'a;DROP TABLE posts;--', '/*x*/', 'х ü 漢字', '😀', 'a'.repeat(300), '[', ']', ':', 'a:b', 'OR', 'a OR', 'column:"x"', '"a" "b', '- -', 'a  b'];

test.describe('qa: search', () => {
  for (const q of NASTY) {
    test(`?q=${JSON.stringify(q.slice(0, 30))} never 5xx, no-store`, async ({ request }) => {
      const r = await get(request, `/blog?q=${encodeURIComponent(q)}`);
      expect(r.status(), q).toBeLessThan(500);
      expect(r.status()).toBe(200);
      expect(r.headers()['cache-control'], q).toBe('no-store');
      expect(r.headers()['x-cache']).not.toBe('HIT');
      const t = await r.text();
      expect(t).toContain('</html>');
      expect(t).not.toMatch(/fts5: syntax error|SQLITE_ERROR|D1_ERROR/i);
    });
  }

  test('raw operators are neutralised: NEAR/OR/NOT/column filters behave as plain words', async ({ request }) => {
    const a = word(), b = word();
    const p1 = await createPost(request, P, { status: 'published', title: `one ${a}`, html: `<p>text ${a}</p>` });
    const p2 = await createPost(request, P, { status: 'published', title: `two ${b}`, html: `<p>text ${b}</p>` });
    for (const q of [`${a} OR ${b}`, `${a} AND ${b}`, `NEAR(${a} ${b})`, `title:${a}`, `${a} NOT ${b}`]) {
      const t = await textOf(request, `/blog?q=${encodeURIComponent(q)}`);
      // an operator expression must not act as a boolean union/filter: at most it matches nothing (all terms required) or the literal words
      const hits = [p1.slug, p2.slug].filter((s) => t.includes(`/blog/${s}`));
      expect(hits.length, q).toBeLessThanOrEqual(1);
      if (/ OR /.test(q)) expect(hits, 'OR is not a union').not.toHaveLength(2);
    }
    const plain = await textOf(request, `/blog?q=${a}`);
    expect(plain).toContain(`/blog/${p1.slug}`);
    expect(plain).not.toContain(`/blog/${p2.slug}`);
  });

  test('ranking: title match outranks body match; last-term prefix works', async ({ request }) => {
    const k = word() + 'zqx'; // no English suffix: the porter stemmer must not shorten the word below the prefix searched
    const body = await createPost(request, P, { status: 'published', title: 'Plain body hit', html: `<p>${k} ${k} ${k} appears only in the body</p>` });
    const title = await createPost(request, P, { status: 'published', title: `${k} in the title`, html: '<p>nothing here</p>' });
    const t = await textOf(request, `/blog?q=${k}`);
    const it = t.indexOf(`/blog/${title.slug}`), ib = t.indexOf(`/blog/${body.slug}`);
    expect(it).toBeGreaterThan(-1);
    expect(ib).toBeGreaterThan(-1);
    expect(it, 'title hit first').toBeLessThan(ib);
    // prefix on the last term
    const pre = await textOf(request, `/blog?q=${k.slice(0, -2)}`);
    expect(pre).toContain(`/blog/${title.slug}`);
  });

  test('a body-only match is found, an excerpt/tag-only match is found; unpublished never', async ({ request }) => {
    const k = word();
    const t1 = await createPost(request, P, { status: 'published', title: 'ex', excerpt: `about ${k}`, html: '<p>x</p>' });
    const d = await createPost(request, P, { title: `draft ${k}`, html: `<p>${k}</p>` });
    const t = await textOf(request, `/blog?q=${k}`);
    expect(t).toContain(`/blog/${t1.slug}`);
    expect(t).not.toContain(d.slug);
  });

  for (const page of ['0', '-1', '1.5', 'abc', '', '999', '1000', '1001', '99999999999999999999', '1e3', '%00', '[]', ' 2', '2abc', 'NaN', 'Infinity']) {
    test(`?page=${JSON.stringify(page)} is safe`, async ({ request }) => {
      const r = await get(request, `/blog?page=${encodeURIComponent(page)}`);
      expect(r.status()).toBe(200);
      const t = await r.text();
      expect(t).toContain('</html>');
      expect(t).not.toMatch(/NaN|undefined|\[object/);
      const q = await get(request, `/blog?q=a&page=${encodeURIComponent(page)}`);
      expect(q.status()).toBe(200);
      const tg = await get(request, `/blog?tag=nope&page=${encodeURIComponent(page)}`);
      expect(tg.status()).toBe(200);
    });
  }
  test('empty and whitespace q, huge tag, odd tag are safe', async ({ request }) => {
    for (const u of ['/blog?q=', '/blog?q=%20%20', `/blog?tag=${'x'.repeat(5000)}`, '/blog?tag=%00', '/blog?tag=%27%3Cscript%3E', '/blog?q=a&q=b&page=1&page=2']) {
      const r = await get(request, u);
      expect(r.status(), u).toBeLessThan(500);
      expect(await r.text()).not.toContain('<script>alert');
    }
  });
});
