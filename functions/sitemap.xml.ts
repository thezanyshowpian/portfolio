// Thin Pages adapter: logic in src/public. Serves /sitemap.xml.
import { handleSitemap } from '../src/public/handlers.ts';
export const onRequestGet = (ctx: Parameters<typeof handleSitemap>[0]): Promise<Response> => handleSitemap(ctx);
