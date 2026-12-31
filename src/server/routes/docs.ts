// /api/admin/docs* (track A owns this file). Auth, CSRF and the DB check already ran in admin.ts; see RouteCtx.
import { err, type RouteCtx } from '../http.ts';

export async function handleDocs(_ctx: RouteCtx): Promise<Response> {
  return err(404, 'not_found', 'docs_stub');
}
