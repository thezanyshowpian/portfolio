// Wire types for POST /api/predict (Pages Function + Workers AI). Type-only; shared by the handler and the hero client.
import type { D1Like } from '../server/types.ts';

export type PredictRequest = { v: 1; tagline: string; picked: string[] };

export type PredictCand = { token: string; id: number; p: number };

export type RefusalReason = 'empty' | 'length' | 'charset' | 'injection' | 'banned';

export type PredictErrorCode =
  | 'bad_request' | 'origin' | 'method' | 'too_large' | 'daily_cap' | 'upstream' | 'disabled' | 'busy' | 'upstream_timeout';

export type PredictOk = {
  v: 1; ok: true; candidates: PredictCand[]; other: number; source: 'model' | 'mixed' | 'fallback'; model: string;
  /** First step only: the words that finish the tagline as one short sentence; plan[0] is the top candidate. */
  plan?: string[];
};
export type PredictRefused = { v: 1; ok: false; refused: RefusalReason; candidates: [] };
export type PredictError = { v: 1; ok: false; error: PredictErrorCode };
export type PredictResponse = PredictOk | PredictRefused | PredictError;

/** Minimal Workers AI binding surface used by the handler (mocked in checks). */
export type AiBinding = { run(model: string, input: Record<string, unknown>): Promise<unknown> };

export type PredictEnv = {
  AI?: AiBinding;
  PREDICT_ENABLED?: string;
  DAILY_CAP?: string;
  UPSTREAM_TIMEOUT_MS?: string;
  ALLOWED_ORIGINS?: string;
  /** D1 with the owner's documents. Absent, empty or failing: the bundled index. */
  DB?: D1Like;
  DOCS_TIMEOUT_MS?: string;
};

/** Subset of the Pages/Workers execution context. */
export type PredictCtx = { waitUntil?(p: Promise<unknown>): void };

/** Cache API subset (caches.default); injectable for tests. */
export type CacheLike = {
  match(req: Request | string): Promise<Response | undefined>;
  put(req: Request | string, res: Response): Promise<void>;
};

export const PREDICT_MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const PREDICT_MAX_BODY = 1024;
export const PREDICT_N = 10;
