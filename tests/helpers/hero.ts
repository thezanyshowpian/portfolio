import type { Page } from '@playwright/test';

// In-page recorder for the hero (installed before any page script runs). Samples every animation frame:
//  - R.starts: every build-in animation (hb-*) the first frame it is seen running, with its position in the svg
//  - R.assemble: history of the `assemble` class on #tf (on/off transitions)
//  - R.gens: distinct values of the generated words (#sent .gen) in order, R.genMax: max word count seen
export const RECORDER = `(() => {
  const R = { starts: [], assemble: [], gens: [], genMax: 0, runs: 0 };
  window.__R = R;
  const seen = new WeakSet();
  const tick = () => {
    const svg = ['tf', 'tfm'].map(i => document.getElementById(i)).find(e => e && e.getClientRects().length > 0); // the visible one only (the other is display:none until the controller removes it)
    const now = performance.now();
    if (svg) {
      const on = svg.classList.contains('assemble');
      const last = R.assemble[R.assemble.length - 1];
      if (!last || last.on !== on) { R.assemble.push({ on, t: now }); if (on) R.runs++; }
      if (on) {
        const sr = svg.getBoundingClientRect();
        for (const a of svg.getAnimations({ subtree: true })) {
          if (!/^hb-/.test(a.animationName || '')) continue;
          const el = a.effect && a.effect.target;
          if (!el || seen.has(el)) continue;
          const delay = a.effect.getTiming().delay || 0;
          if ((a.currentTime || 0) < delay) continue;
          seen.add(el);
          const r = el.getBoundingClientRect();
          R.starts.push({ run: R.runs, t: now, x: r.left - sr.left, y: r.top - sr.top, xc: r.left + r.width / 2 - sr.left, yc: r.top + r.height / 2 - sr.top, delay });
        }
      }
    }
    const g = document.querySelector('#sent .gen');
    const txt = g ? (g.textContent || '').trim() : '';
    if (R.gens.length === 0 ? txt !== '' : R.gens[R.gens.length - 1] !== txt) R.gens.push(txt);
    const n = txt ? txt.split(/\\s+/).length : 0;
    if (n > R.genMax) R.genMax = n;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();`;

export const record = (page: Page) => page.addInitScript(RECORDER);

export type Start = { run: number; t: number; x: number; y: number; xc: number; yc: number; delay: number };

function ranks(a: number[]): number[] {
  const idx = a.map((v, i) => [v, i] as const).sort((p, q) => p[0] - q[0]);
  const r = new Array<number>(a.length);
  for (let i = 0; i < idx.length;) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    for (let k = i; k <= j; k++) r[idx[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return r;
}

/** Spearman rank correlation (ties averaged). */
export function spearman(a: number[], b: number[]): number {
  const ra = ranks(a), rb = ranks(b), n = a.length;
  const m = (n - 1) / 2;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { num += (ra[i] - m) * (rb[i] - m); da += (ra[i] - m) ** 2; db += (rb[i] - m) ** 2; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

export const getStarts = (page: Page, run: number): Promise<Start[]> =>
  page.evaluate((r) => (window as any).__R.starts.filter((s: any) => s.run === r), run);

/** Group started animations into stages (equal CSS build-in delay); median position per stage, in delay order. */
export function stages(s: Start[], axis: 'xc' | 'yc'): { delay: number; med: number; t: number }[] {
  const g = new Map<number, Start[]>();
  for (const e of s) (g.get(e.delay) ?? g.set(e.delay, []).get(e.delay)!).push(e);
  return [...g.entries()].sort((a, b) => a[0] - b[0]).map(([delay, v]) => {
    const p = v.map(e => e[axis]).sort((a, b) => a - b);
    return { delay, med: p[Math.floor(p.length / 2)], t: Math.min(...v.map(e => e.t)) };
  });
}

/** Build order checks shared by desktop (x) and phone (y): stage start times follow delays, stage positions follow the axis. */
export function buildOrder(s: Start[], axis: 'xc' | 'yc') {
  const st = stages(s, axis);
  return {
    stages: st.length,
    timeVsDelay: spearman(st.map(e => e.delay), st.map(e => e.t)),
    posVsDelay: spearman(st.map(e => e.delay), st.map(e => e.med)),
    firstMed: st[0].med,
    lastMed: st[st.length - 1].med,
  };
}

/** Poll until build-in number `n` (1-based) has started and finished (class `assemble` removed again). */
export const buildDone = (page: Page, n: number, timeout = 20000) =>
  page.waitForFunction((k) => { const R = (window as any).__R; return R.runs >= k && R.assemble[R.assemble.length - 1].on === false; }, n, { timeout });
