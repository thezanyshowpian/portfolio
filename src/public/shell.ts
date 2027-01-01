// Build-time shell (dist/blog-shell/index.html), fetched through env.ASSETS and memoised per isolate.
import type { Env } from './env.ts';

/** `csp`: the policy of the built page (script hashes included), which the pages made from it must carry too. */
export type Shell = { html: string; buildId: string; csp: string | null };

let memo: Promise<Shell | null> | null = null;

async function load(env: Env, base: string): Promise<Shell | null> {
  if (!env.ASSETS) return null;
  let res = await env.ASSETS.fetch(new URL('/blog-shell/', base).toString());
  if (res.status >= 300 && res.status < 400) {
    const loc = res.headers.get('location');
    if (loc) res = await env.ASSETS.fetch(new URL(loc, base).toString());
  }
  if (!res.ok) return null;
  const html = await res.text();
  const m = html.match(/<meta name="build-id" content="([^"]+)"/);
  if (!m || !html.includes('<!--POST-->')) return null;
  return { html, buildId: m[1], csp: res.headers.get('content-security-policy') };
}

/** Only a successful fetch is memoised; a failure is retried on the next request. */
export function getShell(env: Env, base: string): Promise<Shell | null> {
  if (!memo) {
    const p = load(env, base).then(
      (s) => {
        if (!s && memo === p) memo = null;
        return s;
      },
      () => {
        if (memo === p) memo = null;
        return null;
      },
    );
    memo = p;
  }
  return memo;
}
