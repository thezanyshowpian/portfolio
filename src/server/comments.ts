// Blog comments: shared types, limits and the API contract.
//
// Public (no authentication)
//   POST /api/comments   application/json, same origin, at most 16 KB
//     { slug, name, body, token, website?, elapsed_ms }      token = Turnstile response; website = honeypot
//     202 { ok: true, message }        stored for review, filtered as spam, or already received (indistinguishable)
//     403 bad_origin | comments_closed | challenge_failed
//     404 not_found                    no such live post (drafts, trashed, scheduled and reference posts included)
//     405 method_not_allowed   413 too_large   415 unsupported_media_type
//     422 invalid (detail: what is wrong)
//     429 rate_limited
//     503 paused (review queue full) | unavailable (not configured, verifier or database down, no client address)
//   There is no public GET: approved comments are part of the server-rendered post page.
//
// Admin (under /api/admin, behind Access; writes need same origin and application/json)
//   GET  /comments?status=pending|approved|spam|trash&page=N
//        { items: AdminComment[], counts: Counts, page, pages }
//   GET  /comments/pending                      { pending: number | null }   (null: tables not migrated yet)
//   GET  /comments/settings                     { enabled, posts: [{ id, slug, title, closed, comments }] }
//   PUT  /comments/settings { enabled }         site-wide switch
//   PUT  /comments/posts/:postId { closed }     per-post switch
//   POST /comments/bulk { action, items: [{ id, expected_version }] }   1-100 items
//        { done: number[], failed: [{ id, error: 'version_conflict'|'not_allowed'|'not_found' }] }
//   POST /comments/:id/approve|spam|trash|restore|delete { expected_version }
//        200 { ok: true } | 404 not_found | 409 version_conflict | 409 not_allowed
//        approve: from pending or spam. spam, trash: from any other status. restore: spam or trash back to pending.
//        delete (forever): only from spam or trash.
//   POST /comments/:id/reply { body, expected_version }   owner reply to a top-level reader comment (pending or
//        approved); publishes at once and approves the parent. 201 { id }
//   PUT  /comments/:id { body, expected_version }         edit an owner reply. 200 { ok: true }

export type CommentStatus = 'pending' | 'approved' | 'spam' | 'trash';
export type AuthorKind = 'reader' | 'owner';
export const STATUSES: readonly CommentStatus[] = ['pending', 'approved', 'spam', 'trash'];
export type Action = 'approve' | 'spam' | 'trash' | 'restore' | 'delete';

export const LIMITS = {
  name: 60,
  body: 2000,
  requestBytes: 16 * 1024,
  token: 2048,
  perHour: 5,
  perDay: 20,
  /** Per IPv6 /48 (one customer or one rented server can hold 65,536 /64s), so that one network cannot fill the review queue. */
  perWideDay: 40,
  pending: 200,
  spam: 200,
  /** This many links or more: spam. */
  links: 3,
  /** Filled in faster than this: spam. */
  minFillMs: 3000,
  /** Comments rendered on one post page. */
  shown: 200,
  bulk: 100,
  adminPage: 50,
} as const;

export const TURNSTILE_ACTION = 'comment';

export type AdminComment = {
  id: number;
  post_id: number;
  post_slug: string;
  post_title: string;
  parent_id: number | null;
  parent_name: string | null;
  author_kind: AuthorKind;
  name: string;
  body: string;
  status: CommentStatus;
  version: number;
  created_at: number;
  decided_at: number | null;
};
export type Counts = Record<CommentStatus, number>;
