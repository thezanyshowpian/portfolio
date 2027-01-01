// Preview-link tokens: `${exp}.base64url(HMAC-SHA256(secret, `preview-id|${postId}|${exp}`))`, exp in unix ms.
// The post's id is signed, not its address: a link never opens another post that later took the same address.
const enc = new TextEncoder();
export const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
/** Used only when ADMIN_DEV bypass is active and PREVIEW_SECRET is unset. */
export const DEV_PREVIEW_SECRET = 'dev-preview-secret-not-for-production';

function toB64url(buf: ArrayBuffer | Uint8Array): string {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function mac(secret: string, msg: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
function safeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

const message = (postId: number, expMs: number) => `preview-id|${postId}|${expMs}`;

export async function signPreviewToken(secret: string, postId: number, expMs: number): Promise<string> {
  return `${expMs}.${toB64url(await mac(secret, message(postId, expMs)))}`;
}

/** Constant-time verify of a token for this post. Never throws. */
export async function verifyPreviewToken(secret: string | undefined, postId: number, token: string | null | undefined, nowMs: number = Date.now()): Promise<boolean> {
  if (!secret || !token) return false;
  const dot = token.indexOf('.');
  if (dot < 1) return false;
  const expStr = token.slice(0, dot);
  if (!/^\d{1,16}$/.test(expStr)) return false;
  const exp = Number(expStr);
  try {
    const want = await mac(secret, message(postId, exp));
    const got = Uint8Array.from(atob(token.slice(dot + 1).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
    if (!safeEqual(want, got)) return false;
  } catch {
    return false;
  }
  return exp > nowMs;
}
