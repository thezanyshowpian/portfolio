// Thin Pages adapter for the admin API. All logic lives in src/server.
import { handleAdmin } from '../../../src/server/admin.ts';

type Ctx = { request: Request; env: Parameters<typeof handleAdmin>[1]; waitUntil(p: Promise<unknown>): void };

export const onRequest = (ctx: Ctx): Promise<Response> => handleAdmin(ctx.request, ctx.env, { waitUntil: (p) => ctx.waitUntil(p) });
