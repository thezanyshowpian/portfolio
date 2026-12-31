// URL allow-list for site content, applied when a link is saved AND when it is rendered. The zod schemas are looser:
// they accept javascript:, data: and `/\host`.
const BAD = /[\u0000-\u0020\u007f-\u00a0\u2028\u2029\\<>"]/; // control characters, spaces, backslash, markup

/** https URL, or a path of this site that starts with exactly one '/'. For project links and images. */
export function safeLink(u: unknown): u is string {
  if (typeof u !== 'string' || u.length > 2000 || BAD.test(u)) return false;
  if (u.startsWith('/')) return !u.startsWith('//');
  return isHttps(u);
}

/** https URL or a mailto: address. For contact handles. */
export function safeHandle(u: unknown): u is string {
  if (typeof u !== 'string' || u.length > 2000 || BAD.test(u)) return false;
  return /^mailto:[^@:/]+@[^@:/]+$/i.test(u) || isHttps(u);
}

function isHttps(u: string): boolean {
  if (!/^https:\/\/[^/?#]/i.test(u)) return false;
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}
