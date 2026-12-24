// Pipeline in real Chromium: golden parity with the jsdom check, XSS corpus (no script runs, output passes the
// server blocklist), and kitchen-sink screenshots in both themes from the real post-body.css + self-hosted KaTeX.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertSafe } from './safety.ts';
import { XSS } from './xss.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOST = 'http://pipeline.test';
const GOLDEN = path.join(ROOT, 'tests/pipeline/golden');
let bundle = '';

test.beforeAll(async () => {
  const r = await build({
    stdin: {
      contents: `import { renderPost } from './src/admin/pipeline/index.ts';
        import { ASSETS, mockFetchGist, mockFetchX } from './tests/pipeline/fixtures.ts';
        window.__render = (md) => renderPost(md, { assets: new Map(ASSETS), fetchGist: mockFetchGist, fetchX: mockFetchX });`,
      resolveDir: ROOT,
      loader: 'ts',
    },
    bundle: true,
    format: 'iife',
    write: false,
    logLevel: 'silent',
  });
  bundle = r.outputFiles[0].text;
});

function svg(w: number, h: number, hue: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 60% 45%)"/><stop offset="1" stop-color="hsl(${hue + 60} 60% 30%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
}

async function open(page: Page, theme: 'dark' | 'light'): Promise<void> {
  await page.route(`${HOST}/**`, async (route) => {
    const u = new URL(route.request().url());
    const p = u.pathname;
    if (p === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><html lang="en" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
          <link rel="stylesheet" href="/src/styles/tokens.css"><link rel="stylesheet" href="/src/styles/post-body.css"><link rel="stylesheet" href="/vendor/katex/katex.min.css">
          <style>body{background-image:none;padding:24px 16px}.post{width:min(760px,100%);margin:0 auto}</style></head>
          <body><main class="post"><div class="post-body" id="out"></div></main><script>window.alert=()=>{window.__pwned=(window.__pwned||0)+1};</script><script src="/bundle.js"></script></body></html>`,
      });
    }
    if (p === '/bundle.js') return route.fulfill({ contentType: 'text/javascript', body: bundle });
    if (p.startsWith('/src/styles/')) return route.fulfill({ contentType: 'text/css', body: fs.readFileSync(path.join(ROOT, p)) });
    if (p.startsWith('/vendor/katex/')) {
      const f = path.join(ROOT, 'public', p);
      if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: p.endsWith('.css') ? 'text/css' : 'font/woff2', body: fs.readFileSync(f) });
    }
    const m = p.match(/^\/media\/posts\/demo\/(\d+)\.webp$/);
    if (m) {
      const dims: Record<string, [number, number]> = { '12': [1600, 900], '13': [1200, 800], '14': [1600, 600], '21': [1280, 720] };
      const [w, h] = dims[m[1]] ?? [10, 10];
      return route.fulfill({ contentType: 'image/svg+xml', body: svg(w, h, Number(m[1]) * 25) });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`${HOST}/`);
  await page.waitForFunction(() => typeof (window as unknown as { __render?: unknown }).__render === 'function');
}

type R = { html: string; toc: unknown; wordCount: number; images: number[]; missingAlt: string[]; warnings: string[] };
const renderIn = (page: Page, md: string) => page.evaluate((s) => (window as unknown as { __render: (m: string) => Promise<R> }).__render(s), md);

test('pipeline: golden HTML is identical in Chromium and jsdom', async ({ page }) => {
  await open(page, 'dark');
  const names = fs.readdirSync(GOLDEN).filter((f) => f.endsWith('.md')).sort();
  expect(names.length).toBeGreaterThanOrEqual(16);
  for (const f of names) {
    const r = await renderIn(page, fs.readFileSync(path.join(GOLDEN, f), 'utf8'));
    const out = `${r.html}\n<!-- ${JSON.stringify({ toc: r.toc, wordCount: r.wordCount, images: r.images, missingAlt: r.missingAlt, warnings: r.warnings })} -->\n`;
    expect(out, f).toBe(fs.readFileSync(path.join(GOLDEN, f.replace(/\.md$/, '.html')), 'utf8'));
  }
});

test('pipeline: XSS corpus is inert in Chromium and passes the server blocklist', async ({ page }) => {
  await open(page, 'dark');
  for (const [i, md] of XSS.entries()) {
    const r = await renderIn(page, md);
    assertSafe(r, `xss#${i} ${md.slice(0, 60)}`);
    // mount it live: nothing may execute
    await page.evaluate((h) => {
      const d = document.createElement('div');
      d.innerHTML = h;
      document.getElementById('out')!.append(d);
    }, r.html);
  }
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned ?? 0)).toBe(0);
});

for (const theme of ['light', 'dark'] as const) {
  test(`pipeline: kitchen sink renders with real CSS (${theme})`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await open(page, theme);
    const r = await renderIn(page, fs.readFileSync(path.join(ROOT, 'tests/pipeline/kitchen-sink.md'), 'utf8'));
    assertSafe(r, 'kitchen-sink');
    expect(r.warnings.filter((w) => !w.startsWith('Math:'))).toEqual([]);
    await page.evaluate((h) => { document.getElementById('out')!.innerHTML = h; }, r.html);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(() => Array.from(document.images).every((i) => i.complete));
    // KaTeX: inline style attributes survived and its fonts are in use
    const k = await page.evaluate(() => ({
      styled: document.querySelectorAll('#out .katex-html [style]').length,
      font: document.fonts.check('16px KaTeX_Main'),
      fracH: (document.querySelector('#out .katex-display .mfrac') as HTMLElement | null)?.getBoundingClientRect().height ?? 0,
      main: getComputedStyle(document.querySelector('#out .katex')!).fontFamily,
    }));
    expect(k.styled).toBeGreaterThan(20);
    expect(k.font).toBe(true);
    expect(k.fracH).toBeGreaterThan(20);
    expect(k.main).toContain('KaTeX_Main');
    // CLS guard: every image carries width/height
    expect(await page.$$eval('#out img', (is) => is.filter((i) => !i.getAttribute('width') || !i.getAttribute('height')).length)).toBe(0);
    const dir = process.env.PIPELINE_SHOTS;
    const file = dir ? path.join(dir, `pipeline-${theme}.png`) : info.outputPath(`pipeline-${theme}.png`);
    await page.screenshot({ path: file, fullPage: true }); // full page so wide/full figures show their real width
    expect(fs.statSync(file).size).toBeGreaterThan(10_000);
  });
}

const EMBEDS = [
  '::video[https://vimeo.com/76979871/abcdef0123]',
  '::video[/media/posts/demo/20.mp4]{poster="/media/posts/demo/21.webp"}',
  '::video[/media/posts/demo/99.webm]',
  '::x[https://x.com/nerd/status/21]',
  ':::quote[https://other.blog/post]{title="On attention" author="A. Writer" site="Other Blog"}\nQuoted text with a long unbreakable_word_that_must_wrap_inside_the_quote_on_a_320_pixel_screen_without_overflow.\n:::',
].join('\n\n');

for (const theme of ['light', 'dark'] as const) {
  for (const width of [1100, 320]) {
    test(`pipeline: embeds reserve space, wrap, pass axe and make no remote requests (${theme}, ${width}px)`, async ({ page }) => {
      const remote: string[] = [];
      page.on('request', (r) => { if (!r.url().startsWith(HOST) && !r.url().startsWith('data:')) remote.push(r.url()); });
      await page.setViewportSize({ width, height: 900 });
      await open(page, theme);
      const r = await renderIn(page, EMBEDS);
      assertSafe(r, 'embeds');
      await page.evaluate((h) => { document.getElementById('out')!.innerHTML = h; }, r.html);
      await page.evaluate(() => document.fonts.ready);
      const m = await page.evaluate(() => {
        const box = (s: string) => (document.querySelector(s) as HTMLElement).getBoundingClientRect();
        const vim = box('.embed-vimeo');
        const vids = Array.from(document.querySelectorAll<HTMLElement>('.embed-video video')).map((v) => v.getBoundingClientRect());
        const root = document.documentElement;
        return {
          vimeoRatio: vim.width / vim.height,
          vids: vids.map((v) => ({ w: v.width, h: v.height })),
          overflow: root.scrollWidth > root.clientWidth,
          wide: Array.from(document.querySelectorAll('#out .embed, #out .embed *')).filter((e) => e.getBoundingClientRect().right > root.clientWidth + 0.5).map((e) => e.className || e.localName),
          preload: Array.from(document.querySelectorAll('video')).map((v) => v.preload),
          iframes: document.querySelectorAll('#out iframe, #out script, #out style').length,
          xText: getComputedStyle(document.querySelector('.xp-text')!).fontSize,
        };
      });
      expect(m.vimeoRatio).toBeCloseTo(16 / 9, 1);
      expect(m.vids[0].h / m.vids[0].w).toBeCloseTo(720 / 1280, 1); // width/height attributes reserve the box (CLS 0)
      expect(m.vids[1].h / m.vids[1].w).toBeCloseTo(9 / 16, 1); // unknown size: 16:9 fallback
      expect(m.overflow).toBe(false);
      expect(m.wide).toEqual([]);
      expect(m.preload.every((p) => p === 'none')).toBe(true);
      expect(m.iframes).toBe(0);
      expect(remote, 'no third-party requests while rendering embeds').toEqual([]);
      const res = await new AxeBuilder({ page }).include('#out').analyze();
      expect(res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });
  }
}
