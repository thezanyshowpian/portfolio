// Code-fence info strings and language names. The highlighter itself (hljs.ts) is loaded on demand.

/** canonical name (used in data-lang and the language-* class) -> highlight.js grammar */
const GRAMMAR: Record<string, string> = {
  python: 'python', javascript: 'javascript', typescript: 'typescript', bash: 'bash', json: 'json', c: 'c', cpp: 'cpp',
  sql: 'sql', yaml: 'yaml', latex: 'latex', html: 'xml', xml: 'xml', css: 'css', diff: 'diff',
};
const ALIAS: Record<string, string> = {
  py: 'python', python3: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', node: 'javascript',
  ts: 'typescript', tsx: 'typescript', sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash', h: 'c', 'c++': 'cpp', cc: 'cpp',
  hpp: 'cpp', cxx: 'cpp', yml: 'yaml', tex: 'latex', svg: 'xml', htm: 'html', patch: 'diff', jsonc: 'json',
};

/** Normalises a fence language. Returns '' when none was given or it is not a plain word. */
export function canonicalLang(raw: string | null | undefined): string {
  const l = (raw ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9+#._-]{0,23}$/.test(l)) return '';
  return ALIAS[l] ?? l;
}

export function grammarFor(lang: string): string | null {
  return GRAMMAR[lang] ?? null;
}

/** ```lang title="x"  -> { lang, title } */
export function parseInfo(info: string | undefined): { lang: string; title: string } {
  const s = (info ?? '').trim();
  const first = s.match(/^[^\s{]+/)?.[0] ?? '';
  const t = s.match(/\btitle=(?:"([^"]*)"|'([^']*)')/);
  return { lang: first.startsWith('title=') ? '' : canonicalLang(first), title: (t?.[1] ?? t?.[2] ?? '').slice(0, 200) };
}

/** Language for a gist file, from the API's language field or the file extension. */
export function langForFile(filename: string, apiLang?: string | null): string {
  const byApi = canonicalLang(apiLang?.replace(/\s+/g, ''));
  if (byApi && grammarFor(byApi)) return byApi;
  const ext = filename.match(/\.([a-z0-9+]+)$/i)?.[1] ?? '';
  return canonicalLang(ext) || byApi;
}

let hl: Promise<typeof import('./hljs.ts')> | null = null;
export function loadHighlighter(): Promise<typeof import('./hljs.ts')> {
  hl ??= import('./hljs.ts');
  return hl;
}
