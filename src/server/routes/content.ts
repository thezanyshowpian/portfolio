// /api/admin/content* (track B owns this file). Auth, CSRF and the DB check already ran in admin.ts; see RouteCtx.
import { err, type RouteCtx } from '../http.ts';

export async function handleContent(_ctx: RouteCtx): Promise<Response> {
  return err(404, 'not_found', 'content_stub');
}
