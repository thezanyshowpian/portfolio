// Which HTML a project case study may contain. Checked by the server on every write and by the editor before saving.
import { safeLink } from './content-url.ts';
import { findUnsafeHtml } from './validate.ts';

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
