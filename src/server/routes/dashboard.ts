// /api/admin/dashboard* (track C owns this file). Auth, CSRF and the DB check already ran in admin.ts; see RouteCtx.
import { err, type RouteCtx } from '../http.ts';

export async function handleDashboard(_ctx: RouteCtx): Promise<Response> {
  return err(404, 'not_found', 'dashboard_stub');
}
