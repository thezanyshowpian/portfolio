// Thin Pages adapter: logic in src/public.
import { handleIndex } from '../../src/public/handlers.ts';
export const onRequestGet = (ctx: Parameters<typeof handleIndex>[0]): Promise<Response> => handleIndex(ctx);
