// Cloudflare Pages keeps every old deployment online at https://<hash>.adnankhalid.pages.dev, with that day's code but
// the live database, files and AI account. So on any such address the Functions refuse before touching a binding: once
// this code is deployed, a hole fixed later cannot be used through the copies made before the fix.
import { json } from './http.ts';
import type { Env } from './types.ts';

export const SITE_HOST = 'adnankhalid.pages.dev';

export const isOldCopy = (hostname: string): boolean => hostname.toLowerCase().replace(/\.+$/, '').endsWith(`.${SITE_HOST}`);

/** The answer for a request to an old copy, or null when the request may go on. Uses env.ASSETS only. */
export async function refuseOldCopy(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (!isOldCopy(url.hostname)) return null;
  // These two are static files that a Function usually stands in front of.
  const read = request.method === 'GET' || request.method === 'HEAD';
  if (read && env.ASSETS && (url.pathname === '/' || url.pathname === '/resume.pdf')) return env.ASSETS.fetch(request);
  if (url.pathname.startsWith('/api/')) return json(404, { error: 'wrong_host' });
  return new Response(`This is an old copy of the site. The current one is at https://${SITE_HOST}\n`, { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
}
