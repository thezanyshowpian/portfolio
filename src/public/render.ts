// Pure HTML builders and the shell splice for the public blog. No I/O.
import type { PublicListItem, PublicPost } from '../server/index.ts';
import { DEFAULT_OG, DEFAULT_OG_ALT, SITE_NAME, SITE_URL } from './site.ts';

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const isHttpUrl = (u: string | null | undefined): u is string => !!u && /^https?:\/\//i.test(u);
export const day = (ms: number | null): string => (ms === null ? '' : new Date(ms).toISOString().slice(0, 10));

export type Page = { title: string; desc: string; canonical: string; ogImage: string; ogAlt: string; robots: string; body: string };

const TOKENS = /%%(TITLE|DESC|CANONICAL|OGIMAGE|OGALT|ROBOTS)%%|<!--POST-->/g;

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
      default: return p.body;
    }
  });
}

const absolute = (u: string | null) => (u ? `${SITE_URL}${u}` : DEFAULT_OG);

export function postPage(p: PublicPost, robots = 'index,follow'): Page {
  const meta = `<span class="pk">${p.kind === 'reference' ? 'ref' : 'post'}</span><time datetime="${esc(day(p.publish_at ?? p.updated_at))}">${esc(day(p.publish_at ?? p.updated_at))}</time>${p.tags.map((t) => `<span>#${esc(t)}</span>`).join('')}`;
  const head = `<header class="post-head"><a class="post-back" href="/blog">← all posts</a><h1>${esc(p.title)}</h1><div class="post-meta">${meta}</div></header>`;
  const content =
    p.kind === 'reference'
      ? `<div class="post-ref">${p.excerpt ? `<p>${esc(p.excerpt)}</p>` : ''}${isHttpUrl(p.ref_url) ? `<a href="${esc(p.ref_url)}" target="_blank" rel="noopener">Read on ${esc(p.ref_source || new URL(p.ref_url).hostname)} ↗</a>` : ''}</div>`
      : `<div class="post-body">${p.html}</div>`;
  return {
    title: `${p.title} · ${SITE_NAME}`,
    desc: p.excerpt || `${p.title}, a post by ${SITE_NAME}`,
    canonical: `${SITE_URL}/blog/${p.slug}`,
    ogImage: absolute(p.cover_url),
    ogAlt: p.cover_url ? p.title : DEFAULT_OG_ALT,
    robots,
    body: `<article class="post">${head}${content}</article>`,
  };
}

function card(i: PublicListItem): string {
  const ref = i.kind === 'reference' && isHttpUrl(i.ref_url);
  const href = ref ? `href="${esc(i.ref_url as string)}" target="_blank" rel="noopener"` : `href="/blog/${esc(i.slug)}"`;
  const img = i.cover_url ? `<img src="${esc(i.cover_url)}" alt="" loading="lazy">` : '';
  return `<a class="bcard dyn" ${href}><div class="bimg${i.cover_url ? '' : ' noimg'}">${img}</div><div class="btxt"><div class="ptop"><span class="pk">${ref ? 'ref' : 'post'}</span><span class="pm">${esc(day(i.publish_at))}</span></div><h2>${esc(i.title)}</h2>${i.excerpt ? `<p>${esc(i.excerpt)}</p>` : ''}<div class="bfoot"><span class="tagline">${ref && i.ref_source ? esc(i.ref_source) : ''}</span><span class="pres">${ref ? 'read ↗' : 'read →'}</span></div></div></a>`;
}

export function indexPage(items: PublicListItem[]): Page {
  return {
    title: `Blog · ${SITE_NAME}`,
    desc: `Posts and references by ${SITE_NAME}`,
    canonical: `${SITE_URL}/blog`,
    ogImage: DEFAULT_OG,
    ogAlt: DEFAULT_OG_ALT,
    robots: 'index,follow',
    body: `<section class="blog-index"><div class="post-head"><a class="post-back" href="/">← home</a></div><h1>Blog</h1>${items.length ? `<div class="blist">${items.map(card).join('')}</div>` : '<p class="blog-empty">No posts yet.</p>'}</section>`,
  };
}
