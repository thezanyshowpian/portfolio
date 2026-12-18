// Hero diagram geometry (spec 6.1, v12 build() L308-359). Pure data, no DOM.
// Colours only via classes (c-* stroke, f-* fill); CSS lives in hero.css.
import { candidates } from './model.ts';
import type { Cand } from './model.ts';

export type NodeSpec = {
  tag: string;
  attrs: Record<string, string | number>;
  text?: string;
  group?: 'tok' | 'emb' | 'qkv' | 'q' | 'k' | 'v' | 'out' | 'mlp';
  row?: number;
  role?: 'cand' | 'bar' | 'pct' | 'logit' | 'dot' | 'olabel' | 'obar' | 'opct';
  k?: number;
  i?: number;
  j?: number;
};

const ROW_H = 44;
const TOP = 34;

function dims(n: number) {
  const L = n * 12;
  const kTop = 56;
  const qTop = kTop + L + 56;
  const vTop = qTop + L + 56;
  const mTop = qTop + L / 2 - n * 10;
  return { L, kTop, qTop, vTop, mTop };
}

export function svgHeight(n: number): number {
  const { vTop, L } = dims(n);
  return Math.max(TOP + n * ROW_H + 24, vTop + L + 30, 9 * 30 + 60);
}

const curve = (x1: number, y1: number, x2: number, y2: number): string => {
  const mx = (x1 + x2) / 2;
  return `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`;
};

// Mass not shown in the (up to 9) candidate rows.
export const otherMass = (c: Cand[]): number => {
  const o = 1 - c.slice(0, 9).reduce((a, e) => a + e[1], 0);
  return o > 1e-9 ? o : 0;
};

export function ariaText(toks: string[], c: Cand[]): string {
  const top = c[0];
  return `Transformer diagram for "${toks.join(' ')}". Most likely next token: "${top ? top[0] : ''}" (${top ? (top[1] * 100).toFixed(1) : '0.0'}%); other tokens ${(otherMass(c) * 100).toFixed(1)}%.`;
}

export function layout(toks: string[], cands?: Cand[]): { H: number; nodes: NodeSpec[] } {
  const N = toks.length;
  const H = svgHeight(N);
  const { kTop, qTop, vTop, mTop } = dims(N);
  const rowY = (i: number) => TOP + i * ROW_H + 16;
  const nodes: NodeSpec[] = [];
  const push = (n: NodeSpec) => { nodes.push(n); return n; };
  const qkvX = { q: 196, k: 212, v: 228 };
  const tops = { k: kTop, q: qTop, v: vTop };
  const names = { k: 'Key', q: 'Query', v: 'Value' };

  const rib = (group: NodeSpec['group'], d: string, cls: string, w: number, row: number) =>
    push({ tag: 'path', attrs: { d, class: `rib ${cls}`, 'stroke-width': w, pathLength: 1 }, group, row });

  // stacked heads panel
  for (let s = 3; s >= 1; s--) {
    push({ tag: 'rect', attrs: { x: 330 + s * 7, y: 12 + s * 7, width: 420, height: H - 32, rx: 10, class: 'f-bg c-line', 'stroke-dasharray': '2 4' } });
  }
  push({ tag: 'rect', attrs: { x: 330, y: 12, width: 420, height: H - 32, rx: 10, class: 'f-bg c-line', 'stroke-dasharray': '3 4' } });

  // labels, embeddings, qkv
  toks.forEach((t, i) => {
    const y = rowY(i);
    push({ tag: 'text', attrs: { x: 96, y: y + 5, 'text-anchor': 'end', class: 'lbl', tabindex: i === 0 ? '0' : '-1', role: 'button', 'aria-label': `token ${i + 1}: ${t}, show its attention` }, text: t, group: 'tok', row: i });
    push({ tag: 'rect', attrs: { x: 108, y: y - 15, width: 30, height: 30, rx: 3, class: 'blk f-panel2 c-line2' }, group: 'emb', row: i });
    for (let k = 0; k < 4; k++) push({ tag: 'circle', attrs: { cx: 114 + k * 6, cy: y, r: 1.4, class: 'f-dim' } });
    rib('emb', `M138,${y} L196,${y}`, 'c-text3', 22, i);
    (['q', 'k', 'v'] as const).forEach(c => {
      push({ tag: 'rect', attrs: { x: qkvX[c], y: y - 15, width: 13, height: 30, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: `blk f-${c} c-${c}` }, group: 'qkv', row: i });
      push({ tag: 'text', attrs: { x: qkvX[c] + 6.5, y: y + 4, 'text-anchor': 'middle', class: `mini f-${c}` }, text: c.toUpperCase() });
      rib(c, curve(qkvX[c] + 13, y, 404, tops[c] + i * 12), `c-${c}`, 5, i);
    });
  });

  // lists inside panel
  (['k', 'q', 'v'] as const).forEach(c => {
    push({ tag: 'text', attrs: { x: 420, y: tops[c] - 12, 'text-anchor': 'middle', class: `ttl f-${c}` }, text: names[c] });
    toks.forEach((t, i) => {
      const y = tops[c] + i * 12;
      push({ tag: 'text', attrs: { x: 398, y: y + 3, 'text-anchor': 'end', class: 'mini' }, text: t });
      push({ tag: 'line', attrs: { x1: 404, y1: y, x2: 416, y2: y, 'stroke-width': 2, pathLength: 1, class: `c-${c}` }, group: c, row: i });
    });
  });

  // attention matrix
  const mx = (j: number) => 480 + j * 22;
  const my = (i: number) => mTop + i * 22;
  toks.forEach((_, j) => push({ tag: 'path', attrs: { d: `M416,${kTop + j * 12} H${mx(j)} V${my(0) - 10}`, class: 'wire c-k', pathLength: 1 }, group: 'k', row: j }));
  toks.forEach((_, i) => push({ tag: 'path', attrs: { d: curve(416, qTop + i * 12, mx(0) - 10, my(i)), class: 'wire c-q', pathLength: 1 }, group: 'q', row: i }));
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const on = j <= i;
      push({ tag: 'circle', attrs: { cx: mx(j), cy: my(i), r: 7.5, class: on ? 'dot f-o' : 'dot c-line2', 'fill-opacity': on ? 0.12 : 0, ...(on ? {} : { fill: 'none' }) }, role: 'dot', row: i, i, j });
    }
  }
  push({ tag: 'text', attrs: { x: mx(0) + (N - 1) * 11, y: my(N - 1) + 30, 'text-anchor': 'middle', class: 'ttl f-text3' }, text: 'Attention' });

  // out + mlp
  const ox = 790;
  push({ tag: 'text', attrs: { x: ox, y: qTop - 12, 'text-anchor': 'middle', class: 'ttl f-o' }, text: 'Out' });
  toks.forEach((_, i) => {
    const y = qTop + i * 12;
    const ry = rowY(i);
    push({ tag: 'line', attrs: { x1: ox - 6, y1: y, x2: ox + 6, y2: y, 'stroke-width': 2, pathLength: 1, class: 'c-o' }, group: 'out', row: i });
    rib('out', curve(mx(N - 1) + 10, my(i), ox - 6, y), 'c-o', 4, i);
    rib('out', curve(416, vTop + i * 12, ox - 6, y), 'c-v', 4, i);
    rib('mlp', curve(ox + 6, y, 868, ry), 'c-o', 6, i);
    push({ tag: 'rect', attrs: { x: 868, y: ry - 15, width: 14, height: 30, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: 'blk f-o c-o' }, group: 'mlp', row: i });
    rib('mlp', `M882,${ry} L916,${ry}`, 'c-o', 18, i);
    push({ tag: 'rect', attrs: { x: 916, y: ry - 15, width: 14, height: 30, rx: 2, 'fill-opacity': 0.25, 'stroke-opacity': 0.6, class: 'blk f-o c-o' }, group: 'mlp', row: i });
  });
  push({ tag: 'text', attrs: { x: 899, y: TOP - 6, 'text-anchor': 'middle', class: 'ttl f-o' }, text: 'MLP' });

  // logits (idle state)
  const ly = (k: number) => 40 + k * 30;
  const cand = cands && cands.length ? cands.slice(0, 9) : candidates(toks);
  for (let k = 0; k < 9; k++) {
    const c = cand[k];
    push({ tag: 'path', attrs: { d: curve(930, rowY(N - 1), 1040, ly(k)), class: 'rib c-trace', 'stroke-width': Math.max(1, 8 - k), pathLength: 1 }, role: 'logit', k });
    push({ tag: 'text', attrs: { x: 1046, y: ly(k) + 5, class: c ? 'lbl cand f-muted idle' : 'lbl cand f-muted', style: 'font-size:14px' }, text: c ? c[0] : '', role: 'cand', k });
    push({ tag: 'rect', attrs: { x: 1120, y: ly(k) - 3, width: 70, height: 6, rx: 3, class: c ? 'bar f-trace idle' : 'bar f-trace', ...(c ? { style: `transform:scaleX(${Math.max(0.002, c[1])})` } : {}) }, role: 'bar', k });
    push({ tag: 'text', attrs: { x: 1196, y: ly(k) + 4, class: 'mini' }, text: c ? (c[1] * 100).toFixed(1) + '%' : '', role: 'pct', k });
  }
  const oy = ly(9), om = otherMass(cand);
  push({ tag: 'text', attrs: { x: 1046, y: oy + 5, class: 'olab f-muted', style: 'font-size:14px' }, text: 'other', role: 'olabel' });
  push({ tag: 'rect', attrs: { x: 1120, y: oy - 3, width: 70, height: 6, rx: 3, class: 'bar obar f-muted', style: `transform:scaleX(${Math.max(0.002, om)})` }, role: 'obar' });
  push({ tag: 'text', attrs: { x: 1196, y: oy + 4, class: 'mini' }, text: (om * 100).toFixed(1) + '%', role: 'opct' });
  push({ tag: 'text', attrs: { x: 1046, y: 22, class: 'mini' }, text: 'next token' });

  // build-in delay (left to right), carried by SSR string and client nodes alike
  for (const n of nodes) {
    const a = n.attrs;
    const x = Number(a.x ?? a.cx ?? a.x1 ?? /M\s*(-?[\d.]+)/.exec(String(a.d ?? ''))?.[1] ?? 0);
    const d = `--d:${(Math.max(0, Number.isFinite(x) ? x : 0) / 1240 * 2.2).toFixed(1)}s`;
    a.style = a.style !== undefined ? `${a.style};${d}` : d;
  }
  return { H, nodes };
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function toSvgString(nodes: NodeSpec[]): string {
  let out = '';
  for (const n of nodes) {
    let a = '';
    for (const key of Object.keys(n.attrs)) a += ` ${key}="${esc(String(n.attrs[key]))}"`;
    if (n.group !== undefined) a += ` data-g="${esc(n.group)}"`;
    if (n.row !== undefined) a += ` data-row="${n.row}"`;
    if (n.role !== undefined) a += ` data-role="${esc(n.role)}"`;
    if (n.k !== undefined) a += ` data-k="${n.k}"`;
    if (n.i !== undefined) a += ` data-i="${n.i}"`;
    if (n.j !== undefined) a += ` data-j="${n.j}"`;
    out += n.text !== undefined ? `<${n.tag}${a}>${esc(n.text)}</${n.tag}>` : `<${n.tag}${a}/>`;
  }
  return out;
}
