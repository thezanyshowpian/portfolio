// Validation of site content on every write: the schemas of src/content.config.ts, plus limits and the URL allow-list.
import { HttpError } from './http.ts';
import type { Override } from './content-render.ts';
import { isProjectSlug, type Kind } from './content-types.ts';
import { safeHandle, safeLink } from './content-url.ts';
import { findUnsafeHtml } from './validate.ts';

export const MAX_MARKDOWN = 100_000;
export const MAX_HTML = 300_000; // case studies are part of the home page

export type Checked = { data: Record<string, unknown>; markdown: string | null; html: string | null };

const bad = (detail: string): never => {
  throw new HttpError(422, 'invalid', detail);
};
/** One line of text: 1..max characters unless `optional`, no line breaks or other control characters. */
function line(v: string, name: string, max: number, optional = false): void {
  if (!optional && !v.trim()) bad(`${name} is empty`);
  if (v.length > max) bad(`${name} is longer than ${max} characters`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(v)) bad(`${name} contains a line break or control character`);
}
function count(list: unknown[], name: string, min: number, max: number): void {
  if (list.length < min || list.length > max) bad(`${name}: ${min} to ${max} allowed, got ${list.length}`);
}

async function schemaFor(kind: Kind) {
  // Loaded on the first write only, so that zod costs the other requests no start-up work.
  const { profileSchema, projectSchema, skillsSchema } = await import('../lib/schemas.ts');
  const z = await import('astro/zod');
  switch (kind) {
    case 'subtitle': return profileSchema.pick({ subtitle: true });
    case 'about': return z.object({ about: profileSchema.shape.about, photo: profileSchema.shape.photo.omit({ src: true }) });
    case 'handles': return profileSchema.pick({ handles: true });
    case 'skills': return skillsSchema;
    case 'order': return z.object({ slugs: z.array(z.string()) });
    case 'project': return projectSchema.omit({ order: true });
  }
}

/** Throws HttpError 422/413. Returns only known fields. */
export async function checkContent(kind: Kind, body: { data?: unknown; markdown?: unknown; html?: unknown }): Promise<Checked> {
  const r = (await schemaFor(kind)).safeParse(body.data);
  if (!r.success) {
    const i = r.error.issues[0];
    return bad(`${i.path.join('.') || 'data'}: ${i.message}`);
  }
  const o = { kind, data: r.data } as Override;
  switch (o.kind) {
    case 'subtitle':
      line(o.data.subtitle, 'subtitle', 200);
      break;
    case 'about':
      count(o.data.about, 'paragraphs', 1, 12);
      o.data.about.forEach((p, i) => line(p, `paragraph ${i + 1}`, 3000));
      line(o.data.photo.alt, 'photo description', 300);
      line(o.data.photo.caption, 'photo caption', 120);
      break;
    case 'handles':
      count(o.data.handles, 'contact links', 1, 5); // more do not fit the network drawing
      o.data.handles.forEach((h, i) => {
        line(h.label, `label of link ${i + 1}`, 14);
        line(h.display, `text of link ${i + 1}`, 80);
        if (!safeHandle(h.href)) bad(`address of link ${i + 1} must be https://... or mailto:name@example.com`);
      });
      break;
    case 'skills': {
      count(o.data.groups, 'skill groups', 1, 12);
      const seen = new Set<string>();
      for (const g of o.data.groups) {
        // the terminal splits a command at spaces and treats / as a path
        if (!/^[a-z0-9][a-z0-9._+-]{0,19}$/i.test(g.folder)) bad(`folder "${g.folder.slice(0, 30)}": 1 to 20 letters, digits, dots, hyphens or plus signs, no spaces`);
        if (seen.has(g.folder)) bad(`folder "${g.folder}" is there twice`);
        seen.add(g.folder);
        count(g.items, `items of ${g.folder}`, 1, 30);
        g.items.forEach((s) => line(s, `an item of ${g.folder}`, 60));
      }
      break;
    }
    case 'order':
      count(o.data.slugs, 'projects', 1, 100);
      if (!o.data.slugs.every(isProjectSlug)) bad('slugs: not a project slug');
      if (new Set(o.data.slugs).size !== o.data.slugs.length) bad('slugs: a project is there twice');
      break;
    case 'project': {
      const p = o.data;
      line(p.num, 'number', 8);
      line(p.meta, 'label', 60);
      line(p.title, 'title', 120);
      line(p.summary, 'summary', 600);
      line(p.result, 'result', 160);
      count(p.tags, 'tags', 0, 12);
      p.tags.forEach((t) => line(t, 'a tag', 40));
      for (const k of ['repo', 'report', 'presentation', 'demo', 'live'] as const) if (p[k] !== undefined && !safeLink(p[k])) bad(`${k} must be an https:// link or a path of this site such as /projects/report.pdf`);
      count(p.highlights, 'highlights', 0, 15);
      p.highlights.forEach((h, i) => line(h, `highlight ${i + 1}`, 500));
      count(p.gallery, 'images', 0, 24);
      p.gallery.forEach((g, i) => {
        if (!safeLink(g.src)) bad(`address of image ${i + 1} must be https://... or a path of this site`);
        line(g.alt, `description of image ${i + 1}`, 600);
        if (![g.width, g.height].every((n) => Number.isInteger(n) && n >= 1 && n <= 10_000)) bad(`width and height of image ${i + 1} must be whole numbers from 1 to 10000`);
      });
    }
  }

  let markdown: string | null = null;
  let html: string | null = null;
  if (kind === 'project' && (body.markdown != null || body.html != null)) {
    if (typeof body.markdown !== 'string' || typeof body.html !== 'string') return bad('markdown and html must both be text, or both be left out');
    ({ markdown, html } = body as { markdown: string; html: string });
    if (markdown.length > MAX_MARKDOWN) throw new HttpError(413, 'too_large', 'the case study is over 100,000 characters');
    if (html.length > MAX_HTML) throw new HttpError(413, 'too_large', 'the rendered case study is over 300,000 characters');
    const why = panelHtmlProblem(html);
    if (why) throw new HttpError(422, 'unsafe_html', why);
  }
  return { data: r.data as Record<string, unknown>, markdown, html };
}

const TAGS = 'h[1-6]|p|ul|ol|li|a|strong|em|b|i|del|s|code|pre|kbd|blockquote|br|hr|figure|figcaption|img|button|table|thead|tbody|tr|th|td|sup|sub|dl|dt|dd|input';
const ATTRS = new Set(['href', 'src', 'alt', 'title', 'width', 'height', 'loading', 'decoding', 'class', 'type', 'aria-label', 'rel', 'target', 'start', 'align', 'checked', 'disabled', 'colspan', 'rowspan']);

/**
 * Case-study HTML sits inside the home page, so on top of the blog's blocklist only a plain set of tags passes, written
 * the way innerHTML writes them. A stray <, an open quote or </template> can therefore never reach the page around it.
 */
export function panelHtmlProblem(html: string): string | null {
  const unsafe = findUnsafeHtml(html);
  if (unsafe) return `html contains ${unsafe}`;
  const link = (u: string): boolean => safeLink(u);
  const TAG = new RegExp(`<(?:/(?:${TAGS})|(?:${TAGS})((?: [a-z-]+(?:="[^"]*")?)*))>`, 'y');
  for (let i = html.indexOf('<'); i >= 0; i = html.indexOf('<', TAG.lastIndex)) {
    TAG.lastIndex = i;
    const m = TAG.exec(html);
    if (!m) return `html contains something a case study cannot hold: ${html.slice(i, i + 30)}`;
    for (const a of (m[1] ?? '').matchAll(/ ([a-z-]+)(?:="([^"]*)")?/g)) {
      const v = (a[2] ?? '').replace(/&amp;/g, '&');
      if (!ATTRS.has(a[1])) return `html contains the attribute ${a[1]}`;
      if (a[1] === 'class' && v !== 'fzoom') return `html contains the class ${v.slice(0, 40)}`;
      if (a[1] === 'src' && !link(v)) return `image address ${v.slice(0, 80)} is not allowed`;
      if (a[1] === 'href' && !link(v) && !link(v.replace(/^http:/i, 'https:'))) return `link ${v.slice(0, 80)} is not allowed`;
    }
  }
  return null;
}
