// /api/admin/comments*. Auth, CSRF and the DB check already ran in admin.ts; see RouteCtx. Contract: ../comments.ts.
import { LIMITS, STATUSES, type Action, type CommentStatus } from '../comments.ts';
import { ACTIONS, editReply, listComments, moderate, pendingCount, reply, spamCount, setClosed, setEnabled, settings, type Item } from '../comments-admin.ts';
import { HttpError, err, json, num, readJson, type RouteCtx } from '../http.ts';

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

function expectedOf(body: Record<string, unknown>): number {
  if (!isInt(body.expected_version)) throw new HttpError(422, 'invalid', 'expected_version is required');
  return body.expected_version;
}

export async function handleComments(ctx: RouteCtx): Promise<Response> {
  const { req, url, db, seg, method, actor, now } = ctx;
  const [, a, b] = seg;
  const n = seg.length;

  if (n === 1) {
    if (method !== 'GET') return err(405, 'method_not_allowed');
    const status = (url.searchParams.get('status') ?? 'pending') as CommentStatus;
    if (!STATUSES.includes(status)) return err(422, 'invalid', 'unknown status');
    const page = num(url.searchParams.get('page')) ?? 1;
    return json(200, await listComments(db, status, Math.min(Math.max(page, 1), 10_000)));
  }
  if (n === 2 && a === 'pending' && method === 'GET') {
    // `spam` is only there when something is in it
    const [pending, spam] = [await pendingCount(db), await spamCount(db)];
    return json(200, spam ? { pending, spam } : { pending });
  }
  if (a === 'settings' && n === 2) {
    if (method === 'GET') return json(200, await settings(db));
    if (method !== 'PUT') return err(405, 'method_not_allowed');
    const { enabled } = await readJson(req);
    if (typeof enabled !== 'boolean') return err(422, 'invalid', 'enabled must be true or false');
    await setEnabled(db, enabled, actor, now);
    return json(200, { ok: true });
  }
  if (a === 'posts' && n === 3) {
    const postId = num(b);
    if (postId === null) return err(404, 'not_found');
    if (method !== 'PUT') return err(405, 'method_not_allowed');
    const { closed } = await readJson(req);
    if (typeof closed !== 'boolean') return err(422, 'invalid', 'closed must be true or false');
    await setClosed(db, postId, closed, actor, now);
    return json(200, { ok: true });
  }
  if (a === 'bulk' && n === 2) {
    if (method !== 'POST') return err(405, 'method_not_allowed');
    const { action, items } = await readJson(req);
    if (!ACTIONS.includes(action as Action)) return err(422, 'invalid', 'unknown action');
    const ok = Array.isArray(items) && items.length >= 1 && items.length <= LIMITS.bulk && items.every((i) => i && isInt(i.id) && isInt(i.expected_version));
    if (!ok) return err(422, 'invalid', `items must be 1 to ${LIMITS.bulk} of { id, expected_version }`);
    return json(200, await moderate(db, action as Action, items as Item[], actor, now));
  }

  const id = num(a);
  if (id === null) return err(404, 'not_found');
  if (n === 2 && method === 'PUT') {
    const body = await readJson(req);
    await editReply(db, id, expectedOf(body), body.body, actor, now);
    return json(200, { ok: true });
  }
  if (n === 3 && b === 'reply' && method === 'POST') {
    const body = await readJson(req);
    return json(201, { id: await reply(db, id, expectedOf(body), body.body, actor, now) });
  }
  if (n === 3 && ACTIONS.includes(b as Action) && method === 'POST') {
    const r = await moderate(db, b as Action, [{ id, expected_version: expectedOf(await readJson(req)) }], actor, now);
    if (!r.failed.length) return json(200, { ok: true });
    return err(r.failed[0].error === 'not_found' ? 404 : 409, r.failed[0].error);
  }
  return err(404, 'not_found');
}
