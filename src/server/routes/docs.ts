// /api/admin/docs* (track A owns this file). Auth, CSRF and the DB check already ran in admin.ts; see RouteCtx.
//   GET /docs[?q=]            POST /docs              POST /docs/seed         POST /docs/test {tagline}
//   GET|PUT|DELETE /docs/:id  GET /docs/:id/revisions GET /docs/revisions/:revId  POST .../:revId/restore
import { sanitise } from '../../lm/guard.ts';
import { retrieveScored } from '../../lm/bm25.ts';
import { BUNDLED, loadDocs } from '../../lm/predict-docs.ts';
import {
  DOC_LIMITS, createDoc, deleteDoc, enabledTotals, getDoc, getRevision, isSeeded, listDeleted, listDocs, listRevisions, restoreRevision, seed, updateDoc,
} from '../docs.ts';
import { err, json, num, readJson, type RouteCtx } from '../http.ts';

export async function handleDocs(ctx: RouteCtx): Promise<Response> {
  const { req, url, db, seg, method, actor, now } = ctx;
  const [, a, b, c] = seg;
  const n = seg.length;

  if (n === 1 && method === 'GET') {
    const q = url.searchParams.get('q');
    const [docs, deleted, seeded, enabled] = await Promise.all([listDocs(db, q), listDeleted(db), isSeeded(db), enabledTotals(db)]);
    return json(200, { docs, deleted, seeded, enabled, limits: DOC_LIMITS });
  }
  if (n === 1 && method === 'POST') return json(201, await createDoc(db, (await readJson(req)) as never, actor, now));
  if (n === 2 && a === 'seed' && method === 'POST') return json(200, { created: await seed(db, actor, now) });
  if (n === 2 && a === 'test' && method === 'POST') return test(ctx);

  if (a === 'revisions') {
    const revId = num(b);
    if (revId === null) return err(404, 'not_found');
    if (n === 3 && method === 'GET') {
      const rev = await getRevision(db, revId);
      return rev ? json(200, { ...rev, snapshot: JSON.parse(rev.snapshot) }) : err(404, 'not_found');
    }
    if (n === 4 && c === 'restore' && method === 'POST') {
      const r = await restoreRevision(db, revId, actor, now);
      return json(r.recreated ? 201 : 200, r.row);
    }
    return err(404, 'not_found');
  }

  const id = num(a);
  if (id === null) return err(404, 'not_found');
  if (n === 2 && method === 'GET') {
    const row = await getDoc(db, id);
    return row ? json(200, row) : err(404, 'not_found');
  }
  if (n === 2 && method === 'PUT') {
    const body = await readJson(req);
    const expected = body.expected_version;
    if (typeof expected !== 'number' || !Number.isInteger(expected)) return err(422, 'invalid', 'expected_version is required');
    return json(200, await updateDoc(db, id, expected, body, actor, now));
  }
  if (n === 2 && method === 'DELETE') {
    const expected = num(url.searchParams.get('expected_version'));
    if (expected === null) return err(422, 'invalid', 'expected_version is required');
    await deleteDoc(db, id, expected, actor, now);
    return json(200, { ok: true });
  }
  if (n === 3 && b === 'revisions' && method === 'GET') return json(200, await listRevisions(db, id));
  return err(404, 'not_found');
}

/** What the live endpoint would retrieve for this tagline: same sanitiser, same corpus loader, same ranking. */
async function test({ req, db }: RouteCtx): Promise<Response> {
  const body = await readJson(req);
  if (typeof body.tagline !== 'string' || body.tagline.length > 200) return err(422, 'invalid', 'tagline is required');
  const s = sanitise(body.tagline);
  if (!s.ok) return json(200, { refused: s.reason, hits: [] });
  const { corpus, source } = await loadDocs(db);
  const r = retrieveScored(corpus?.index ?? BUNDLED, s.text);
  return json(200, {
    tagline: s.text,
    source,
    fallback: r.fallback,
    hits: r.hits.map((h) => {
      const at = corpus?.where.get(h.chunk.id);
      return { title: at?.title ?? h.chunk.id.split('#')[0], passage: (at?.pos ?? Number(h.chunk.id.split('#')[1])) + 1, score: h.score, matched: h.matched, text: h.chunk.text };
    }),
  });
}
