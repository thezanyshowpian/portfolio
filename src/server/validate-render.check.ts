// The save check must accept whatever the editor's renderer writes. Run: node src/server/validate-render.check.ts
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { ASSETS, mockFetchGist, mockFetchX } from '../../tests/pipeline/fixtures.ts';
import { XSS } from '../../tests/pipeline/xss.ts';
import { renderPost } from '../admin/pipeline/index.ts';
import { findUnsafeHtml } from './validate.ts';

const dir = new URL('../../tests/pipeline/golden/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
const win = new JSDOM('<!doctype html><html><body></body></html>').window as unknown as Window & typeof globalThis;
const ctx = { window: win, assets: new Map(ASSETS), fetchGist: mockFetchGist, fetchX: mockFetchX };
const MATH = String.raw`\sqrt[3]{x} \frac{a}{b} \begin{pmatrix}1&2\\3&4\end{pmatrix} \overbrace{a+b}^{n} \xrightarrow[u]{f} \cancel{x} \boxed{y} \color{red}{z} \underline{q} \widehat{abc} \left\{\begin{array}{c|c}a&b\\\hline c&d\end{array}\right. \text{a < b & "c"} \mathbb{R} \phase{3} \vec{x}`;
const docs: [string, string][] = [
  ...files.map((f): [string, string] => [f, readFileSync(new URL(f, dir), 'utf8')]),
  ['kitchen sink', readFileSync(new URL('../kitchen-sink.md', dir), 'utf8')],
  ...MATH.split(/ (?=\\(?!hline|end|right))/).map((m): [string, string] => [m, `a $${m}$ b\n\n$$${m}$$`]),
  ...XSS.map((x, i): [string, string] => [`hostile input ${i}`, typeof x === 'string' ? x : JSON.stringify(x)]),
  ['odd text', 'a < b > c "d" \'e\' & f <not a tag <b title=\'x "y" <z>\'>bold</b>\n\n- [ ] todo\n- [x] done\n\n![a "q" <i>](https://a.example/?x=1&y=<2> "t \\" <b>")\n\n| a | b |\n|:-:|--:|\n| 1 | 2 |\n\nline  \nbreak\n\n---\n'],
];
assert.ok(files.length >= 16);
for (const [name, md] of docs) {
  const { html } = await renderPost(md, ctx);
  assert.equal(findUnsafeHtml(html), null, name);
}
for (const f of files) assert.equal(findUnsafeHtml(readFileSync(new URL(f.replace(/\.md$/, '.html'), dir), 'utf8').replace(/\n<!-- \{.*\} -->\n$/, '')), null, `golden ${f}`);
console.log(`validate-render.check ok (${docs.length} rendered inputs, ${files.length} golden files)`);
