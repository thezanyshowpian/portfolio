// Sections of the site content and their integer ids (revisions.entity_id is an integer). Used by the server and the tab.
export type Kind = 'subtitle' | 'about' | 'handles' | 'skills' | 'order' | 'project';

/** Fixed ids; never reuse or renumber one (revisions point at them). */
export const SECTION_IDS = { subtitle: 1, about: 2, handles: 3, skills: 4, order: 5 } as const;

/** Project id: 1000 + FNV-1a (32 bit) of the slug, so a new project file needs no id table. */
export function projectId(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) h = Math.imul(h ^ slug.charCodeAt(i), 0x01000193) >>> 0;
  return 1000 + h;
}

export const isProjectSlug = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(s);

/** One section as the admin API returns it. data null = not edited (the original is live). */
export type ContentRow = { id: number; kind: Kind; slug: string | null; data: unknown; markdown: string | null; html: string | null; version: number; updated_at: number };
export type ContentRevision = { id: number; version: number; action: string; created_at: number };
