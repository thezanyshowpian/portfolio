// Contract for the per-visitor AI limit and the usage counters behind the dashboard.
// STUB: allows everything and records nothing. Track C implements the bodies; nobody else edits this file.
//
// Rules for the implementation and its caller (the /api/predict handler):
//  - Never fail a request because of D1: binding missing, query error, missing table => allow (the global DAILY_CAP
//    still applies). Neither function may throw.
//  - Call checkVisitor only right before the model is actually called: not for refused taglines, cache hits or a
//    request already stopped by the global cap. allowed=false means: do not call the model.
//  - A visitor already over the limit causes no write at all (D1 free tier write budget).
//  - Call recordPredict once after each model call, with what happened. It is safe to hand it to waitUntil.
//  - Raw IPs are never stored. The visitor key is an HMAC of the client IP (request header CF-Connecting-IP) with a
//    salt that rotates every UTC day; rows are purged after 2 days. There is no env parameter, so the salt lives in D1
//    (a random value per UTC day, created on first use in track C's migration 0008 table and purged with its rows).
import type { D1Like } from './types.ts';

/**
 * What one model call ended as. The first three are PredictOk['source'] (a 200 answer); the rest are the handler's
 * error codes for a call that was made and failed: its own timeout, Workers AI 3036 (daily allocation used up),
 * 3040 (capacity), and anything else.
 */
export type PredictOutcome = 'model' | 'mixed' | 'fallback' | 'upstream_timeout' | 'daily_cap' | 'busy' | 'upstream';

export type VisitorCheck = {
  allowed: boolean;
  /** Calls this visitor has left today after this one; null when unknown (no D1, error, or this stub). */
  remaining: number | null;
};

export async function checkVisitor(_db: D1Like | undefined, _request: Request, _now: number): Promise<VisitorCheck> {
  return { allowed: true, remaining: null };
}

export async function recordPredict(_db: D1Like | undefined, _outcome: PredictOutcome, _now: number): Promise<void> {}
