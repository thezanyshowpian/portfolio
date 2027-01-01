// Security headers of everything a Function answers. Pages carry the policy of the built page they are made from (it
// lists that build's script hashes, see public/_headers); what has no policy yet gets one here.
import { PDF_CSP } from './resume.ts';

/** JSON, feeds, images and plain text: nothing in them may run or load, apart from the browser's own viewers. */
export const DATA_CSP = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
/** Only for a page whose own policy is missing. */
const PAGE_CSP = "object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";
export const PERMISSIONS = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()';

export function secure(res: Response): Response {
  const out = new Response(res.body, res);
  const type = out.headers.get('Content-Type') ?? '';
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('Permissions-Policy', PERMISSIONS);
  // A 304 updates the headers of the copy the browser has. Without a policy of its own it must not bring one.
  if (!out.headers.has('Content-Security-Policy') && res.status !== 304) out.headers.set('Content-Security-Policy', /^text\/html/i.test(type) ? PAGE_CSP : /^application\/pdf/i.test(type) ? PDF_CSP : DATA_CSP);
  return out;
}
