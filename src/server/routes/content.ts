// /api/admin/content* : site content. Auth, CSRF and the DB check already ran in admin.ts; see RouteCtx.
//   GET  /content                          every saved section (edited or reset)
//   PUT  /content/:id                      {expected_version, slug?, data, markdown?, html?}
//                                          a new project: {create: true, expected_version: 0, slug, data, ...}
//   POST /content/:id/remove               {expected_version, slug, data?}  takes a project off the site; its text stays.
//                                          data (the original text) is needed when the project was never saved
//   POST /content/:id/show                 {expected_version}  puts it back
//   POST /content/:id/reset                {expected_version}  back to the repo text, as a new version
//   GET  /content/:id/revisions            newest first
//   GET  /content/revisions/:revId         one snapshot
//   POST /content/revisions/:revId/restore as a new version
//   POST /content/preview                  {id, slug?, data, markdown?, html?} -> {html}: the whole home page, nothing saved
// The section is named by its id; a project also by its slug, which must hash to that id.
import { getContent, listContent, saveContent, toOverrides } from '../content-db.ts';
import { staticHome } from '../content-home.ts';
import { spliceHome, readProjects, open, close } from '../content-render.ts';
import { MAX_PROJECTS, SECTION_IDS, isProjectSlug, projectId, type ContentRow, type Kind, type ProjectFlags } from '../content-types.ts';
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

/** Slugs of the projects that are files in the repo. */
async function repoProjects(ctx: RouteCtx): Promise<string[]> {
  const { html } = await staticHome(ctx.env, ctx.req.url);
  return readProjects(html.slice(html.indexOf(open('projects')) + open('projects').length, html.indexOf(close('projects')))).map((p) => p.slug);
}

const flagsOf = (r: { data: unknown } | null | undefined): ProjectFlags => (r?.data ?? {}) as ProjectFlags;

type Projects = { repo: string[]; rows: ContentRow[] };
const allProjects = async (ctx: RouteCtx): Promise<Projects> => ({ repo: await repoProjects(ctx), rows: (await listContent(ctx.db)).filter((r) => r.kind === 'project') });
/** Every project that can be edited: in the repo, or created in the admin (also while it is off the site). */
const known = (p: Projects) => new Set([...p.repo, ...p.rows.filter((r) => flagsOf(r).added).map((r) => r.slug!)]);

/** Refuses to leave the home page without any project once `slug` is gone. */
function keepOne(p: Projects, slug: string): void {
  const off = new Set(p.rows.filter((r) => flagsOf(r).hidden).map((r) => r.slug));
  if (![...known(p)].some((x) => x !== slug && !off.has(x))) throw new HttpError(422, 'invalid', 'this is the last project on the site, so it cannot be removed');
}

/** Validates the body. The flags of a project are never taken from it: `flags` decides them. */
async function checked(ctx: RouteCtx, s: Section, body: Record<string, unknown>, flags: ProjectFlags = {}): Promise<Checked> {
  const c = await checkContent(s.kind, body);
  if (s.kind !== 'project' && s.kind !== 'order') return c;
  const have = known(await allProjects(ctx));
  const gone = flags.added ? undefined : (s.slug ? [s.slug] : (c.data.slugs as string[])).find((x) => !have.has(x));
  if (gone) throw new HttpError(422, 'invalid', `there is no project "${gone}" on the site`);
  if (s.kind === 'project') c.data = { ...c.data, ...(flags.added ? { added: flags.added } : {}), ...(flags.hidden ? { hidden: true } : {}) };
  return c;
}

/** Flags for a write from the editor: those of the saved row, or for `create` a new project after checking the slug. */
async function writeFlags(ctx: RouteCtx, s: Section, create: boolean): Promise<ProjectFlags> {
  if (s.kind !== 'project') return {};
  if (!create) {
    const { hidden, added } = flagsOf(await getContent(ctx.db, s.id));
    return { hidden, added };
  }
  const p = await allProjects(ctx);
  if (known(p).has(s.slug!) || p.rows.some((r) => r.id === s.id)) throw new HttpError(409, 'slug_taken', 'there is already a project with this name');
  if (known(p).size >= MAX_PROJECTS) throw new HttpError(422, 'invalid', `at most ${MAX_PROJECTS} projects, counting the removed ones`);
  return { added: ctx.now };
}

export async function handleContent(ctx: RouteCtx): Promise<Response> {
  const { db, seg, method, actor, now, req } = ctx;
  if (seg.length === 1) return method === 'GET' ? json(200, await listContent(db)) : err(405, 'method_not_allowed');

  if (seg[1] === 'preview' && seg.length === 2 && method === 'POST') {
    const body = await readJson(req);
    const s = section(Number(body.id), body.slug);
    const c = await checked(ctx, s, body, { ...(await writeFlags(ctx, s, body.create === true)), hidden: undefined }); // a removed project can be previewed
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
      const was = flagsOf(snap);
      if (was.hidden) keepOne(await allProjects(ctx), s.slug!);
      const value = snap.data === null ? null : await checked(ctx, s, snap, { hidden: was.hidden, added: was.added });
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
    const create = body.create === true;
    if (create && (s.kind !== 'project' || expected !== 0)) return err(422, 'invalid', 'only a project can be created, with expected_version 0');
    return json(200, await saveContent(db, s, expected, await checked(ctx, s, body, await writeFlags(ctx, s, create)), create ? 'add' : 'update', actor, now));
  }
  if (seg.length === 3 && seg[2] === 'reset' && method === 'POST') {
    const expected = expectedVersion(await readJson(req));
    const cur = await getContent(db, id);
    if (!cur) return err(404, 'not_found');
    if (flagsOf(cur).added) return err(422, 'invalid', 'this project was added here, so it has no original text');
    return json(200, await saveContent(db, { id, kind: cur.kind, slug: cur.slug }, expected, null, 'reset', actor, now));
  }
  if (seg.length === 3 && (seg[2] === 'remove' || seg[2] === 'show') && method === 'POST') {
    const hide = seg[2] === 'remove';
    const body = await readJson(req);
    const expected = expectedVersion(body);
    const cur = await getContent(db, id);
    const s = section(id, cur?.slug ?? body.slug);
    if (s.kind !== 'project') return err(404, 'not_found');
    if (hide) keepOne(await allProjects(ctx), s.slug!);
    let value: Checked;
    if (cur?.data) {
      const { hidden: _hidden, ...data } = cur.data as Record<string, unknown>;
      value = { data: hide ? { ...data, hidden: true } : data, markdown: cur.markdown, html: cur.html };
    } else if (hide) value = await checked(ctx, s, { data: body.data }, { hidden: true });
    else return err(404, 'not_found');
    return json(200, await saveContent(db, s, expected, value, hide ? 'remove' : 'show', actor, now));
  }
  if (seg.length === 3 && seg[2] === 'revisions' && method === 'GET') {
    const { results } = await db.prepare(`SELECT id,version,action,created_at FROM revisions WHERE entity='content' AND entity_id=? ORDER BY id DESC LIMIT 200`).bind(id).all();
    return json(200, results);
  }
  return err(404, 'not_found');
}
