// The approved comments of one post. Read only on a page-cache miss.
import { LIMITS, type AuthorKind } from './comments.ts';
import type { D1Like } from './types.ts';

export type PublicComment = { id: number; parent_id: number | null; author_kind: AuthorKind; name: string; body: string; created_at: number };
export type PublicComments = { items: PublicComment[]; total: number };

/** Oldest first, each reply straight after its comment. A reply shows only while its comment is approved. */
export async function listPublicComments(db: D1Like, postId: number): Promise<PublicComments> {
  const { results } = await db
    .prepare(
      `SELECT c.id,c.parent_id,c.author_kind,c.name,c.body,c.created_at,COUNT(*) OVER () AS total
       FROM comments c LEFT JOIN comments pp ON pp.id=c.parent_id
       WHERE c.post_id=? AND c.status='approved' AND (c.parent_id IS NULL OR (pp.status='approved' AND pp.parent_id IS NULL))
       ORDER BY COALESCE(pp.created_at,c.created_at), COALESCE(c.parent_id,c.id), c.parent_id IS NOT NULL, c.created_at, c.id LIMIT ?`,
    )
    .bind(postId, LIMITS.shown)
    .all<PublicComment & { total: number }>();
  return { items: results.map(({ total: _, ...c }) => c), total: results[0]?.total ?? 0 };
}
