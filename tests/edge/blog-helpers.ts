// PUBLIC-pillar helpers (own file; helpers.ts belongs to BACKEND).
import { expect, type APIRequestContext } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { JSDOM } from 'jsdom';
import { PORTS, base, call, fakeWebp } from './helpers.ts';

export const P = PORTS.devR2;
const SITE = path.resolve(import.meta.dirname, '../..');

export const get = (request: APIRequestContext, p: string, port = P) => request.get(`${base(port)}${p}`, { failOnStatusCode: false });
export const text = async (request: APIRequestContext, p: string, port = P) => (await get(request, p, port)).text();

export async function createAuthor(request: APIRequestContext, name: string, social_url: string | null = null, port = P): Promise<number> {
  const r = await call(request, port, 'POST', '/api/admin/authors', { json: { name, social_url } });
  expect(r.status(), await r.text()).toBe(201);
  return (await r.json()).id;
}

export async function uploadImage(request: APIRequestContext, slug: string, alt = 'alt', width = 800, height = 450, port = P) {
  const up = await request.post(`${base(port)}/api/admin/assets`, {
    headers: { Origin: base(port) },
    multipart: { file: { name: 'a.webp', mimeType: 'image/webp', buffer: fakeWebp(200) }, slug, alt, width: String(width), height: String(height) },
    failOnStatusCode: false,
  });
  expect(up.status(), await up.text()).toBe(201);
  return (await up.json()) as { id: number; url: string; width: number; height: number };
}

/** Writable handle on the server's local D1 sqlite file (for the "no API write" scheduling test). */
export function withDb<T>(port: number, fn: (db: DatabaseSync) => T): T {
  const dir = path.join(SITE, '.wrangler', `test-${port}`, 'v3', 'd1', 'miniflare-D1DatabaseObject');
  const file = fs.readdirSync(dir).find((f) => f.endsWith('.sqlite'));
  if (!file) throw new Error('no d1 sqlite file');
  const db = new DatabaseSync(path.join(dir, file));
  db.exec('PRAGMA busy_timeout = 5000');
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Parses XML strictly (throws on a malformed document). */
export const parseXml = (s: string): Document => new JSDOM(s, { contentType: 'text/xml' }).window.document;

export const HOSTILE = `<img src=x onerror=alert(1)>"'&</script>`;
