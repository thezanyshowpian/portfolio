// Thin Pages adapter: logic in src/public.
import { handleList } from '../../../src/public/handlers.ts';
export const onRequestGet = (ctx: Parameters<typeof handleList>[0]): Promise<Response> => handleList(ctx);
