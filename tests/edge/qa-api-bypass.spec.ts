// QA: API bypass attempts (no pipeline) are rejected server-side.
import { expect, test } from '@playwright/test';
import { P, call, createPost, uid, peek } from './qa-helpers.ts';

const HOSTILE_HTML: Record<string, string> = {
  script: '<p>a</p><script>alert(1)</script>',
  scriptUpper: '<SCRIPT SRC=//e.example/x.js></SCRIPT>',
  imgOnerror: '<img src=x onerror=alert(1)>',
  svgOnload: '<svg onload=alert(1)></svg>',
  jsHref: '<a href="javascript:alert(1)">x</a>',
  jsHrefMixed: '<a href="JaVaScRiPt:alert(1)">x</a>',
  jsHrefTab: '<a href="java\tscript:alert(1)">x</a>',
  jsHrefEntity: '<a href="java&#115;cript:alert(1)">x</a>',
  jsHrefEntityHex: '<a href="&#x6A;avascript:alert(1)">x</a>',
  jsHrefNamedColon: '<a href="javascript&colon;alert(1)">x</a>',
  dataHref: '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
  iframe: '<iframe src="https://evil.example/"></iframe>',
  onclickSingle: "<p onclick='alert(1)'>x</p>",
  onclickUnquoted: '<p onmouseover=alert(1)>x</p>',
  objectTag: '<object data="x"></object>',
  embedTag: '<embed src="x">',
  formaction: '<button formaction="javascript:alert(1)">x</button>',
};

test.describe('qa: API rejects hostile html', () => {
  for (const [name, html] of Object.entries(HOSTILE_HTML)) {
    test(`POST ${name} => 422 unsafe_html`, async ({ request }) => {
      const slug = uid('h');
      const r = await call(request, P, 'POST', '/api/admin/posts', { json: { title: 'x', slug, markdown: 'm', html } });
      expect(r.status(), await r.text()).toBe(422);
      expect((await r.json()).error).toBe('unsafe_html');
      expect(peek(P, 'SELECT id FROM posts WHERE slug=?', slug)).toEqual([]);
    });
    test(`PUT ${name} => 422 unsafe_html and the stored html is unchanged`, async ({ request }) => {
      const c = await createPost(request, P, { html: '<p>clean QACLEAN</p>' });
      const r = await call(request, P, 'PUT', `/api/admin/posts/${c.id}`, { json: { expected_version: c.version, title: 'x', markdown: 'm', html } });
      expect(r.status(), await r.text()).toBe(422);
      expect((await r.json()).error).toBe('unsafe_html');
      expect(peek<{ html: string; version: number }>(P, 'SELECT html,version FROM posts WHERE id=?', c.id)[0]).toEqual({ html: '<p>clean QACLEAN</p>', version: c.version });
    });
  }

  test('hostile html with status=published is rejected too (never goes live)', async ({ request }) => {
    const slug = uid('hp');
    const r = await call(request, P, 'POST', '/api/admin/posts', { json: { title: 'x', slug, markdown: 'm', html: '<img src=x onerror=alert(1)>', status: 'published' } });
    expect(r.status()).toBe(422);
    expect((await request.get(`http://localhost:${P}/blog/${slug}`, { failOnStatusCode: false })).status()).toBe(404);
  });
});

test.describe('qa: author social_url scheme', () => {
  const BAD = ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', ' javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/x', 'httpjavascript:alert(1)', 'http', 'httpx://e.example', 'vbscript:x', '//evil.example/x', 'file:///etc/passwd'];
  for (const social_url of BAD) {
    test(`POST/PUT social_url ${JSON.stringify(social_url)} => 422`, async ({ request }) => {
      const r = await call(request, P, 'POST', '/api/admin/authors', { json: { name: 'A', social_url } });
      expect(r.status(), await r.text()).toBe(422);
      const ok = await call(request, P, 'POST', '/api/admin/authors', { json: { name: `Ok ${uid('a')}`, social_url: 'https://example.com/a' } });
      expect(ok.status()).toBe(201);
      const a = await ok.json();
      const u = await call(request, P, 'PUT', `/api/admin/authors/${a.id}`, { json: { name: a.name, social_url } });
      expect(u.status(), await u.text()).toBe(422);
      expect(peek<{ social_url: string }>(P, 'SELECT social_url FROM authors WHERE id=?', a.id)[0].social_url).toBe('https://example.com/a');
    });
  }
  test('http and https accepted', async ({ request }) => {
    for (const social_url of ['http://example.com/a', 'https://example.com/a?x=1']) {
      expect((await call(request, P, 'POST', '/api/admin/authors', { json: { name: `A ${uid('a')}`, social_url } })).status()).toBe(201);
    }
  });
});
