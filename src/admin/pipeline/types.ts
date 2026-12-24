// Public types of the post rendering pipeline (spec blog.md section 5 and 9).

/** Size and alt text of an uploaded asset. Keyed in RenderCtx.assets by its URL (`/media/posts/<slug>/<id>.webp`) or by `String(id)`. */
export type AssetInfo = { id?: number; width: number; height: number; alt?: string };

export type TocEntry = { id: string; text: string; level: 2 | 3 };

export type GistFile = { filename: string; language?: string | null; content: string };
export type Gist = { files: GistFile[] };
/** Fetches a gist. `url` is already validated as https://gist.github.com/<user>/<hex id>. */
export type FetchGist = (url: string, id: string) => Promise<Gist>;

export type XOembed = { html: string; author_name?: string; author_url?: string; url?: string };
/** Fetches the oEmbed of an X post. `url` is already validated and canonical (https://x.com/<user>/status/<id>). */
export type FetchX = (url: string, user: string, id: string) => Promise<XOembed>;

export type RenderCtx = {
  assets?: Map<string, AssetInfo>;
  /** Injectable for tests; default calls the GitHub REST API from the browser. */
  fetchGist?: FetchGist;
  /** Injectable for tests; default asks the same-origin admin route /api/admin/oembed. */
  fetchX?: FetchX;
  /** DOM to use (tests pass a jsdom window). Default: globalThis. */
  window?: Window & typeof globalThis;
};

export type RenderResult = {
  /** Sanitised HTML for posts.html (passes server findUnsafeHtml unless a warning says otherwise). */
  html: string;
  /** h2/h3 headings in order, for posts.toc. */
  toc: TocEntry[];
  wordCount: number;
  /** Asset ids of every image used, in order of first use, unique. */
  images: number[];
  /** src of every image without alt text (after falling back to the asset's alt). */
  missingAlt: string[];
  /** Human-readable notes for the editor (invalid math, dropped URLs, failed gist, ...). Never blocks saving by itself. */
  warnings: string[];
};

export type ImportResult = {
  /** The body without front matter. */
  markdown: string;
  meta: { title?: string; tags?: string[]; date?: number; slug?: string; excerpt?: string };
  /** Image references that are neither http(s) nor /media/ (must be uploaded before they render). */
  localImages: string[];
  warnings: string[];
};

export type DiffLine = { op: 'eq' | 'add' | 'del'; text: string };
