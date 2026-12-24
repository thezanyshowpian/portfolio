// Input validation for admin writes. Pure.
import type { PostInput, PostKind, PostStatus } from './types.ts';
import { isValidSlug, slugify } from './slug.ts';

export const LIMITS = { markdown: 1_000_000, html: 2_000_000, title: 200, excerpt: 500, tags: 12, tagLen: 40, refSource: 120, refUrl: 2000 } as const;

export type Invalid = { ok: false; status: 413 | 422; error: 'invalid' | 'unsafe_html' | 'too_large'; detail: string };
export type Valid<T> = { ok: true; value: T };

const UNSAFE: Array<[RegExp, string]> = [
  [/<\s*script/i, '<script'],
  [/<\s*iframe/i, '<iframe'],
  [/<\s*object/i, '<object'],
  [/<\s*embed/i, '<embed'],
  [/<\s*form/i, '<form'],
  [/data\s*:\s*text\/html/i, 'data:text/html'],
];

// A tag, tolerating '>' inside quoted values and an unterminated tag/quote at end of input.
const TAG = /<[a-z/!?](?:[^>"']|"[^"]*(?:"|$)|'[^']*(?:'|$))*(?:>|$)/gi;
const NAMED: Record<string, string> = { colon: ':', tab: '\t', newline: '\n', nbsp: ' ', lpar: '(', rpar: ')' };

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, d) => String.fromCodePoint(Math.min(parseInt(d, 10), 0x10ffff)))
    .replace(/&([a-z]+);/gi, (m, n) => NAMED[n.toLowerCase()] ?? m);
}

/** Attribute-level checks, run on one tag only. */
function unsafeInTag(tag: string): string | null {
  const noValues = tag.replace(/"[^"]*"?|'[^']*'?/g, '""');
  if (/[\s/"'`]on\w+\s*=/i.test(noValues)) return 'event handler attribute';
  // Decode entities and drop whitespace/control chars, then look for script URLs and html data URLs.
  const flat = decodeEntities(tag).replace(/[\s\u0000-\u001f\u007f\u00a0]+/g, '').toLowerCase();
  if (/(?:javascript|vbscript):/.test(flat)) return 'javascript:';
  if (/data:text\/html/.test(flat)) return 'data:text/html';
  return null;
}

/** Returns the offending construct, or null when the html passes the blocklist. */
export function findUnsafeHtml(html: string): string | null {
  for (const [re, name] of UNSAFE) if (re.test(html)) return name;
  for (const m of html.matchAll(TAG)) {
    const r = unsafeInTag(m[0]);
    if (r) return r;
  }
  return null;
}

const byteLen = (s: string) => new TextEncoder().encode(s).length;
const bad = (detail: string): Invalid => ({ ok: false, status: 422, error: 'invalid', detail });

function str(v: unknown, field: string, max: number, dflt?: string): string | Invalid {
  if (v === undefined || v === null) {
    if (dflt !== undefined) return dflt;
    return bad(`${field} is required`);
  }
  if (typeof v !== 'string') return bad(`${field} must be a string`);
  if (v.length > max) return bad(`${field} is longer than ${max} characters`);
  return v;
}

export function validateHttpUrl(u: string): boolean {
  try {
    const x = new URL(u);
    return x.protocol === 'http:' || x.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validate a full post body (create, or the merged result of an update).
 * `now` is used to settle publish_at/status combinations.
 */
export function validatePostInput(b: unknown, now: number): Valid<PostInput> | Invalid {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return bad('body must be a JSON object');
  const o = b as Record<string, unknown>;

  const title = str(o.title, 'title', LIMITS.title);
  if (typeof title !== 'string') return title;
  if (title.trim().length < 1) return bad('title is required');

  let slug: string;
  if (o.slug === undefined || o.slug === '' || o.slug === null) slug = slugify(title);
  else if (typeof o.slug === 'string') slug = o.slug;
  else return bad('slug must be a string');
  if (!isValidSlug(slug)) return bad('slug must be 1-80 chars of a-z, 0-9 and hyphen, starting with a letter or digit');

  const kind = (o.kind ?? 'post') as PostKind;
  if (kind !== 'post' && kind !== 'reference') return bad("kind must be 'post' or 'reference'");
  const status = (o.status ?? 'draft') as PostStatus;
  if (status !== 'draft' && status !== 'published' && status !== 'scheduled') return bad('status must be draft, published or scheduled');

  const markdown = str(o.markdown, 'markdown', Number.MAX_SAFE_INTEGER, '');
  if (typeof markdown !== 'string') return markdown;
  const html = str(o.html, 'html', Number.MAX_SAFE_INTEGER, '');
  if (typeof html !== 'string') return html;
  if (byteLen(markdown) > LIMITS.markdown) return { ok: false, status: 413, error: 'too_large', detail: 'markdown is over 1 MB' };
  if (byteLen(html) > LIMITS.html) return { ok: false, status: 413, error: 'too_large', detail: 'html is over 2 MB' };
  const unsafe = findUnsafeHtml(html);
  if (unsafe) return { ok: false, status: 422, error: 'unsafe_html', detail: `html contains ${unsafe}` };

  const excerpt = str(o.excerpt, 'excerpt', LIMITS.excerpt, '');
  if (typeof excerpt !== 'string') return excerpt;

  let tags: string[] = [];
  if (o.tags !== undefined && o.tags !== null) {
    if (!Array.isArray(o.tags) || o.tags.some((t) => typeof t !== 'string' || t.length < 1 || t.length > LIMITS.tagLen)) return bad('tags must be an array of short strings');
    if (o.tags.length > LIMITS.tags) return bad(`at most ${LIMITS.tags} tags`);
    tags = o.tags as string[];
  }

  let publish_at: number | null = null;
  if (o.publish_at !== undefined && o.publish_at !== null) {
    if (typeof o.publish_at !== 'number' || !Number.isInteger(o.publish_at) || o.publish_at < 0) return bad('publish_at must be unix milliseconds');
    publish_at = o.publish_at;
  }
  let st: PostStatus = status;
  if (st === 'scheduled' && publish_at === null) return bad('scheduled posts need publish_at');
  if (st === 'published' && publish_at === null) publish_at = now;
  if (st === 'published' && publish_at !== null && publish_at > now) st = 'scheduled';

  let cover_asset_id: number | null = null;
  if (o.cover_asset_id !== undefined && o.cover_asset_id !== null) {
    if (typeof o.cover_asset_id !== 'number' || !Number.isInteger(o.cover_asset_id) || o.cover_asset_id < 1) return bad('cover_asset_id must be an asset id');
    cover_asset_id = o.cover_asset_id;
  }

  let ref_url: string | null = null;
  if (o.ref_url !== undefined && o.ref_url !== null && o.ref_url !== '') {
    if (typeof o.ref_url !== 'string' || o.ref_url.length > LIMITS.refUrl || !validateHttpUrl(o.ref_url)) return bad('ref_url must be an http(s) URL');
    ref_url = o.ref_url;
  }
  if (kind === 'reference' && !ref_url) return bad('reference posts need ref_url');
  let ref_source: string | null = null;
  if (o.ref_source !== undefined && o.ref_source !== null && o.ref_source !== '') {
    if (typeof o.ref_source !== 'string' || o.ref_source.length > LIMITS.refSource) return bad('ref_source is too long');
    ref_source = o.ref_source;
  }

  return { ok: true, value: { title, slug, kind, status: st, publish_at, excerpt, cover_asset_id, html, markdown, tags, ref_url, ref_source } };
}

/** Magic-byte check for WebP: "RIFF" size "WEBP". */
export function isWebp(b: Uint8Array): boolean {
  return b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
}
