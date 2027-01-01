// Site content against the real repo files and the built page: scope attributes, markers, byte parity, URL allow-list, routes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter } from '@astrojs/internal-helpers/frontmatter';
import { CID, spliceHome, type Override } from './content-render.ts';
import { SECTION_IDS, projectId } from './content-types.ts';
import { checkContent } from './content-validate.ts';

const root = path.resolve(import.meta.dirname, '../..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');

// Every file under functions/ is reachable through public/_routes.json, and nothing static is. Files like _middleware.ts are no address.
const include = (JSON.parse(read('public/_routes.json')) as { include: string[] }).include.map((p) => new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/\*/g, '.*')}$`));
const routed = (p: string) => include.some((re) => re.test(p));
for (const f of fs.readdirSync(path.join(root, 'functions'), { recursive: true }).map(String).filter((f) => f.endsWith('.ts') && !path.basename(f).startsWith('_'))) {
  const url = `/${f.replace(/\.ts$/, '').replace(/(^|\/)index$/, '').replace(/\[\[?[^\]]+\]\]?/g, 'x')}`;
  assert.ok(routed(url), `functions/${f} (${url}) is missing in public/_routes.json`);
}
for (const p of ['/_astro/x.js', '/fonts/x.woff2', '/about.webp', '/admin', '/blog-shell/', '/lm/default-tagline.json', '/vendor/katex/katex.min.css']) assert.ok(!routed(p), `${p} must stay static`);
// The résumé can be replaced in the admin, so a Function answers for it.
assert.ok(routed('/resume.pdf'), '/resume.pdf must run a Function');

// Every text in the repo passes the rules of the editor (so that it can be edited), and no two projects share an id.
const profile = JSON.parse(read('src/content/profile/profile.json'));
const skills = JSON.parse(read('src/content/skills/skills.json'));
const dir = 'src/content/projects';
const projects = fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.md')).map((f) => {
  const { order, ...data } = parseFrontmatter(read(`${dir}/${f}`)).frontmatter as Record<string, unknown> & { order: number };
  return { slug: f.slice(0, -3), order, data };
}).sort((a, b) => a.order - b.order);
const ids = [...Object.values(SECTION_IDS), ...projects.map((p) => projectId(p.slug))];
assert.equal(new Set(ids).size, ids.length, 'content ids are unique');
const { about, handles, photo, subtitle } = profile;
const same: Override[] = [];
const add = async (kind: Override['kind'], data: unknown, slug?: string) => same.push({ kind, slug, html: null, data: (await checkContent(kind, { data })).data } as unknown as Override);
await add('subtitle', { subtitle });
await add('about', { about, photo });
await add('handles', { handles });
await add('skills', skills);
await add('order', { slugs: projects.map((p) => p.slug) });
for (const p of projects) await add('project', p.data, p.slug);

if (!fs.existsSync(path.join(root, 'dist/index.html'))) console.log('site content vs repo: passed; the page checks need `npm run build` first');
else {
  const page = read('dist/index.html');
  for (const k of ['about', 'projects'] as const) assert.ok(page.includes(`<section class="s" id="${k}" ${CID[k]}>`), `the scope attribute of #${k} changed: set CID.${k} in content-render.ts to the one on that element, then build again`);
  assert.equal([...page.matchAll(/<!--\/?c:/g)].length, 10);
  for (const o of same) assert.equal(spliceHome(page, [o]), page, `${o.kind} ${'slug' in o ? o.slug : ''}: an override equal to the repo content changes nothing`);
  assert.equal(spliceHome(page, same), page);
  console.log(`site content vs repo and built page: all checks passed (${same.length} sections byte-identical)`);
}
