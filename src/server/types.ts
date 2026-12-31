// Shared types for the admin/blog server code. Pure types, no runtime.
export type D1Like = {
  prepare(sql: string): D1Stmt;
  batch(stmts: D1Stmt[]): Promise<Array<{ results?: unknown[]; meta?: { changes?: number; last_row_id?: number } }>>;
};
export type D1Stmt = {
  bind(...v: unknown[]): D1Stmt;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta?: { changes?: number; last_row_id?: number } }>;
};
export type R2Like = {
  put(key: string, value: ArrayBuffer | ReadableStream | string, opts?: { httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string, opts?: unknown): Promise<{ body: ReadableStream; httpMetadata?: { contentType?: string }; size: number; arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> } | null>;
  delete(key: string | string[]): Promise<void>;
  head(key: string): Promise<{ size: number; uploaded: Date; customMetadata?: Record<string, string> } | null>;
  list(opts?: { prefix?: string; cursor?: string; limit?: number }): Promise<{
    objects: { key: string; size: number; uploaded: Date; customMetadata?: Record<string, string> }[];
    truncated: boolean;
    cursor?: string;
  }>;
};

/** Bindings and vars visible to the Pages Functions. Everything optional: missing = feature unavailable. */
export type Env = {
  DB?: D1Like;
  ASSETS_BUCKET?: R2Like;
  ASSETS?: { fetch(req: Request | string): Promise<Response> };
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Test-only override of the certs URL (never set in wrangler.toml). */
  ACCESS_JWKS_URL?: string;
  /** "1" enables the localhost-only bypass. Never set in wrangler.toml. */
  ADMIN_DEV?: string;
  /** Secret for preview-link HMAC. */
  PREVIEW_SECRET?: string;
  /** [vars] of /api/predict, also read by the dashboard: daily model-call cap and the on switch. */
  DAILY_CAP?: string;
  PREDICT_ENABLED?: string;
  /** Blog comments: Turnstile widget key ([vars]) and secret. Either one empty = the form is hidden and nothing is accepted. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  /** Test-only replacement for the siteverify endpoint; honoured only when the request host is localhost / 127.0.0.1. */
  TURNSTILE_VERIFY_URL?: string;
};

export type PostKind = 'post' | 'reference';
export type PostStatus = 'draft' | 'published' | 'scheduled';

export type PostRow = {
  id: number;
  slug: string;
  title: string;
  kind: PostKind;
  status: PostStatus;
  publish_at: number | null;
  excerpt: string;
  cover_asset_id: number | null;
  html: string;
  markdown: string;
  tags: string; // JSON array text
  ref_url: string | null;
  ref_source: string | null;
  version: number;
  created_at: number;
  updated_at: number;
  word_count: number;
  reading_min: number;
  toc: string; // JSON array text [{id,text,level}]
  series_name: string | null;
  series_part: number | null;
  og_asset_id: number | null;
  deleted_at: number | null;
  /** Only present in revision snapshots. */
  plain?: string;
  /** Only present in revision snapshots: ordered author ids. */
  authors?: number[];
};

export type TocItem = { id: string; text: string; level: number };

export type PostInput = {
  title: string;
  slug: string;
  kind: PostKind;
  status: PostStatus;
  publish_at: number | null;
  excerpt: string;
  cover_asset_id: number | null;
  html: string;
  markdown: string;
  tags: string[];
  ref_url: string | null;
  ref_source: string | null;
  toc: TocItem[];
  series_name: string | null;
  series_part: number | null;
  og_asset_id: number | null;
  /** Ordered author ids. */
  authors: number[];
};

export type PublicPost = Pick<PostRow, 'id' | 'slug' | 'title' | 'kind' | 'excerpt' | 'html' | 'ref_url' | 'ref_source' | 'publish_at' | 'version' | 'updated_at'> & {
  cover_url: string | null;
  tags: string[];
};

export type PublicListItem = {
  slug: string;
  title: string;
  excerpt: string;
  kind: PostKind;
  ref_url: string | null;
  ref_source: string | null;
  publish_at: number | null;
  cover_url: string | null;
};

export type AccessResult = { ok: true; email: string } | { ok: false; reason: string };
