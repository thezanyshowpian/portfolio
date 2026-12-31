// Helpers for the edge project: explicit server URLs, JWT minting against the fake JWKS, DB peeking.
import { expect, type APIRequestContext, type APIResponse } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EDGE_PORTS } from '../../scripts/dev/ports.mjs';

export const PORTS = EDGE_PORTS;
export const base = (port: number) => `http://localhost:${port}`;
const SITE = path.resolve(import.meta.dirname, '../..');

let n = 0;
/** Unique, slug-safe name per call (2 workers + repeated runs share long-lived servers). */
export const uid = (prefix = 't') => `${prefix}${Date.now().toString(36)}${(n++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export type Call = { json?: unknown; headers?: Record<string, string>; origin?: string | null; raw?: string };

/** JSON call against a server with a correct Origin by default. */
export async function call(request: APIRequestContext, port: number, method: string, p: string, o: Call = {}): Promise<APIResponse> {
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (method !== 'GET') {
    headers['Content-Type'] ??= 'application/json';
    if (o.origin !== null) headers.Origin ??= o.origin ?? base(port);
  }
  const url = `${base(port)}${p}`;
  const data = o.raw ?? (o.json !== undefined ? JSON.stringify(o.json) : undefined);
  return request.fetch(url, { method, headers, data, failOnStatusCode: false });
}

export function newPost(over: Record<string, unknown> = {}) {
  const slug = uid('p');
  return { title: `Post ${slug}`, slug, markdown: '# Hello\n\nbody', html: '<h1>Hello</h1><p>body</p>', excerpt: 'ex', tags: ['a'], ...over };
}

export async function createPost(request: APIRequestContext, port: number, over: Record<string, unknown> = {}) {
  const r = await call(request, port, 'POST', '/api/admin/posts', { json: newPost(over) });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()) as { id: number; slug: string; version: number; status: string; [k: string]: unknown };
}

// ---- JWT minting (prod-like server, keys written by scripts/dev/serve-edge.mjs) ----
type Keys = { kid: string; teamDomain: string; aud: string; privatePem: string; roguePem: string };
export const keys = (): Keys => JSON.parse(fs.readFileSync(path.join(SITE, '.wrangler', 'edge-keys.json'), 'utf8'));
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function mintJwt(o: { aud?: string | string[]; iss?: string; exp?: number; rogue?: boolean; alg?: string; kid?: string; email?: string } = {}): string {
  const k = keys();
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: o.alg ?? 'RS256', kid: o.kid ?? k.kid, typ: 'JWT' };
  const payload = { iss: o.iss ?? `https://${k.teamDomain}.cloudflareaccess.com`, aud: o.aud ?? [k.aud], exp: o.exp ?? now + 3600, nbf: now - 5, iat: now, email: o.email ?? 'owner@example.com' };
  const signing = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const sig = crypto.createSign('RSA-SHA256').update(signing).sign(o.rogue ? k.roguePem : k.privatePem);
  return `${signing}.${b64u(sig)}`;
}
export const jwtHeader = (o?: Parameters<typeof mintJwt>[0]) => ({ 'Cf-Access-Jwt-Assertion': mintJwt(o) });

/** Raw HTTP request so the Host header can be spoofed. */
export function rawRequest(port: number, p: string, host: string, method = 'GET'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { Host: host } }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

// ---- read-only peek into a server's local D1 sqlite file ----
export function peek<T = Record<string, unknown>>(port: number, sql: string, ...params: Array<string | number>): T[] {
  const dir = path.join(SITE, '.wrangler', `test-${port}`, 'v3', 'd1', 'miniflare-D1DatabaseObject');
  const file = fs.readdirSync(dir).find((f) => f.endsWith('.sqlite'));
  if (!file) throw new Error('no d1 sqlite file');
  const db = new DatabaseSync(path.join(dir, file), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}
export const contentVersion = (port: number) => Number(peek<{ value: string }>(port, "SELECT value FROM site_meta WHERE key='content_version'")[0].value);

/** A minimal valid WebP byte string (RIFF....WEBP header + padding). */
export const fakeWebp = (size = 64) => Buffer.concat([Buffer.from('RIFF'), Buffer.from([size & 255, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(size)]);
