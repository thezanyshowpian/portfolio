// Compact hero geometry (phones and up to 980px): same node roles/groups as layout.ts, one top-to-bottom flow.
// Tokens are columns; every stage is a horizontal band below the previous one, joined by per-column ribbons:
// tokens -> embed -> Q K V -> attention (row i = query i, column j = key j) -> out -> MLP -> softmax.
// The height is a constant (no rows reserved for tokens that are not generated yet), so the viewBox never changes.
import { candidates } from './model.ts';
import type { Cand } from './model.ts';
import { otherMass } from './layout.ts';
import type { NodeSpec } from './layout.ts';
import type { Handle } from './diagram.ts';

export const CW = 340;
/** Candidate rows on the phone (top-k shown; "other" carries the rest of the mass). */
export const NC = 5;
const GUT = 44; // left gutter for the stage names
const PXM = 74; // max column pitch; columns are right-aligned so the last token always sits above the softmax fan
const AT = 112, AH = 120; // attention band
const MB = 296; // MLP bottom = softmax fan origin
const SY = 338, SP = 22; // softmax first row, row pitch
const EX = 258; // fan end x (right of the percentages)
const ly = (k: number) => SY + k * SP;
const H = ly(NC) + 14;
export const svgHeightC = (_n?: number): number => H;
/** Phone viewBox: constant, identical in SSR (Hero.astro) and every JS rebuild. */
export const VB = `0 0 ${CW} ${H}`;

const curve = (x1: number, y1: number, x2: number, y2: number): string => `M${x1},${y1} C${x1},${y2} ${x2 + 12},${y2} ${x2},${y2}`;
const r1 = (v: number) => Math.round(v * 10) / 10;

export function layoutC(toks: string[], cands?: Cand[], _nMax?: number): { H: number; nodes: NodeSpec[] } {
  const N = Math.max(1, toks.length);
  const PX = Math.min(PXM, (CW - GUT - 4) / N);
  const cx = (i: number) => r1(CW - 4 - (N - i - 0.5) * PX);
  const RP = Math.min(28, AH / N);
  const ry = (i: number) => r1(AT + (AH - (N - 1) * RP) / 2 + i * RP);
  const dr = Math.min(6, RP / 2 - 1.2);
  const nodes: NodeSpec[] = [];
  const push = (n: NodeSpec) => { nodes.push(n); };
  const T = (x: number, y: number, text: string, cls: string, extra: Record<string, string | number> = {}, role?: NodeSpec['role'], k?: number) =>
    push({ tag: 'text', attrs: { x, y, class: cls, ...extra }, text, role, k });
  const rib = (group: NodeSpec['group'], x: number, y1: number, y2: number, cls: string, w: number, row: number) =>
    push({ tag: 'path', attrs: { d: `M${x},${y1} L${x},${y2}`, class: `rib ${cls}`, 'stroke-width': w, pathLength: 1 }, group, row });
  const mid = { 'text-anchor': 'middle' };

  // stage names (left gutter)
  T(4, 30, 'tokens', 'ttl f-text3');
  T(4, 62, 'embed', 'ttl f-text3');
  T(4, 93, 'Q K V', 'ttl f-text3');
  T(14, AT + AH / 2, 'Attention', 'ttl f-text3', { ...mid, transform: `rotate(-90 14 ${AT + AH / 2})` });
  T(4, 254, 'out', 'ttl f-o');
  T(4, 285, 'MLP', 'ttl f-o');

  // token labels: one line, or two staggered lines when a word is wider than its column
  const wd = (t: string) => t.length * 7.4;
  const stag = N > 1 && toks.some(t => wd(t) > PX - 6);
  toks.forEach((t, i) => {
    const x = cx(i);
    const hw = Math.min((stag ? 2 * PX : PX) / 2 - 3, x - GUT + 2, CW - 2 - x);
    const fit: Record<string, string | number> = wd(t) > 2 * hw ? { textLength: r1(2 * hw), lengthAdjust: 'spacingAndGlyphs' } : {};
    push({
      tag: 'text',
      attrs: { x, y: stag ? (i % 2 ? 35 : 18) : 26, class: 'lbl', ...mid, ...fit, tabindex: i === 0 ? '0' : '-1', role: 'button', 'aria-label': `token ${i + 1}: ${t}, show its attention` },
      text: t, group: 'tok', row: i,
    });
  });

  // per-column ribbons first (drawn under the blocks and dots)
  toks.forEach((_, i) => {
    const x = cx(i);
    rib('emb', x, 41, 48, 'c-text3', 8, i);
    rib('emb', x, 68, 78, 'c-text3', 12, i);
    rib('qkv', x, 103, ry(i), 'c-text3', 6, i); // K/V stream enters attention at its own row
    rib('out', x, ry(i), 248, 'c-o', 5, i); // attention output of row i flows down column i
    rib('mlp', x, 252, 260, 'c-o', 5, i);
    rib('mlp', x, 274, 282, 'c-o', 10, i);
  });

  toks.forEach((_, i) => {
    const x = cx(i);
    push({ tag: 'rect', attrs: { x: x - 13, y: 48, width: 26, height: 20, rx: 3, class: 'blk f-panel2 c-line2' }, group: 'emb', row: i });
    for (let k = 0; k < 4; k++) push({ tag: 'circle', attrs: { cx: r1(x - 7.5 + k * 5), cy: 58, r: 1.3, class: 'f-dim' } });
    (['q', 'k', 'v'] as const).forEach((c, m) => {
      const qx = r1(x - 14.5 + m * 10);
      push({ tag: 'rect', attrs: { x: qx, y: 78, width: 9, height: 20, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: `blk f-${c} c-${c}` }, group: 'qkv', row: i });
      T(r1(qx + 4.5), 91.5, c.toUpperCase(), `mini f-${c}`, mid);
      push({ tag: 'line', attrs: { x1: qx, y1: 101, x2: r1(qx + 9), y2: 101, 'stroke-width': 2, pathLength: 1, class: `c-${c}` }, group: c, row: i });
    });
    push({ tag: 'line', attrs: { x1: x - 6, y1: 250, x2: x + 6, y2: 250, 'stroke-width': 2, pathLength: 1, class: 'c-o' }, group: 'out', row: i });
    push({ tag: 'rect', attrs: { x: x - 7, y: 260, width: 14, height: 14, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: 'blk f-o c-o' }, group: 'mlp', row: i });
    push({ tag: 'rect', attrs: { x: x - 7, y: 282, width: 14, height: 14, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: 'blk f-o c-o' }, group: 'mlp', row: i });
  });

  // attention dots: row i (query) x column j (key), causal
  toks.forEach((_, i) => {
    for (let j = 0; j < toks.length; j++) {
      const on = j <= i;
      push({ tag: 'circle', attrs: { cx: cx(j), cy: ry(i), r: r1(dr), class: on ? 'dot f-o' : 'dot c-line2', 'fill-opacity': on ? 0.12 : 0, ...(on ? {} : { fill: 'none' }) }, role: 'dot', row: i, i, j });
    }
  });

  // softmax: the last token's MLP output fans out to the top-k rows, then "other"
  const xL = cx(N - 1);
  const cand = (cands && cands.length ? cands : candidates(toks)).slice(0, NC);
  const n = cand.length;
  T(4, 318, 'Softmax: next-token probabilities', 'ttl f-trace');
  for (let k = 0; k < NC; k++) {
    const c = cand[k];
    push({ tag: 'path', attrs: { d: curve(xL, MB, EX, ly(k)), class: 'rib c-trace', 'stroke-width': Math.max(1, 8 - 1.5 * k), pathLength: 1, ...(k > n ? { visibility: 'hidden' } : {}) }, role: 'logit', k });
    T(8, ly(k) + 5, c ? c[0] : '', c ? 'lbl cand f-muted idle' : 'lbl cand f-muted', { style: 'font-size:14px' }, 'cand', k);
    push({ tag: 'rect', attrs: { x: 96, y: ly(k) - 3, width: 106, height: 6, rx: 3, class: c ? 'bar f-trace idle' : 'bar f-trace', ...(c ? { style: `transform:scaleX(${Math.max(0.002, c[1])})` } : {}) }, role: 'bar', k });
    T(210, ly(k) + 4, c ? (c[1] * 100).toFixed(1) + '%' : '', 'mini', {}, 'pct', k);
  }
  const oy = ly(n), om = otherMass(cand);
  T(8, oy + 5, 'other', 'olab f-muted', { style: 'font-size:14px' }, 'olabel');
  push({ tag: 'rect', attrs: { x: 96, y: oy - 3, width: 106, height: 6, rx: 3, class: 'bar obar f-muted', style: `transform:scaleX(${Math.max(0.002, om)})` }, role: 'obar' });
  T(210, oy + 4, (om * 100).toFixed(1) + '%', 'mini', {}, 'opct');

  // build-in delay, top to bottom
  for (const nd of nodes) {
    const a = nd.attrs;
    const y = Number(a.y ?? a.cy ?? a.y1 ?? /M\s*-?[\d.]+,(-?[\d.]+)/.exec(String(a.d ?? ''))?.[1] ?? 0);
    const d = `--d:${(Math.max(0, y) / H * 2.2).toFixed(1)}s`;
    a.style = a.style !== undefined ? `${a.style};${d}` : d;
  }
  return { H, nodes };
}

/** Phone: keep the top NC candidates (so "other" is the mass of everything not shown) and pack the
 *  "other" row directly under the last filled row (no empty band); fan paths past it are hidden. */
export function fitC(G: Handle, c: Cand[]): Cand[] {
  const cc = c.slice(0, NC);
  const n = cc.length, oy = ly(n);
  G.other.label?.setAttribute('y', String(oy + 5));
  G.other.bar?.setAttribute('y', String(oy - 3));
  G.other.pct?.setAttribute('y', String(oy + 4));
  G.logitPaths.forEach((p, k) => {
    const v = k > n ? 'hidden' : 'visible';
    p.setAttribute('visibility', v);
    p.nextElementSibling?.setAttribute('visibility', v);
  });
  return cc;
}
