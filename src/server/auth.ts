// Request-level auth for /api/admin/*: dev bypass, admin_disabled, Access JWT.
import { verifyAccessJwt, type JwksFetcher } from './access.ts';
import type { Env } from './types.ts';
import { DEV_PREVIEW_SECRET } from './preview.ts';

export type AuthOk = { ok: true; email: string; dev: boolean };
export type AuthFail = { ok: false; status: 401 | 403; error: 'unauthorized' | 'admin_disabled' };

export function isLocalHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}
export const devBypassActive = (env: Env, url: URL) => env.ADMIN_DEV === '1' && isLocalHost(url.hostname);

/** Secret used to sign/verify preview links. The dev fallback only exists under the localhost bypass. */
export function getPreviewSecret(env: Env, url: URL): string | undefined {
  if (env.PREVIEW_SECRET) return env.PREVIEW_SECRET;
  return devBypassActive(env, url) ? DEV_PREVIEW_SECRET : undefined;
}

const defaultFetcher: JwksFetcher = async (u) => {
  const r = await fetch(u);
  if (!r.ok) throw new Error(`jwks ${r.status}`);
  return (await r.json()) as { keys: [] };
};

export async function authenticate(req: Request, env: Env, url: URL, fetcher: JwksFetcher = defaultFetcher): Promise<AuthOk | AuthFail> {
  if (devBypassActive(env, url)) return { ok: true, email: 'dev@localhost', dev: true };
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return { ok: false, status: 403, error: 'admin_disabled' };
  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return { ok: false, status: 401, error: 'unauthorized' };
  const r = await verifyAccessJwt(token, {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    aud: env.ACCESS_AUD,
    jwksFetcher: fetcher,
    now: Math.floor(Date.now() / 1000),
    jwksUrl: env.ACCESS_JWKS_URL || undefined,
  });
  return r.ok ? { ok: true, email: r.email, dev: false } : { ok: false, status: 401, error: 'unauthorized' };
}
