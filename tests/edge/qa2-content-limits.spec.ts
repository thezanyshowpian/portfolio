// Cross-track limits: hostile values in every editable field never make the served home page or the admin run anything.
// (Hostile text in each text field on the home page is in content-home.spec.ts; here: every URL field and the case study
// over HTTP, marker-shaped text, hostile document fields, and where the served links really lead.)
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { projectId } from '../../src/server/content-types.ts';
import { base, call, peek } from './helpers.ts';
import { startServer, type Server } from './qa2-server.ts';

test.describe.configure({ mode: 'default' });
let s: Server;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  s = await startServer();
});
test.afterAll(() => s?.stop());

const SLUG = 'cvm-plus-plus';
const PID = projectId(SLUG);
const project = { num: '04', meta: 'm', title: 'CVM++', summary: 's', result: 'r', tags: [], highlights: [], gallery: [] as unknown[] };
const LINKS = ['repo', 'report', 'presentation', 'demo', 'live'] as const;
const HOSTILE = [
  'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', '\ufeffjavascript:alert(1)', '\u00a0javascript:alert(1)', 'java\tscript:alert(1)', 'javascript\uff1aalert(1)',
  '&#106;avascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'DATA:text/html;base64,PHNjcmlwdD4=', 'vbscript:x', 'file:///etc/passwd', '//evil.example', '/\\evil.example', '\\/evil.example', '/\n/evil.example',
  'http://evil.example', 'https:evil.example', 'https://a.example/" onmouseover="alert(1)', 'https://a.example/\u2028x', '',
];

const send = (request: APIRequestContext, method: string, p: string, json?: unknown) => call(request, s.port, method, `/api/admin${p}`, { json });
const version = async (request: APIRequestContext, id: number) => ((await (await send(request, 'GET', '/content')).json()) as { id: number; version: number }[]).find((r) => r.id === id)?.version ?? 0;
async function put(request: APIRequestContext, id: number, json: Record<string, unknown>) {
  const r = await send(request, 'PUT', `/content/${id}`, { expected_version: await version(request, id), ...json });
  expect(r.status(), await r.text()).toBe(200);
}

test('every URL field refuses every hostile address, on save and on preview, and stores nothing', async ({ request }) => {
  test.setTimeout(180_000);
  const before = peek(s.port, 'SELECT * FROM site_content');
  const bodies = (u: string): [string, number, Record<string, unknown>][] => [
    ['handle href', 3, { data: { handles: [{ label: 'x', display: 'x', href: u }] } }],
    ...LINKS.map((k): [string, number, Record<string, unknown>] => [k, PID, { slug: SLUG, data: { ...project, [k]: u } }]),
    ['gallery src', PID, { slug: SLUG, data: { ...project, gallery: [{ src: u, alt: 'a', width: 1, height: 1 }] } }],
  ];
  const accepted: string[] = [];
  for (const u of HOSTILE) {
    for (const [field, id, body] of bodies(u)) {
      for (const r of [await send(request, 'PUT', `/content/${id}`, { expected_version: 0, ...body }), await send(request, 'POST', '/content/preview', { id, ...body })]) {
        if (r.status() !== 422) accepted.push(`${field} ${JSON.stringify(u)} -> ${r.status()}`);
      }
    }
  }
  expect(accepted).toEqual([]);
  expect(peek(s.port, 'SELECT * FROM site_content')).toEqual(before);
});

test('every content size and count limit: one over is refused and stores nothing', async ({ request }) => {
  // at the limit is accepted, so the refusals below are about the one extra
  await put(request, 1, { data: { subtitle: 's'.repeat(200) } });
  const many = <T>(n: number, x: T) => Array.from({ length: n }, () => x);
  const about = { about: ['a'], photo: { alt: 'a', caption: 'c' } };
  const handle = { label: 'l', display: 'd', href: 'https://a.example' };
  const groups = (n: number, items = 1) => ({ groups: Array.from({ length: n }, (_, i) => ({ folder: `f${i}`, items: many(items, 'x') })) });
  const proj = (over: Record<string, unknown>, more = {}) => ({ slug: SLUG, data: { ...project, ...over }, ...more });
  const image = { src: '/about.webp', alt: 'a', width: 1, height: 1 };
  const over: [name: string, id: number, body: Record<string, unknown>, status: number, error: string][] = [
    ['subtitle 201', 1, { data: { subtitle: 's'.repeat(201) } }, 422, 'invalid'],
    ['13 paragraphs', 2, { data: { ...about, about: many(13, 'p') } }, 422, 'invalid'],
    ['paragraph 3001', 2, { data: { ...about, about: ['p'.repeat(3001)] } }, 422, 'invalid'],
    ['6 handles', 3, { data: { handles: many(6, handle) } }, 422, 'invalid'],
    ['13 skill groups', 4, { data: groups(13) }, 422, 'invalid'],
    ['31 skills', 4, { data: groups(1, 31) }, 422, 'invalid'],
    ['13 tags', PID, proj({ tags: many(13, 't') }), 422, 'invalid'],
    ['16 highlights', PID, proj({ highlights: many(16, 'h') }), 422, 'invalid'],
    ['25 images', PID, proj({ gallery: many(25, image) }), 422, 'invalid'],
    ['markdown 100001', PID, proj({}, { markdown: 'm'.repeat(100_001), html: '<p>x</p>' }), 413, 'too_large'],
    ['html 300001', PID, proj({}, { markdown: 'm', html: `<p>${'h'.repeat(299_994)}</p>` }), 413, 'too_large'],
  ];
  const stored = () => ['site_content', 'revisions', 'audit', 'site_meta'].map((t) => peek(s.port, `SELECT * FROM ${t}`));
  const before = stored();
  for (const [name, id, body, status, error] of over) {
    const r = await send(request, 'PUT', `/content/${id}`, { expected_version: await version(request, id), ...body });
    expect([r.status(), (await r.json()).error], name).toEqual([status, error]);
  }
  expect(stored()).toEqual(before);
});

const BAD_HTML = [
  '<script>alert(1)</script>', '<img src="/a.webp" onerror="alert(1)">', '<img/onerror=alert(1) src=x>', '<svg><script>alert(1)</script></svg>', '<math><mi><a href="https://a.example">x</a></mi></math>',
  '<a href="javascript:alert(1)">x</a>', '<a href="JAVASCRIPT:alert(1)">x</a>', '<a href="&#106;avascript:alert(1)">x</a>', '<a href="java&#9;script:alert(1)">x</a>', '<a href="data:text/html,x">x</a>', '<a href="//evil.example">x</a>',
  '<a href=javascript:alert(1)>x</a>', '<img src="data:image/svg+xml,x">', '</template><script>alert(1)</script>', '</div></template><img src=x onerror=alert(1)>', '<!--/c:projects-->', '<!-- </template> -->',
  '<base href="https://evil.example/">', '<meta http-equiv="refresh" content="0;url=https://evil.example">', '<form action="https://evil.example"><input></form>', '<button formaction="javascript:alert(1)">x</button>',
  '<style>body{display:none}</style>', '<iframe srcdoc="<script>alert(1)</script>"></iframe>', '<object data="/x"></object>', '<p data-x="</template>">x</p><script>alert(1)</script>',
];

test('the case study refuses hostile HTML, on save and on preview', async ({ request }) => {
  const before = peek(s.port, 'SELECT * FROM site_content');
  for (const html of BAD_HTML) {
    const body = { slug: SLUG, data: project, markdown: 'x', html };
    for (const r of [await send(request, 'PUT', `/content/${PID}`, { expected_version: 0, ...body }), await send(request, 'POST', '/content/preview', { id: PID, ...body })]) {
      expect(r.status(), html).toBe(422);
    }
  }
  expect(peek(s.port, 'SELECT * FROM site_content')).toEqual(before);
});

test('a case-study link cannot reach another site by spelling its slash as a character reference', async ({ request }) => {
  test.fail(true, 'BUG (site content, low): panelHtmlProblem checks href/src before decoding entities other than &amp;, so "/&#47;host" passes and the browser reads it as //host');
  const stored: string[] = [];
  for (const u of ['/&#47;evil.example', '/&#x2F;evil.example', '/&#92;evil.example', '/&sol;evil.example']) {
    const r = await send(request, 'POST', '/content/preview', { id: PID, slug: SLUG, data: project, markdown: 'x', html: `<p><a href="${u}">x</a></p>` });
    if (r.status() === 200) stored.push(u);
  }
  expect(stored).toEqual([]);
});

/** Records dialogs and script marks; returns what happened. */
function watch(page: Page) {
  const seen: string[] = [];
  page.on('dialog', (d) => (seen.push(`dialog ${d.message()}`), void d.dismiss()));
  page.on('pageerror', (e) => seen.push(`error ${e}`));
  return async () => [...seen, ...((await page.evaluate(() => (window as never as { __xss?: unknown }).__xss)) ? ['script ran'] : [])];
}
const X = `<!--/c:subtitle--><!--/c:about--><!--/c:projects--><!--/c:skills--><!--/c:handles--> $& $' $\` $1 --> </script><img src=x onerror="window.__xss=1"><script>window.__xss=1;alert(1)</script>`;

test('marker-shaped and pattern-shaped text is shown as text, survives a second edit, and every link leads where the rules say', async ({ page, request }) => {
  const odd = ['https://a.example/?next=javascript:alert(1)', '/.//evil.example', '/%2F%2Fevil.example', 'HTTPS://a.example/x', 'https://a.example/&quot;&#106;'];
  await put(request, 1, { data: { subtitle: X.slice(0, 200) } });
  await put(request, 2, { data: { about: [X], photo: { alt: X.slice(0, 300), caption: X.slice(0, 120) } } });
  await put(request, 3, { data: { handles: [{ label: '<!--/c:x-->', display: X.slice(0, 80), href: 'mailto:a"b@example.com'.replace('"', '%22') }] } });
  await put(request, 4, { data: { groups: [{ folder: 'evil', items: [X.slice(0, 60), '<!--<script>'] }] } });
  await put(request, PID, { slug: SLUG, data: { ...project, title: X.slice(0, 120), repo: odd[0], report: odd[1], presentation: odd[2], demo: odd[3], live: odd[4] } });
  const happened = watch(page);
  const check = async () => {
    await page.goto(`${base(s.port)}/`);
    await expect(page.locator('#hero .sub')).toHaveText(X.slice(0, 200).replace(/\s+/g, ' ').trim());
    await expect(page.locator('.abx-p')).toHaveText(X);
    await expect(page.locator('.pcard[data-slug="cvm-plus-plus"] h3')).toHaveText(X.slice(0, 120));
    await expect(page.locator('.contact-list a')).toHaveCount(1);
    await expect(page.locator(`.pcard[data-slug="${SLUG}"] .plinks a`), 'the odd links are on the page').toHaveCount(5);
    for (const id of ['about', 'projects', 'contact']) await expect(page.locator(`#${id}`)).toHaveCount(1);
    await page.locator('#cmlp').scrollIntoViewIfNeeded();
    await expect(page.locator('#cmlp [role=button]')).toHaveCount(1, { timeout: 15_000 });
    // templates too: a case study only enters the document when it is opened
    const urls = await page.evaluate(() => [document, ...[...document.querySelectorAll('template')].map((t) => t.content)].flatMap((d) => [...d.querySelectorAll('[href], [src]')]).map((e) => new URL(e.getAttribute('href') ?? e.getAttribute('src')!, location.href).href));
    const off = urls.filter((u) => !/^(https:|mailto:|about:blank$)/.test(u) && new URL(u).origin !== base(s.port));
    expect(off).toEqual([]);
    expect(await page.locator('[onerror], [onclick], [onmouseover]').count()).toBe(0);
    expect(await happened()).toEqual([]);
  };
  await check();
  await put(request, 1, { data: { subtitle: X.slice(0, 200) } });
  await check();
});

test('hostile document names and text run nothing in the admin or on the home page', async ({ page, request }) => {
  const title = '<img src=x onerror="window.__xss=1;alert(1)">';
  const made = await send(request, 'POST', '/docs', { title, text: `${title}\n\n<script>window.__xss=1</script> gliders` });
  expect(made.status()).toBe(201);
  const happened = watch(page);
  await page.goto(`${base(s.port)}/admin?tabs=all`);
  await expect(page.locator('#who')).toContainText('Signed in');
  await page.getByRole('button', { name: 'Documents', exact: true }).click();
  await expect(page.locator('#docs-list')).toContainText(title);
  await page.locator('#view-docs').getByLabel('Tagline').fill('gliders');
  await page.locator('#view-docs').getByLabel('Tagline').press('Enter');
  await expect(page.locator('#docs-results')).toContainText('gliders');
  for (const tab of ['Dashboard', 'Audit']) {
    await page.getByRole('button', { name: tab, exact: true }).click();
    await expect(page.getByText(title, { exact: false }).filter({ visible: true }).first(), tab).toBeVisible();
  }
  expect(await happened()).toEqual([]);
  await page.goto(`${base(s.port)}/`);
  expect(await (await request.get(`${base(s.port)}/`)).text()).not.toContain('gliders');
  expect(await happened()).toEqual([]);
});
