// QA-pillar helpers (own file; never edit helpers.ts, blog-helpers.ts or editor-helpers.ts).
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { PORTS, base, call, createPost, uid, peek } from './helpers.ts';
import { P, get, withDb } from './blog-helpers.ts';

export { P, get, withDb, call, createPost, uid, peek, base, PORTS };

/** Unique alphabetic token (FTS-safe: letters only, no digits so porter stemming cannot split it). */
export const word = (): string => 'qa' + uid('').replace(/[0-9]/g, (d) => 'abcdefghij'[Number(d)]).toLowerCase().replace(/[^a-z]/g, '');

export const HOSTILE_MD = [
  '<script>window.__pwn=1;alert(1)</script>',
  '',
  '<img src=x onerror="window.__pwn=1;alert(2)">',
  '',
  '<svg onload="window.__pwn=1"><circle/></svg>',
  '',
  '<iframe src="https://evil.example/"></iframe>',
  '',
  '<p style="background:url(javascript:alert(1))" onclick="window.__pwn=1">styled</p>',
  '',
  '[click](javascript:window.__pwn=1)',
  '',
  '[data](data:text/html,<script>window.__pwn=1</script>)',
  '',
  '<a href="JaVaScRiPt:window.__pwn=1">mixed</a>',
  '',
  '<a href="java&#115;cript:window.__pwn=1">entity</a>',
  '',
  '![i](javascript:alert(1))',
  '',
  '$\\href{javascript:window.__pwn=1}{x}$ and $\\url{javascript:alert(1)}$',
  '',
  '::youtube[https://youtu.be/"onmouseover="window.__pwn=1]',
  '',
  '::card[javascript:alert(1)]{title="T" desc="D"}',
  '',
  'Safe paragraph QASAFE.',
].join('\n');

/** Hostile-but-storable values for every free-text field. */
export const HOSTILE_FIELDS = {
  title: `T <img src=x onerror=window.__pwn=1> "q" 'a' & </title><script>window.__pwn=1</script>`,
  excerpt: `S "><script>window.__pwn=1</script><img src=x onerror=window.__pwn=1> & more`,
  tag: `<img src=x onerror=window.__pwn=1>`,
  author: `A "><svg onload=window.__pwn=1> & Co`,
  social: `https://evil.example/p?a="><script>window.__pwn=1</script>&b='x'`,
  series: `Ser <b onmouseover=window.__pwn=1>x</b> "s"`,
  refSource: `Src "><img src=x onerror=window.__pwn=1>`,
  refUrl: `https://example.com/r?a="><script>window.__pwn=1</script>`,
};

export type Seen = { dialogs: string[] };
/** Records every dialog (and dismisses it) on a page. */
export function trackDialogs(page: Page): Seen {
  const seen: Seen = { dialogs: [] };
  page.on('dialog', (d) => {
    seen.dialogs.push(d.message());
    void d.dismiss().catch(() => {});
  });
  return seen;
}

/** Loads a public URL in a real browser; asserts nothing ran and the DOM holds no active content. Returns the raw source too. */
export async function assertInert(page: Page, url: string, seen: Seen): Promise<string> {
  const res = await page.goto(url, { waitUntil: 'load' });
  const source = await res!.text();
  await page.waitForTimeout(400);
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    if ((window as unknown as { __pwn?: unknown }).__pwn !== undefined) out.push('window.__pwn set');
    for (const el of document.querySelectorAll('*')) {
      for (const a of el.getAttributeNames()) {
        if (/^on/i.test(a)) out.push(`${el.tagName}[${a}]`);
        const v = (el.getAttribute(a) ?? '').replace(/[\s\u0000-\u001f]/g, '');
        if (/^(href|src|action|formaction|xlink:href|poster|data)$/i.test(a) && /^(javascript|vbscript|data):/i.test(v) && !(el.tagName === 'IMG' && /^data:image\//i.test(v)))
          out.push(`${el.tagName}[${a}]=${v.slice(0, 40)}`);
      }
      if (el.tagName === 'IFRAME' || el.tagName === 'OBJECT' || el.tagName === 'EMBED') out.push(el.tagName);
    }
    for (const s of document.querySelectorAll('script')) if (/__pwn|alert\(/.test(s.textContent ?? '')) out.push('script with payload');
    return out;
  });
  expect(bad, `${url} active content`).toEqual([]);
  expect(seen.dialogs, `${url} dialogs`).toEqual([]);
  return source;
}

export async function publishVia(request: APIRequestContext, id: number) {
  const r = await call(request, P, 'POST', `/api/admin/posts/${id}/publish`, { json: {} });
  expect(r.status(), await r.text()).toBe(200);
}
export const trash = (request: APIRequestContext, id: number) => call(request, P, 'POST', `/api/admin/posts/${id}/trash`, { json: {} });
export async function previewUrl(request: APIRequestContext, id: number): Promise<string> {
  const r = await call(request, P, 'POST', `/api/admin/posts/${id}/preview-link`, { json: {} });
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()).url;
}

/** Polls until the page's body includes/excludes the needle (index/feeds are cached per content version). */
export const textOf = async (request: APIRequestContext, p: string, port = P) => (await get(request, p, port)).text();
