// Thin Pages adapter for the admin API. All logic lives in src/server.
import { handleAdmin } from '../../../src/server/admin.ts';

export const onRequest = (ctx: { request: Request; env: Parameters<typeof handleAdmin>[1] }): Promise<Response> => handleAdmin(ctx.request, ctx.env);
