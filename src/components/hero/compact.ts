// Phone hero geometry (<760px): same node roles/groups as layout.ts, stacked top to bottom. Pure data, no DOM.
import { candidates } from './model.ts';
import type { Cand } from './model.ts';
import { otherMass } from './layout.ts';
import type { NodeSpec } from './layout.ts';

export const CW = 340;
const RH = 30;
const AP = 16;
const AX = 190;
const yB = (n: number) => 46 + n * RH;
const yC = (n: number) => yB(n) + 92;
export const svgHeightC = (n: number): number => yC(n) + 20 + 9 * 24 + 18;

const curve = (x1: number, y1: number, x2: number, y2: number): string => `M${x1},${y1} C${x1},${y2} ${x2 + 12},${y2} ${x2},${y2}`;

export function layoutC(toks: string[], cands?: Cand[], nMax = toks.length): { H: number; nodes: NodeSpec[] } {
  const N = toks.length;
  const H = svgHeightC(nMax);
  const nodes: NodeSpec[] = [];
  const push = (n: NodeSpec) => { nodes.push(n); };
  const T = (x: number, y: number, text: string, cls: string, extra: Record<string, string | number> = {}, role?: NodeSpec['role'], k?: number) =>
    push({ tag: 'text', attrs: { x, y, class: cls, ...extra }, text, role, k });
  const rib = (group: NodeSpec['group'], d: string, cls: string, w: number, row: number) =>
    push({ tag: 'path', attrs: { d, class: `rib ${cls}`, 'stroke-width': w, pathLength: 1 }, group, row });
  const mid = { 'text-anchor': 'middle' };

  T(40, 16, 'tokens', 'ttl f-text3', mid);
  T(99, 16, 'embed', 'ttl f-text3', mid);
  T(158, 16, 'Q K V', 'ttl f-text3', mid);
  T(AX + (7 * AP) / 2, 16, 'Attention', 'ttl f-text3', mid);
  const qx = { q: 134, k: 150, v: 166 };
  toks.forEach((t, i) => {
    const y = 36 + i * RH;
    T(78, y + 5, t, 'lbl', { 'text-anchor': 'end', tabindex: i === 0 ? '0' : '-1', role: 'button', 'aria-label': `token ${i + 1}: ${t}, show its attention` });
    nodes[nodes.length - 1].group = 'tok';
    nodes[nodes.length - 1].row = i;
    push({ tag: 'rect', attrs: { x: 84, y: y - 12, width: 26, height: 24, rx: 3, class: 'blk f-panel2 c-line2' }, group: 'emb', row: i });
    for (let k = 0; k < 4; k++) push({ tag: 'circle', attrs: { cx: 90 + k * 5, cy: y, r: 1.3, class: 'f-dim' } });
    rib('emb', `M110,${y} L134,${y}`, 'c-text3', 14, i);
    (['q', 'k', 'v'] as const).forEach(c => {
      push({ tag: 'rect', attrs: { x: qx[c], y: y - 12, width: 13, height: 24, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: `blk f-${c} c-${c}` }, group: 'qkv', row: i });
      T(qx[c] + 6.5, y + 3.5, c.toUpperCase(), `mini f-${c}`, mid);
      push({ tag: 'line', attrs: { x1: qx[c], y1: y + 14, x2: qx[c] + 13, y2: y + 14, 'stroke-width': 2, pathLength: 1, class: `c-${c}` }, group: c, row: i });
    });
    for (let j = 0; j < N; j++) {
      const on = j <= i;
      push({ tag: 'circle', attrs: { cx: AX + j * AP, cy: y, r: 6, class: on ? 'dot f-o' : 'dot c-line2', 'fill-opacity': on ? 0.12 : 0, ...(on ? {} : { fill: 'none' }) }, role: 'dot', row: i, i, j });
    }
  });

  const b = yB(nMax);
  const P = Math.min(40, (CW - 60) / Math.max(1, nMax - 1));
  T(CW / 2, b - 6, 'Out + feed-forward (MLP)', 'ttl f-o', mid);
  toks.forEach((_, i) => {
    const x = 30 + i * P;
    rib('out', `M${x},${b + 4} L${x},${b + 16}`, 'c-o', 5, i);
    push({ tag: 'line', attrs: { x1: x - 6, y1: b + 18, x2: x + 6, y2: b + 18, 'stroke-width': 2, pathLength: 1, class: 'c-o' }, group: 'out', row: i });
    rib('mlp', `M${x},${b + 20} L${x},${b + 28}`, 'c-o', 5, i);
    push({ tag: 'rect', attrs: { x: x - 7, y: b + 28, width: 14, height: 14, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: 'blk f-o c-o' }, group: 'mlp', row: i });
    rib('mlp', `M${x},${b + 42} L${x},${b + 52}`, 'c-o', 10, i);
    push({ tag: 'rect', attrs: { x: x - 7, y: b + 52, width: 14, height: 14, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: 'blk f-o c-o' }, group: 'mlp', row: i });
  });

  const c0 = yC(nMax);
  const ly = (k: number) => c0 + 20 + k * 24;
  const cand = cands && cands.length ? cands.slice(0, 9) : candidates(toks);
  T(14, c0 - 6, 'Softmax: next-token probabilities', 'ttl f-trace');
  for (let k = 0; k < 9; k++) {
    const c = cand[k];
    push({ tag: 'path', attrs: { d: curve(300, c0 - 4, 268, ly(k)), class: 'rib c-trace', 'stroke-width': Math.max(1, 8 - k), pathLength: 1 }, role: 'logit', k });
    T(14, ly(k) + 5, c ? c[0] : '', c ? 'lbl cand f-muted idle' : 'lbl cand f-muted', { style: 'font-size:14px' }, 'cand', k);
    push({ tag: 'rect', attrs: { x: 104, y: ly(k) - 3, width: 90, height: 6, rx: 3, class: c ? 'bar f-trace idle' : 'bar f-trace', ...(c ? { style: `transform:scaleX(${Math.max(0.002, c[1])})` } : {}) }, role: 'bar', k });
    T(202, ly(k) + 4, c ? (c[1] * 100).toFixed(1) + '%' : '', 'mini', {}, 'pct', k);
  }
  const oy = ly(9), om = otherMass(cand);
  T(14, oy + 5, 'other', 'olab f-muted', { style: 'font-size:14px' }, 'olabel');
  push({ tag: 'rect', attrs: { x: 104, y: oy - 3, width: 90, height: 6, rx: 3, class: 'bar obar f-muted', style: `transform:scaleX(${Math.max(0.002, om)})` }, role: 'obar' });
  T(202, oy + 4, (om * 100).toFixed(1) + '%', 'mini', {}, 'opct');

  // build-in delay, top to bottom
  for (const n of nodes) {
    const a = n.attrs;
    const y = Number(a.y ?? a.cy ?? a.y1 ?? /M\s*-?[\d.]+,(-?[\d.]+)/.exec(String(a.d ?? ''))?.[1] ?? 0);
    const d = `--d:${(Math.max(0, y) / H * 2.2).toFixed(1)}s`;
    a.style = a.style !== undefined ? `${a.style};${d}` : d;
  }
  return { H, nodes };
}
