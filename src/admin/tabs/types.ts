// Contract between the admin shell (main.ts, registry.ts) and the tab modules.

/** `<name>.meta.ts`, one per tab. `ready: false` hides the tab (`/admin?tabs=all` or `?tabs=docs` reveals it). */
export type TabMeta = {
  label: string;
  ready: boolean;
  /** Number shown on the tab button before the tab is opened; asked once at start. null or a failure = no number. */
  badge?(api: TabContext['api']): Promise<number | string | null>;
};

export type TabContext = {
  /** JSON call to /api/admin<path>; throws ApiError. */
  api<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** POST multipart to /api/admin/assets. */
  upload: typeof import('../api.ts').upload;
  uploadWithProgress: typeof import('../api.ts').uploadWithProgress;
  /** Plain-wording message for an error. `byCode` replaces the (post-flavoured) default text for those error codes. */
  describe(e: unknown, byCode?: Record<string, string>): string;
  /** The status line above all tabs (aria-live). */
  say(message: string, kind?: 'ok' | 'err' | ''): void;
  /** In-page confirmation dialog; resolves true when accepted. */
  confirm(text: string, ok?: string, title?: string): Promise<boolean>;
  /** Updates the number on this tab's button (0 or null removes it). */
  badge(count: number | string | null): void;
};

export type TabHandle = {
  /** True while the tab holds edits that are not saved: leaving the page then asks first. Must not throw. */
  isDirty(): boolean;
  /** Called each time the tab is shown again after the first mount (e.g. to refresh read-only numbers). */
  onShow?(): void;
};

/**
 * `<name>.ts`. mount() runs once; afterwards the container is only hidden and shown, never emptied, so the DOM is the
 * state. The tab's own CSS must be exported as a string
 * (`export { default as css } from './<name>.css?inline'`): a plain `import './x.css'` in a lazy chunk is silently
 * dropped by the Astro build. Prefix element ids with the tab name (they share one page), and do
 * not reuse the post editor's `.ehead .actions`, which it disables while busy.
 */
export type TabModule = { css?: string; mount(container: HTMLElement, ctx: TabContext): TabHandle | Promise<TabHandle> };
