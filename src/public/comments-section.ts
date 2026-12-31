// The Comments section of a post page. Comment text is always escaped text: line breaks are kept by CSS, nothing is
// turned into markup or links. The CSS is a string here so that only post pages that show the section carry it.
import type { PublicComment, PublicComments } from '../server/comments-public.ts';
import { day, esc, pretty } from './render.ts';

const CSS = `
.cm{margin-top:40px;padding-top:24px;border-top:1px solid var(--line);min-width:0}
.cm h2{margin:0 0 14px;font-family:var(--mono);font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.cm-list,.cm-replies{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.cm-item{min-width:0;border:1px solid var(--line);border-radius:10px;background:var(--panel);padding:10px 14px;overflow:hidden}
.cm-replies{margin-top:10px}
.cm-replies .cm-item{border:0;border-left:2px solid var(--trace);border-radius:0;padding:4px 0 4px 12px;background:none}
.cm-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;font-family:var(--mono);font-size:12px;color:var(--muted);min-width:0}
.cm-name{font-weight:600;color:var(--text);overflow-wrap:anywhere;unicode-bidi:isolate}
.cm-badge{border:1px solid var(--trace);border-radius:999px;padding:0 8px;color:var(--trace);font-size:11px}
.cm-text{margin:6px 0 0;font-size:15px;line-height:1.6;color:var(--text-2);white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext}
.cm-info{margin:12px 0 0;font-family:var(--mono);font-size:12px;color:var(--muted)}
.cm-form{container-type:inline-size;margin-top:24px;display:grid;gap:6px;font-size:14px}
.cm-form label{font-family:var(--mono);font-size:12px;color:var(--text-2)}
.cm-form input,.cm-form textarea{box-sizing:border-box;width:100%;min-width:0;padding:9px 12px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);font:15px var(--sans);margin-bottom:6px}
.cm-form textarea{resize:vertical;min-height:120px}
.cm-form input:focus-visible,.cm-form textarea:focus-visible,.cm-form button:focus-visible{outline:2px solid var(--trace);outline-offset:2px}
.cm-ts{min-height:65px}
@container (max-width:299px){.cm-ts{min-height:140px}}
.cm-form button{justify-self:start;height:40px;padding:0 16px;border:1px solid var(--line);border-radius:8px;background:var(--panel);color:var(--text);font:13px var(--mono);cursor:pointer}
.cm-form button:hover:enabled{border-color:var(--trace);color:var(--trace)}
.cm-form button:disabled{cursor:default;color:var(--muted)}
.cm-status{margin:0;min-height:1.5em;font-family:var(--mono);font-size:13px;color:var(--text)}
.cm-note{margin:0;font-size:12px;line-height:1.55;color:var(--muted)}
.cm-hp{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
`.replace(/\n/g, '');

const when = (ms: number) => `<time datetime="${esc(new Date(ms).toISOString())}" title="${esc(day(ms))}">${esc(pretty(ms))}</time>`;

function item(c: PublicComment, replies: PublicComment[]): string {
  const badge = c.author_kind === 'owner' ? '<span class="cm-badge">Author</span>' : '';
  const sub = replies.length ? `<ol class="cm-replies">${replies.map((r) => item(r, [])).join('')}</ol>` : '';
  return `<li class="cm-item" id="comment-${c.id | 0}"><div class="cm-head"><bdi class="cm-name">${esc(c.name)}</bdi>${badge}${when(c.created_at)}</div><p class="cm-text" dir="auto">${esc(c.body)}</p>${sub}</li>`;
}

function form(slug: string, siteKey: string): string {
  return (
    `<form class="cm-form" method="post" data-slug="${esc(slug)}" data-sitekey="${esc(siteKey)}">` +
    `<label for="cm-name">Name</label><input id="cm-name" name="name" required maxlength="120" autocomplete="nickname" dir="auto">` +
    `<label for="cm-body">Comment</label><textarea id="cm-body" name="body" required maxlength="4000" rows="5" dir="auto"></textarea>` +
    `<div class="cm-hp" aria-hidden="true"><label for="cm-website">Leave this empty</label><input id="cm-website" name="website" tabindex="-1" autocomplete="off"></div>` +
    `<div class="cm-ts"></div>` +
    `<button type="submit" disabled>Post comment</button>` +
    `<p class="cm-status" role="status" aria-live="polite"></p>` +
    `<p class="cm-note">Comments appear after Adnan approves them. No email needed. Stored: your name, your comment and the time. Your IP address is not stored (only a scrambled daily code, kept for up to 2 days, to limit spam). Cloudflare Turnstile checks that you are not a bot. Deleted comments can remain in backups for up to 14 days.</p>` +
    `</form><noscript><style>.cm-form{display:none}</style><p class="cm-info">Commenting needs JavaScript.</p></noscript>`
  );
}

export type SectionData = PublicComments & { slug: string; open: boolean; siteKey: string };
export type Section = { html: string; head: string };

/** `siteKey` '' = commenting is not set up. null = nothing to show at all. */
export function commentsSection(d: SectionData): Section | null {
  if (!d.siteKey && !d.items.length) return null;
  const replies = new Map<number, PublicComment[]>();
  for (const c of d.items) if (c.parent_id !== null) replies.set(c.parent_id, [...(replies.get(c.parent_id) ?? []), c]);
  const list = d.items.length
    ? `<ol class="cm-list">${d.items.filter((c) => c.parent_id === null).map((c) => item(c, replies.get(c.id) ?? [])).join('')}</ol>`
    : d.open ? '<p class="cm-info">No comments yet.</p>' : '';
  const more = d.total > d.items.length ? `<p class="cm-info">Showing the first ${d.items.length} of ${d.total} comments.</p>` : '';
  const tail = !d.siteKey ? '' : d.open ? form(d.slug, d.siteKey) : '<p class="cm-info">Comments are closed.</p>';
  return {
    html: `<section class="cm" id="comments" aria-labelledby="cm-h"><h2 id="cm-h">Comments (${d.total})</h2>${list}${more}${tail}</section>`,
    head: `<style>${CSS}</style>`,
  };
}
