// QA: unpublished content never leaks (draft, trashed, future-scheduled, purged); due-scheduled appears with no write.
import { expect, test, type APIRequestContext } from '@playwright/test';
import { P, call, createPost, get, previewUrl, textOf, trash, uid, withDb, word } from './qa-helpers.ts';
import { parseXml } from './blog-helpers.ts';

type W = { tok: string; tag: string; hidden: Record<string, { id: number; slug: string; title: string }>; due: { id: number; slug: string; title: string }; before: { slug: string }; ctrl: { id: number; slug: string }; after: { slug: string }; preview: { draft: string; trashed: string } };
let w: W;

async function mk(request: APIRequestContext, tok: string, tag: string, label: string, over: Record<string, unknown> = {}) {
  const title = `${label} ${tok}`;
  const c = await createPost(request, P, { title, tags: [tag], excerpt: `excerpt ${tok}`, html: `<p>body ${tok} ${label}</p>`, ...over });
  return { id: c.id, slug: c.slug, title, version: c.version };
}

test.describe.serial('qa: unpublished leakage', () => {
  test('setup', async ({ request }) => {
    const tok = word();
    const tag = `t${word()}`;
    const hidden: W['hidden'] = {};
    const before = await mk(request, tok, tag, 'before', { status: 'published', html: `<p>b ${tok}shared</p>` });
    hidden.draft = await mk(request, tok, tag, 'HIDDENDRAFT');
    const tr = await mk(request, tok, tag, 'HIDDENTRASH', { status: 'published' });
    const trashPrev = await previewUrl(request, tr.id);
    expect((await trash(request, tr.id)).status()).toBe(200);
    hidden.trashed = tr;
    hidden.future = await mk(request, tok, tag, 'HIDDENFUTURE', { status: 'scheduled', publish_at: Date.now() + 3_600_000 });
    const pg = await mk(request, tok, tag, 'HIDDENPURGED', { status: 'published' });
    const pr = await call(request, P, 'DELETE', `/api/admin/posts/${pg.id}?expected_version=${pg.version}`);
    expect(pr.status(), await pr.text()).toBeLessThan(300);
    hidden.purged = pg;
    const ctrl = await mk(request, tok, tag, 'CONTROL', { status: 'published' });
    const after = await mk(request, tok, tag, 'after', { status: 'published' });
    const due = await mk(request, tok, tag, 'DUELATER', { status: 'scheduled', publish_at: Date.now() + 3_600_000 });
    const draftPrev = await previewUrl(request, hidden.draft.id);
    w = { tok, tag, hidden, due, before, ctrl, after, preview: { draft: draftPrev, trashed: trashPrev } };
  });

  const surfaces = ['/blog?tag=TAG', '/blog?q=TOK', '/blog?tag=TAG&q=TOK', '/rss.xml', '/sitemap.xml', '/blog'];

  test('hidden posts are absent from index, tag filter, search, RSS, sitemap', async ({ request }) => {
    // control is live: wait until the cached surfaces reflect it, then check absence of hidden ones
    for (const s of surfaces) {
      const u = s.replace('TAG', encodeURIComponent(w.tag)).replace('TOK', w.tok);
      await expect.poll(async () => (await textOf(request, u)).includes(w.ctrl.slug) || s === '/blog', { message: u }).toBe(true);
      const t = await textOf(request, u);
      for (const [k, h] of Object.entries(w.hidden)) {
        expect(t, `${k} in ${u}`).not.toContain(h.slug);
        expect(t, `${k} title in ${u}`).not.toContain(`${h.title.split(' ')[0]} ${w.tok}`);
      }
      expect(t, `due in ${u}`).not.toContain(w.due.slug);
    }
    const rss = parseXml(await textOf(request, '/rss.xml'));
    expect([...rss.querySelectorAll('item link')].map((l) => l.textContent).some((l) => l!.endsWith(w.ctrl.slug))).toBe(true);
  });

  test('hidden posts do not leak into related/prev/next/series of live neighbours', async ({ request }) => {
    for (const s of [w.before.slug, w.ctrl.slug, w.after.slug]) {
      const r = await get(request, `/blog/${s}`);
      expect(r.status()).toBe(200);
      const t = await r.text();
      for (const [k, h] of Object.entries(w.hidden)) {
        expect(t, `${k} on ${s}`).not.toContain(h.slug);
        expect(t, `${k} title on ${s}`).not.toContain(`${h.title.split(' ')[0]} ${w.tok}`);
      }
      expect(t).not.toContain(w.due.slug);
    }
  });

  test('hidden posts 404 on their URL (no-store); preview token: draft 200, trashed 404', async ({ request }) => {
    for (const [k, h] of Object.entries(w.hidden)) {
      const r = await get(request, `/blog/${h.slug}`);
      expect(r.status(), k).toBe(404);
      expect(r.headers()['cache-control'], k).toBe('no-store');
      expect(await r.text()).not.toContain(h.title);
    }
    const d = await request.get(w.preview.draft, { failOnStatusCode: false });
    expect(d.status()).toBe(200);
    expect(d.headers()['x-robots-tag']).toBe('noindex');
    const t = await request.get(w.preview.trashed, { failOnStatusCode: false });
    expect(t.status(), 'trashed + valid token').toBe(404);
    // the preview of the draft did not warm a public copy
    expect((await get(request, `/blog/${w.hidden.draft.slug}`)).status()).toBe(404);
    // preview param on a purged slug
    expect((await get(request, `/blog/${w.hidden.purged.slug}?preview=${new URL(w.preview.draft).searchParams.get('preview')}`)).status()).toBe(404);
  });

  test('untrash restores as draft (still hidden); only an explicit publish makes it live', async ({ request }) => {
    const c = await mk(request, w.tok, w.tag, 'UNTRASHED', { status: 'published' });
    expect((await trash(request, c.id)).status()).toBe(200);
    expect((await get(request, `/blog/${c.slug}`)).status()).toBe(404);
    const u = await call(request, P, 'POST', `/api/admin/posts/${c.id}/untrash`, { json: {} });
    expect(u.status()).toBe(200);
    expect((await u.json()).status).toBe('draft');
    expect((await get(request, `/blog/${c.slug}`)).status()).toBe(404);
    expect(await textOf(request, `/blog?q=${w.tok}`)).not.toContain(c.slug);
  });

  test('duplicate of a live post is a hidden draft', async ({ request }) => {
    const r = await call(request, P, 'POST', `/api/admin/posts/${w.ctrl.id}/duplicate`, { json: {} });
    expect(r.status(), await r.text()).toBe(201);
    const d = await r.json();
    expect(d.status).toBe('draft');
    expect((await get(request, `/blog/${d.slug}`)).status()).toBe(404);
    expect(await textOf(request, `/blog?q=${w.tok}`)).not.toContain(d.slug);
    expect(await textOf(request, '/rss.xml')).not.toContain(d.slug);
  });

  test('due-scheduled post appears everywhere after publish_at passes, with no API write', async ({ request }) => {
    expect((await get(request, `/blog/${w.due.slug}`)).status()).toBe(404);
    expect(await textOf(request, `/blog?q=${w.tok}`)).not.toContain(w.due.slug);
    withDb(P, (db) => db.prepare('UPDATE posts SET publish_at=? WHERE id=?').run(Date.now() - 5000, w.due.id));
    await expect.poll(async () => (await get(request, `/blog/${w.due.slug}`)).status()).toBe(200);
    for (const s of ['/blog?tag=TAG', '/blog?q=TOK', '/rss.xml', '/sitemap.xml']) {
      const u = s.replace('TAG', encodeURIComponent(w.tag)).replace('TOK', w.tok);
      await expect.poll(async () => (await textOf(request, u)).includes(w.due.slug), { message: u }).toBe(true);
    }
    // it is now a neighbour too, hidden ones still are not
    const t = await textOf(request, `/blog/${w.ctrl.slug}`);
    expect(t).not.toContain(w.hidden.draft.slug);
    expect(t).not.toContain(w.hidden.future.slug);
  });
});
