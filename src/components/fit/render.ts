// Scroll-linked rendering of the fit story. Colours live in CSS only.
import { DATA, ORDER, XS, linFit, type Fit } from './data';
import { CONFIGS, createTrainer } from './train';

const NS = 'http://www.w3.org/2000/svg';
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function initFit(): void {
  const fitSvg = document.getElementById('fit');
  const ptsG = document.getElementById('pts');
  const curveP = document.getElementById('curve');
  const bandP = document.getElementById('band');
  const truthP = document.getElementById('truth');
  const mlpBox = document.getElementById('mlp');
  const mlpS = document.getElementById('mlpS');
  const mlpT = document.getElementById('mlpT');
  const mlpC = document.getElementById('mlpC');
  const mlpInfo = document.getElementById('mlpInfo');
  if (!fitSvg || !ptsG || !curveP || !bandP || !truthP || !mlpBox || !mlpS || !mlpT || !mlpC || !mlpInfo) return;

  const FITS: Fit[] = [linFit()];
  const pool: SVGCircleElement[] = [];
  for (let i = 0; i < DATA.length; i++) {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('class', 'pt');
    c.setAttribute('r', '2.1');
    c.setAttribute('visibility', 'hidden');
    ptsG.appendChild(c);
    pool.push(c);
  }
  let shown = -1;
  let shownW = -1;
  let lastArchKey = '';

  function drawArch(sizes: number[] | null): void {
    const key = sizes ? sizes.join('-') : 'lin';
    if (key === lastArchKey) return;
    lastArchKey = key;
    mlpS!.replaceChildren();
    const s = sizes ?? [1, 1];
    const xs = s.map((_, l) => 20 + l * (200 / (s.length - 1)));
    const pos = s.map((n, l) =>
      Array.from({ length: n }, (_, i) => [xs[l], 55 + (i - (n - 1) / 2) * Math.min(12, 90 / n)]),
    );
    for (let l = 1; l < s.length; l++) {
      pos[l].forEach((b) =>
        pos[l - 1].forEach((a) => {
          const e = document.createElementNS(NS, 'line');
          e.setAttribute('x1', String(a[0]));
          e.setAttribute('y1', String(a[1]));
          e.setAttribute('x2', String(b[0]));
          e.setAttribute('y2', String(b[1]));
          mlpS!.appendChild(e);
        }),
      );
    }
    pos.flat().forEach(([x, y]) => {
      const c = document.createElementNS(NS, 'circle');
      c.setAttribute('cx', String(x));
      c.setAttribute('cy', String(y));
      c.setAttribute('r', '3.6');
      mlpS!.appendChild(c);
    });
  }

  function heroHeight(): number {
    const h =
      document.querySelector<HTMLElement>('[data-hero]') ??
      document.querySelector<HTMLElement>('header') ??
      document.querySelector<HTMLElement>('section');
    return h ? h.offsetHeight : 0;
  }

  // The project panel repositions the page in ONE frame when a card opens/closes (an instant scrollTo of up to
  // ~200 px plus a small scrollHeight change). The curve is a pure function of scroll progress, so it used to jump
  // once. When the panel toggles and the progress then moves further than a normal frame of scrolling would, the
  // drawn progress follows the real one at a capped rate instead (px-equivalent well under a wheel step).
  const STEP_MAX = 0.006; // max progress change per frame while catching up
  const JUMP = 0.012; // a one-frame progress change larger than this right after a panel toggle is not user scrolling
  let pShown = -1;
  let catching = false;
  let armedAt = -1e9;
  function smoothProgress(pRaw: number): number {
    if (pShown < 0) return (pShown = pRaw);
    const d = pRaw - pShown;
    if (!catching && Math.abs(d) > JUMP && performance.now() - armedAt < 400) catching = true;
    if (!catching) return (pShown = pRaw);
    if (Math.abs(d) <= 0.0004) {
      catching = false;
      return (pShown = pRaw);
    }
    const step = Math.min(STEP_MAX, Math.max(0.0008, Math.abs(d) * 0.18));
    pShown += Math.sign(d) * Math.min(step, Math.abs(d));
    schedule();
    return pShown;
  }
  const stage = document.getElementById('pstage');
  const grid = document.getElementById('pgrid');
  const arm = () => (armedAt = performance.now());
  for (const el of [stage, grid]) {
    if (el) new MutationObserver(arm).observe(el, { attributes: true, attributeFilter: ['hidden'] });
  }

  function renderFit(): void {
    const W = innerWidth;
    const Hh = innerHeight;
    fitSvg!.setAttribute('viewBox', `0 0 ${W} ${Hh}`);
    const hero = heroHeight();
    const doc = document.documentElement;
    const denom = doc.scrollHeight - innerHeight - hero * 0.5;
    const pRaw = denom > 0 ? clamp01((scrollY - hero * 0.5) / denom) : 0;
    const p = smoothProgress(pRaw);
    fitSvg!.style.opacity = String(hero > 0 ? Math.min(0.85, Math.max(0, (scrollY - hero * 0.35) / (hero * 0.3))) : 0);
    // full-bleed: data x in [0,1] maps past both viewport edges (4% each side) so it covers any width
    const X = (x: number) => (x * 1.08 - 0.04) * W;
    const Y = (y: number) => Hh * 0.5 - y * Hh * 0.28;

    const stages = FITS.length;
    const s = p * (stages + 0.2);
    const nPts = Math.max(0, Math.round((0.15 + 0.85 * Math.min(1, s * 1.4)) * DATA.length));
    if (nPts !== shown || W !== shownW) {
      shown = nPts;
      shownW = W;
      for (let i = 0; i < pool.length; i++) {
        const c = pool[i];
        if (i < nPts) {
          const [x, y] = DATA[ORDER[i]];
          c.setAttribute('cx', String(X(x)));
          c.setAttribute('cy', String(Y(y)));
          c.removeAttribute('visibility');
        } else c.setAttribute('visibility', 'hidden');
      }
    }
    truthP!.setAttribute('d', '');
    const f = s * 1.1 - 0.9;
    if (f < 0) {
      curveP!.setAttribute('d', '');
      bandP!.setAttribute('d', '');
      mlpBox!.style.opacity = '0';
      return;
    }
    const a = Math.min(FITS.length - 1, Math.floor(f));
    const b = Math.min(FITS.length - 1, a + 1);
    const t = Math.min(1, f - a);
    const yy = XS.map((_, i) => FITS[a].y[i] * (1 - t) + FITS[b].y[i] * t);
    const bb = XS.map((_, i) => FITS[a].band[i] * (1 - t) + FITS[b].band[i] * t);
    curveP!.setAttribute(
      'd',
      XS.map((x, i) => (i ? 'L' : 'M') + X(x).toFixed(1) + ',' + Y(yy[i]).toFixed(1)).join(''),
    );
    curveP!.style.opacity = String(Math.min(1, f * 3));
    bandP!.style.opacity = String(a === 0 ? Math.max(0, (t - 0.15) / 0.85) : 1);
    bandP!.setAttribute(
      'd',
      XS.map((x, i) => (i ? 'L' : 'M') + X(x).toFixed(1) + ',' + Y(yy[i] + bb[i]).toFixed(1)).join('') +
        XS.slice()
          .reverse()
          .map((x, k) => {
            const i = XS.length - 1 - k;
            return 'L' + X(x).toFixed(1) + ',' + Y(yy[i] - bb[i]).toFixed(1);
          })
          .join('') +
        'Z',
    );
    const cur = FITS[t < 0.5 ? a : b];
    mlpBox!.style.opacity = '1';
    mlpT!.textContent = cur.arch ? cur.name : cur.name + '  (no hidden layers)';
    mlpC!.textContent =
      `train MSE ${cur.mse.toFixed(4)} · 95% band ±${(1.96 * Math.sqrt(cur.mse)).toFixed(2)}` +
      (FITS.length < 5 ? ' · training…' : '');
    drawArch(cur.arch);
  }

  // scroll / resize wiring
  let ticking = false;
  const schedule = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      renderFit();
    });
  };
  addEventListener('scroll', schedule, { passive: true });
  addEventListener('resize', renderFit);

  // widget tooltip (700 ms hover delay)
  let tipTimer: ReturnType<typeof setTimeout> | undefined;
  mlpBox.addEventListener('mouseenter', () => {
    tipTimer = setTimeout(() => mlpInfo.classList.add('show'), 700);
  });
  mlpBox.addEventListener('mouseleave', () => {
    clearTimeout(tipTimer);
    mlpInfo.classList.remove('show');
  });

  // contact coupling
  document.addEventListener('p3:contact-intro', () => {
    mlpBox.style.visibility = 'hidden';
  });
  document.addEventListener('p3:contact-outro', () => {
    mlpBox.style.visibility = '';
  });

  // training
  const onFit = (fit: Fit) => {
    FITS.push(fit);
    renderFit();
  };

  function fallback(from: number): void {
    const yieldNow = (): Promise<void> => {
      const sch = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
      return sch?.yield ? sch.yield() : new Promise((r) => setTimeout(r, 0));
    };
    (async () => {
      for (let i = from; i < CONFIGS.length; i++) {
        const [h, st, sd] = CONFIGS[i];
        const tr = createTrainer(h, st, sd);
        while (!tr.done) {
          const t0 = performance.now();
          do tr.step(1);
          while (!tr.done && performance.now() - t0 < 12);
          await yieldNow();
        }
        onFit(tr.result());
      }
    })();
  }

  function startTraining(): void {
    let received = 0;
    try {
      const wk = new Worker(new URL('./train.worker.ts', import.meta.url), { type: 'module' });
      wk.onmessage = (e: MessageEvent) => {
        if (!e.data || e.data.type !== 'fit') return;
        received++;
        onFit(e.data.fit as Fit);
        if (received >= CONFIGS.length) wk.terminate();
      };
      wk.onerror = () => {
        wk.terminate();
        fallback(received);
      };
      wk.postMessage({ type: 'train' });
    } catch {
      fallback(received);
    }
  }

  const begin = () => {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    if (ric) ric(startTraining);
    else setTimeout(startTraining, 200);
  };
  if (document.readyState === 'complete') {
    renderFit();
    begin();
  } else {
    addEventListener(
      'load',
      () => {
        renderFit();
        begin();
      },
      { once: true },
    );
  }
}
