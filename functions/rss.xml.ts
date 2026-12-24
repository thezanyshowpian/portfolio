// Thin Pages adapter: logic in src/public. Serves /rss.xml.
import { handleRss } from '../src/public/handlers.ts';
export const onRequestGet = (ctx: Parameters<typeof handleRss>[0]): Promise<Response> => handleRss(ctx);
