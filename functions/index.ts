// Thin Pages adapter for the home page: the static page plus the sections edited in the admin. Logic in src/server.
import { handleHome } from '../src/server/content-home.ts';
export const onRequest = (ctx: Parameters<typeof handleHome>[0]): Promise<Response> => handleHome({ request: ctx.request, env: ctx.env, waitUntil: (p) => ctx.waitUntil(p) });
