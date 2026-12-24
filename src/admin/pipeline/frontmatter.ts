// .md import: YAML-ish front matter (title, tags, date, slug, summary) and the list of local image references. Pure, no deps.
import type { ImportResult } from './types.ts';

function unquote(v: string): string {
  const s = v.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1).replace(/\\"/g, '"');
  return s.replace(/\s+#.*$/, '');
}

function list(v: string): string[] {
  const s = v.trim();
  const inner = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s;
  return inner.split(',').map(unquote).filter(Boolean);
}

export function importMarkdown(text: string): ImportResult {
  let md = String(text ?? '').replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const meta: ImportResult['meta'] = {};
  const warnings: string[] = [];
  const fm = md.match(/^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/);
  if (fm) {
    md = md.slice(fm[0].length).replace(/^\n+/, '');
    const lines = fm[1].split('\n');
    for (let i = 0; i < lines.length; i++) {
      const kv = lines[i].match(/^([A-Za-z_][\w-]*)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      let val = kv[2];
      const block: string[] = [];
      if (!val.trim()) while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) block.push(unquote(lines[++i].replace(/^\s*-\s+/, '')));
      if (key === 'title' && val.trim()) meta.title = unquote(val).slice(0, 200);
      else if (key === 'slug' && val.trim()) meta.slug = unquote(val).toLowerCase();
      else if ((key === 'summary' || key === 'description' || key === 'excerpt') && val.trim()) meta.excerpt = unquote(val).slice(0, 500);
      else if (key === 'tags' || key === 'tag' || key === 'categories') {
        const tags = (block.length ? block : list(val)).map((t) => t.trim().slice(0, 40)).filter(Boolean);
        meta.tags = Array.from(new Set([...(meta.tags ?? []), ...tags])).slice(0, 12);
      } else if (key === 'date' && val.trim()) {
        val = unquote(val);
        const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(val) ? `${val}T00:00:00Z` : val);
        if (Number.isFinite(ms)) meta.date = ms;
        else warnings.push(`Front matter date "${val.slice(0, 40)}" was not understood.`);
      }
    }
  }
  // local image refs: markdown images and <img src>, excluding http(s), /media/ and data: (data: is refused by the renderer anyway)
  const localImages: string[] = [];
  const add = (src: string) => {
    const s = src.trim().replace(/^<|>$/g, '');
    if (!s || /^(?:https?:)?\/\//i.test(s) || s.startsWith('/media/') || /^data:/i.test(s)) return;
    if (!localImages.includes(s)) localImages.push(s);
  };
  const noCode = md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?\n\1[ \t]*$/gm, '').replace(/`[^`\n]*`/g, '');
  for (const m of noCode.matchAll(/!\[[^\]\n]*\]\(\s*(<[^>\n]*>|[^\s)]+)/g)) add(m[1]);
  for (const m of noCode.matchAll(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) add(m[1] ?? m[2] ?? m[3] ?? '');
  if (localImages.length) warnings.push(`${localImages.length} local image(s) must be uploaded before they show.`);
  return { markdown: md, meta, localImages, warnings };
}
