// Admin API router. functions/api/admin/[[path]].ts is a thin adapter around handleAdmin.
import { authenticate, getPreviewSecret } from './auth.ts';
import {
  ConflictError, createPost, deletePost, getPostRow, latestRevisionVersion, recreatePost, toApiPost, updatePost,
} from './db.ts';
import { PREVIEW_TTL_MS, signPreviewToken } from './preview.ts';
import type { D1Like, Env, PostRow } from './types.ts';
import { LIMITS, isWebp, validatePostInput } from './validate.ts';
import { isValidSlug } from './slug.ts';

const MAX_BODY = 4_000_000;
const MAX_UPLOAD = 1_500_000;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
const err = (status: number, error: string, detail?: string) => json(status, detail ? { error, detail } : { error });

class HttpError extends Error {
  status: number;
  code: string;
  detail?: string;
  constructor(status: number, code: string, detail?: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_BODY) throw new HttpError(413, 'too_large', 'request body is too large');
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'too_large', 'request body is too large');
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(422, 'invalid', 'body must be a JSON object');
  }
}

const num = (s: string | null | undefined): number | null => (s && /^\d{1,15}$/.test(s) ? Number(s) : null);

function postToInput(r: PostRow): Record<string, unknown> {
  let tags: unknown = [];
  try {
    tags = JSON.parse(r.tags);
  } catch {
    /* empty */
  }
  return { ...r, tags };
}

export async function handleAdmin(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  try {
    const auth = await authenticate(req, env, url);
    if (!auth.ok) return err(auth.status, auth.error);

    const method = req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      if (req.headers.get('Origin') !== url.origin) return err(403, 'bad_origin');
      const ct = (req.headers.get('Content-Type') ?? '').toLowerCase();
      const isUpload = url.pathname === '/api/admin/assets';
      const okCt = isUpload ? ct.startsWith('multipart/form-data') : ct.startsWith('application/json') || (method === 'DELETE' && ct === '');
      if (!okCt) return err(415, 'unsupported_media_type', isUpload ? 'use multipart/form-data' : 'use application/json');
    }

    const path = url.pathname.replace(/^\/api\/admin\/?/, '').replace(/\/+$/, '');
    const seg = path ? path.split('/') : [];
    const actor = auth.email;

    if (seg[0] === 'me' && seg.length === 1 && method === 'GET') return json(200, { email: auth.email, dev: auth.dev, r2: !!env.ASSETS_BUCKET });

    const db = env.DB as D1Like | undefined;
    if (!db) return err(503, 'db_unavailable');
    const now = Date.now();

    // ---- posts ----
    if (seg[0] === 'posts') {
      if (seg.length === 1 && method === 'GET') {
        const status = url.searchParams.get('status');
        const kind = url.searchParams.get('kind');
        const where: string[] = [];
        const b: unknown[] = [];
        if (status) (where.push('status=?'), b.push(status));
        if (kind) (where.push('kind=?'), b.push(kind));
        const { results } = await db
          .prepare(`SELECT id,slug,title,kind,status,publish_at,updated_at,version FROM posts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC, id DESC LIMIT 500`)
          .bind(...b)
          .all();
        return json(200, results);
      }
      if (seg.length === 1 && method === 'POST') {
        const v = validatePostInput(await readJson(req), now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        const row = await createPost(db, v.value, actor, now);
        return json(201, toApiPost(row));
      }
      const id = num(seg[1]);
      if (id === null) return err(404, 'not_found');
      if (seg.length === 2 && method === 'GET') {
        const row = await getPostRow(db, id);
        if (!row) return err(404, 'not_found');
        const { results } = await db.prepare('SELECT id,r2_key,mime,bytes,width,height,alt FROM assets WHERE post_id=? ORDER BY id').bind(id).all();
        return json(200, { ...toApiPost(row), assets: results });
      }
      if (seg.length === 2 && method === 'PUT') {
        const body = await readJson(req);
        const expected = body.expected_version;
        if (typeof expected !== 'number' || !Number.isInteger(expected)) return err(422, 'invalid', 'expected_version is required');
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        // Full replace semantics, with omitted fields keeping their current value.
        const v = validatePostInput({ ...postToInput(cur), ...body }, now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        const row = await updatePost(db, id, expected, v.value, 'update', actor, now);
        return json(200, toApiPost(row));
      }
      if (seg.length === 2 && method === 'DELETE') {
        const expected = num(url.searchParams.get('expected_version'));
        if (expected === null) return err(422, 'invalid', 'expected_version is required');
        await deletePost(db, id, expected, actor, now);
        return json(200, { ok: true });
      }
      if (seg.length === 3 && seg[2] === 'publish' && method === 'POST') {
        const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        const at = typeof body.publish_at === 'number' ? body.publish_at : now;
        const v = validatePostInput({ ...postToInput(cur), status: at > now ? 'scheduled' : 'published', publish_at: at }, now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        const row = await updatePost(db, id, cur.version, v.value, 'publish', actor, now);
        return json(200, toApiPost(row));
      }
      if (seg.length === 3 && seg[2] === 'unpublish' && method === 'POST') {
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        const v = validatePostInput({ ...postToInput(cur), status: 'draft', publish_at: null }, now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        const row = await updatePost(db, id, cur.version, v.value, 'unpublish', actor, now);
        return json(200, toApiPost(row));
      }
      if (seg.length === 3 && seg[2] === 'preview-link' && method === 'POST') {
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        const secret = getPreviewSecret(env, url);
        if (!secret) return err(503, 'preview_unavailable');
        const exp = now + PREVIEW_TTL_MS;
        const token = await signPreviewToken(secret, cur.slug, exp);
        return json(200, { url: `${url.origin}/blog/${cur.slug}?preview=${token}`, expires_at: exp });
      }
      if (seg.length === 3 && seg[2] === 'revisions' && method === 'GET') {
        const { results } = await db.prepare(`SELECT id,version,action,created_at FROM revisions WHERE entity='post' AND entity_id=? ORDER BY id DESC LIMIT 200`).bind(id).all();
        return json(200, results);
      }
    }

    // ---- revisions ----
    if (seg[0] === 'revisions') {
      const revId = num(seg[1]);
      if (revId === null) return err(404, 'not_found');
      const rev = await db.prepare('SELECT id,entity,entity_id,version,action,snapshot,created_at FROM revisions WHERE id=?').bind(revId).first<{ id: number; entity: string; entity_id: number; version: number; action: string; snapshot: string; created_at: number }>();
      if (!rev) return err(404, 'not_found');
      const snap = JSON.parse(rev.snapshot) as PostRow;
      if (seg.length === 2 && method === 'GET') return json(200, { ...rev, snapshot: toApiPost(snap) });
      if (seg.length === 3 && seg[2] === 'restore' && method === 'POST') {
        if (rev.entity !== 'post') return err(422, 'invalid', 'only post revisions can be restored');
        const cur = await getPostRow(db, rev.entity_id);
        if (cur) {
          const v = validatePostInput({ ...postToInput(snap), cover_asset_id: snap.cover_asset_id }, now);
          if (!v.ok) return err(v.status, v.error, v.detail);
          const row = await updatePost(db, cur.id, cur.version, v.value, 'restore', actor, now);
          return json(200, toApiPost(row));
        }
        const last = await latestRevisionVersion(db, rev.entity_id);
        const row = await recreatePost(db, snap, last, actor, now);
        return json(201, toApiPost(row));
      }
    }

    // ---- assets ----
    if (seg[0] === 'assets' && seg.length === 1 && method === 'POST') return uploadAsset(req, env, db, actor, now);

    // ---- audit ----
    if (seg[0] === 'audit' && seg.length === 1 && method === 'GET') {
      const limit = Math.max(1, Math.min(num(url.searchParams.get('limit')) ?? 50, 100));
      const before = num(url.searchParams.get('before'));
      const { results } = await db
        .prepare(`SELECT id,action,entity,entity_id,summary,actor,at FROM audit ${before !== null ? 'WHERE id<?' : ''} ORDER BY id DESC LIMIT ?`)
        .bind(...(before !== null ? [before, limit] : [limit]))
        .all();
      return json(200, results);
    }

    return err(404, 'not_found');
  } catch (e) {
    if (e instanceof HttpError) return err(e.status, e.code, e.detail);
    if (e instanceof ConflictError) {
      if (e.code === 'not_found') return err(404, 'not_found');
      return json(409, e.code === 'version_conflict' ? { error: e.code, current_version: e.currentVersion } : { error: e.code });
    }
    return err(500, 'server_error');
  }
}

async function uploadAsset(req: Request, env: Env, db: D1Like, actor: string, now: number): Promise<Response> {
  const bucket = env.ASSETS_BUCKET;
  if (!bucket) return err(503, 'r2_unavailable');
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_UPLOAD + 200_000) return err(413, 'too_large', 'upload is over 1.5 MB');
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return err(422, 'invalid', 'could not read multipart body');
  }
  const file = form.get('file');
  if (!file || typeof file === 'string') return err(422, 'invalid', 'file is required');
  if (file.size > MAX_UPLOAD) return err(413, 'too_large', 'upload is over 1.5 MB');
  const slug = String(form.get('slug') ?? '');
  if (!isValidSlug(slug)) return err(422, 'invalid', 'slug is not valid');
  const alt = String(form.get('alt') ?? '').trim();
  if (!alt || alt.length > 300) return err(422, 'invalid', 'alt text is required (max 300 characters)');
  const width = Number(form.get('width'));
  const height = Number(form.get('height'));
  if (![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 4096)) return err(422, 'invalid', 'width and height must be 1-4096');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length > MAX_UPLOAD) return err(413, 'too_large', 'upload is over 1.5 MB');
  if (!isWebp(bytes)) return err(422, 'invalid', 'file is not a WebP image');

  const tmp = `pending/${crypto.randomUUID()}`;
  const post = await db.prepare('SELECT id FROM posts WHERE slug=?').bind(slug).first<{ id: number }>();
  const ins = await db
    .prepare(`INSERT INTO assets (r2_key,mime,bytes,width,height,alt,post_id,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(tmp, 'image/webp', bytes.length, width, height, alt, post?.id ?? null, now)
    .run();
  const id = ins.meta?.last_row_id as number;
  const key = `posts/${slug}/${id}.webp`;
  try {
    await bucket.put(key, bytes.buffer as ArrayBuffer, { httpMetadata: { contentType: 'image/webp' } });
  } catch {
    await db.prepare('DELETE FROM assets WHERE id=?').bind(id).run().catch(() => {});
    return err(503, 'r2_unavailable');
  }
  try {
    await db.batch([
      db.prepare('UPDATE assets SET r2_key=? WHERE id=?').bind(key, id),
      db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) VALUES ('asset',?,1,'create',json_object('id',?,'r2_key',?,'bytes',?,'width',?,'height',?,'alt',?),?)`).bind(id, id, key, bytes.length, width, height, alt, now),
      db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES ('upload','asset',?,?,?,?)`).bind(id, `upload ${key}`, actor, now),
      db.prepare(`UPDATE site_meta SET value=CAST(value AS INTEGER)+1 WHERE key='content_version'`),
    ]);
  } catch {
    await bucket.delete(key).catch(() => {});
    await db.prepare('DELETE FROM assets WHERE id=?').bind(id).run().catch(() => {});
    return err(500, 'server_error');
  }
  return json(201, { id, r2_key: key, url: `/media/${key}`, width, height });
}

export { LIMITS };
