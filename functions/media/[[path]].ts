// Thin Pages adapter: logic in src/public.
import { handleMedia } from '../../src/public/handlers.ts';
export const onRequestGet = (ctx: Parameters<typeof handleMedia>[0]): Promise<Response> => handleMedia(ctx);
