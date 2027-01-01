// The one renderer of the editable home sections. The Astro components call it at build time and the home Function calls
// it for sections edited in the admin, so both produce the same bytes. Pure: no Astro, no zod, no I/O.
import type { ProjectFlags } from './content-types.ts';
import { safeHandle, safeLink } from './content-url.ts';
import { run, type Line } from '../components/terminal/commands.ts';

export type SubtitleData = { subtitle: string; intro?: string };
export type AboutData = { about: string[]; photo: { alt: string; caption: string } };
export type HandlesData = { handles: { label: string; display: string; href: string }[] };
export type SkillsData = { groups: { folder: string; items: string[] }[] };
export type OrderData = { slugs: string[] };
export type ProjectData = {
  num: string; meta: string; title: string; summary: string; result: string; tags: string[];
  repo?: string; report?: string; presentation?: string; demo?: string; live?: string;
  highlights: string[]; gallery: { src: string; alt: string; width: number; height: number }[];
};

/**
 * The scope attributes Astro gives About.astro and Projects.astro (a hash of the file path). Markup inserted with set:html
 * does not get them, so the renderer writes them. src/server/content-dist.check.ts and tests/edge/content-home.spec.ts
 * compare them with the ones on the built page.
 */
export const CID = { about: 'data-astro-cid-5gtlsymu', projects: 'data-astro-cid-resrq4zz' } as const;

// Same escaping as Astro: text escapes both quotes, attributes only & and ".
const text = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const attr = (s: string) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
/** JSON inside <script type="application/json">: no '<', so neither </script> nor <!-- can appear. */
const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const scoped = (html: string, cid: string) => html.replace(/<([a-z][a-z0-9]*(?:"[^"]*"|[^">])*)>/g, (_m, tag: string) => `<${tag} ${cid}>`);

// ---------- markers ----------
export type Region = 'subtitle' | 'about' | 'projects' | 'skills' | 'handles';
export const open = (r: Region) => `<!--c:${r}-->`;
export const close = (r: Region) => `<!--/c:${r}-->`;
/** Wraps a region for the static page; the Function finds it by these comments. */
export const region = (r: Region, html: string) => open(r) + html + close(r);

// ---------- small sections ----------
/** `intro` is the optional second line; without it the bytes are the subtitle alone. Meta descriptions never use it. */
export const renderSubtitle = (d: SubtitleData) => text(d.subtitle) + (d.intro ? `<span class="hero-intro">${text(d.intro)}</span>` : '');

/** `src` is not editable: at run time it is taken from the static page. */
export function renderAbout(d: AboutData, src: string): string {
  return scoped(
    `<div class="abx" id="abx" data-open="false"><figure class="abx-ph"><img src="${attr(src)}" alt="${attr(d.photo.alt)}" width="340" height="425" loading="lazy" decoding="async"><figcaption>${text(d.photo.caption)}</figcaption></figure>` +
      `<div class="abx-t"><div class="abx-ti"><h2 id="abx-h" tabindex="-1">About</h2><div class="abx-body" id="abx-body">${d.about.map((p) => `<p class="abx-p">${text(p)}</p>`).join('')}</div>` +
      '<button class="abx-btn" id="abx-btn" type="button" aria-expanded="false" aria-controls="abx-body">read more</button></div></div></div>',
    CID.about,
  );
}

/** One terminal output line, with the same spans shell.ts makes for a typed command. */
const termLine = (line: Line) =>
  `<div>${line.map((g) => (g.k === 'glyph' ? `<span class="dim" aria-hidden="true">${text(g.t)}</span>` : `<span${g.k === 'plain' ? '' : ` class="${g.k}"`}>${text(g.t)}</span>`)).join('')}</div>`;

/** Goes inside the terminal's output box: the `ls skills` listing (readable without JS) and the data for the script. */
export function renderSkills(d: SkillsData): string {
  const groups = d.groups.map((g) => ({ folder: g.folder, items: g.items }));
  const ls = run('ls skills', groups);
  return `${ls.clear ? '' : ls.lines.map(termLine).join('')}<script type="application/json" id="skills-data">${json(groups)}</script>`;
}

export function renderHandles(d: HandlesData): string {
  const hs = d.handles.filter((h) => safeHandle(h.href)).map((h) => ({ label: h.label, display: h.display, href: h.href }));
  const li = (h: (typeof hs)[number]) =>
    `<li><a href="${attr(h.href)}" rel="noopener"${/^mailto:/i.test(h.href) ? '' : ' target="_blank"'}>${text(h.label)}: ${text(h.display)}</a></li>`;
  return `<ul class="contact-list">${hs.map(li).join('')}</ul><script type="application/json" id="contact-data">${json(hs)}</script>`;
}

// ---------- projects ----------
/**
 * One project's pieces, independent of its position. Projects that are not edited are cut out of the static page
 * (readProjects), so the Function needs no copy of the repo content. tab and tpl are '' without a case study.
 */
export type ProjectPieces = { slug: string; card: string; tab: string; row: string; tpl: string };

const LIMIT = 3; // cards shown before "show more projects"
/** The first number span of a card, tab or row. Text and attributes cannot fake it: their quotes are escaped. */
const NUM = /(<span class="pk"[^>]*>)[^<]*(<\/span>)/;
const C = CID.projects;
const CARD = '<article class="pcard" data-slug="';
const EXTRA = ' hidden data-extra';
const PROSE = `<div class="pprose" ${C}>`;
const tabStart = (slug: string) => `<button class="ptab" type="button" role="tab" aria-selected="false" aria-controls="ppanel" data-slug="${slug}"`;
const rowStart = (slug: string) => `<button class="prow" type="button" data-slug="${slug}"`;
const tplStart = (slug: string) => `<template data-panel="${slug}" ${C}>`;

const ARROW = '<span aria-hidden="true">↗</span>';
function links(p: ProjectData): string {
  const ls = ([[p.repo, 'GitHub repo'], [p.report, 'Report'], [p.presentation, 'Presentation'], [p.demo, 'Demo video'], [p.live, 'Live site']] as const).filter(([href]) => safeLink(href));
  return ls.length ? `<div class="plinks">${ls.map(([href, label]) => `<a href="${attr(href!)}" target="_blank" rel="noopener noreferrer">${label} ${ARROW}</a>`).join('')}</div>` : '';
}

/** `body` is trusted case-study HTML (Astro's at build time, sanitised and checked at save time otherwise); '' = none. */
export function renderProject(slug: string, p: ProjectData, body: string): ProjectPieces {
  const panel = body.trim() !== '';
  const ls = links(p);
  const gal = p.gallery.filter((g) => safeLink(g.src));
  const s = (html: string) => scoped(html, C);
  const more = (controls: string, arrow: string) =>
    `<button class="pexp" type="button" aria-expanded="false" aria-controls="${controls}"${panel ? ` data-slug="${slug}"` : ''}><span class="lbl">show more</span> <span class="arrow" aria-hidden="true">${arrow}</span></button>`;
  const detail = !panel && (ls !== '' || gal.length > 0 || p.highlights.length > 0);
  const inner =
    `<div class="ptop"><span class="pk">${text(p.num)}</span><span class="pm">${text(p.meta)}</span></div><h3>${text(p.title)}</h3><p class="psum">${text(p.summary)}</p>` +
    `<div class="pfoot"><div class="pres">${text(p.result)}</div><div class="tags">${text(p.tags.join(' · '))}</div>${panel ? more('ppanel', '→') : detail ? more(`pd-${slug}`, '↓') : ''}</div>` +
    (detail
      ? `<div class="pdetail" id="pd-${slug}" role="region" aria-label="${attr(p.title)} details" inert><div class="pdin">` +
        (gal.length ? `<div class="pgal">${gal.map((g) => `<button type="button" class="fzoom" aria-label="Enlarge image: ${attr(g.alt)}"><img src="${attr(g.src)}" alt="${attr(g.alt)}" width="${Number(g.width)}" height="${Number(g.height)}" loading="lazy" decoding="async"></button>`).join('')}</div>` : '') +
        (p.highlights.length ? `<ul class="phl">${p.highlights.map((h) => `<li>${text(h)}</li>`).join('')}</ul>` : '') +
        `${ls}</div></div>`
      : '');
  return {
    slug,
    card: ` ${C}>${s(inner)}`,
    tab: panel ? s(`${tabStart(slug)} data-title="${attr(p.title)}" data-meta="${attr(p.meta)}"><span class="pk">${text(p.num)}</span> ${text(p.title)}</button>`) : '',
    row: s(`${rowStart(slug)}${panel ? ' data-panel' : ''}><span class="pk">${text(p.num)}</span><span class="prt">${text(p.title)}</span></button>`),
    tpl: panel ? `${tplStart(slug)}${s(`<p class="pres">${text(p.result)}</p>${ls}`)}${PROSE}${body}</div></template>` : '',
  };
}

const STAGE_HEAD =
  '<div id="pstage" class="pstage" hidden><div class="prows" id="prows-pre" role="group" aria-label="other projects"></div>' +
  '<section id="ppanel" class="ppanel" role="region" aria-label="Case study"><div class="pframe" aria-hidden="true"></div><div class="pinner"><header class="phd"><div class="phl2"><p id="pmeta" class="pmeta"></p><h3 id="ptitle" tabindex="-1"></h3></div>' +
  '<button class="pclose" type="button">close <span aria-hidden="true">✕</span></button></header><div class="pbody" id="ppbody" tabindex="0"></div></div></section>' +
  '<div class="prail"><p id="prail-label" class="prl">other projects</p><div class="ptabs" role="tablist" aria-orientation="vertical" aria-labelledby="prail-label">';

/** Everything inside <section id="projects">, in the given order. */
export function assembleProjects(ps: ProjectPieces[]): string {
  const s = (html: string) => scoped(html, C);
  // Numbers follow the position (01, 02, ...): whatever number a piece was rendered with is replaced.
  const at = (html: string, i: number) => html.replace(NUM, (_m, a: string, b: string) => `${a}${String(i + 1).padStart(2, '0')}${b}`);
  const cards = ps.map((p, i) => `${CARD}${p.slug}"${i >= LIMIT ? EXTRA : ''}${at(p.card, i)}</article>`).join('');
  const tabs = ps.map((p, i) => at(p.tab, i)).join('');
  const stage = tabs ? `${s(STAGE_HEAD)}${tabs}</div></div>${s('<div class="prows" id="prows-post" role="group" aria-label="more projects">')}${ps.map((p, i) => at(p.row, i)).join('')}</div></div>${s('<p class="sr-only" id="pstatus" aria-live="polite"></p>')}` : '';
  const more = ps.length > LIMIT ? s('<button class="morebtn" id="pmore-toggle" type="button" aria-expanded="false" aria-controls="pgrid"><span class="lbl">show more projects</span> <span class="arrow" aria-hidden="true">↓</span></button>') : '';
  return (
    `${s('<div class="pwrap"><h2>Projects</h2><div class="pgrid" id="pgrid">')}${cards}</div>${stage}${more}` +
    `${s('<a class="pall" href="https://github.com/thezanyshowpian" target="_blank" rel="noopener noreferrer">all repos on GitHub →</a>')}</div>` +
    (tabs ? `${s('<div id="ptpl" hidden>')}${ps.map((p) => p.tpl).join('')}</div>` : '')
  );
}

const between = (s: string, start: string, end: string, from = 0): string => {
  const a = s.indexOf(start, from);
  if (a < 0) return '';
  const b = s.indexOf(end, a);
  return b < 0 ? '' : s.slice(a, b + end.length);
};

/** Inverse of assembleProjects for a rendered region. Throws when the result would not rebuild the same bytes. */
export function readProjects(html: string): ProjectPieces[] {
  const out: ProjectPieces[] = [];
  for (let at = html.indexOf(CARD); at >= 0; at = html.indexOf(CARD, at + 1)) {
    const a = at + CARD.length;
    const q = html.indexOf('"', a);
    const end = html.indexOf('</article>', q);
    const slug = html.slice(a, q);
    let card = html.slice(q + 1, end);
    if (card.startsWith(EXTRA)) card = card.slice(EXTRA.length);
    out.push({ slug, card, tab: between(html, tabStart(slug), '</button>'), row: between(html, rowStart(slug), '</button>'), tpl: between(html, tplStart(slug), '</template>') });
  }
  // Without any case study the page has no rows either (row = ''); they only show next to an open panel.
  if (assembleProjects(out) !== html) throw new Error('projects region not recognised');
  return out;
}

/** The case-study HTML inside a project's template ('' = none). */
export function bodyOf(p: ProjectPieces): string {
  const a = p.tpl.indexOf(PROSE);
  return a < 0 ? '' : p.tpl.slice(a + PROSE.length, p.tpl.length - '</div></template>'.length);
}

// ---------- splice ----------
export type Override =
  | { kind: 'subtitle'; data: SubtitleData }
  | { kind: 'about'; data: AboutData }
  | { kind: 'handles'; data: HandlesData }
  | { kind: 'skills'; data: SkillsData }
  | { kind: 'order'; data: OrderData }
  /** html null = keep the case study of the static page. */
  | { kind: 'project'; slug: string; data: ProjectData & ProjectFlags; html: string | null };

const META = ['<meta name="description" content="', '<meta property="og:description" content="', '<meta name="twitter:description" content="'];

/** The static page with the edited regions replaced. All positions come from the static page, so edited text is never searched. */
export function spliceHome(page: string, overrides: Override[]): string {
  const cuts: [from: number, to: number, html: string][] = [];
  const find = (r: Region): [number, number] => {
    const a = page.indexOf(open(r));
    const b = page.indexOf(close(r), a);
    if (a < 0 || b < 0) throw new Error(`region ${r} not found`);
    return [a + open(r).length, b];
  };
  const put = (r: Region, html: string) => cuts.push([...find(r), html]);
  const projects = overrides.filter((o) => o.kind === 'project');
  const order = overrides.find((o) => o.kind === 'order');

  for (const o of overrides) {
    if (o.kind === 'subtitle') {
      put('subtitle', renderSubtitle(o.data));
      for (const m of META) {
        const a = page.indexOf(m);
        if (a < 0) throw new Error('description meta not found');
        cuts.push([a + m.length, page.indexOf('"', a + m.length), attr(o.data.subtitle)]);
      }
    } else if (o.kind === 'about') {
      const [a, b] = find('about');
      const src = /<img src="([^"]*)"/.exec(page.slice(a, b))?.[1];
      if (src === undefined) throw new Error('photo not found');
      put('about', renderAbout(o.data, src.replace(/&quot;/g, '"').replace(/&amp;/g, '&')));
    } else if (o.kind === 'handles') put('handles', renderHandles(o.data));
    else if (o.kind === 'skills') put('skills', renderSkills(o.data));
  }

  if (projects.length || order) {
    let ps = readProjects(page.slice(...find('projects')));
    const inRepo = new Set(ps.map((p) => p.slug));
    // An edited project that is no longer in the repo is ignored (removing its file removes it from the site), unless it
    // was created in the admin.
    ps = ps.flatMap((p) => {
      const o = projects.find((x) => x.slug === p.slug);
      return !o ? [p] : o.data.hidden ? [] : [renderProject(p.slug, o.data, o.html ?? bodyOf(p))];
    });
    const added = projects.filter((o) => o.data.added && !o.data.hidden && !inRepo.has(o.slug)).sort((x, y) => x.data.added! - y.data.added!);
    ps.push(...added.map((o) => renderProject(o.slug, o.data, o.html ?? '')));
    if (order) {
      // listed projects first, in that order; projects added later keep their place at the end
      const rank = new Map(order.data.slugs.map((s, i) => [s, i]));
      ps = ps.map((p, i) => ({ p, k: rank.get(p.slug) ?? 1000 + i })).sort((x, y) => x.k - y.k).map((x) => x.p);
    }
    put('projects', assembleProjects(ps));
  }

  cuts.sort((x, y) => x[0] - y[0]);
  let out = '';
  let at = 0;
  for (const [a, b, html] of cuts) {
    out += page.slice(at, a) + html;
    at = b;
  }
  return out + page.slice(at);
}
