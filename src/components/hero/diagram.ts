// Hero diagram DOM (spec 6.1, 6.3, 6.4, 11). No timers, no style reads, text via textContent only.
import { ariaText, layout, otherMass } from './layout.ts';
import type { NodeSpec } from './layout.ts';
import { attnMatrix } from './model.ts';
import type { Cand } from './model.ts';

export interface Handle {
  rows: number;
  groups: Record<string, Element[]>;
  dots: SVGCircleElement[][];
  cands: SVGTextElement[];
  bars: SVGRectElement[];
  pcts: SVGTextElement[];
  logitPaths: SVGPathElement[];
  labels: SVGTextElement[];
  other: { label?: SVGTextElement; bar?: SVGRectElement; pct?: SVGTextElement };
}

const NS = 'http://www.w3.org/2000/svg';
const GROUPS = ['tok', 'emb', 'qkv', 'q', 'k', 'v', 'out', 'mlp'];

// SSR string; build() creates the identical node tree below.
export const GLOW_DEFS = (id = 'hero-glow'): string =>
  '<defs><filter id="' + id + '" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.6" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>';

function glowDefs(id: string): SVGElement {
  const mk = (tag: string, attrs: Record<string, string>, parent?: Element): SVGElement => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };
  const defs = mk('defs', {});
  const f = mk('filter', { id, x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
  mk('feGaussianBlur', { stdDeviation: '2.6', result: 'b' }, f);
  const m = mk('feMerge', {}, f);
  mk('feMergeNode', { in: 'b' }, m);
  mk('feMergeNode', { in: 'SourceGraphic' }, m);
  return defs;
}

function mkNode(n: NodeSpec): SVGElement {
  const e = document.createElementNS(NS, n.tag) as SVGElement;
  for (const k of Object.keys(n.attrs)) e.setAttribute(k, String(n.attrs[k]));
  if (n.group !== undefined) e.setAttribute('data-g', n.group);
  if (n.row !== undefined) e.setAttribute('data-row', String(n.row));
  if (n.role !== undefined) e.setAttribute('data-role', n.role);
  if (n.k !== undefined) e.setAttribute('data-k', String(n.k));
  if (n.i !== undefined) e.setAttribute('data-i', String(n.i));
  if (n.j !== undefined) e.setAttribute('data-j', String(n.j));
  if (n.text !== undefined) e.textContent = n.text;
  return e;
}

// Travelling-light overlays: a clone of each path/line, same classes (colour), no data-*.
function overlays(svg: SVGSVGElement): void {
  if (svg.querySelector('.flow')) return;
  svg.querySelectorAll('path,line').forEach(p => {
    const c = p.cloneNode() as Element;
    for (const a of ['data-g', 'data-row', 'data-role', 'data-k', 'data-i', 'data-j', 'tabindex', 'style']) c.removeAttribute(a);
    c.classList.add('flow');
    p.after(c);
  });
}

function light(e: Element, on: boolean): void {
  const o = e.nextElementSibling;
  if (o && o.classList.contains('flow')) {
    o.classList.toggle('on', on);
    e.classList.toggle('lit', on);
  } else if (!/^(path|line)$/.test(e.tagName)) e.classList.toggle('on', on);
}

function index(svg: SVGSVGElement, toks: string[]): Handle {
  const G: Handle = { rows: toks.length, groups: {}, dots: [], cands: [], bars: [], pcts: [], logitPaths: [], labels: [], other: {} };
  for (const g of GROUPS) G.groups[g] = [];
  svg.querySelectorAll<SVGElement>('[data-g],[data-role]').forEach(e => {
    const g = e.dataset.g;
    if (g) (G.groups[g] ||= []).push(e);
    const k = Number(e.dataset.k);
    switch (e.dataset.role) {
      case 'dot': (G.dots[Number(e.dataset.i)] ||= [])[Number(e.dataset.j)] = e as unknown as SVGCircleElement; break;
      case 'cand': G.cands[k] = e as unknown as SVGTextElement; break;
      case 'bar': G.bars[k] = e as unknown as SVGRectElement; break;
      case 'pct': G.pcts[k] = e as unknown as SVGTextElement; break;
      case 'olabel': G.other.label = e as unknown as SVGTextElement; break;
      case 'obar': G.other.bar = e as unknown as SVGRectElement; break;
      case 'opct': G.other.pct = e as unknown as SVGTextElement; break;
      case 'logit': G.logitPaths[k] = e as unknown as SVGPathElement; break;
    }
  });
  G.labels = G.groups.tok as SVGTextElement[];
  return G;
}

export type Lay = (toks: string[]) => { nodes: NodeSpec[] };

export function build(svg: SVGSVGElement, toks: string[], lay: Lay = layout): Handle {
  const frag = document.createDocumentFragment();
  frag.appendChild(glowDefs(svg.classList.contains('cp') ? 'hero-glow-c' : 'hero-glow'));
  for (const n of lay(toks).nodes) frag.appendChild(mkNode(n));
  svg.replaceChildren(frag);
  overlays(svg);
  return index(svg, toks);
}

export function adopt(svg: SVGSVGElement, toks: string[]): Handle {
  overlays(svg);
  return index(svg, toks);
}

export function glow(G: Handle, groups: string[]): void {
  for (const g of Object.keys(G.groups)) {
    const on = groups.includes(g);
    for (const e of G.groups[g]) light(e, on);
  }
}

export function hlRow(svg: SVGSVGElement, i: number, on: boolean): void {
  svg.querySelectorAll(`[data-row="${i}"]`).forEach(e => e.classList.toggle('hl', on));
}

export function setDots(G: Handle, toks: string[], head: number): void {
  const A = attnMatrix(toks, head);
  for (let i = 0; i < G.rows && i < A.length; i++) {
    A[i].forEach((w, j) => G.dots[i]?.[j]?.setAttribute('fill-opacity', (.15 + w * .85).toFixed(2)));
  }
}

export function showLogits(G: Handle, c: Cand[]): void {
  for (let k = 0; k < G.cands.length; k++) {
    const e = c[k];
    G.cands[k].classList.toggle('idle', false);
    G.bars[k].classList.toggle('idle', false);
    G.cands[k].textContent = e ? e[0] : '';
    G.pcts[k].textContent = e ? (e[1] * 100).toFixed(2) + '%' : '';
    const lp = G.logitPaths[k], sw = String(e ? Math.max(1, e[1] * 24) : 1);
    light(lp, !!e && e[1] > 0.02);
    lp.setAttribute('stroke-width', sw);
    lp.nextElementSibling?.setAttribute('stroke-width', sw);
  }
  if (G.other.pct) G.other.pct.textContent = (otherMass(c) * 100).toFixed(2) + '%';
}

export function growBars(G: Handle, c: Cand[]): void {
  G.bars.forEach((b, k) => { b.style.transform = `scaleX(${c[k] ? Math.max(.002, c[k][1]) : 0})`; });
  if (G.other.bar) G.other.bar.style.transform = `scaleX(${Math.max(.002, otherMass(c))})`;
}

export function pickTop(G: Handle): void {
  G.cands[0]?.classList.add('pick');
}

export function focusTok(svg: SVGSVGElement, G: Handle, toks: string[], i: number, head: number): void {
  svg.classList.add('focus');
  svg.querySelectorAll(`[data-row="${i}"]`).forEach(e => { if (!e.classList.contains('dot')) e.classList.add('hl'); });
  const w = attnMatrix(toks, head)[i];
  if (!w) return;
  const m = Math.max(...w);
  const mark = (arr: Element[], base: number, span: number) => arr.forEach(e => {
    const j = Number(e.getAttribute('data-row'));
    if (j <= i) {
      e.classList.add('hl');
      (e as SVGElement).style.setProperty('stroke-opacity', (base + span * w[j] / m).toFixed(2), 'important');
    }
  });
  mark(G.groups.k, .15, .85);
  mark(G.groups.v, .1, .8);
  G.dots[i]?.forEach((d, j) => {
    if (j <= i) {
      d.setAttribute('fill-opacity', (.2 + .8 * w[j] / m).toFixed(2));
      d.classList.add('dhl');
    }
  });
}

export function unfocus(svg: SVGSVGElement): void {
  svg.classList.remove('focus');
  svg.querySelectorAll<SVGElement>('.hl,.dhl').forEach(e => {
    e.classList.remove('hl', 'dhl');
    e.style.removeProperty('stroke-opacity');
  });
}

export function setAria(svg: SVGSVGElement, toks: string[], c: Cand[]): void {
  svg.setAttribute('aria-label', ariaText(toks, c));
}
