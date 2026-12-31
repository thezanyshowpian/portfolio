// /api/admin/dashboard* (track C owns this file). Auth, CSRF and the DB check already ran in admin.ts; see RouteCtx.
//   GET  /dashboard                        overview numbers
//   POST /dashboard/backup   {run?}        start a backup (no run) or do one step of it (run = id)
//   GET  /dashboard/backups/:id/manifest   download, one object at a time (the browser joins them)
//   GET  /dashboard/backups/:id/parts/:n
import { abandonIfStale, backupStep, getRun, manifestKey, partKey, runningRun, startRun, type Run } from '../backup.ts';
import { overview, type RunSummary } from '../dashboard.ts';
import { err, json, num, readJson, type RouteCtx } from '../http.ts';

const summary = (r: Run): RunSummary => ({ id: r.id, name: r.name, source: r.source, status: r.status, started_at: r.started_at, finished_at: r.finished_at, parts: r.parts, rows: r.rows, bytes: r.bytes, consistent: r.consistent, error: r.error });

export async function handleDashboard(ctx: RouteCtx): Promise<Response> {
  const { seg, method, db, env, now } = ctx;
  if (seg.length === 1) return method === 'GET' ? json(200, await overview(db, env, now)) : err(405, 'method_not_allowed');

  if (seg[1] === 'backup' && seg.length === 2) {
    if (method !== 'POST') return err(405, 'method_not_allowed');
    const bucket = env.ASSETS_BUCKET;
    if (!bucket) return err(503, 'r2_unavailable');
    const id = (await readJson(ctx.req)).run;
    if (id === undefined) {
      // Starting only: finding the tables already uses a good part of this request's budget.
      let run = await abandonIfStale(db, bucket, await runningRun(db), now);
      if (!run) {
        await db.prepare("INSERT INTO audit (action,entity,entity_id,summary,actor,at) VALUES ('backup','database',NULL,'manual backup started',?,?)").bind(ctx.actor, now).run();
        run = await startRun(db, 'manual', now);
      }
      return json(200, { run: summary(run), done: false, busy: false });
    }
    if (typeof id !== 'number' || !Number.isInteger(id) || !(await getRun(db, id))) return err(404, 'not_found');
    const r = await backupStep(db, bucket, id, now);
    return json(200, { run: summary(r.run), done: r.done, busy: r.busy });
  }

  if (seg[1] === 'backups' && method === 'GET') {
    // Only ids and part numbers are accepted; object keys are built here from the run's own row.
    const id = num(seg[2]);
    const isManifest = seg.length === 4 && seg[3] === 'manifest';
    const n = seg.length === 5 && seg[3] === 'parts' ? num(seg[4]) : null;
    if (id === null || (!isManifest && n === null)) return err(404, 'not_found');
    const bucket = env.ASSETS_BUCKET;
    if (!bucket) return err(503, 'r2_unavailable');
    const run = await getRun(db, id);
    if (!run || run.status !== 'ok' || (n !== null && (n < 1 || n > run.parts))) return err(404, 'not_found');
    const obj = await bucket.get(isManifest ? manifestKey(run.name) : partKey(run.name, n!));
    if (!obj) return err(404, 'not_found', 'the backup file is missing from storage');
    return new Response(obj.body, {
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }
  return err(404, 'not_found');
}
