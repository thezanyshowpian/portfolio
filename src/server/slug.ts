// Slug rules mirror the CHECK constraint in migrations/0001_init.sql.
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function isValidSlug(s: unknown): s is string {
  return typeof s === 'string' && SLUG_RE.test(s);
}

/** Derive a slug from a title: lowercase ascii, hyphen separated, max 80 chars; '' if nothing usable. */
export function slugify(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}
