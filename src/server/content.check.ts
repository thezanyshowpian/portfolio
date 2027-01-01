// Site content without a browser: URL allow-list, validation, render escaping, the write path, and every way the home
// Function must fall back to the untouched static page.
import assert from 'node:assert/strict';
import { ConflictError } from './db.ts';
import { getContent, listContent, saveContent, siteState } from './content-db.ts';
import { D1_BUDGET_MS, handleHome, resetHome } from './content-home.ts';
import { assembleProjects, bodyOf, readProjects, region, renderAbout, renderHandles, renderProject, renderSkills, renderSubtitle, spliceHome, type Override, type ProjectData } from './content-render.ts';
import { SECTION_IDS, isProjectSlug, projectId, slugFrom } from './content-types.ts';
import { safeHandle, safeLink } from './content-url.ts';
import { panelHtmlProblem } from './content-html.ts';
import { checkContent } from './content-validate.ts';
import { handleAdmin } from './admin.ts';
import { openTestDb } from './testdb.ts';
import type { D1Like, Env } from './types.ts';

// ---------- URLs ----------
const HOSTILE = ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)', '\u0001javascript:alert(1)', 'data:text/html,<script>1</script>', 'vbscript:x', '//evil.example', '/\\evil.example', '\\\\evil.example', '/\t/evil.example', ' /x', ' https://a.example', 'https:evil.example', 'https:/evil.example', 'https://', 'http://a.example', 'ftp://a.example', 'x.pdf', '', 'https://a.example/"onmouseover="alert(1)', 'https://a.example/<b>', 'blob:https://a.example/1', 'file:///etc/passwd'];
for (const u of HOSTILE) {
  assert.equal(safeLink(u), false, `link ${JSON.stringify(u)}`);
  assert.equal(safeHandle(u), false, `handle ${JSON.stringify(u)}`);
}
for (const u of ['https://a.example', 'HTTPS://a.example/x?y=1#z', '/resume.pdf', '/media/posts/a/1.webp']) assert.equal(safeLink(u), true, u);
for (const u of ['https://a.example', 'mailto:a.b@c.example']) assert.equal(safeHandle(u), true, u);
for (const u of ['/x', 'mailto:', 'mailto:a', 'mailto:a@b@c']) assert.equal(safeHandle(u), false, u);
assert.equal(safeLink('mailto:a@b.example'), false);
for (const u of [null, undefined, 3, {}, ['https://a.example']]) assert.equal(safeLink(u), false);

// ---------- validation ----------
const P: ProjectData = { num: '01', meta: 'm', title: 'T', summary: 's', result: 'r', tags: ['a'], highlights: ['h'], gallery: [{ src: '/a.webp', alt: 'a', width: 10, height: 20 }], repo: 'https://a.example' };
const code = (kind: Parameters<typeof checkContent>[0], data: unknown, more = {}) => checkContent(kind, { data, ...more }).then(() => 'ok', (e) => e.code ?? String(e));
const accept = async (kind: Parameters<typeof checkContent>[0], data: unknown) => assert.equal(await code(kind, data), 'ok', JSON.stringify(data).slice(0, 80));
const refuse = async (kind: Parameters<typeof checkContent>[0], data: unknown, more = {}, want = 'invalid') => assert.equal(await code(kind, data, more), want, JSON.stringify(data)?.slice(0, 80));
await accept('project', P);
for (const k of ['repo', 'report', 'presentation', 'demo', 'live']) for (const u of HOSTILE) {
  if (u === ' https://a.example') assert.equal((await checkContent('project', { data: { ...P, [k]: u } })).data[k], u.trim(), 'the schema trims a valid URL');
  else await refuse('project', { ...P, [k]: u });
}
for (const u of HOSTILE) await refuse('project', { ...P, gallery: [{ ...P.gallery[0], src: u }] });
for (const u of HOSTILE) await refuse('handles', { handles: [{ label: 'a', display: 'b', href: u }] });
for (const bad of [{ title: '' }, { title: 'a\nb' }, { title: 'x'.repeat(121) }, { tags: 'a' }, { gallery: [{ src: '/a', alt: '', width: 1, height: 1 }] }, { gallery: [{ src: '/a', alt: 'a', width: 1.5, height: 1 }] }, { gallery: [{ src: '/a', alt: 'a', width: '"><script>', height: 1 }] }]) await refuse('project', { ...P, ...bad });
await refuse('subtitle', undefined);
await refuse('subtitle', { subtitle: '  ' });
await accept('about', { about: ['a'], photo: { alt: 'a', caption: 'b' } });
await refuse('about', { about: [], photo: { alt: 'a', caption: 'b' } });
await refuse('about', { about: ['a\u0000b'], photo: { alt: 'a', caption: 'b' } });
const H = { label: 'a', display: 'b', href: 'https://a.example' };
await accept('handles', { handles: Array(5).fill(H) });
await refuse('handles', { handles: Array(9).fill(H) });
await accept('skills', { groups: [{ folder: 'ml-data', items: ['C++'] }] });
for (const folder of ['a b', 'a/b', '', '..', 'x'.repeat(21), '<b>']) await refuse('skills', { groups: [{ folder, items: ['a'] }] });
await refuse('skills', { groups: [{ folder: 'a', items: ['a'] }, { folder: 'a', items: ['a'] }] });
await refuse('order', { slugs: ['a', 'a'] });
await refuse('order', { slugs: ['"><script>'] });
await refuse('project', P, { markdown: 'x' });
await refuse('project', P, { markdown: 'x'.repeat(100_001), html: '' }, 'too_large');
assert.deepEqual((await checkContent('project', { data: { ...P, extra: 1 } })).data, P, 'unknown fields are dropped');

const GOOD = '<h2>A</h2>\n<p>x &lt;b&gt; <strong>y</strong> <a href="https://a.example/?a=1&amp;b=2" rel="noopener">l</a></p><figure><button type="button" class="fzoom" aria-label="Enlarge image: a > b"><img src="/a.webp" alt="a > b" width="1" height="2" loading="lazy" decoding="async"></button><figcaption>c</figcaption></figure>';
assert.equal(panelHtmlProblem(GOOD), null);
for (const u of ['/&#47;evil.example', '/&#x2F;evil.example', '/&#x2f;evil.example', '/&#92;evil.example', '/&sol;evil.example', '/&bsol;evil.example', '/&Tab;/evil.example', 'http://a.example', '//evil.example']) {
  assert.notEqual(panelHtmlProblem(`<a href="${u}">x</a>`), null, `href ${u}`);
  assert.notEqual(panelHtmlProblem(`<img src="${u}" alt="a">`), null, `src ${u}`);
}
for (const u of ['https://a.example/?a=1&amp;b=2', '/caf%C3%A9/a%20b.pdf', '/café.pdf']) assert.equal(panelHtmlProblem(`<a href="${u}">x</a>`), null, u);
for (const h of ['<script>1</script>', '<img src="x" onerror="alert(1)">', '<img src=/a.webp>', '</template><script>', '</template>', '<template>', '<p title="', '<p', '<', '<!-- ', '<!--/c:projects-->', '<style>*{}</style>', '<svg></svg>', '<p style="x">', '<p id="about">', '<p class="modal">', '<a href="javascript:alert(1)">', '<a href="#projects">', '<a href="//evil.example">', '<img src="data:image/png;base64,x">', '<iframe>', '<textarea>', '<plaintext>', '<title>', '<P onclick="x">'])
  assert.notEqual(panelHtmlProblem(`<p>a</p>${h}`), null, h);
const t0 = performance.now();
panelHtmlProblem('<p' + ' a'.repeat(100_000));
panelHtmlProblem(GOOD.repeat(500));
assert.ok(performance.now() - t0 < 1000, 'the check is linear');

// ---------- rendering ----------
const X = `"><script>alert(1)</script><img src=x onerror=alert(1)>'&$&$1</template><!--/c:about-->`;
const evil: ProjectData = { num: X, meta: X, title: X, summary: X, result: X, tags: [X], highlights: [X], repo: X, report: 'javascript:alert(1)', gallery: [{ src: X, alt: X, width: 1, height: 1 }, { src: '/a.webp', alt: X, width: X as unknown as number, height: 1 }] };
const PHOTO = '/about.webp';
const D = { about: { about: ['one', 'two'], photo: { alt: 'a', caption: 'c' } }, skills: { groups: [{ folder: 'a', items: ['b'] }] }, handles: { handles: [H] }, subtitle: { subtitle: 'sub' } };
const projects = ['p1', 'p2', 'p3', 'p4'].map((s, i) => renderProject(s, { ...P, title: s }, i === 1 ? '' : `<p>body ${s}</p>`));
const PAGE =
  '<head><meta name="description" content="sub"><meta property="og:description" content="sub"><meta name="twitter:description" content="sub"></head>' +
  region('subtitle', renderSubtitle(D.subtitle)) + region('about', renderAbout(D.about, PHOTO)) + region('projects', assembleProjects(projects)) + region('skills', renderSkills(D.skills)) + region('handles', renderHandles(D.handles)) + '<footer>';
/** Tags outside quoted values: hostile text must not add one. */
const tags = (h: string) => [...h.matchAll(/<([a-z!/][a-z0-9]*)(?:"[^"]*"|[^">])*>/g)].map((m) => m[1]).join(' ');
const evilAll: Override[] = [
  { kind: 'subtitle', data: { subtitle: X } },
  { kind: 'about', data: { about: [X], photo: { alt: X, caption: X } } },
  { kind: 'skills', data: { groups: [{ folder: X, items: [X] }] } },
  { kind: 'handles', data: { handles: [{ label: X, display: X, href: 'https://a.example' }, { label: 'gone', display: 'gone', href: 'javascript:alert(1)' }] } },
  { kind: 'project', slug: 'p1', data: evil, html: null },
  { kind: 'project', slug: 'p2', data: evil, html: null },
];
const tame = JSON.parse(JSON.stringify(evilAll).replaceAll(JSON.stringify(X).slice(1, -1), 'x')) as Override[];
const out = spliceHome(PAGE, evilAll);
// a rejected link or image leaves no element, so the tame twin gets rejected ones too ('x' is no allowed address)
assert.equal(tags(out), tags(spliceHome(PAGE, tame)), 'hostile text adds no element');
assert.ok(!/<script>|<img src=x|javascript:/.test(out.replace(/"[^"]*"/g, '""')));
assert.ok(!out.includes('gone'), 'a link that fails the allow-list is not rendered');
assert.ok(!/<\/script>.*<\/script>/s.test(out.slice(out.indexOf('id="skills-data"'), out.indexOf('<!--/c:skills-->'))), 'JSON cannot close its script element');
assert.equal(JSON.parse(/id="skills-data">(.*?)<\/script>/s.exec(out)![1])[0].items[0], X, 'and still reads back as typed');
assert.ok(out.includes('$&amp;$1'), 'no $ patterns are expanded');

// ---------- splice ----------
assert.equal(spliceHome(PAGE, []), PAGE);
const same: Override[] = [
  ...(['subtitle', 'about', 'skills', 'handles'] as const).map((kind) => ({ kind, data: D[kind] }) as Override),
  ...projects.map((p) => ({ kind: 'project', slug: p.slug, data: { ...P, title: p.slug }, html: null }) as Override),
  { kind: 'order', data: { slugs: ['p1', 'p2', 'p3', 'p4'] } },
];
assert.equal(spliceHome(PAGE, same), PAGE, 'overrides equal to the original give the same bytes');
const slugsOf = (h: string) => [...h.matchAll(/<article class="pcard" data-slug="([^"]+)"( hidden data-extra)?/g)].map((m) => m[1] + (m[2] ? '*' : ''));
assert.deepEqual(slugsOf(spliceHome(PAGE, [{ kind: 'order', data: { slugs: ['p4', 'nope', 'p2'] } }])), ['p4', 'p2', 'p1', 'p3*'], 'order: listed first, unknown ignored, the fourth card is the hidden one');
const two = spliceHome(PAGE, [{ kind: 'project', slug: 'p2', data: { ...P, title: 'New' }, html: '<p>added</p>' }, { kind: 'project', slug: 'p1', data: P, html: '' }, { kind: 'project', slug: 'removed', data: P, html: null }]);
const pieces = readProjects(two.slice(two.indexOf('<!--c:projects-->') + 17, two.indexOf('<!--/c:projects-->')));
assert.deepEqual(pieces.map(bodyOf), ['', '<p>added</p>', '<p>body p3</p>', '<p>body p4</p>'], 'case studies added, removed and kept');
assert.throws(() => spliceHome('<html>', [{ kind: 'subtitle', data: D.subtitle }]));

// ---------- write path ----------
const db = openTestDb();
const S = { id: SECTION_IDS.skills, kind: 'skills' as const, slug: null };
const val = async (kind: 'skills', data: unknown) => checkContent(kind, { data });
const meta = (k: string) => Number(db.raw.prepare('SELECT value FROM site_meta WHERE key=?').get(k)!.value);
assert.deepEqual(await siteState(db), { version: 1, edited: false });
let row = await saveContent(db, S, 0, await val('skills', D.skills), 'update', 'me', 1);
assert.equal(row.version, 1);
assert.deepEqual(row.data, D.skills);
const conflict = (v: number) => (e: unknown) => e instanceof ConflictError && e.code === 'version_conflict' && e.currentVersion === v;
await assert.rejects(saveContent(db, S, 0, null, 'reset', 'me', 2), conflict(1));
row = await saveContent(db, S, 1, null, 'reset', 'me', 2);
assert.deepEqual([row.version, row.data], [2, null]);
assert.deepEqual(await siteState(db), { version: 3, edited: false }, 'a reset section is not an edit');
row = await saveContent(db, S, 2, await val('skills', D.skills), 'update', 'me', 3);
assert.equal(row.version, 3, 'the version goes on after a reset');
assert.deepEqual(db.raw.prepare("SELECT version, action FROM revisions WHERE entity='content' AND entity_id=4 ORDER BY id").all().map((r) => ({ ...(r as object) })), [{ version: 1, action: 'update' }, { version: 2, action: 'reset' }, { version: 3, action: 'update' }]);
assert.equal(meta('content_version'), 1, 'the blog cache version is not touched');
assert.equal(meta('docs_version'), 1);
// a write that slips in between the read and the batch
const racing: D1Like = { prepare: (q) => db.prepare(q), batch: async (st) => { await saveContent(db, S, 3, null, 'reset', 'other', 4); return db.batch(st); } };
await assert.rejects(saveContent(racing, S, 3, await val('skills', D.skills), 'update', 'me', 4), conflict(4));
assert.equal((await getContent(db, 4))!.data, null, 'the losing write left nothing behind');
assert.equal(meta('site_version'), 5);
// a lost row (partial restore): the version continues after the newest revision
db.raw.exec('DELETE FROM site_content');
assert.equal((await saveContent(db, S, 0, null, 'reset', 'me', 5)).version, 5);
assert.throws(() => db.raw.exec("INSERT INTO site_content VALUES (9,'project',NULL,'{}',NULL,NULL,1,1)"), /CHECK/);
assert.throws(() => db.raw.exec("INSERT INTO site_content VALUES (9,'skills',NULL,'{}','a',NULL,1,1)"), /CHECK/);

// ---------- home Function ----------
const SHELL = '<meta name="build-id" content="b1"><!--POST-->';
const assets = { n: 0, async fetch(r: Request | string) {
  const req = typeof r === 'string' ? new Request(r) : r;
  this.n++;
  if (new URL(req.url).pathname !== '/') return new Response(SHELL);
  if (req.headers.get('If-None-Match') === '"static"') return new Response(null, { status: 304, headers: { ETag: '"static"' } });
  if (req.method === 'POST') return new Response(null, { status: 405 });
  return new Response(req.method === 'HEAD' ? null : PAGE, { headers: { ETag: '"static"', 'Last-Modified': 'x', 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=0, must-revalidate', 'X-From-Headers-File': '1' } });
} };
const home = async (DB: D1Like | undefined, init?: RequestInit, path = '/') => {
  const r = await handleHome({ request: new Request(`https://x.example${path}`, init), env: { DB, ASSETS: assets } as Env, waitUntil: () => {} });
  return { status: r.status, body: await r.text(), h: r.headers };
};
const warn = console.warn;
console.warn = () => {};
const isStatic = (r: Awaited<ReturnType<typeof home>>, why: string) => assert.deepEqual([r.status, r.body, r.h.get('etag')], [200, PAGE, '"static"'], why);
isStatic(await home(undefined), 'no DB');
isStatic(await home(db), 'no overrides');
const boom = (): never => { throw new Error('boom'); };
isStatic(await home({ prepare: boom, batch: boom }), 'D1 throws');
isStatic(await home(openTestDb(6)), 'migration 0007 not applied');
const never = () => new Promise<never>(() => {});
const hang = { bind: () => hang, first: never, all: never, run: never } as unknown as ReturnType<D1Like['prepare']>;
let t = performance.now();
isStatic(await home({ prepare: () => hang, batch: never }), 'D1 hangs');
t = performance.now() - t;
assert.ok(t >= D1_BUDGET_MS - 20 && t < D1_BUDGET_MS + 300, `gave up after ${t} ms`);

await saveContent(db, S, 5, await val('skills', { groups: [{ folder: 'edited', items: ['x'] }] }), 'update', 'me', 6);
t = performance.now();
isStatic(await home({ prepare: (q) => db.prepare(q), batch: never }), 'the second read hangs');
assert.ok(performance.now() - t < D1_BUDGET_MS + 300, 'one budget for both reads');
db.raw.exec(`UPDATE site_content SET data='{"groups":3}'`);
isStatic(await home(db), 'a broken row');
db.raw.exec(`UPDATE site_content SET data='{"groups":[{"folder":"edited","items":["x"]}]}'`);

const a = await home(db, { headers: { 'If-None-Match': '"static"', 'If-Modified-Since': new Date().toUTCString() } }, '/?utm=1');
assert.equal(a.status, 200, 'the ETag of the original page never gives a 304 after an edit');
assert.ok(a.body.includes('"edited"') && !a.body.includes('"folder":"a"'));
assert.deepEqual(['etag', 'last-modified', 'cache-control', 'x-cache', 'x-from-headers-file'].map((k) => a.h.get(k)), ['W/"c7-b1"', null, 'public, max-age=0, must-revalidate', 'MISS', '1']);
const b = await home(db);
assert.deepEqual([b.h.get('x-cache'), b.body], ['MEM', a.body]);
for (const inm of ['W/"c7-b1"', '"zzz", W/"c7-b1"', '"c7-b1"']) assert.deepEqual([(await home(db, { headers: { 'If-None-Match': inm } })).status], [304]);
const head = await home(db, { method: 'HEAD' });
assert.deepEqual([head.status, head.body, head.h.get('etag')], [200, '', 'W/"c7-b1"']);
assert.equal((await home(db, { method: 'POST', body: 'x' })).status, 405);
isStatic(await home(undefined), 'DB gone after an edit');
const slow = await home({ prepare: boom, batch: boom });
assert.deepEqual([slow.h.get('x-cache'), slow.body], ['STALE', a.body], 'D1 fails after an edit: the last edited page, not the original');
await saveContent(db, S, 6, null, 'reset', 'me', 7);
isStatic(await home(db, { headers: { 'If-None-Match': 'W/"c7-b1"' } }), 'reset: the edited copy is not confirmed as fresh');
isStatic(await home({ prepare: boom, batch: boom }), 'D1 fails after a reset: the edited text does not come back');
resetHome();
const down = { DB: db, ASSETS: { fetch: async (r: Request | string) => (typeof r === 'string' ? new Response('', { status: 500 }) : new Response(PAGE)) } } as Env;
await saveContent(db, S, 7, await val('skills', D.skills), 'update', 'me', 8);
assert.equal(await (await handleHome({ request: new Request('https://x.example/'), env: down, waitUntil: () => {} })).text(), PAGE, 'no static copy to splice: pass through');
resetHome();
console.warn = warn;

// ---------- API ----------
const env = { DB: db, ASSETS: assets, ADMIN_DEV: '1' } as unknown as Env;
const api = async (method: string, path: string, body?: unknown) => {
  const r = await handleAdmin(new Request(`http://localhost/api/admin/content${path}`, { method, headers: method === 'GET' ? {} : { Origin: 'http://localhost', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: r.status, body: (await r.json()) as any };
};
const pid = projectId('p1');
assert.equal((await api('PUT', `/${pid}`, { expected_version: 0, slug: 'p2', data: P })).status, 404, 'id and slug must belong together');
assert.equal((await api('PUT', `/${projectId('new-one')}`, { expected_version: 0, slug: 'new-one', data: P })).status, 422, 'not a project of the site');
assert.equal((await api('PUT', '/5', { expected_version: 0, data: { slugs: ['p1', 'zz'] } })).status, 422);
assert.equal((await api('PUT', '/6', { expected_version: 0, data: {} })).status, 404);
assert.equal((await api('PUT', '/1', { data: D.subtitle })).status, 422, 'expected_version is required');
let r = await api('PUT', `/${pid}`, { expected_version: 0, slug: 'p1', data: { ...P, title: 'First' }, markdown: '# x', html: '<p>x</p>' });
assert.deepEqual([r.status, r.body.version, r.body.data.title], [200, 1, 'First']);
r = await api('PUT', `/${pid}`, { expected_version: 0, slug: 'p1', data: P });
assert.deepEqual([r.status, r.body], [409, { error: 'version_conflict', current_version: 1 }]);
r = await api('PUT', `/${pid}`, { expected_version: 1, slug: 'p1', data: P, markdown: 'x', html: '<p onclick="1">' });
assert.deepEqual([r.status, r.body.error], [422, 'unsafe_html']);
assert.equal((await api('PUT', `/${pid}`, { expected_version: 1, slug: 'p1', data: P })).body.html, null, 'left out = the original case study');
assert.equal((await api('POST', `/${pid}/reset`, { expected_version: 2 })).body.data, null);
const revs = (await api('GET', `/${pid}/revisions`)).body as { id: number; version: number; action: string }[];
assert.deepEqual(revs.map((x) => [x.version, x.action]), [[3, 'reset'], [2, 'update'], [1, 'update']]);
assert.equal((await api('GET', `/revisions/${revs[2].id}`)).body.snapshot.data.title, 'First');
r = await api('POST', `/revisions/${revs[2].id}/restore`);
assert.deepEqual([r.status, r.body.version, r.body.data.title, r.body.html], [200, 4, 'First', '<p>x</p>']);
r = await api('POST', `/revisions/${revs[0].id}/restore`);
assert.deepEqual([r.body.version, r.body.data], [5, null], 'restoring a reset resets');
db.raw.prepare(`UPDATE revisions SET snapshot=json_set(snapshot,'$.data.repo','javascript:alert(1)') WHERE id=?`).run(revs[2].id);
assert.equal((await api('POST', `/revisions/${revs[2].id}/restore`)).status, 422, 'an old snapshot is checked like new input');
const postRev = Number(db.raw.prepare("INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) VALUES ('post',1,1,'create','{}',1)").run().lastInsertRowid);
assert.equal((await api('GET', `/revisions/${postRev}`)).status, 404, 'content routes never show post revisions');
const before = JSON.stringify(await listContent(db));
r = await api('POST', '/preview', { id: 1, data: { subtitle: 'Draft <b>' } });
assert.ok(r.status === 200 && r.body.html.includes('Draft &lt;b&gt;') && r.body.html.includes('<footer>'));
assert.equal(JSON.stringify(await listContent(db)), before, 'a preview saves nothing');
// ---------- projects made in the admin; removing and putting back ----------
const nid = projectId('new-one');
const live = async () => slugsOf((await handleHome({ request: new Request('https://x.example/'), env, waitUntil: () => {} }).then((x) => x.text())));
const add = { create: true, expected_version: 0, slug: 'new-one', data: { ...P, title: 'New', added: 1, hidden: true } };
assert.equal(slugFrom('  Ünï-code & "C++" <Lander>! '), 'uni-code-c-lander');
assert.equal(slugFrom('你好'), '');
assert.ok(isProjectSlug(slugFrom('x-'.repeat(200))));
assert.deepEqual([(await api('PUT', `/${pid}`, { ...add, slug: 'p1' })).body.error, (await api('PUT', '/1', { create: true, expected_version: 0, data: D.subtitle })).status], ['slug_taken', 422]);
assert.ok((await api('POST', '/preview', { ...add, id: nid })).body.html.includes('data-slug="new-one"'));
assert.ok(!(await live()).some((x) => x.startsWith('new-one')), 'a preview adds nothing');
r = await api('PUT', `/${nid}`, add);
assert.deepEqual([r.status, r.body.data.hidden, r.body.data.added > 1], [200, undefined, true], 'flags are never taken from the request');
assert.deepEqual(await live(), ['p1', 'p2', 'p3', 'p4*', 'new-one*']);
assert.equal((await api('PUT', `/${nid}`, add)).status, 409);
assert.equal((await api('PUT', '/5', { expected_version: 0, data: { slugs: ['new-one', 'p1'] } })).status, 200, 'an added project can be ordered');
assert.deepEqual(await live(), ['new-one', 'p1', 'p2', 'p3*', 'p4*']);
assert.equal((await api('POST', `/${nid}/reset`, { expected_version: 1 })).status, 422, 'no original to go back to');
assert.equal((await api('POST', `/${nid}/remove`, { expected_version: 0 })).status, 409);
r = await api('POST', `/${nid}/remove`, { expected_version: 1 });
assert.deepEqual([r.body.data.hidden, r.body.data.title, await live()], [true, 'New', ['p1', 'p2', 'p3', 'p4*']]);
r = await api('PUT', `/${nid}`, { expected_version: 2, slug: 'new-one', data: { ...P, title: 'Edited' } });
assert.deepEqual([r.body.data.hidden, (await live()).length], [true, 4], 'editing a removed project does not show it');
assert.equal((await api('PUT', `/${nid}`, add)).body.error, 'slug_taken');
r = await api('POST', `/${nid}/show`, { expected_version: 3 });
assert.deepEqual([r.body.data.hidden, r.body.data.added > 1, (await live())[0]], [undefined, true, 'new-one']);
assert.deepEqual(((await api('GET', `/${nid}/revisions`)).body as { action: string }[]).map((x) => x.action), ['show', 'update', 'remove', 'add']);
// repo projects, never saved before: the page's own case study comes back with them
const own = await (await handleHome({ request: new Request('https://x.example/'), env, waitUntil: () => {} })).text();
assert.ok(own.includes('body p3'));
assert.equal((await api('POST', `/${projectId('p3')}/remove`, { expected_version: 0, slug: 'p3' })).status, 422, 'needs the original text');
assert.equal((await api('POST', `/${projectId('p3')}/remove`, { expected_version: 0, slug: 'p3', data: { ...P, repo: 'javascript:1' } })).status, 422);
assert.equal((await api('POST', `/${projectId('p3')}/remove`, { expected_version: 0, slug: 'p3', data: { ...P, title: 'p3' } })).status, 200);
assert.ok(!(await live()).some((x) => x.startsWith('p3')));
assert.equal((await api('POST', `/${projectId('p3')}/show`, { expected_version: 1 })).status, 200);
assert.equal(await (await handleHome({ request: new Request('https://x.example/'), env, waitUntil: () => {} })).text(), own, 'put back: the same page as before');
for (const s of ['p1', 'p2', 'p3', 'p4']) {
  const v = (await listContent(db)).find((x) => x.slug === s)?.version ?? 0;
  assert.equal((await api('POST', `/${projectId(s)}/remove`, { expected_version: v, slug: s, data: P })).status, 200, s);
}
assert.deepEqual(await live(), ['new-one']);
assert.equal((await api('POST', `/${nid}/remove`, { expected_version: 4 })).status, 422, 'the last project stays');
assert.equal((await api('POST', '/1/remove', { expected_version: 0, data: D.subtitle })).status, 404, 'only projects can be removed');
// ---------- project numbers follow the position ----------
{
  const nums = (h: string, tag: 'article' | 'ptab' | 'prow') => [...h.matchAll(new RegExp(tag === 'article' ? '<div class="ptop"[^>]*><span class="pk"[^>]*>([^<]*)<' : `<button class="${tag}"(?:"[^"]*"|[^">])*><span class="pk"[^>]*>([^<]*)<`, 'g'))].map((m) => m[1]);
  const moved = spliceHome(PAGE, [{ kind: 'order', data: { slugs: ['p4', 'p2'] } }, { kind: 'project', slug: 'p3', data: { ...P, title: 'p3', num: '99' }, html: null }, { kind: 'project', slug: 'p5', data: { ...P, title: '<span class="pk">77</span>', num: X, added: 1 }, html: '<p>new</p>' }]);
  assert.deepEqual(nums(moved, 'article'), ['01', '02', '03', '04', '05'], 'cards');
  assert.deepEqual(nums(moved, 'prow'), ['01', '02', '03', '04', '05'], 'rows');
  assert.deepEqual(nums(moved, 'ptab'), ['01', '03', '04', '05'], 'tabs keep the number of their card (p2 has no case study)');
  const region_ = moved.slice(moved.indexOf('<!--c:projects-->') + '<!--c:projects-->'.length, moved.indexOf('<!--/c:projects-->'));
  assert.equal(assembleProjects(readProjects(region_)), region_, 'a renumbered region reads back byte for byte');
  assert.deepEqual(nums(spliceHome(PAGE, [{ kind: 'project', slug: 'p1', data: { ...P, title: 'p1', hidden: true }, html: null }]), 'article'), ['01', '02', '03'], 'a hidden project leaves no gap');
}

// ---------- intro line ----------
assert.equal(renderSubtitle({ subtitle: 'a & "b"' }), 'a &amp; &quot;b&quot;');
assert.equal(renderSubtitle({ subtitle: 'a', intro: '' }), 'a', 'an empty intro changes nothing');
assert.equal(renderSubtitle({ subtitle: 'a', intro: '<i>"x"</i>' }), 'a<span class="hero-intro">&lt;i&gt;&quot;x&quot;&lt;/i&gt;</span>');
{
  const withIntro = spliceHome(PAGE, [{ kind: 'subtitle', data: { subtitle: 'sub', intro: 'Open to internships' } }]);
  assert.ok(withIntro.includes('<!--c:subtitle-->sub<span class="hero-intro">Open to internships</span><!--/c:subtitle-->'));
  assert.equal(withIntro.split('Open to internships').length, 2, 'meta descriptions keep the subtitle only');
}

// ---------- skills listing without JS ----------
{
  const h = renderSkills({ groups: [{ folder: 'web', items: ['HTML', '<b>'] }] });
  assert.ok(h.startsWith('<div><span class="dir">skills/</span></div>'));
  assert.ok(h.includes('<span class="dir">web/       </span><span>HTML · &lt;b&gt;</span>'));
}

console.log('site content: all checks passed');
