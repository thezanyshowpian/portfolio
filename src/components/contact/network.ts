import { hash, rng } from './rng';

export interface ContactHandle { label: string; display: string; href: string }

const NS = 'http://www.w3.org/2000/svg';
const SLOW = 'cx .8s cubic-bezier(.6,0,.3,1),cy .8s cubic-bezier(.6,0,.3,1),r .5s,opacity .5s,fill .2s';
const FAST = 'cx .3s ease-out,cy .3s ease-out,r .3s,opacity .25s';
const EASE_IN = 'transform 1.1s cubic-bezier(.6,0,.2,1),opacity .6s';

type Pos = [number, number];
interface Edge { l: number; ai: number; bi: number; e: SVGLineElement }

/** True once the drawing is set up; only then may the plain link list be hidden. */
export function initNetwork(HANDLES: ContactHandle[]): boolean {
  const c = document.getElementById('cmlp') as unknown as SVGSVGElement | null;
  const linkEl = document.getElementById('outLink') as HTMLAnchorElement | null;
  if (!c || !linkEl || HANDLES.length < 1) return false;
  const link: HTMLAnchorElement = linkEl;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const S = (ms: number) => new Promise<void>((r) => setTimeout(r, reduce ? 0 : ms));

  function el(tag: string, attrs: Record<string, string | number>, parent: Element, text?: string): SVGElement {
    const e = document.createElementNS(NS, tag) as SVGElement;
    for (const k in attrs) e.setAttribute(k, String(attrs[k]));
    if (text != null) e.textContent = text;
    parent.appendChild(e);
    return e;
  }

  const N = HANDLES.length;
  // Up to 5 links fit the standard drawing. More make it taller, so labels never touch and stay easy to tap.
  const gap = N > 5 ? 44 : 52;
  const H = Math.max(280, (N - 1) * gap + 72);
  const MID = H / 2;
  c.setAttribute('viewBox', `0 0 620 ${H}`);
  const FL = [N, 6, 6, 1];
  const FX = [130, 290, 430, 560];
  const fpos: Pos[][] = FL.map((n, l) =>
    Array.from({ length: n }, (_, i): Pos => [FX[l], MID + (i - (n - 1) / 2) * (l === 0 ? gap : 40)]));
  const SL = [1, 12, 12, 12, 1];
  const SX = [70, 200, 330, 460, 580];
  const spos: Pos[][] = SL.map((n, l) =>
    Array.from({ length: n }, (_, i): Pos => [SX[l], MID + (i - (n - 1) / 2) * 19]));

  const edgeG = el('g', { 'aria-hidden': 'true' }, c);
  const nodeG = el('g', {}, c);
  const mk = (x: number, y: number, r: number, cls?: string) => {
    const n = el('circle', { cx: x, cy: y, r, class: 'n ' + (cls || '') }, nodeG) as SVGCircleElement;
    n.style.transition = reduce ? 'none' : SLOW;
    return n;
  };
  let nodes: SVGCircleElement[][] = spos.map((col) => col.map(([x, y]) => mk(x, y, 5.5)));
  const START = nodes;
  let extras: SVGCircleElement[] = [];
  let groups: SVGElement[] = [];
  let gen = 0;
  let busy = 0;
  let state: 'start' | 'in' | 'done' | 'out' = 'start';
  let ready = false;
  let E: Edge[] = [];

  const drawEdges = (P: Pos[][]): Edge[] => {
    edgeG.innerHTML = '';
    const out: Edge[] = [];
    for (let l = 1; l < P.length; l++)
      P[l].forEach((b, bi) => P[l - 1].forEach((a, ai) => {
        out.push({ l, ai, bi, e: el('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], class: 'edge' }, edgeG) as SVGLineElement });
      }));
    return out;
  };
  drawEdges(spos);

  c.style.transformOrigin = '0% 100%';
  if (reduce) {
    c.style.transition = 'none';
  } else {
    c.style.transition = EASE_IN;
    c.style.transform = 'scale(.38)';
    c.style.opacity = '.6';
  }

  function clearOut() {
    link.textContent = '';
    link.removeAttribute('href');
    link.hidden = true;
  }
  clearOut();

  async function intro() {
    const my = ++gen;
    state = 'in';
    const S2 = async (ms: number) => { await S(ms); if (my !== gen) throw 0; };
    try {
      if (!reduce) document.dispatchEvent(new CustomEvent('p3:contact-intro'));
      c!.style.transform = 'scale(1)';
      c!.style.opacity = '1';
      await S2(1200);
      if (!reduce) {
        const all = nodes.flat();
        for (let k = 0; k < 14; k++) {
          const n = all[Math.floor(Math.random() * all.length)];
          n.classList.add('on');
          await S2(90);
          setTimeout(() => n.classList.remove('on'), 260);
        }
      }
      await S2(300);
      edgeG.querySelectorAll('line').forEach((e) => {
        if (!reduce) e.style.transition = 'stroke-opacity .5s';
        e.style.strokeOpacity = '0';
      });
      const keep: (number[] | null)[] = [null, [0, 2, 4, 7, 9, 11], [1, 3, 5, 6, 8, 10]];
      nodes[3].forEach((n) => { n.style.opacity = '0'; n.setAttribute('r', '0'); });
      [1, 2].forEach((l) => nodes[l].forEach((n, i) => {
        if (!keep[l]!.includes(i)) {
          n.classList.add('on');
          setTimeout(() => { n.style.opacity = '0'; n.setAttribute('r', '0'); }, reduce ? 0 : 150);
        }
      }));
      await S2(700);
      const fin: SVGCircleElement[][] = [[], [], [], []];
      fin[1] = keep[1]!.map((i) => nodes[1][i]);
      fin[2] = keep[2]!.map((i) => nodes[2][i]);
      fin[3] = [nodes[4][0]];
      const mid = Math.floor(FL[0] / 2);
      for (let i = 0; i < FL[0]; i++) {
        if (i === mid) fin[0][i] = nodes[0][0];
        else {
          const n = mk(spos[0][0][0], spos[0][0][1], 0);
          n.style.opacity = '0';
          fin[0][i] = n;
          extras.push(n);
        }
      }
      await S2(20);
      fin.forEach((col, l) => col.forEach((n, i) => {
        n.setAttribute('cx', String(fpos[l][i][0]));
        n.setAttribute('cy', String(fpos[l][i][1]));
        n.setAttribute('r', String(l === 3 ? 14 : 9));
        n.style.opacity = '1';
        n.classList.remove('on');
        if (l === 3) n.classList.add('out');
      }));
      await S2(850);
      E = drawEdges(fpos);
      E.forEach((o) => { o.e.style.strokeOpacity = '0'; if (!reduce) o.e.style.transition = 'stroke-opacity .6s'; });
      await S2(20);
      E.forEach((o) => { o.e.style.strokeOpacity = ''; });
      fin[0].forEach((n, i) => {
        const g = el('g', { class: 'in', tabindex: 0, role: 'button', 'aria-label': 'contact via ' + HANDLES[i].label }, c!);
        g.appendChild(n);
        groups.push(g);
        const t = el('text', { x: fpos[0][i][0] - 16, y: fpos[0][i][1] + 4, 'text-anchor': 'end' }, g, HANDLES[i].label);
        if (!reduce) {
          t.style.opacity = '0';
          t.style.transition = 'opacity .5s';
          setTimeout(() => { t.style.opacity = '1'; }, 60 * i);
        }
        g.addEventListener('click', () => fire(i));
        g.addEventListener('keydown', (ev) => {
          const k = (ev as KeyboardEvent).key;
          if (k === 'Enter' || k === ' ') { ev.preventDefault(); fire(i); }
        });
      });
      groups.push(el('text', { x: 560, y: MID + 38, 'text-anchor': 'middle', class: 'cap', 'aria-hidden': 'true' }, c!, 'output'));
      nodes = fin;
      ready = true;
      state = 'done';
    } catch (e) {
      if (e !== 0) throw e;
    }
  }

  async function outro() {
    const my = ++gen;
    state = 'out';
    ready = false;
    busy++;
    clearOut();
    c!.querySelectorAll('.on').forEach((e) => e.classList.remove('on'));
    groups.forEach((g) => {
      g.querySelectorAll('circle').forEach((n) => nodeG.appendChild(n));
      g.remove();
    });
    groups = [];
    drawEdges(spos);
    extras.forEach((n) => n.remove());
    extras = [];
    START.flat().forEach((n) => { n.style.transition = FAST; });
    START.forEach((col, l) => col.forEach((n, i) => {
      n.classList.remove('out');
      n.setAttribute('cx', String(spos[l][i][0]));
      n.setAttribute('cy', String(spos[l][i][1]));
      n.setAttribute('r', '5.5');
      n.style.opacity = '1';
    }));
    nodes = START;
    c!.style.transition = 'transform .35s ease-out,opacity .3s';
    c!.style.transform = 'scale(.38)';
    c!.style.opacity = '.6';
    document.dispatchEvent(new CustomEvent('p3:contact-outro'));
    await S(350);
    if (my !== gen) return;
    START.flat().forEach((n) => { n.style.transition = SLOW; });
    c!.style.transition = EASE_IN;
    state = 'start';
  }

  async function fire(h: number) {
    if (!ready) return;
    const id = ++busy;
    c!.querySelectorAll('.on').forEach((e) => e.classList.remove('on'));
    clearOut();
    const r = rng(hash(HANDLES[h].label));
    let act = [h];
    nodes[0][h].classList.add('on');
    for (let l = 1; l < FL.length; l++) {
      await S(240);
      if (id !== busy) return;
      let nxt = l === FL.length - 1
        ? [0]
        : Array.from({ length: FL[l] }, (_, i) => i).filter(() => r() < 0.5).slice(0, 3);
      if (!nxt.length) nxt = [0];
      E.filter((o) => o.l === l && act.includes(o.ai) && nxt.includes(o.bi)).forEach((o) => o.e.classList.add('on'));
      await S(200);
      if (id !== busy) return;
      nxt.forEach((i) => nodes[l][i].classList.add('on'));
      act = nxt;
    }
    link.textContent = '→ ' + HANDLES[h].display;
    link.href = HANDLES[h].href;
    link.hidden = false;
  }

  if (reduce) {
    void intro();
  } else {
    new IntersectionObserver((en) => {
      const e = en[0];
      if (e.isIntersecting && (state === 'start' || state === 'out')) void intro();
      else if (!e.isIntersecting && e.boundingClientRect.top > 0 && (state === 'in' || state === 'done')) void outro();
    }, { threshold: 0.55 }).observe(c);
  }
  return true;
}
