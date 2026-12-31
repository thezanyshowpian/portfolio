// /api/admin/content* : site content. Auth, CSRF and the DB check already ran in admin.ts; see RouteCtx.
//   GET  /content                          every saved section (edited or reset)
//   PUT  /content/:id                      {expected_version, slug?, data, markdown?, html?}
//   POST /content/:id/reset                {expected_version}  back to the repo text, as a new version
//   GET  /content/:id/revisions            newest first
//   GET  /content/revisions/:revId         one snapshot
//   POST /content/revisions/:revId/restore as a new version
//   POST /content/preview                  {id, slug?, data, markdown?, html?} -> {html}: the whole home page, nothing saved
// The section is named by its id; a project also by its slug, which must hash to that id.
import { getContent, listContent, saveContent, toOverrides } from '../content-db.ts';
import { staticHome } from '../content-home.ts';
import { spliceHome, readProjects, open, close } from '../content-render.ts';
import { SECTION_IDS, isProjectSlug, projectId, type ContentRow, type Kind } from '../content-types.ts';
import { checkContent, type Checked } from '../content-validate.ts';
import { HttpError, err, json, num, readJson, type RouteCtx } from '../http.ts';

type Section = { id: number; kind: Kind; slug: string | null };

function section(id: number, slug: unknown): Section {
  const fixed = (Object.keys(SECTION_IDS) as (keyof typeof SECTION_IDS)[]).find((k) => SECTION_IDS[k] === id);
  if (fixed) return { id, kind: fixed, slug: null };
  if (isProjectSlug(slug) && projectId(slug) === id) return { id, kind: 'project', slug };
  throw new HttpError(404, 'not_found', 'no such section');
}

function expectedVersion(body: Record<string, unknown>): number {
  const v = body.expected_version;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new HttpError(422, 'invalid', 'expected_version is required');
  return v;
}

/** Slugs of the projects on the site. Only these can be edited: a project is added or removed in the repo. */
async function siteProjects(ctx: RouteCtx): Promise<string[]> {
  const { html } = await staticHome(ctx.env, ctx.req.url);
  return readProjects(html.slice(html.indexOf(open('projects')) + open('projects').length, html.indexOf(close('projects')))).map((p) => p.slug);
}

async function checked(ctx: RouteCtx, s: Section, body: Record<string, unknown>): Promise<Checked> {
  const c = await checkContent(s.kind, body);
  const named = s.slug ? [s.slug] : s.kind === 'order' ? (c.data.slugs as string[]) : [];
  if (named.length) {
    const have = await siteProjects(ctx);
    const gone = named.find((x) => !have.includes(x));
    if (gone) throw new HttpError(422, 'invalid', `there is no project "${gone}" on the site`);
  }
  return c;
}

export async function handleContent(ctx: RouteCtx): Promise<Response> {
  const { db, seg, method, actor, now, req } = ctx;
  if (seg.length === 1) return method === 'GET' ? json(200, await listContent(db)) : err(405, 'method_not_allowed');

  if (seg[1] === 'preview' && seg.length === 2 && method === 'POST') {
    const body = await readJson(req);
    const s = section(Number(body.id), body.slug);
    const c = await checked(ctx, s, body);
    const rows = (await listContent(db)).filter((r) => r.id !== s.id);
    const draft: ContentRow = { ...s, ...c, version: 0, updated_at: now };
    return json(200, { html: spliceHome((await staticHome(ctx.env, req.url)).html, toOverrides([...rows, draft])) });
  }

  if (seg[1] === 'revisions') {
    const revId = num(seg[2]);
    const rev = revId === null ? null : await db.prepare(`SELECT id,entity_id,version,action,snapshot,created_at FROM revisions WHERE id=? AND entity='content'`).bind(revId).first<{ id: number; entity_id: number; version: number; action: string; snapshot: string; created_at: number }>();
    if (!rev) return err(404, 'not_found');
    const snap = JSON.parse(rev.snapshot) as { slug: string | null; data: unknown; markdown: string | null; html: string | null };
    if (seg.length === 3 && method === 'GET') return json(200, { ...rev, snapshot: snap });
    if (seg.length === 4 && seg[3] === 'restore' && method === 'POST') {
      const s = section(rev.entity_id, snap.slug);
      // The rules may have become stricter since the snapshot was written.
      const value = snap.data === null ? null : await checked(ctx, s, snap);
      return json(200, await saveContent(db, s, (await getContent(db, s.id))?.version ?? 0, value, 'restore', actor, now));
    }
    return err(404, 'not_found');
  }

  const id = num(seg[1]);
  if (id === null) return err(404, 'not_found');
  if (seg.length === 2 && method === 'PUT') {
    const body = await readJson(req);
    const s = section(id, body.slug);
    const expected = expectedVersion(body);
    return json(200, await saveContent(db, s, expected, await checked(ctx, s, body), 'update', actor, now));
  }
  if (seg.length === 3 && seg[2] === 'reset' && method === 'POST') {
    const expected = expectedVersion(await readJson(req));
    const cur = await getContent(db, id);
    if (!cur) return err(404, 'not_found');
    return json(200, await saveContent(db, { id, kind: cur.kind, slug: cur.slug }, expected, null, 'reset', actor, now));
  }
  if (seg.length === 3 && seg[2] === 'revisions' && method === 'GET') {
    const { results } = await db.prepare(`SELECT id,version,action,created_at FROM revisions WHERE entity='content' AND entity_id=? ORDER BY id DESC LIMIT 200`).bind(id).all();
    return json(200, results);
  }
  return err(404, 'not_found');
}
