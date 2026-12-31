// Every admin comments route, every method, on the prod-like server: without a valid Access token nothing is read and
// nothing changes.
import { expect, test } from '@playwright/test';
import { PORTS, base, call, createPost, jwtHeader, mintJwt, uid } from './helpers.ts';
import { withDb } from './blog-helpers.ts';

const P = PORTS.prod;
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

test('no token, a bad token or a forged one: refused on every route and method', async ({ request }) => {
  const slug = uid('auth');
  const made = await call(request, P, 'POST', '/api/admin/posts', { json: { title: slug, slug, markdown: 'x', html: '<p>x</p>', excerpt: 'x', tags: [], status: 'draft' }, headers: jwtHeader() });
  expect(made.status()).toBe(201);
  const postId = (await made.json()).id as number;
  const mark = `held-${uid('m')}`;
  const id = withDb(P, (db) => Number(db.prepare("INSERT INTO comments (post_id,author_kind,name,body,status,created_at) VALUES (?,'reader',?,?,'pending',1)").run(postId, mark, mark).lastInsertRowid));
  const snapshot = () => withDb(P, (db) => JSON.stringify([db.prepare('SELECT * FROM comments WHERE post_id=?').all(postId), db.prepare('SELECT * FROM post_comment_state WHERE post_id=?').all(postId), db.prepare("SELECT value FROM site_meta WHERE key='comments_enabled'").all()]));
  const before = snapshot();

  const good = mintJwt();
  const [h, , sig] = good.split('.');
  const forged = `${h}.${Buffer.from(JSON.stringify({ iss: 'https://testteam.cloudflareaccess.com', aud: ['test-aud-tag'], exp: 9_999_999_999, email: 'x@evil.example' })).toString('base64url')}.${sig}`;
  const bad: Record<string, Record<string, string>> = {
    none: {},
    junk: { 'Cf-Access-Jwt-Assertion': 'a.b.c' },
    none_alg: { 'Cf-Access-Jwt-Assertion': `${Buffer.from('{"alg":"none"}').toString('base64url')}.${good.split('.')[1]}.` },
    rogue: jwtHeader({ rogue: true }),
    expired: jwtHeader({ exp: 1 }),
    wrong_aud: jwtHeader({ aud: 'other' }),
    wrong_iss: jwtHeader({ iss: 'https://evil.cloudflareaccess.com' }),
    changed_claims: { 'Cf-Access-Jwt-Assertion': forged },
    email_header: { 'Cf-Access-Authenticated-User-Email': 'owner@example.com' },
  };
  const paths = ['', '?status=pending', '/pending', '/settings', '/bulk', `/posts/${postId}`, `/${id}`, `/${id}/reply`, ...['approve', 'spam', 'trash', 'restore', 'delete'].map((a) => `/${id}/${a}`), '/nothing', '/'];
  const json = { expected_version: 1, body: 'x', closed: true, enabled: false, action: 'approve', items: [{ id, expected_version: 1 }] };
  for (const [label, headers] of Object.entries(bad)) {
    for (const path of paths) {
      for (const method of METHODS) {
        const r = await call(request, P, method, `/api/admin/comments${path}`, { headers, json: method === 'GET' || method === 'HEAD' ? undefined : json });
        expect([401, 403], `${label} ${method} ${path} -> ${r.status()}`).toContain(r.status());
        expect(await r.text()).not.toContain(mark);
      }
    }
  }
  expect(snapshot()).toBe(before);
  // A valid token from another origin may read but not write.
  for (const path of [`/${id}/approve`, '/bulk']) expect((await call(request, P, 'POST', `/api/admin/comments${path}`, { headers: jwtHeader(), json, origin: 'https://evil.example' })).status()).toBe(403);
  expect(snapshot()).toBe(before);
  expect((await request.get(`${base(P)}/api/admin/comments`, { headers: jwtHeader() })).status()).toBe(200);
  // Path tricks do not reach the comments routes around the check.
  for (const path of ['/api/admin//comments', '/api/admin/comments%2F', '/api//admin/comments', '/API/ADMIN/comments', '/api/admin/x/../comments']) {
    expect((await request.get(`${base(P)}${path}`, { failOnStatusCode: false }).then((r) => r.text())).includes(mark), path).toBe(false);
  }
  for (const port of [PORTS.prodOff]) expect((await request.get(`${base(port)}/api/admin/comments`, { headers: jwtHeader(), failOnStatusCode: false })).status()).toBe(403);
  withDb(P, (db) => db.prepare('DELETE FROM posts WHERE id=?').run(postId));
});
