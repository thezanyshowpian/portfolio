// A private server for one comments spec file, with its own fake siteverify, so that filling the queue, flipping the
// site switch or clearing limiter rows cannot disturb other specs. Local D1 only.
import http from 'node:http';
import { expect, type APIRequestContext } from '@playwright/test';
import { verifierPort } from '../../scripts/dev/make-wrangler-test.mjs';
import { base, call, createPost, uid } from './helpers.ts';
import { startServer, type Server } from './qa2-server.ts';
import { withDb } from './blog-helpers.ts';

export type CommentServer = Server & { asked: string[]; all: <T = Record<string, unknown>>(sql: string) => T[] };

export async function startComments(o: { upTo?: number } = {}): Promise<CommentServer> {
  const server = await startServer(o);
  const used = new Set<string>();
  const asked: string[] = [];
  const verifier = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const token = new URLSearchParams(body).get('response') ?? '';
      asked.push(token);
      res.setHeader('Content-Type', 'application/json');
      const fresh = !used.has(token) && !!used.add(token);
      res.end(JSON.stringify(fresh && token.startsWith('ok') ? { success: true, hostname: 'localhost', action: 'comment' } : { success: false, 'error-codes': ['timeout-or-duplicate'] }));
    });
  });
  await new Promise<void>((ok, no) => {
    verifier.once('error', no);
    verifier.listen(verifierPort(server.port), '127.0.0.1', ok);
  });
  return {
    ...server,
    asked,
    all: <T>(sql: string) => withDb(server.port, (db) => db.prepare(sql).all().map((r) => ({ ...r })) as T[]),
    stop: async () => {
      verifier.closeAllConnections();
      verifier.close();
      await server.stop();
    },
  };
}

export const body = (slug: string, over: Record<string, unknown> = {}) => ({ slug, name: 'Reader', body: `hello ${uid('b')}`, token: `ok-${uid('t')}`, website: '', elapsed_ms: 8000, ...over });
export const submit = (request: APIRequestContext, s: CommentServer, json: unknown) => call(request, s.port, 'POST', '/api/comments', { json });
export const admin = (request: APIRequestContext, s: CommentServer, method: string, p: string, json?: unknown) => call(request, s.port, method, `/api/admin/comments${p}`, { json });
export const forgetVisitors = (s: CommentServer) => s.sql("DELETE FROM usage_visitors WHERE visitor LIKE 'c:%'");
export async function post(request: APIRequestContext, s: CommentServer, over: Record<string, unknown> = {}) {
  const slug = uid('q');
  const p = await createPost(request, s.port, { slug, title: `Title ${slug}`, status: 'published', html: '<p>text</p>', ...over });
  return { id: p.id, slug, version: p.version };
}
export async function view(request: APIRequestContext, s: CommentServer, p: string) {
  const r = await request.get(`${base(s.port)}${p}`, { failOnStatusCode: false });
  return { status: r.status(), headers: r.headers(), text: await r.text() };
}
/** One action on one comment, at its current version. */
export async function act(request: APIRequestContext, s: CommentServer, id: number, action: string) {
  const [row] = s.all<{ version: number }>(`SELECT version FROM comments WHERE id=${id}`);
  const r = await admin(request, s, 'POST', `/${id}/${action}`, { expected_version: row.version });
  expect(r.status(), `${action} ${id}: ${await r.text()}`).toBe(200);
}
export const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
/** A row written directly, so that rendering is tested without the server's text clean-up. */
export function insert(s: CommentServer, postId: number, status: string, name: string, text: string, parent: number | null = null): number {
  s.sql(`INSERT INTO comments (post_id,parent_id,author_kind,name,body,status,created_at) VALUES (${postId},${parent ?? 'NULL'},'${parent ? 'owner' : 'reader'}',${lit(name)},${lit(text)},'${status}',${Date.now()})`);
  s.sql(`INSERT INTO post_comment_state (post_id,version,closed) VALUES (${postId},1,0) ON CONFLICT(post_id) DO UPDATE SET version=version+1`);
  return s.all<{ id: number }>('SELECT MAX(id) AS id FROM comments')[0].id;
}
