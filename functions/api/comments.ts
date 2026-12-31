// Thin Pages adapter: logic in src/server/comments-submit.ts.
import { handleComment } from '../../src/server/comments-submit.ts';

export const onRequest = (ctx: { request: Request; env: Parameters<typeof handleComment>[1] }): Promise<Response> => handleComment(ctx.request, ctx.env);
