// Case-study text -> the HTML of the project panel. The blog pipeline renders and sanitises it; this step turns its output
// into what the panel's CSS and lightbox know (the same shape Astro gives the repo files) and refuses the rest: the home
// page has no styles or scripts for formulas, callouts, footnotes or embeds.
import { renderPost } from '../pipeline/index.ts';
import { panelHtmlProblem } from '../../server/content-html.ts';

type Dims = { src: string; alt: string; width: number; height: number };
export type CaseStudy = { html: string; problem: string | null };

const UNSUPPORTED: [selector: string, name: string][] = [
  ['.katex, .katex-error', 'formulas'],
  ['.embed', 'videos, X posts and quote blocks'],
  ['.callout', 'callouts'],
  ['.footnotes', 'footnotes'],
  ['.references', 'a references list'],
];

function measure(src: string): Promise<{ width: number; height: number } | null> {
  return new Promise((ok) => {
    const i = new Image();
    i.onload = () => ok({ width: i.naturalWidth, height: i.naturalHeight });
    i.onerror = () => ok(null);
    i.src = src;
  });
}

/** Typographic quotes, dashes and dots, as Astro's markdown writes them. Exported for the parity test. */
export function smart(text: string, before = ''): string {
  let prev = before;
  return text
    .replace(/\.\.\./g, '…')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/["']/g, (q, i: number, all: string) => {
      const p = i > 0 ? all[i - 1] : prev;
      const next = all[i + 1] ?? '';
      const opens = (p === '' || /[\s(\[{—–\-/"'“‘]/.test(p)) && next !== '' && !/\s/.test(next);
      return q === '"' ? (opens ? '“' : '”') : opens && !/\d/.test(next) ? '‘' : '’';
    });
}

export async function caseStudyHtml(markdown: string, gallery: Dims[]): Promise<CaseStudy> {
  if (!markdown.trim()) return { html: '', problem: null };
  const r = await renderPost(markdown, { assets: new Map(gallery.map((g) => [g.src, { width: g.width, height: g.height, alt: g.alt }])) });
  const doc = new DOMParser().parseFromString(r.html, 'text/html'); // inert: nothing loads or runs
  const body = doc.body;
  const fail = (problem: string): CaseStudy => ({ html: '', problem });

  for (const [sel, name] of UNSUPPORTED) if (body.querySelector(sel)) return fail(`The project panel cannot show ${name}. Take that out of the case study, or put it in a blog post and link to it.`);

  body.querySelectorAll('.anchor').forEach((a) => a.remove());
  body.querySelectorAll('.linkcard').forEach((a) => {
    const p = doc.createElement('p');
    const link = doc.createElement('a');
    link.href = a.getAttribute('href') ?? '';
    link.rel = 'noopener';
    link.textContent = a.querySelector('.lc-title')?.textContent ?? link.href;
    p.append(link);
    a.replaceWith(p);
  });
  body.querySelectorAll('.code').forEach((c) => {
    const pre = doc.createElement('pre');
    const code = doc.createElement('code');
    code.textContent = c.querySelector('pre')?.textContent ?? '';
    pre.append(code);
    c.replaceWith(pre);
  });
  // #fragment links would change the address, which the panel reads as "close"
  body.querySelectorAll('a[href^="#"]').forEach((a) => a.replaceWith(...a.childNodes));

  for (const img of body.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? '';
    if (!img.getAttribute('alt')) return fail(`Describe the image ${src} in the brackets: ![what it shows](${src}).`);
    if (!img.getAttribute('width')) {
      const d = await measure(src);
      if (!d) return fail(`The image ${src} could not be loaded. Check its address.`);
      img.setAttribute('width', String(d.width));
      img.setAttribute('height', String(d.height));
    }
    const title = img.getAttribute('title');
    img.removeAttribute('title');
    const alone = (e: Element | null) => !!e && e.children.length === 1 && !(e.textContent ?? '').trim();
    const host = img.closest('figure') ?? (alone(img.parentElement) && img.parentElement!.localName === 'p' ? img.parentElement! : null);
    if (!host) continue; // inside a line of text or a link
    const caption = host.querySelector('figcaption')?.innerHTML;
    const fig = doc.createElement('figure');
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'fzoom';
    button.setAttribute('aria-label', `Enlarge image: ${img.alt}`);
    button.append(img);
    fig.append(button);
    if (caption || title) {
      const cap = doc.createElement('figcaption');
      if (caption) cap.innerHTML = caption;
      else cap.textContent = title;
      fig.append(cap);
    }
    host.replaceWith(fig);
  }

  for (const e of [...body.querySelectorAll('*')]) {
    if (/^(div|span|section|aside)$/.test(e.localName)) {
      e.replaceWith(...e.childNodes);
      continue;
    }
    e.removeAttribute('id');
    if (e.getAttribute('class') !== 'fzoom') e.removeAttribute('class');
  }

  const walk = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  let before = '';
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const t = n.nodeValue ?? '';
    if (!n.parentElement?.closest('code, pre, figcaption')) n.nodeValue = smart(t, before);
    before = /\n$/.test(t) ? '' : t.slice(-1) || before;
  }
  const html = body.innerHTML.trim();
  const bad = panelHtmlProblem(html);
  return bad ? fail(`The project panel cannot show this text: ${bad}.`) : { html, problem: null };
}
