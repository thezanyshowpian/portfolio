// Thin Pages adapter: logic in src/public.
import { handlePost } from '../../src/public/handlers.ts';
export const onRequestGet = (ctx: Parameters<typeof handlePost>[0]): Promise<Response> => handlePost(ctx);
