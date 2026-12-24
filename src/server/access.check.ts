// Node check for the Access JWT verifier. Run: node src/server/access.check.ts
import assert from 'node:assert/strict';
import { clearJwksCache, verifyAccessJwt, type Jwk } from './access.ts';

const b64u = (b: ArrayBuffer | Uint8Array | string) => {
  const u = typeof b === 'string' ? new TextEncoder().encode(b) : b instanceof Uint8Array ? b : new Uint8Array(b);
  return Buffer.from(u).toString('base64url');
};
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pub = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as Jwk;
const TEAM = 'team';
const AUD = 'aud-tag';
const ISS = `https://${TEAM}.cloudflareaccess.com`;
const NOW = 1_800_000_000;
let fetches = 0;
let keys: Jwk[] = [{ ...pub, kid: 'k1' }];
const fetcher = async () => ((fetches++, { keys }));

async function mint(payload: Record<string, unknown>, o: { kid?: string; alg?: string; key?: CryptoKey } = {}) {
  const h = b64u(JSON.stringify({ alg: o.alg ?? 'RS256', kid: o.kid ?? 'k1', typ: 'JWT' }));
  const p = b64u(JSON.stringify(payload));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', o.key ?? pair.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64u(sig)}`;
}
const good = { iss: ISS, aud: [AUD], exp: NOW + 3600, nbf: NOW - 10, email: 'me@example.com' };
const run = (t: string) => verifyAccessJwt(t, { teamDomain: TEAM, aud: AUD, jwksFetcher: fetcher, now: NOW });
const reason = async (t: string) => {
  const r = await run(t);
  assert.equal(r.ok, false, 'expected failure');
  return (r as { reason: string }).reason;
};

assert.deepEqual(await run(await mint(good)), { ok: true, email: 'me@example.com' });
assert.equal((await run(await mint({ ...good, aud: AUD }))).ok, true, 'string aud');
assert.equal((await run(await mint({ ...good, exp: NOW - 30 }))).ok, true, 'within skew');
assert.equal(await reason(await mint({ ...good, exp: NOW - 120 })), 'expired');
assert.equal(await reason(await mint({ ...good, nbf: NOW + 600 })), 'not_yet_valid');
assert.equal(await reason(await mint({ ...good, aud: ['other'] })), 'bad_aud');
assert.equal(await reason(await mint({ ...good, iss: 'https://evil.cloudflareaccess.com' })), 'bad_iss');
assert.equal(await reason(await mint(good, { key: other.privateKey })), 'bad_signature');
const none = `${b64u(JSON.stringify({ alg: 'none', kid: 'k1' }))}.${b64u(JSON.stringify(good))}.`;
assert.ok(['malformed', 'bad_alg'].includes(await reason(none)));
const hs = `${b64u(JSON.stringify({ alg: 'HS256', kid: 'k1' }))}.${b64u(JSON.stringify(good))}.${b64u('x')}`;
assert.equal(await reason(hs), 'bad_alg');
const before = fetches;
assert.equal(await reason(await mint(good, { kid: 'nope' })), 'unknown_kid');
assert.equal(fetches, before + 1, 'unknown kid refetches once');
for (const t of ['', 'abc', 'a.b', 'a.b.c.d', '!!.@@.##']) assert.equal(await reason(t), 'malformed');
// cache: second valid call does not refetch
clearJwksCache();
fetches = 0;
await run(await mint(good));
await run(await mint(good));
assert.equal(fetches, 1, 'jwks cached');
// rotation: new kid appears after refetch
keys = [{ ...pub, kid: 'k2' }];
assert.equal((await run(await mint(good, { kid: 'k2' }))).ok, true, 'rotated key found by refetch');
console.log('access.check ok');
