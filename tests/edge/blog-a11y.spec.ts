import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { PORTS, base, createPost, uid } from './helpers.ts';

const P = PORTS.devR2;
const code = (c: string, t: string) => `<span class="hljs-${c}">${t}</span>`;
const html =
  '<h2>Heading</h2><p>Some text with <a href="https://example.org">a link</a> and <code>inline</code>.</p>' +
  `<pre><code>${code('keyword', 'def')} ${code('title', 'f')}(x):\n  ${code('comment', '# note')}\n  ${code('keyword', 'return')} ${code('number', '1')} + ${code('string', '"s"')}</code></pre>` +
  '<blockquote><p>quote</p></blockquote><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>';

for (const theme of ['dark', 'light'] as const) {
  test(`blog post + index: axe has no serious/critical issues, no horizontal overflow at 320px (${theme})`, async ({ page, request }) => {
    const slug = uid('ax');
    await createPost(request, P, { slug, status: 'published', html, title: `Axe ${slug}`, excerpt: 'An excerpt' });
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    for (const path of [`/blog/${slug}`, '/blog']) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`${base(P)}${path}`);
      const res = await new AxeBuilder({ page }).analyze();
      const bad = res.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), `${path} ${theme}`).toEqual([]);
      await page.setViewportSize({ width: 320, height: 700 });
      await page.reload();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), `${path} 320 ${theme}`).toBe(true);
    }
  });
}
