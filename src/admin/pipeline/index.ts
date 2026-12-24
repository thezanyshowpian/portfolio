// Post rendering pipeline: Markdown -> safe stored HTML (spec blog.md section 5). Entry point for the admin editor.
// Nothing heavy is imported statically: marked/DOMPurify (engine.ts), KaTeX, highlight.js and diff load on first use,
// so only /admin downloads them, and KaTeX/highlight.js only when a post actually has math/code.
import type { DiffLine, RenderCtx, RenderResult } from './types.ts';

export type { AssetInfo, DiffLine, FetchGist, FetchX, Gist, GistFile, ImportResult, RenderCtx, RenderResult, TocEntry, XOembed } from './types.ts';
export { importMarkdown } from './frontmatter.ts';

let engine: Promise<typeof import('./engine.ts')> | null = null;
const loadEngine = () => (engine ??= import('./engine.ts'));

/** Renders a post. Never throws for bad input; problems come back in `warnings`. */
export async function renderPost(markdown: string, ctx: RenderCtx = {}): Promise<RenderResult> {
  return (await loadEngine()).render(markdown, ctx);
}

/** Starts downloading the engine early (e.g. when the editor opens). */
export function preloadPipeline(): Promise<unknown> {
  return loadEngine();
}

/** Line diff of two texts (revision compare). Lines keep no trailing newline. */
export async function lineDiff(a: string, b: string): Promise<DiffLine[]> {
  const { diffLines } = await import('diff');
  const out: DiffLine[] = [];
  for (const part of diffLines(String(a ?? ''), String(b ?? ''))) {
    const op: DiffLine['op'] = part.added ? 'add' : part.removed ? 'del' : 'eq';
    const lines = part.value.replace(/\n$/, '').split('\n');
    for (const text of lines) out.push({ op, text });
  }
  return out;
}
