// Thin Pages adapter: logic in src/public. GET + HEAD (handleMedia answers 405 for anything else).
import { handleMedia } from '../../src/public/handlers.ts';
export const onRequest = (ctx: Parameters<typeof handleMedia>[0]): Promise<Response> => handleMedia(ctx);
