// Admin API router. functions/api/admin/[[path]].ts is a thin adapter around handleAdmin.
import { authenticate, getPreviewSecret } from './auth.ts';
import { assetExists, createAuthor, deleteAuthor, getAuthor, listAuthors, updateAuthor, validateAuthorInput } from './authors.ts';
import {
  ConflictError, UnknownAuthorError, createPost, deletePost, getPostAuthorIds, getPostRow, lastDeleted, latestRevisionVersion, missingAuthors, recreatePost, rowToInput, toApiPost, updatePost,
} from './db.ts';
import { reindexChunk } from './maintenance.ts';
import { handleOembed } from './oembed.ts';
import { HttpError, err, json, num, readJson, type RouteCtx } from './http.ts';
import { PREVIEW_TTL_MS, signPreviewToken } from './preview.ts';
import { handleComments } from './routes/comments.ts';
import { handleContent } from './routes/content.ts';
import { handleDashboard } from './routes/dashboard.ts';
import { handleDocs } from './routes/docs.ts';
import { handleResumeAdmin } from './routes/resume.ts';
import type { D1Like, Env, PostRow } from './types.ts';
import { LIMITS, isWebp, validatePostInput } from './validate.ts';
import { isValidSlug } from './slug.ts';
import { MAX_VIDEO, VIDEO_SLACK, sniffVideo } from './sniff.ts';

const MAX_UPLOAD = 1_500_000;

/** Full post JSON (authors attached) as returned by every post-writing route. */
async function postJson(db: D1Like, row: PostRow): Promise<ReturnType<typeof toApiPost>> {
  return toApiPost(row, await getPostAuthorIds(db, row.id));
}

export async function handleAdmin(req: Request, env: Env, exec?: { waitUntil?(p: Promise<unknown>): void }): Promise<Response> {
  const url = new URL(req.url);
  try {
    const auth = await authenticate(req, env, url);
    if (!auth.ok) return err(auth.status, auth.error);

    const method = req.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      if (req.headers.get('Origin') !== url.origin) return err(403, 'bad_origin');
      const ct = (req.headers.get('Content-Type') ?? '').toLowerCase();
      const isUpload = method === 'POST' && (url.pathname === '/api/admin/assets' || url.pathname === '/api/admin/resume');
      const okCt = isUpload ? ct.startsWith('multipart/form-data') : ct.startsWith('application/json') || (method === 'DELETE' && ct === '');
      if (!okCt) return err(415, 'unsupported_media_type', isUpload ? 'use multipart/form-data' : 'use application/json');
    }

    const path = url.pathname.replace(/^\/api\/admin\/?/, '').replace(/\/+$/, '');
    const seg = path ? path.split('/') : [];
    const actor = auth.email;

    if (seg[0] === 'me' && seg.length === 1 && method === 'GET') return json(200, { email: auth.email, dev: auth.dev, r2: !!env.ASSETS_BUCKET });

    if (seg[0] === 'oembed' && seg.length === 1) return method === 'GET' ? handleOembed(url) : err(405, 'method_not_allowed');

    const db = env.DB as D1Like | undefined;
    if (!db) return err(503, 'db_unavailable');
    const now = Date.now();

    // ---- areas with their own module. `return await` so that their errors reach the catch below ----
    if (seg[0] === 'docs' || seg[0] === 'content' || seg[0] === 'dashboard' || seg[0] === 'comments' || seg[0] === 'resume') {
      const waitUntil = (p: Promise<unknown>) => (exec?.waitUntil ? exec.waitUntil(p) : void p.catch(() => {}));
      const ctx: RouteCtx = { req, env, url, db, seg, method, actor, now, waitUntil };
      if (seg[0] === 'docs') return await handleDocs(ctx);
      if (seg[0] === 'content') return await handleContent(ctx);
      if (seg[0] === 'comments') return await handleComments(ctx);
      if (seg[0] === 'resume') return await handleResumeAdmin(ctx);
      return await handleDashboard(ctx);
    }

    // ---- posts ----
    if (seg[0] === 'posts') {
      if (seg.length === 1 && method === 'GET') {
        const status = url.searchParams.get('status');
        const kind = url.searchParams.get('kind');
        const where: string[] = [url.searchParams.get('trashed') === '1' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'];
        const b: unknown[] = [];
        if (status) (where.push('status=?'), b.push(status));
        if (kind) (where.push('kind=?'), b.push(kind));
        const { results } = await db
          .prepare(`SELECT id,slug,title,kind,status,publish_at,updated_at,version,deleted_at FROM posts WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT 500`)
          .bind(...b)
          .all();
        return json(200, results);
      }
      if (seg.length === 1 && method === 'POST') {
        const v = validatePostInput(await readJson(req), now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        const row = await createPost(db, v.value, actor, now);
        return json(201, await postJson(db, row));
      }
      const id = num(seg[1]);
      if (id === null) return err(404, 'not_found');
      if (seg.length === 2 && method === 'GET') {
        const row = await getPostRow(db, id);
        if (!row) return err(404, 'not_found');
        const { results } = await db.prepare('SELECT id,r2_key,mime,bytes,width,height,alt FROM assets WHERE post_id=? ORDER BY id').bind(id).all();
        return json(200, { ...(await postJson(db, row)), assets: results });
      }
      if (seg.length === 2 && method === 'PUT') {
        const body = await readJson(req);
        const expected = body.expected_version;
        if (typeof expected !== 'number' || !Number.isInteger(expected)) return err(422, 'invalid', 'expected_version is required');
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        // Full replace semantics, with omitted fields keeping their current value.
        const v = validatePostInput({ ...rowToInput(cur, await getPostAuthorIds(db, id)), ...body }, now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        if (cur.deleted_at !== null && v.value.status !== 'draft') return err(422, 'invalid', 'a post in the trash can only be a draft');
        const row = await updatePost(db, id, expected, v.value, 'update', actor, now);
        return json(200, await postJson(db, row));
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
        if (cur.deleted_at !== null) return err(409, 'trashed');
        const at = typeof body.publish_at === 'number' ? body.publish_at : now;
        const v = validatePostInput({ ...rowToInput(cur, await getPostAuthorIds(db, id)), status: at > now ? 'scheduled' : 'published', publish_at: at }, now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        const row = await updatePost(db, id, cur.version, v.value, 'publish', actor, now);
        return json(200, await postJson(db, row));
      }
      if (seg.length === 3 && seg[2] === 'unpublish' && method === 'POST') {
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        const v = validatePostInput({ ...rowToInput(cur, await getPostAuthorIds(db, id)), status: 'draft', publish_at: null }, now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        const row = await updatePost(db, id, cur.version, v.value, 'unpublish', actor, now);
        return json(200, await postJson(db, row));
      }
      if (seg.length === 3 && (seg[2] === 'trash' || seg[2] === 'untrash') && method === 'POST') {
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        const trash = seg[2] === 'trash';
        if (trash === (cur.deleted_at !== null)) return err(409, trash ? 'already_trashed' : 'not_trashed');
        // Trashed posts are always drafts; untrash restores as a draft too (the owner re-publishes deliberately).
        const v = validatePostInput({ ...rowToInput(cur, await getPostAuthorIds(db, id)), status: 'draft', publish_at: null }, now);
        if (!v.ok) return err(v.status, v.error, v.detail);
        const row = await updatePost(db, id, cur.version, v.value, seg[2], actor, now, { deleted_at: trash ? now : null });
        return json(200, await postJson(db, row));
      }
      if (seg.length === 3 && seg[2] === 'duplicate' && method === 'POST') {
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        const src = rowToInput(cur, await getPostAuthorIds(db, id));
        const title = `${cur.title.slice(0, LIMITS.title - 7)} (copy)`;
        for (let n = 0; n < 50; n++) {
          const suffix = n === 0 ? '-copy' : `-copy-${n + 1}`;
          const slug = `${cur.slug.slice(0, 80 - suffix.length).replace(/-+$/, '')}${suffix}`;
          // series_part stays null: the copy keeps the series name and waits for its number (drafts may have no part).
          const v = validatePostInput({ ...src, title, slug, status: 'draft', publish_at: null, series_part: null }, now);
          if (!v.ok) return err(v.status, v.error, v.detail);
          try {
            const row = await createPost(db, v.value, actor, now, 'duplicate');
            return json(201, await postJson(db, row));
          } catch (e) {
            if (!(e instanceof ConflictError && e.code === 'slug_taken')) throw e;
          }
        }
        return err(409, 'slug_taken');
      }
      if (seg.length === 3 && seg[2] === 'preview-link' && method === 'POST') {
        const cur = await getPostRow(db, id);
        if (!cur) return err(404, 'not_found');
        const secret = getPreviewSecret(env, url);
        if (!secret) return err(503, 'preview_unavailable');
        const exp = now + PREVIEW_TTL_MS;
        const token = await signPreviewToken(secret, cur.id, exp);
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
      // Post routes stay post-only: docs and site content have their own revision routes.
      if (!rev || rev.entity === 'doc' || rev.entity === 'content') return err(404, 'not_found');
      const snap = JSON.parse(rev.snapshot) as PostRow;
      if (seg.length === 2 && method === 'GET') return json(200, { ...rev, snapshot: toApiPost(snap) });
      if (seg.length === 3 && seg[2] === 'restore' && method === 'POST') {
        if (rev.entity !== 'post') return err(422, 'invalid', 'only post revisions can be restored');
        const cur = await getPostRow(db, rev.entity_id);
        // Snapshots written before authors existed have no `authors` key: an existing post keeps its current authors.
        // Authors deleted since the snapshot are dropped (only existing ones are re-linked).
        const wanted = Array.isArray(snap.authors) ? snap.authors : cur ? await getPostAuthorIds(db, cur.id) : [];
        const gone = new Set(await missingAuthors(db, wanted));
        const authors = wanted.filter((a) => !gone.has(a));
        if (cur) {
          // Restore brings content back. Whether the post is published, scheduled, a draft or in the trash stays as it is now.
          const v = validatePostInput({ ...rowToInput(snap, authors), cover_asset_id: snap.cover_asset_id, status: cur.status, publish_at: cur.publish_at }, now);
          if (!v.ok) return err(v.status, v.error, v.detail);
          const row = await updatePost(db, cur.id, cur.version, v.value, 'restore', actor, now);
          return json(200, await postJson(db, row));
        }
        // A deleted post comes back in the state it was deleted in, whichever version's content was chosen.
        const last = await latestRevisionVersion(db, rev.entity_id);
        const deleted = await lastDeleted(db, rev.entity_id);
        const row = await recreatePost(db, { ...snap, ...deleted?.state }, last, actor, now, authors, deleted?.commentsClosed);
        return json(201, await postJson(db, row));
      }
    }

    // ---- authors ----
    if (seg[0] === 'authors') {
      if (seg.length === 1 && method === 'GET') return json(200, await listAuthors(db));
      if (seg.length === 1 && method === 'POST') {
        const v = validateAuthorInput(await readJson(req));
        if (!v.ok) return err(v.status, v.error, v.detail);
        if (!(await assetExists(db, v.value.avatar_asset_id))) return err(422, 'invalid', 'avatar_asset_id does not exist');
        return json(201, await createAuthor(db, v.value, actor, now));
      }
      const aid = num(seg[1]);
      if (aid === null) return err(404, 'not_found');
      if (seg.length === 2 && method === 'PUT') {
        const cur = await getAuthor(db, aid);
        if (!cur) return err(404, 'not_found');
        const v = validateAuthorInput({ ...cur, ...(await readJson(req)) });
        if (!v.ok) return err(v.status, v.error, v.detail);
        if (!(await assetExists(db, v.value.avatar_asset_id))) return err(422, 'invalid', 'avatar_asset_id does not exist');
        const row = await updateAuthor(db, aid, v.value, actor, now);
        return row ? json(200, row) : err(404, 'not_found');
      }
      if (seg.length === 2 && method === 'DELETE') {
        const r = await deleteAuthor(db, aid, actor, now);
        if (r === 'not_found') return err(404, 'not_found');
        if (r === 'in_use') return err(409, 'author_in_use', 'remove this author from its posts first');
        return json(200, { ok: true });
      }
    }

    // ---- maintenance ----
    if (seg[0] === 'reindex' && seg.length === 1 && method === 'POST') {
      const body = await readJson(req).catch(() => ({}) as Record<string, unknown>);
      const after = typeof body.after === 'number' ? body.after : undefined;
      const limit = typeof body.limit === 'number' ? body.limit : undefined;
      return json(200, await reindexChunk(db, { after, limit }, actor, now));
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
    if (e instanceof UnknownAuthorError) return err(422, 'invalid', `unknown author id${e.ids.length ? ' ' + e.ids.join(', ') : ''}`);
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
  if (len > MAX_VIDEO + VIDEO_SLACK) return err(413, 'too_large', 'upload is over 50 MB');
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return err(422, 'invalid', 'could not read multipart body');
  }
  const file = form.get('file');
  if (!file || typeof file === 'string') return err(422, 'invalid', 'file is required');
  if (file.size > MAX_VIDEO) return err(413, 'too_large', 'upload is over 50 MB');
  // Type by magic bytes of the first 16 bytes only; a video is never read into memory as a whole.
  const video = sniffVideo(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
  if (!video && file.size > MAX_UPLOAD) return err(413, 'too_large', 'upload is over 1.5 MB');
  const slug = String(form.get('slug') ?? '');
  if (!isValidSlug(slug)) return err(422, 'invalid', 'slug is not valid');
  const alt = String(form.get('alt') ?? '').trim();
  if (!alt || alt.length > 300) return err(422, 'invalid', 'alt text is required (max 300 characters)');
  const width = Number(form.get('width'));
  const height = Number(form.get('height'));
  if (![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 4096)) return err(422, 'invalid', 'width and height must be 1-4096');
  let body: ArrayBuffer | File;
  let mime: string;
  let ext: string;
  if (video) {
    body = file; // R2 accepts a Blob; no arrayBuffer() of the whole file
    mime = video.mime;
    ext = video.ext;
  } else {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.length > MAX_UPLOAD) return err(413, 'too_large', 'upload is over 1.5 MB');
    if (!isWebp(bytes)) return err(422, 'invalid', 'file is not a WebP image or an MP4/WebM video');
    body = bytes.buffer as ArrayBuffer;
    mime = 'image/webp';
    ext = 'webp';
  }
  const size = file.size;

  const tmp = `pending/${crypto.randomUUID()}`;
  const post = await db.prepare('SELECT id FROM posts WHERE slug=?').bind(slug).first<{ id: number }>();
  const ins = await db
    .prepare(`INSERT INTO assets (r2_key,mime,bytes,width,height,alt,post_id,created_at) VALUES (?,?,?,?,?,?,?,?)`)
    .bind(tmp, mime, size, width, height, alt, post?.id ?? null, now)
    .run();
  const id = ins.meta?.last_row_id as number;
  const key = `posts/${slug}/${id}.${ext}`;
  try {
    await bucket.put(key, body as ArrayBuffer, { httpMetadata: { contentType: mime } });
  } catch {
    await db.prepare('DELETE FROM assets WHERE id=?').bind(id).run().catch(() => {});
    return err(503, 'r2_unavailable');
  }
  try {
    await db.batch([
      db.prepare('UPDATE assets SET r2_key=? WHERE id=?').bind(key, id),
      db.prepare(`INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) VALUES ('asset',?,1,'create',json_object('id',?,'r2_key',?,'bytes',?,'width',?,'height',?,'alt',?),?)`).bind(id, id, key, size, width, height, alt, now),
      db.prepare(`INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES ('upload','asset',?,?,?,?)`).bind(id, `upload ${key}`, actor, now),
      db.prepare(`UPDATE site_meta SET value=CAST(value AS INTEGER)+1 WHERE key='content_version'`),
    ]);
  } catch {
    await bucket.delete(key).catch(() => {});
    await db.prepare('DELETE FROM assets WHERE id=?').bind(id).run().catch(() => {});
    return err(500, 'server_error');
  }
  return json(201, { id, r2_key: key, url: `/media/${key}`, width, height, mime });
}

export { LIMITS };
