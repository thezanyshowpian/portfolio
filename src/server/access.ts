// Cloudflare Access JWT verification. Pure: all I/O is injected.
import type { AccessResult } from './types.ts';

export type Jwk = { kid?: string; kty: string; n?: string; e?: string; alg?: string; [k: string]: unknown };
export type JwksFetcher = (url: string) => Promise<{ keys: Jwk[] }>;
export type VerifyOpts = {
  teamDomain: string;
  aud: string;
  jwksFetcher: JwksFetcher;
  /** unix seconds */
  now: number;
  /** Optional certs URL override (tests). */
  jwksUrl?: string;
};

const SKEW = 60;
const TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; keys: Jwk[] }>();

/** Test helper: forget cached JWKS. */
export function clearJwksCache(): void {
  cache.clear();
}

function b64urlToBytes(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(pad + '='.repeat((4 - (pad.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function parseJson(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const v = JSON.parse(new TextDecoder().decode(bytes));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function getKeys(url: string, fetcher: JwksFetcher, force: boolean): Promise<Jwk[]> {
  const hit = cache.get(url);
  if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.keys;
  const body = await fetcher(url);
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  cache.set(url, { at: Date.now(), keys });
  return keys;
}

export async function verifyAccessJwt(token: string, o: VerifyOpts): Promise<AccessResult> {
  const fail = (reason: string): AccessResult => ({ ok: false, reason });
  if (typeof token !== 'string' || !o.teamDomain || !o.aud) return fail('config');
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return fail('malformed');
  let header: Record<string, unknown> | null;
  let payload: Record<string, unknown> | null;
  let sig: Uint8Array;
  try {
    header = parseJson(b64urlToBytes(parts[0]));
    payload = parseJson(b64urlToBytes(parts[1]));
    sig = b64urlToBytes(parts[2]);
  } catch {
    return fail('malformed');
  }
  if (!header || !payload) return fail('malformed');
  if (header.alg !== 'RS256') return fail('bad_alg');
  const kid = typeof header.kid === 'string' ? header.kid : '';
  if (!kid) return fail('no_kid');

  const iss = `https://${o.teamDomain}.cloudflareaccess.com`;
  const url = o.jwksUrl || `${iss}/cdn-cgi/access/certs`;
  let keys: Jwk[];
  try {
    keys = await getKeys(url, o.jwksFetcher, false);
    if (!keys.some((k) => k.kid === kid)) keys = await getKeys(url, o.jwksFetcher, true);
  } catch {
    return fail('jwks_unavailable');
  }
  const jwk = keys.find((k) => k.kid === kid && k.kty === 'RSA');
  if (!jwk) return fail('unknown_kid');

  let ok = false;
  try {
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  } catch {
    return fail('bad_key');
  }
  if (!ok) return fail('bad_signature');

  if (payload.iss !== iss) return fail('bad_iss');
  const aud = payload.aud;
  if (!(typeof aud === 'string' ? aud === o.aud : Array.isArray(aud) && aud.includes(o.aud))) return fail('bad_aud');
  const exp = payload.exp;
  if (typeof exp !== 'number' || exp + SKEW < o.now) return fail('expired');
  if (typeof payload.nbf === 'number' && payload.nbf - SKEW > o.now) return fail('not_yet_valid');
  const email = typeof payload.email === 'string' ? payload.email : typeof payload.sub === 'string' ? payload.sub : '';
  if (!email) return fail('no_identity');
  return { ok: true, email };
}
