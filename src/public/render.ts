// Pure HTML/XML builders and the shell splice for the public blog. No I/O. Every dynamic string is escaped here;
// the only unescaped insertion is the post's stored html (sanitised at save time by the pipeline and the server).
import type { AuthorRef, CoverRef, FeedItem, ListItem, PostPage, SitemapItem } from '../server/index.ts';
import { DEFAULT_OG, DEFAULT_OG_ALT, SITE_NAME, SITE_URL } from './site.ts';

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const isHttpUrl = (u: string | null | undefined): u is string => !!u && /^https?:\/\//i.test(u);
export const day = (ms: number | null): string => (ms === null ? '' : new Date(ms).toISOString().slice(0, 10));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const pretty = (ms: number | null): string => {
  if (ms === null) return '';
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const SAFE_SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;

export type Page = { title: string; desc: string; canonical: string; ogImage: string; ogAlt: string; robots: string; head?: string; body: string };

const TOKENS = /%%(TITLE|DESC|CANONICAL|OGIMAGE|OGALT|ROBOTS|HEAD)%%|<!--POST-->/g;

/** One pass, so a token that appears inside post content is never re-expanded. */
export function splice(shell: string, p: Page): string {
  return shell.replace(TOKENS, (m, k?: string) => {
    switch (k) {
      case 'TITLE': return esc(p.title);
      case 'DESC': return esc(p.desc);
      case 'CANONICAL': return esc(p.canonical);
      case 'OGIMAGE': return esc(p.ogImage);
      case 'OGALT': return esc(p.ogAlt);
      case 'ROBOTS': return esc(p.robots);
      case 'HEAD': return p.head ?? '';
      default: return p.body;
    }
  });
}

const absolute = (u: string | null) => (u ? `${SITE_URL}${u}` : DEFAULT_OG);
const postHref = (slug: string) => `/blog/${esc(encodeURIComponent(slug))}`;
const tagHref = (t: string) => `/blog?tag=${esc(encodeURIComponent(t))}`;
const img = (c: CoverRef, loading: 'lazy' | 'eager', alt: string) =>
  `<img src="${esc(c.url)}" width="${c.width | 0}" height="${c.height | 0}" alt="${esc(alt)}" decoding="async"${loading === 'eager' ? ' fetchpriority="high"' : ' loading="lazy"'}>`;

// ---------------------------------------------------------------- index

function card(i: ListItem, first: boolean): string {
  const ref = i.kind === 'reference' && isHttpUrl(i.ref_url);
  const href = ref ? `href="${esc(i.ref_url as string)}" target="_blank" rel="noopener"` : `href="${postHref(i.slug)}"`;
  const media = i.cover ? `<div class="bp-img">${img(i.cover, first ? 'eager' : 'lazy', '')}</div>` : '<div class="bp-img noimg" aria-hidden="true"></div>';
  const auth = i.authors.length ? `<span class="bp-auth">By ${i.authors.map((a) => esc(a.name)).join(', ')}</span>` : '<span></span>';
  const tags = i.tags.slice(0, 4).map((t) => `<span>#${esc(t)}</span>`).join('');
  const date = i.publish_at === null ? '' : `<time datetime="${esc(day(i.publish_at))}">${esc(pretty(i.publish_at))}</time>`;
  const badge = ref ? `<span class="bp-ref">↗ source${i.ref_source ? ` · ${esc(i.ref_source)}` : ''}</span>` : '';
  return `<li><article class="bpost">${media}<div class="bp-txt"><div class="bp-meta">${date}<span>${i.reading_min} min read</span>${badge}</div><h2><a class="bp-link" ${href}>${esc(i.title)}</a></h2>${i.excerpt ? `<p class="bp-sum">${esc(i.excerpt)}</p>` : ''}<div class="bp-foot">${auth}<span class="bp-tags">${tags}</span></div></div></article></li>`;
}

export const PER_PAGE = 10;
export type IndexQuery = { page: number; tag: string; q: string };
export const indexUrl = (q: { page?: number; tag?: string; q?: string }): string => {
  const p: string[] = [];
  if (q.tag) p.push(`tag=${encodeURIComponent(q.tag)}`);
  if (q.q) p.push(`q=${encodeURIComponent(q.q)}`);
  if (q.page && q.page > 1) p.push(`page=${q.page}`);
  return `/blog${p.length ? `?${p.join('&')}` : ''}`;
};

function pager(page: number, pages: number, q: IndexQuery): string {
  if (pages <= 1) return '';
  const want = new Set([1, pages, page - 1, page, page + 1]);
  const nums = [...want].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const link = (n: number, label: string, rel = '') => `<a href="${esc(indexUrl({ ...q, page: n }))}"${rel ? ` rel="${rel}"` : ''}>${label}</a>`;
  let out = page > 1 ? link(page - 1, '← Prev', 'prev') : '';
  let last = 0;
  for (const n of nums) {
    if (last && n - last > 1) out += '<span class="gap" aria-hidden="true">…</span>';
    out += n === page ? `<span aria-current="page">${n}<span class="sr-only"> (current page)</span></span>` : link(n, `<span class="sr-only">Page </span>${n}`);
    last = n;
  }
  if (page < pages) out += link(page + 1, 'Next →', 'next');
  return `<nav class="pager" aria-label="Pagination">${out}</nav>`;
}

export type IndexData = { items: ListItem[]; total: number; tags: Array<{ tag: string; count: number }>; searchUnavailable?: true };

export function indexPage(d: IndexData, q: IndexQuery): Page {
  const pages = Math.max(1, Math.ceil(d.total / PER_PAGE));
  const searching = q.q !== '';
  const heading = q.tag ? `Posts tagged #${esc(q.tag)}` : 'Blog';
  const chips = d.tags
    .slice(0, 24)
    .map((t) => `<a href="${esc(indexUrl({ tag: t.tag }))}"${t.tag === q.tag ? ' aria-current="true"' : ''}>${esc(t.tag)}<span>${t.count}</span></a>`)
    .join('');
  const note = searching
    ? `<p class="blog-note" role="status">${d.searchUnavailable ? 'Search is unavailable right now.' : `${d.total} result${d.total === 1 ? '' : 's'} for “${esc(q.q)}”.`} <a href="${esc(indexUrl({ tag: q.tag }))}">Clear search</a></p>`
    : '';
  const list = d.items.length
    ? `<ul class="blist">${d.items.map((i, n) => card(i, n === 0)).join('')}</ul>`
    : `<p class="blog-empty">${searching || q.tag || q.page > 1 ? 'No posts found.' : 'No posts yet.'}</p>`;
  const title = searching ? `Search: ${q.q} · ${SITE_NAME}` : q.tag ? `Posts tagged ${q.tag} · ${SITE_NAME}` : q.page > 1 ? `Blog, page ${q.page} · ${SITE_NAME}` : `Blog · ${SITE_NAME}`;
  const rel =
    !searching && pages > 1
      ? `${q.page > 1 ? `<link rel="prev" href="${esc(SITE_URL + indexUrl({ tag: q.tag, page: q.page - 1 }))}">` : ''}${q.page < pages ? `<link rel="next" href="${esc(SITE_URL + indexUrl({ tag: q.tag, page: q.page + 1 }))}">` : ''}`
      : '';
  return {
    title,
    desc: `Posts and references by ${SITE_NAME}`,
    canonical: SITE_URL + indexUrl(searching ? {} : { tag: q.tag, page: q.page }),
    ogImage: DEFAULT_OG,
    ogAlt: DEFAULT_OG_ALT,
    robots: searching || d.items.length === 0 && (q.tag !== '' || q.page > 1) ? 'noindex,follow' : 'index,follow',
    head: rel,
    body:
      `<section class="blog-index"><div class="post-head"><a class="post-back" href="/">← home</a></div><h1>${heading}</h1>` +
      `<form class="bsearch" role="search" action="/blog" method="get"><label class="sr-only" for="bq">Search posts</label><input id="bq" type="search" name="q" value="${esc(q.q)}" placeholder="Search posts" maxlength="100" autocomplete="off">${q.tag ? `<input type="hidden" name="tag" value="${esc(q.tag)}">` : ''}<button type="submit">Search</button></form>` +
      (chips ? `<nav class="btags" aria-label="Filter by tag"><a href="/blog"${q.tag ? '' : ' aria-current="true"'}>All</a>${chips}</nav>` : '') +
      `${note}${list}${searching ? '' : pager(q.page, pages, q)}` +
      `<footer class="blog-foot"><a href="/rss.xml">RSS feed</a><a href="/">Home</a></footer></section>`,
  };
}

// ---------------------------------------------------------------- reader

function authorsHtml(a: AuthorRef[]): string {
  if (!a.length) return '';
  return `<span class="post-authors">By ${a.map((x) => (isHttpUrl(x.social_url) ? `<a href="${esc(x.social_url)}" target="_blank" rel="noopener author">${esc(x.name)}</a>` : esc(x.name))).join(', ')}</span>`;
}

function tocHtml(p: PostPage): { top: string; side: string } {
  const items = p.toc.filter((t) => t && typeof t.id === 'string' && SAFE_ID.test(t.id) && typeof t.text === 'string');
  if (items.length < 2) return { top: '', side: '' };
  const ol = `<ol>${items.map((t) => `<li class="${t.level >= 3 ? 'l3' : 'l2'}"><a href="#${esc(t.id)}">${esc(t.text)}</a></li>`).join('')}</ol>`;
  return {
    top: `<details class="toc toc-top"><summary>On this page</summary>${ol}</details>`,
    side: `<aside class="toc toc-side" aria-label="Table of contents"><p class="toc-h">On this page</p>${ol}</aside>`,
  };
}

function footer(p: PostPage): string {
  const url = `${SITE_URL}/blog/${encodeURIComponent(p.slug)}`;
  const parts: string[] = [];
  if (p.series && p.series.parts.length > 1) {
    parts.push(`<nav class="series" aria-label="Series"><h2>Series: ${esc(p.series.name)}</h2><ol>${p.series.parts.map((s) => `<li${s.slug === p.slug ? ' aria-current="page"' : ''}>${s.slug === p.slug ? esc(s.title) : `<a href="${postHref(s.slug)}">${esc(s.title)}</a>`}</li>`).join('')}</ol></nav>`);
  } else if (p.prev || p.next) {
    parts.push(`<nav class="pn" aria-label="More posts">${p.prev ? `<a class="pv" href="${postHref(p.prev.slug)}" rel="prev"><small>← Older</small>${esc(p.prev.title)}</a>` : ''}${p.next ? `<a class="nx" href="${postHref(p.next.slug)}" rel="next"><small>Newer →</small>${esc(p.next.title)}</a>` : ''}</nav>`);
  }
  if (p.related.length) {
    parts.push(`<section class="related" aria-labelledby="rel-h"><h2 id="rel-h">Related posts</h2><ul>${p.related.slice(0, 3).map((r) => `<li><a href="${postHref(r.slug)}">${esc(r.title)}<small>${esc(pretty(r.publish_at))} · ${r.reading_min} min read</small></a></li>`).join('')}</ul></section>`);
  }
  const share = `<div class="share" role="group" aria-label="Share this post"><span>Share</span><button type="button" class="js-copy" data-url="${esc(url)}">Copy link</button><a href="https://www.linkedin.com/sharing/share-offsite/?url=${esc(encodeURIComponent(url))}" target="_blank" rel="noopener noreferrer" aria-label="Share on LinkedIn">LinkedIn</a><a href="https://twitter.com/intent/tweet?url=${esc(encodeURIComponent(url))}&amp;text=${esc(encodeURIComponent(p.title))}" target="_blank" rel="noopener noreferrer" aria-label="Share on X">X</a></div>`;
  return `<footer class="post-foot">${parts.join('')}${share}<div class="blog-foot"><a href="/blog">All posts</a><a href="/rss.xml">RSS feed</a></div></footer>`;
}

/** `comments`: the ready-made section and its CSS (comments-section.ts); absent on previews and reference posts. */
export function postPage(p: PostPage, robots = 'index,follow', comments: { html: string; head: string } | null = null): Page {
  const ref = p.kind === 'reference';
  const when = p.publish_at ?? p.updated_at;
  const meta =
    `<span class="pk">${ref ? 'ref' : 'post'}</span>${authorsHtml(p.authors)}<time datetime="${esc(day(when))}">${esc(pretty(when))}</time><span>${p.reading_min} min read</span>`;
  const tags = p.tags.length ? `<ul class="post-tags" aria-label="Tags">${p.tags.map((t) => `<li><a href="${tagHref(t)}">#${esc(t)}</a></li>`).join('')}</ul>` : '';
  const series = p.series_name && p.series_part ? `<span class="post-series">${esc(p.series_name)} · part ${p.series_part}</span>` : '';
  const cover = p.cover && !ref ? `<div class="post-cover">${img(p.cover, 'eager', p.cover.alt)}</div>` : '';
  const head = `<header class="post-head"><a class="post-back" href="/blog">← all posts</a>${series ? `<div>${series}</div>` : ''}<h1>${esc(p.title)}</h1><div class="post-meta">${meta}</div>${tags}${cover}</header>`;
  const toc = ref ? { top: '', side: '' } : tocHtml(p);
  const content = ref
    ? `<div class="post-ref">${p.excerpt ? `<p>${esc(p.excerpt)}</p>` : ''}${isHttpUrl(p.ref_url) ? `<a href="${esc(p.ref_url)}" target="_blank" rel="noopener">Read on ${esc(p.ref_source || new URL(p.ref_url).hostname)} ↗</a>` : ''}</div>`
    : `<div class="post-body">${p.html}</div>`;
  const og = p.og ?? p.cover;
  const hasMath = !ref && p.html.includes('class="katex');
  return {
    title: `${p.title} · ${SITE_NAME}`,
    desc: p.excerpt || `${p.title}, a post by ${SITE_NAME}`,
    canonical: `${SITE_URL}/blog/${encodeURIComponent(p.slug)}`,
    ogImage: absolute(og ? og.url : null),
    ogAlt: og ? og.alt || p.title : DEFAULT_OG_ALT,
    robots,
    head: (hasMath ? KATEX_HEAD : '') + (comments?.head ?? ''),
    body: `<div class="rprog" aria-hidden="true"><i></i></div><div class="post-layout"><article class="post">${head}${toc.top}${content}${footer(p)}${comments?.html ?? ''}</article>${toc.side}</div>`,
  };
}

// KaTeX css is only linked on posts with math; the two fonts nearly every formula uses are preloaded (font-display:block would otherwise shift the text when they arrive).
const KATEX_HEAD =
  '<link rel="stylesheet" href="/vendor/katex/katex.min.css">' +
  '<link rel="preload" as="font" type="font/woff2" crossorigin href="/vendor/katex/fonts/KaTeX_Main-Regular.woff2">' +
  '<link rel="preload" as="font" type="font/woff2" crossorigin href="/vendor/katex/fonts/KaTeX_Math-Italic.woff2">';

export const notFoundPage = (): Page => ({
  title: `Not found · ${SITE_NAME}`,
  desc: 'Page not found',
  canonical: '',
  ogImage: '',
  ogAlt: '',
  robots: 'noindex',
  body: '<section class="blog-index"><h1>Not found</h1><p class="blog-empty">That post does not exist. <a href="/blog">All posts</a></p></section>',
});

// ---------------------------------------------------------------- RSS and sitemap

/** XML text: drop characters XML 1.0 forbids (a hostile title must not make the feed malformed), then escape. */
export const xml = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const rfc822 = (ms: number): string => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${DOW[d.getUTCDay()]}, ${p(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT`;
};

export function rssXml(items: FeedItem[], now: number): string {
  const last = items.reduce((m, i) => Math.max(m, i.publish_at ?? i.updated_at), 0) || now;
  const rows = items
    .map((i) => {
      const link = `${SITE_URL}/blog/${encodeURIComponent(i.slug)}`;
      return (
        `<item><title>${xml(i.title)}</title><link>${xml(link)}</link><guid isPermaLink="true">${xml(link)}</guid>` +
        `<pubDate>${rfc822(i.publish_at ?? i.updated_at)}</pubDate>` +
        `<description>${xml(i.excerpt || i.title)}</description>` +
        i.authors.map((a) => `<dc:creator>${xml(a)}</dc:creator>`).join('') +
        i.tags.map((t) => `<category>${xml(t)}</category>`).join('') +
        `</item>`
      );
    })
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>` +
    `<title>${xml(`${SITE_NAME}: blog`)}</title><link>${SITE_URL}/blog</link><description>${xml(`Posts and references by ${SITE_NAME}`)}</description><language>en</language>` +
    `<lastBuildDate>${rfc822(last)}</lastBuildDate><atom:link href="${SITE_URL}/rss.xml" rel="self" type="application/rss+xml"/>${rows}</channel></rss>\n`
  );
}

export function sitemapXml(items: SitemapItem[]): string {
  const url = (loc: string, lastmod?: number) => `<url><loc>${xml(loc)}</loc>${lastmod ? `<lastmod>${new Date(lastmod).toISOString()}</lastmod>` : ''}</url>`;
  const newest = items.reduce((m, i) => Math.max(m, i.lastmod), 0);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
    url(`${SITE_URL}/`) +
    url(`${SITE_URL}/blog`, newest || undefined) +
    items.filter((i) => SAFE_SLUG.test(i.slug)).map((i) => url(`${SITE_URL}/blog/${encodeURIComponent(i.slug)}`, i.lastmod)).join('') +
    `</urlset>\n`
  );
}
