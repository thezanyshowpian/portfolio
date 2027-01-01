// Hero run loop (spec 6.2, 6.4-6.9). DOM + timers.
import { DEFAULT_TOKENS, attnMatrix, candidates, maxN, runMax } from './model.ts';
import { getPredictor, predictWithFallback, setPredictor, startPrediction } from './predictor.ts';
import { precomputedPredictor } from '../../lm/precomputed.ts';
import { cloudPredictor } from '../../lm/cloud.ts';
import { svgHeight } from './layout.ts';
import * as dg from './diagram.ts';
import type { Handle } from './diagram.ts';

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const byId = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;

async function main(): Promise<void> {
  const hero = byId<HTMLElement>('hero');
  // compact layout (CSS has the same query): keep one diagram, drop the other
  const mq = matchMedia('(max-width: 980px)');
  const cm = mq.matches;
  const svg = byId<SVGSVGElement>(cm ? 'tfm' : 'tf');
  if (!svg) return;
  byId(cm ? 'tf' : 'tfm')?.parentElement?.remove();
  svg.id = 'tf';
  mq.addEventListener('change', () => location.reload());
  const C = cm ? await import('./compact.ts') : undefined;
  const inp = byId<HTMLInputElement>('inp');
  const sent = byId<HTMLElement>('sent');
  const hlive = byId<HTMLElement>('hlive');
  const dial = byId<SVGSVGElement>('dial');
  const hlab = byId<HTMLElement>('hlab');
  if (!hero || !svg || !inp || !sent || !hlive || !dial || !hlab) return;

  const rm = matchMedia('(prefers-reduced-motion: reduce)');
  const src = { hover: false, offscreen: false, hidden: document.hidden };
  const paused = () => src.hover || src.offscreen || src.hidden;
  const syncPaused = () => {
    const p = src.offscreen || src.hidden;
    svg.classList.toggle('paused', p);
    sent.classList.toggle('paused', p);
  };

  let G: Handle = dg.adopt(svg, []);
  let head = 0, runId = 0, hovered = -1, lastTouch = 0;
  let base: string[] = [], toks: string[] = [], bt: string[] = [], typed = '';
  const ROWS = 8; // the diagram shows the last 8 tokens; the sentence below it can be longer

  // sentence (D3: DOM nodes only)
  const renderSent = () => {
    const gen = toks.slice(base.length);
    const own = document.createElement('span');
    own.className = 'base'; // hidden on phones (hero.css)
    own.textContent = typed;
    const nodes: (Node | string)[] = [own];
    if (gen.length) {
      const g = document.createElement('span');
      g.className = 'gen';
      g.textContent = gen.join(' ');
      nodes.push(' ', g);
    }
    const caret = document.createElement('span');
    caret.className = 'caret';
    nodes.push(caret);
    sent.replaceChildren(...nodes);
  };

  const said = () => [typed, ...toks.slice(base.length)].join(' ');

  // freeze (6.4)
  const focus = (i: number) => {
    hovered = i;
    src.hover = true;
    dg.focusTok(svg, G, bt, i, head);
  };
  const unfocus = () => {
    hovered = -1;
    src.hover = false;
    dg.unfocus(svg);
  };
  const labelIdx = (t: EventTarget | null): number => {
    const e = t instanceof Element ? t : null;
    return e && e.getAttribute('data-g') === 'tok' && svg.contains(e) ? Number(e.getAttribute('data-row')) : -1;
  };
  const rove = (i: number) => G.labels.forEach((l, k) => l.setAttribute('tabindex', k === i ? '0' : '-1'));

  svg.addEventListener('mouseover', e => {
    if (Date.now() - lastTouch < 600) return;
    const i = labelIdx(e.target);
    if (i >= 0 && i !== hovered) focus(i);
  });
  svg.addEventListener('mouseout', e => {
    if (Date.now() - lastTouch < 600) return;
    const i = labelIdx(e.target);
    if (i >= 0 && labelIdx(e.relatedTarget) !== i && labelIdx(document.activeElement) !== i) unfocus();
  });
  svg.addEventListener('focusin', e => {
    const i = labelIdx(e.target);
    if (i >= 0) { rove(i); if (i !== hovered) focus(i); }
  });
  svg.addEventListener('focusout', e => {
    if (labelIdx(e.target) >= 0 && labelIdx(e.relatedTarget) < 0) unfocus();
  });
  svg.addEventListener('keydown', e => {
    const i = labelIdx(e.target);
    if (i < 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = Math.max(0, Math.min(G.labels.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      (G.labels[n] as unknown as SVGElement).focus();
    } else if (e.key === 'Escape') {
      unfocus();
      (e.target as SVGElement).blur();
    }
  });
  document.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') return;
    lastTouch = Date.now();
    const i = labelIdx(e.target);
    if (i >= 0) { if (hovered === i) unfocus(); else focus(i); }
    else if (hovered >= 0 && !svg.contains(e.target as Node)) unfocus();
  });

  // head dial (6.5)
  const ptr = dial.querySelector<SVGElement>('.ptr');
  const ticks = dial.querySelectorAll<SVGElement>('.tick');
  const setHead = (h: number, show = true) => {
    head = (h + 4) % 4;
    hlab.textContent = `head ${head + 1}`;
    if (ptr) ptr.style.transform = `rotate(${-135 + head * 90}deg)`;
    ticks.forEach(t => t.classList.toggle('on', Number(t.dataset.h) === head));
    dial.setAttribute('aria-valuenow', String(head + 1));
    dial.setAttribute('aria-valuetext', `head ${head + 1} of 4`);
    if (hovered >= 0) { const k = hovered; unfocus(); focus(k); }
    if (show) dg.setDots(G, bt, head);
  };
  dial.addEventListener('click', e => {
    const t = (e.target as Element).closest('[data-h]') as SVGElement | null;
    setHead(t ? Number(t.dataset.h) : head + 1);
  });
  dial.addEventListener('keydown', e => {
    const d: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, PageUp: 1, ArrowLeft: -1, ArrowDown: -1, PageDown: -1 };
    if (e.key in d) setHead(head + d[e.key]);
    else if (e.key === 'Home') setHead(0);
    else if (e.key === 'End') setHead(3);
    else return;
    e.preventDefault();
  });

  // pause sources (6.8)
  new IntersectionObserver(es => {
    src.offscreen = !es[es.length - 1].isIntersecting;
    syncPaused();
  }, { threshold: 0 }).observe(hero);
  document.addEventListener('visibilitychange', () => { src.hidden = document.hidden; syncPaused(); });

  const gen = Number(svg.dataset.gen) || undefined;
  let N = 0;
  const lay: dg.Lay | undefined = C?.layoutC;
  const prep = (text: string) => {
    unfocus();
    // user text must be tokenized last: cloud.ts keeps lastText
    let dB: string[] = [];
    try { dB = getPredictor().tokenize(inp.defaultValue).map(t => t.token).slice(-8); } catch { /* none */ }
    try { base = getPredictor().tokenize(text).map(t => t.token).slice(-8); } catch { base = []; }
    if (!base.length) base = [...DEFAULT_TOKENS];
    typed = text.trim().replace(/\s+/g, ' ') || base.join(' ');
    toks = [...base];
    renderSent();
    N = cp.armed() ? Infinity : gen && dB.length === base.length && dB.every((t, i) => t === base[i]) ? runMax(base, gen) : maxN(base);
    svg.setAttribute('viewBox', C ? C.VB : `0 0 1240 ${svgHeight(Math.min(N, ROWS))}`);
  };

  // reduced motion (6.9, D1): one completed frame, no loop
  const staticFrame = async (text: string, user: boolean) => {
    const id = ++runId;
    prep(text);
    svg.style.opacity = '1';
    svg.classList.remove('assemble');
    G = dg.build(svg, base, lay);
    bt = [...base];
    const { c: c0 } = await predictWithFallback(bt, cp.armed() ? 9000 : 1500);
    if (id !== runId) return;
    const c = C ? C.fitC(G, c0) : c0;
    dg.setAria(svg, bt, c);
    setHead(head, false);
    dg.setDots(G, bt, head);
    dg.showLogits(G, c);
    dg.growBars(G, c);
    dg.pickTop(G);
    toks = [...base, ...(cp.armed() ? cp.planned(base) : [c[0][0]])];
    renderSent();
    if (user) hlive.textContent = 'Model continues: ' + said();
  };

  const buildIn = async () => {
    await Promise.all(svg.getAnimations({ subtree: true }).map(a => a.finished.catch(() => undefined)));
    svg.classList.remove('assemble');
  };

  // run loop (6.2)
  async function run(text: string, user = false, first = false): Promise<void> {
    const id = ++runId;
    const alive = () => id === runId;
    const W = async (ms: number) => {
      await sleep(ms);
      while (paused() && alive()) await sleep(80);
      return alive();
    };
    prep(text);
    if (user) hlive.textContent = '';
    const labels0 = Array.from(svg.querySelectorAll('[data-g="tok"]'), e => e.textContent);
    let ssr = first && labels0.length === base.length && labels0.every((t, i) => t === base[i]);
    let fp = true; // first pass of this run
    let announced = false;
    while (alive()) {
      if (toks.length >= N) {
        if (!await W(cp.armed() ? 3000 : 1200)) return;
        toks = [...base];
        renderSent();
      }
      const win = toks.slice(-ROWS);
      const bi = fp && !ssr;
      if (fp && ssr) {
        G = dg.adopt(svg, win);
      } else if (bi) {
        dg.glow(G, []);
        svg.style.opacity = '0';
        if (!await W(450)) return;
        G = dg.build(svg, win, lay);
        svg.classList.add('assemble');
      } else {
        dg.glow(G, []);
        if (!await W(600)) return;
        G = dg.build(svg, win, lay);
      }
      bt = win;
      const passBt = bt;
      const h = startPrediction([...toks]);
      dg.setAria(svg, passBt, candidates(passBt)); // interim label; hook answer overrides
      void h.early.then(({ c }) => { if (alive()) dg.setAria(svg, passBt, c); });
      setHead(head, false);
      dg.glow(G, []);
      svg.style.opacity = '1';
      if (fp && (ssr || bi)) {
        await buildIn();
        if (!alive()) return;
      }
      const fade = !(fp && (ssr || bi));
      const fresh = fp || toks.length === base.length ? G.labels : [G.labels[G.labels.length - 1]];
      if (fade) fresh.forEach(e => { e.style.opacity = '0'; });
      for (const e of fresh) {
        if (!await W(90)) return;
        if (fade) { e.style.transition = 'opacity .5s'; e.style.opacity = '1'; }
      }
      if (!await W(500)) return;
      dg.glow(G, ['emb']);
      if (!await W(1500)) return;
      dg.glow(G, ['qkv', 'q', 'k', 'v']);
      if (!await W(1600)) return;
      dg.glow(G, ['q', 'k']);
      const A = attnMatrix(bt, head);
      for (let i = 0; i < G.rows; i++) {
        A[i].forEach((w, j) => G.dots[i][j].setAttribute('fill-opacity', (.15 + w * .85).toFixed(2)));
        dg.hlRow(svg, i, true);
        if (!await W(420)) return;
        dg.hlRow(svg, i, false);
      }
      if (!await W(400)) return;
      dg.glow(G, ['v', 'out']);
      if (!await W(1600)) return;
      dg.glow(G, ['mlp']);
      if (!await W(1400)) return;
      dg.glow(G, []);
      const { c: c0 } = await h.settle();
      if (!alive()) return;
      const c = C ? C.fitC(G, c0) : c0;
      dg.setAria(svg, bt, c);
      dg.showLogits(G, c);
      if (!await W(40)) return;
      dg.growBars(G, c);
      if (!await W(1700)) return;
      dg.pickTop(G);
      if (!await W(1100)) return;
      toks = [...toks, (cp.armed() && cp.planned(toks)[0]) || c[0][0]];
      if (cp.armed() && !cp.planned(toks).length) N = toks.length; // the sentence is complete
      renderSent();
      if (user && !announced && toks.length >= N) {
        announced = true;
        hlive.textContent = 'Model continues: ' + said();
      }
      fp = false;
      ssr = false;
    }
  }

  const go = (user: boolean, first = false) => {
    if (rm.matches) void staticFrame(inp.value, user);
    else void run(inp.value, user, first);
  };
  const pc = precomputedPredictor();
  const cp = cloudPredictor('/api/predict', pc, inp.defaultValue);
  let installed = false;
  const install = () => {
    if (installed) return;
    installed = true;
    setPredictor(cp);
    pc.prefetch();
  };
  inp.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    inp.blur();
    unfocus();
    install();
    cp.arm(inp.value);
    go(true);
  });
  rm.addEventListener('change', () => go(false));

  // index the SSR frame now so dial/hover work before the loop starts
  G = dg.adopt(svg, Array.from(svg.querySelectorAll('[data-g="tok"]'), e => e.textContent ?? ''));
  bt = G.labels.map(l => l.textContent ?? '');
  const start = () => {
    if (runId > 0) return;
    install();
    cp.arm(inp.value); // a restored custom tagline gets a full sentence too
    go(false, true);
  };
  const idle = () => (typeof requestIdleCallback === 'function' ? requestIdleCallback(start) : setTimeout(start, 200));
  if (document.readyState === 'complete') idle();
  else addEventListener('load', idle, { once: true });
}

void main();
