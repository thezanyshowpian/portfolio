// Every detail string the server (or an editor check) can send for a field is mapped to that field, in plain words.
import assert from 'node:assert/strict';
import { validateAuthorInput } from '../server/authors.ts';
import { checkContent } from '../server/content-validate.ts';
import { cleanText, cleanTitle } from '../server/docs.ts';
import { validatePostInput } from '../server/validate.ts';
import type { Kind } from '../server/content-types.ts';
import { explain, type Area, type Problem } from './errors.ts';

const told = (area: Area, detail: string, code = 'invalid'): Problem => {
  const p = explain(area, code, detail);
  assert.ok(p, `${area}: "${detail}" is not mapped`);
  assert.ok(!/_|\bdata\b|Invalid input/.test(p.says.replace(/[a-z]+@[a-z.]+/g, '')), `jargon left in "${p.says}"`);
  return p;
};
const detailOf = async (f: () => unknown): Promise<string> => {
  try {
    await f();
  } catch (e) {
    return (e as { detail: string }).detail;
  }
  throw new Error('was accepted');
};

// ---- posts: the real validator ----
const good = { title: 't', slug: 's', html: '', markdown: '' };
for (const [over, field] of [
  [{ title: '' }, 'title'], [{ title: 'x'.repeat(500) }, 'title'], [{ slug: 'No Good' }, 'slug'], [{ excerpt: 'x'.repeat(5000) }, 'excerpt'],
  [{ tags: ['x'.repeat(100)] }, 'tags'], [{ tags: Array.from({ length: 50 }, (_, i) => `t${i}`) }, 'tags'], [{ status: 'scheduled' }, 'when'],
  [{ kind: 'reference' }, 'refUrl'], [{ kind: 'reference', ref_url: 'ftp://x' }, 'refUrl'], [{ series_part: 2 }, 'series'],
  [{ status: 'published', series_name: 'a' }, 'part'], [{ series_name: 'a', series_part: 0 }, 'part'], [{ ref_source: 'x'.repeat(500) }, 'refSource'],
] as const) {
  const r = validatePostInput({ ...good, ...over }, 1);
  assert.ok(!r.ok, JSON.stringify(over));
  assert.equal(told('post', r.detail!, r.error).field, field, r.detail);
}
assert.equal(told('post', 'html contains a script tag', 'unsafe_html').field, 'md');
assert.equal(told('post', '', 'slug_taken').field, 'slug');
assert.equal(told('post', 'pick a date and time in the future').field, 'when');

// ---- authors ----
for (const [body, field] of [[{ name: '' }, 'naName'], [{ name: 'a', social_url: 'x' }, 'naUrl']] as const) {
  const r = validateAuthorInput(body);
  assert.ok(!r.ok);
  assert.equal(told('author', r.detail!).field, field);
}

// ---- documents ----
assert.equal(told('doc', await detailOf(() => cleanTitle(''))).field, 'title');
for (const t of [5, '  ', 'x'.repeat(28_001), 'x'.repeat(60_000)]) assert.equal(told('doc', await detailOf(() => cleanText(t))).field, 'text');

// ---- comments ----
assert.equal(told('comment', 'comment must be 1 to 4000 characters').field, 'draft');

// ---- site content: the real validator ----
const H = { label: 'a', display: 'b', href: 'https://x.y' };
const P = { num: '01', meta: 'm', title: 't', summary: 's', result: 'r', tags: [], highlights: [], gallery: [] };
const G = { src: '/a.webp', alt: 'a', width: 1, height: 1 };
const group = { folder: 'f', items: ['i'] };
const cases: [Kind, unknown, string, string?, number?][] = [
  ['subtitle', { subtitle: ' ' }, 'subtitle'],
  ['subtitle', { subtitle: 's', intro: 'x'.repeat(121) }, 'intro'],
  ['about', { about: [], photo: { alt: 'a', caption: 'c' } }, 'data.about'],
  ['about', { about: ['a', ' '], photo: { alt: 'a', caption: 'c' } }, 'paragraph', 'paragraph', 1],
  ['about', { about: ['a'], photo: { alt: '', caption: 'c' } }, 'alt'],
  ['about', { about: ['a'], photo: { alt: 'a', caption: 'x'.repeat(121) } }, 'caption'],
  ['handles', { handles: [] }, 'data.handles'],
  ['handles', { handles: [H, { ...H, label: 'x'.repeat(15) }] }, 'label', 'link', 1],
  ['handles', { handles: [{ ...H, display: '' }] }, 'display', 'link', 0],
  ['handles', { handles: [{ ...H, href: 'ftp://x' }] }, 'href', 'link', 0],
  ['skills', { groups: [{ folder: 'a b', items: ['i'] }] }, 'folder', 'folder'],
  ['skills', { groups: [group, group] }, 'folder', 'folder'],
  ['skills', { groups: [{ folder: 'f', items: [] }] }, 'items', 'folder', 0],
  ['skills', { groups: [{ folder: 'f', items: ['x'.repeat(61)] }] }, 'items', 'folder'],
  ['project', { ...P, meta: '' }, 'meta'],
  ['project', { ...P, title: '' }, 'title'],
  ['project', { ...P, summary: '' }, 'summary'],
  ['project', { ...P, result: '' }, 'result'],
  ['project', { ...P, tags: ['x'.repeat(41)] }, 'tags'],
  ['project', { ...P, repo: 'nonsense' }, 'repo'],
  ['project', { ...P, demo: 'http://x.y' }, 'demo'],
  ['project', { ...P, highlights: ['x'.repeat(501)] }, 'highlights'],
  ['project', { ...P, gallery: [G, { ...G, src: 'x' }] }, 'src', 'image', 1],
  ['project', { ...P, gallery: [{ ...G, alt: '' }] }, 'alt', 'image', 0],
  ['project', { ...P, gallery: [{ ...G, width: 0 }] }, 'width', 'image', 0],
  ['project', { ...P, gallery: [{ ...G, width: null }] }, 'width', 'image', 0],
];
for (const [kind, data, field, list, index] of cases) {
  const detail = await detailOf(() => checkContent(kind, { data }));
  const p = told('content', detail);
  if (field.startsWith('data.')) assert.equal(p.field, '', detail);
  else assert.equal(p.field, field, detail);
  if (list) assert.equal(p.row?.list, list, detail);
  if (index !== undefined) assert.equal(p.row?.index, index, detail);
}
assert.equal(explain('content', 'invalid', 'this is the last project on the site, so it cannot be removed'), null);
console.log('errors.check: ok');
