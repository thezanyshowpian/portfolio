// About card: collapsed (clamped text beside the photo) <-> open (in-place card, photo top-left, text wraps round it).
// The photo wrapper is FLIPped on the individual `translate` / `scale` properties via WAAPI (compositor-only; `rotate`
// stays a separate static property on the img); text and caption fade with opacity. One read pass, the DOM writes,
// one forced measure, then only animations start. Nothing global is locked: no scroll lock, no focus trap, no history,
// no document key handler.
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const D = 480;
const OUT = 130; // close: the text fades out while the layout is still open
type R = { left: number; top: number; width: number; height: number };
const rect = (e: Element): R => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };

export function initAbout() {
  const root = document.getElementById('abx');
  const btn = document.getElementById('abx-btn') as HTMLButtonElement | null;
  if (!root || !btn) return;
  const ph = root.querySelector<HTMLElement>('.abx-ph')!;
  const img = ph.querySelector<HTMLElement>('img')!;
  const cap = ph.querySelector<HTMLElement>('figcaption')!;
  const ti = root.querySelector<HTMLElement>('.abx-ti')!;
  const h = document.getElementById('abx-h')!;
  const section = document.getElementById('about')!;
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isOpen = () => root.dataset.open === 'true';

  let anims: Animation[] = [];
  let busy: (() => void) | null = null; // finalises whatever is running
  const run = (el: Element, kf: Keyframe[], o: KeyframeAnimationOptions) => {
    const a = el.animate(kf, { easing: EASE, ...o });
    anims.push(a);
    return a;
  };
  const clear = () => { anims.forEach((a) => a.cancel()); anims = []; ph.style.willChange = ti.style.willChange = ''; };
  const setOpen = (o: boolean) => {
    root.dataset.open = String(o);
    btn.setAttribute('aria-expanded', String(o));
    btn.textContent = o ? 'read less' : 'read more';
  };

  // map the photo from its FIRST rect to its LAST rect: uniform scale from the widths, translate aligns the image centres
  function flipFrom(F: R, Fi: R, L: R, Li: R) {
    const s = F.width / L.width;
    const cx = L.left + L.width / 2, cy = L.top + L.height / 2;
    const tx = Fi.left + Fi.width / 2 - cx - s * (Li.left + Li.width / 2 - cx);
    const ty = Fi.top + Fi.height / 2 - cy - s * (Li.top + Li.height / 2 - cy);
    return [{ translate: `${tx}px ${ty}px`, scale: String(s) }, { translate: '0px 0px', scale: '1' }];
  }
  const fadeIn = () => {
    run(ti, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 170, easing: 'ease-out', fill: 'backwards' });
    run(cap, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 220, easing: 'ease-out', fill: 'backwards' });
  };
  const track = (a: Animation) => {
    const done = () => { if (busy !== done) return; busy = null; clear(); };
    busy = done;
    a.finished.then(done, () => {});
  };

  function open(anim: boolean) {
    const F = rect(ph), Fi = rect(img);
    setOpen(true);
    const L = rect(ph), Li = rect(img); // the one forced measure
    h.focus({ preventScroll: true });
    if (!anim) return;
    ph.style.willChange = 'translate, scale';
    ti.style.willChange = 'opacity';
    track(run(ph, flipFrom(F, Fi, L, Li), { duration: D }));
    fadeIn();
  }

  function flipClosed(anim: boolean) {
    const F = anim ? rect(ph) : null, Fi = anim ? rect(img) : null;
    setOpen(false);
    // keep About in view when it ended up above the viewport (one instant scroll, no history)
    const top = section.getBoundingClientRect().top;
    if (top < 0) scrollTo({ top: scrollY + top - 72, behavior: 'instant' as ScrollBehavior });
    btn.focus({ preventScroll: true });
    if (!F || !Fi) return;
    const L = rect(ph), Li = rect(img);
    ph.style.willChange = 'translate, scale';
    ti.style.willChange = 'opacity';
    track(run(ph, flipFrom(F, Fi, L, Li), { duration: D }));
    fadeIn();
  }

  function close(anim: boolean) {
    if (!anim) { flipClosed(false); return; }
    // phase 1: the text fades out while the layout is still open; phase 2: the layout flips and the photo FLIPs back
    ti.style.willChange = 'opacity';
    const a = run(ti, [{ opacity: 1 }, { opacity: 0 }], { duration: OUT, easing: 'linear', fill: 'forwards' });
    run(cap, [{ opacity: 1 }, { opacity: 0 }], { duration: OUT, easing: 'linear', fill: 'forwards' });
    const fin = () => { if (busy !== fin) return; busy = null; clear(); flipClosed(false); };
    busy = fin;
    a.finished.then(() => {
      if (busy !== fin) return;
      busy = null;
      clear();
      flipClosed(true);
    }, () => {});
  }

  btn.addEventListener('click', () => {
    busy?.(); // an interrupted open/close lands in its final state first
    const anim = !reduce();
    if (isOpen()) close(anim); else open(anim);
  });
}
