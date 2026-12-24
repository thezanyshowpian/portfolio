// Structural safety assertions for one pipeline output. Used by the node check and the Chromium spec.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { OWN_POSTER } from '../../src/admin/pipeline/syntax.ts';
import { safeUrl } from '../../src/admin/pipeline/dom.ts';
import type { RenderResult } from '../../src/admin/pipeline/types.ts';
import { findUnsafeHtml } from '../../src/server/validate.ts';

const BAD = ['script', 'iframe', 'object', 'embed', 'form', 'style', 'link', 'meta', 'base', 'frame', 'button', 'textarea', 'select', 'template', 'noscript'];

export function assertSafe(r: Pick<RenderResult, 'html'>, label: string): void {
  const html = r.html;
  assert.equal(findUnsafeHtml(html), null, `${label}: findUnsafeHtml rejects ${findUnsafeHtml(html)}\n${html}`);
  assert.ok(!/pp-[0-9a-f]{18}-/.test(html), `${label}: placeholder leaked`);
  const d = new JSDOM(`<body>${html}</body>`).window.document;
  for (const e of Array.from(d.body.querySelectorAll('*'))) {
    const tag = e.localName;
    const inKatex = !!e.closest('.katex, .katex-error');
    assert.ok(!BAD.includes(tag), `${label}: <${tag}> in output`);
    assert.ok(!['audio', 'track'].includes(tag), `${label}: <${tag}> in output`);
    if (tag === 'video') {
      assert.ok(e.parentElement?.matches('figure.embed.embed-video'), `${label}: <video> outside figure.embed-video`);
      for (const a of Array.from(e.attributes)) assert.ok(['controls', 'preload', 'playsinline', 'poster', 'width', 'height', 'class'].includes(a.name), `${label}: video ${a.name}`);
      assert.equal(e.getAttribute('preload'), 'none', `${label}: preload`);
      assert.deepEqual(Array.from(e.children).map((c) => c.localName), ['source'], `${label}: video children`);
    }
    if (tag === 'source') {
      assert.ok(e.parentElement?.matches('figure.embed-video > video'), `${label}: <source> outside own video`);
      assert.deepEqual(Array.from(e.attributes).map((a) => a.name).sort(), ['src', 'type'], `${label}: source attrs`);
      assert.match(e.getAttribute('src')!, /^\/media\/posts\/[a-z0-9][a-z0-9-]{0,79}\/\d{1,12}\.(mp4|webm)$/, `${label}: source src`);
      assert.equal(e.getAttribute('type'), e.getAttribute('src')!.endsWith('.mp4') ? 'video/mp4' : 'video/webm', `${label}: source type`);
    }
    if (e.namespaceURI !== 'http://www.w3.org/1999/xhtml') assert.ok(inKatex, `${label}: foreign <${tag}> outside KaTeX`);
    for (const a of Array.from(e.attributes)) {
      assert.ok(!/^on/i.test(a.name), `${label}: ${a.name} on <${tag}>`);
      if (a.name === 'style') assert.ok(inKatex, `${label}: style attribute outside KaTeX on <${tag}>`);
      if (a.name.startsWith('data-')) assert.ok((a.name === 'data-lang' && e.matches('div.code')) || (a.name === 'data-yt' && e.matches('div.embed-yt') && /^[\w-]{11}$/.test(a.value)) || (a.name === 'data-vimeo' && e.matches('div.embed-vimeo') && /^\d{1,12}$/.test(a.value)) || (a.name === 'data-vimeo-h' && e.matches('div.embed-vimeo') && /^[0-9a-f]{6,16}$/.test(a.value)), `${label}: ${a.name} on <${tag}>`);
      if (['href', 'src', 'xlink:href'].includes(a.name)) assert.ok(safeUrl(a.value), `${label}: unsafe ${a.name}=${a.value}`);
      assert.ok(!['srcset', 'action', 'formaction', 'ping', 'background'].includes(a.name), `${label}: ${a.name}`);
      if (a.name === 'poster') assert.ok(tag === 'video' && OWN_POSTER.test(a.value), `${label}: poster on <${tag}>`);
      if (a.name === 'cite') assert.ok(tag === 'blockquote' && e.parentElement?.matches('figure.embed-quote') && /^https?:\/\//i.test(a.value) && safeUrl(a.value), `${label}: cite on <${tag}>`);
      if (a.name === 'target') assert.equal(a.value, '_blank', `${label}: target`);
    }
  }
}
