// HTTP helpers shared by the admin router (admin.ts) and its route modules (routes/*.ts).
// Route modules import from here, never from admin.ts.
import type { D1Like, Env } from './types.ts';

export const MAX_BODY = 4_000_000;

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}
export const err = (status: number, error: string, detail?: string) => json(status, detail ? { error, detail } : { error });

/** Throw from anywhere under handleAdmin: it becomes `{error: code, detail?}` with this status. */
export class HttpError extends Error {
  status: number;
  code: string;
  detail?: string;
  constructor(status: number, code: string, detail?: string) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/** JSON object body, at most MAX_BODY characters. Throws HttpError 413 / 422. */
export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_BODY) throw new HttpError(413, 'too_large', 'request body is too large');
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, 'too_large', 'request body is too large');
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0;
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(422, 'invalid', 'body must be a JSON object');
  }
}

/** A path or query segment as a non-negative integer, else null. */
export const num = (s: string | null | undefined): number | null => (s && /^\d{1,15}$/.test(s) ? Number(s) : null);

/**
 * What a route module receives. By then the caller is authenticated, writes have passed the Origin and Content-Type
 * checks (application/json; DELETE may have none), and the DB binding exists.
 * A handler may throw HttpError or db.ts's ConflictError; admin.ts turns both into responses.
 */
export type RouteCtx = {
  req: Request;
  env: Env;
  url: URL;
  db: D1Like;
  /** Path after /api/admin, split on "/". seg[0] is the area, e.g. ['docs','3','revisions']. */
  seg: string[];
  /** Upper case. */
  method: string;
  /** Signed-in email, for audit rows. */
  actor: string;
  /** Unix ms, one value per request. */
  now: number;
  /** Keep work running after the response (backed by the Pages context; without one the promise just runs). */
  waitUntil(p: Promise<unknown>): void;
};
