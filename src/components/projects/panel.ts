// Case-study panel v2.1: the card expands IN PLACE inside the Projects section.
// Compositor-only FLIP on the .pframe shell (transform/opacity via WAAPI); content crossfades; no scroll lock,
// no dialog, no per-frame JS. Each open/close does one read pass on clean layout, the DOM writes, ONE forced
// measure pass, one instant scroll, then only starts animations (nothing touches layout while they run).
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const D = 480; // frame duration, open and close
const EDGE = 12; // open: minimum viewport margin above the stage top (first slim row / card)
const HOLD = 110; // close: the frame holds while the content fades out, then shrinks
type R = { left: number; top: number; width: number; height: number };

export function initPanel(stage: HTMLElement, setExpanded: (open: boolean, animate?: boolean) => void) {
  const q = <T extends HTMLElement>(s: string) => stage.querySelector<T>(s)!;
  const panel = q<HTMLElement>('#ppanel');
  const frame = q<HTMLElement>('.pframe');
  const inner = q<HTMLElement>('.pinner');
  const rail = q<HTMLElement>('.prail');
  const title = q<HTMLElement>('#ptitle');
  const meta = q<HTMLElement>('#pmeta');
  const body = q<HTMLElement>('#ppbody');
  const closeBtn = q<HTMLButtonElement>('.pclose');
  const rowsPre = q<HTMLElement>('#prows-pre');
  const rowsPost = q<HTMLElement>('#prows-post');
  const status = document.getElementById('pstatus'); // outside the stage: never inside a hidden container
  const tabs = [...stage.querySelectorAll<HTMLButtonElement>('.ptab')];
  const rows = [...stage.querySelectorAll<HTMLButtonElement>('.prow')];
  const slugs = tabs.map((t) => t.dataset.slug!);
  const grid = document.getElementById('pgrid')!;
  const tog = document.getElementById('pmore-toggle');
  const section = document.getElementById('projects')!;
  const pall = section.querySelector<HTMLElement>('.pall');
  const h2 = section.querySelector<HTMLElement>('h2')!;
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cardOf = (slug: string) => document.querySelector<HTMLElement>(`.pcard[data-slug="${slug}"]`);
  const tpl = (slug: string) => document.querySelector<HTMLTemplateElement>(`template[data-panel="${slug}"]`);
  const rect = (e: Element): R => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
  const shift = (r: R, dy: number): R => ({ ...r, top: r.top - dy });
  const mapTo = (from: R, to: R) =>
    `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`;
  const instant = (top: number) => scrollTo({ top, behavior: 'instant' as ScrollBehavior });
  const shown = (e: HTMLElement | null) => !!e && !e.hidden && e.getClientRects().length > 0;

  let cur: string | null = null;
  let opener: HTMLElement | null = null;
  let pushed = false;
  let target: string | null = null; // close towards another card (mobile CVM++ row)
  let anims: Animation[] = [];
  let busy: (() => void) | null = null; // finalises a running open/close animation
  let statusTimer = 0;
  // While the panel owns history entries, the browser must not restore scroll on back/forward: Chrome applies the
  // saved position AFTER popstate, which moved the page under the closing frame (measured: heading +87 px).
  let srPrev: ScrollRestoration | null = null;
  const manualScroll = () => { if (srPrev === null) { srPrev = history.scrollRestoration; history.scrollRestoration = 'manual'; } };
  const autoScroll = () => { if (srPrev !== null) { history.scrollRestoration = srPrev; srPrev = null; } };

  const hashSlug = () => {
    const m = /^#project-([a-z0-9-]+)$/.exec(location.hash);
    return m && slugs.includes(m[1]) ? m[1] : null;
  };
  const run = (el: Element, kf: Keyframe[], o: KeyframeAnimationOptions) => {
    const a = el.animate(kf, { easing: EASE, ...o });
    anims.push(a);
    return a;
  };
  const stopAnims = () => { anims.forEach((a) => a.cancel()); anims = []; };
  const announce = (text: string) => {
    if (!status) return;
    clearTimeout(statusTimer);
    statusTimer = window.setTimeout(() => (status.textContent = text), 0); // one tick after the stage is shown
  };
  const quiet = () => { clearTimeout(statusTimer); if (status) status.textContent = ''; };

  function fill(slug: string) {
    const t = tabs.find((x) => x.dataset.slug === slug)!;
    cur = slug;
    title.textContent = t.dataset.title ?? '';
    meta.textContent = t.dataset.meta ?? '';
    panel.setAttribute('aria-label', `${t.dataset.title} case study`);
    tabs.forEach((x) => (x.hidden = x === t));
    // mobile rows: earlier projects above the card, later ones below, original order
    const i = rows.findIndex((r) => r.dataset.slug === slug);
    rows.forEach((r, k) => { r.hidden = k === i; (k < i ? rowsPre : rowsPost).appendChild(r); });
    const tp = tpl(slug);
    body.replaceChildren(tp ? tp.content.cloneNode(true) : '');
    body.scrollTop = 0;
  }

  const freeze = (el: HTMLElement, r: R) => {
    el.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;margin:0;pointer-events:none`;
  };
  const setOpener = (slug: string) => {
    const b = cardOf(slug)?.querySelector<HTMLElement>('.pexp');
    b?.setAttribute('aria-expanded', 'true');
  };
  const clearOpeners = () => document.querySelectorAll('.pexp[aria-controls="ppanel"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
  const scrollBy1 = (d: number) => {
    if (Math.abs(d) <= 0.5) return 0;
    const y = scrollY;
    instant(y + d);
    return scrollY - y; // actual (the document may clamp)
  };

  function open(slug: string, from: HTMLElement | null, animate = true) {
    if (cur) { if (slug !== cur) switchTo(slug); return; }
    busy?.();
    opener = from ?? cardOf(slug)?.querySelector<HTMLElement>('.pexp') ?? null;
    manualScroll();
    if (animate) { history.pushState({ project: slug }, '', `#project-${slug}`); pushed = true; }
    const card = cardOf(slug);
    const anim = animate && !reduce();
    // read pass (layout is clean here)
    const F = anim && shown(card) ? rect(card!) : null;
    const y0 = h2.getBoundingClientRect().top;
    const G = F ? rect(grid) : null;
    // writes
    fill(slug);
    setOpener(slug);
    document.addEventListener('keydown', onKey);
    if (G) freeze(grid, G); else grid.hidden = true;
    if (tog) tog.hidden = true;
    stage.hidden = false;
    announce(`Showing ${title.textContent}`);
    let L: R | null = null;
    if (animate) {
      // one measure pass, one instant scroll: keep "Projects" at the same viewport y, reveal the card bottom, and
      // let the TOP win: the stage top (the first slim row on phones, else the card) always ends >= 12 px inside the
      // viewport, whether the h2 was scrolled off above or the bottom reveal would have pushed the rows out
      const L0 = rect(panel);
      const S0 = rect(stage);
      let d = h2.getBoundingClientRect().top - y0;
      const bottom = L0.top + L0.height - d;
      if (bottom > innerHeight) d += bottom - innerHeight;
      if (S0.top - d < EDGE) d = S0.top - EDGE;
      L = shift(L0, scrollBy1(d));
    } else {
      section.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });
    }
    title.focus({ preventScroll: true });
    if (!F || !G || !L) return;
    frame.style.willChange = 'transform';
    inner.style.willChange = 'opacity';
    const a = run(frame, [{ transform: mapTo(L, F) }, { transform: 'none' }], { duration: D });
    run(inner, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 170, easing: 'ease-out', fill: 'backwards' });
    run(rail, [{ opacity: 0, transform: 'translateX(16px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 120, fill: 'backwards' });
    for (const r of [rowsPre, rowsPost]) run(r, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: 160, easing: 'ease-out', fill: 'backwards' });
    if (pall) run(pall, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 220, easing: 'linear', fill: 'backwards' });
    run(grid, [{ opacity: 1 }, { opacity: 0 }], { duration: 190, easing: 'linear', fill: 'forwards' });
    const done = () => {
      if (busy !== done) return;
      busy = null;
      stopAnims();
      frame.style.willChange = inner.style.willChange = '';
      grid.hidden = true;
      grid.style.cssText = '';
    };
    busy = done;
    a.finished.then(done, () => {});
  }

  function switchTo(slug: string) {
    const y0 = panel.getBoundingClientRect().top;
    fill(slug);
    announce(`Showing ${title.textContent}`);
    history.replaceState(history.state, '', `#project-${slug}`);
    scrollBy1(panel.getBoundingClientRect().top - y0); // mobile: rows above the card changed; keep the card still
    title.focus({ preventScroll: true });
    if (!reduce()) {
      const a = inner.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE });
      a.finished.then(() => a.cancel(), () => {});
    }
  }

  function close(animate: boolean) {
    if (!cur) return;
    const slug = cur;
    const tslug = target ?? slug;
    target = null;
    cur = null;
    document.removeEventListener('keydown', onKey);
    busy?.();
    stopAnims();
    clearOpeners();
    quiet();
    const anim = animate && !reduce();
    // read pass (clean layout): the stage AND the panel, so freezing the stage never reflows it
    const y0 = h2.getBoundingClientRect().top;
    const S = rect(stage);
    const L = rect(panel);
    // writes
    const tcard = cardOf(tslug);
    if (tcard?.hidden) setExpanded(true, false);
    if (anim) freeze(stage, S); else stage.hidden = true;
    grid.style.cssText = '';
    grid.hidden = false;
    if (tog) tog.hidden = false;
    // one measure pass, one instant scroll: keep "Projects" still, unless that leaves the target card off-screen
    const T0 = shown(tcard) ? rect(tcard!) : null;
    let d = h2.getBoundingClientRect().top - y0;
    if (T0) {
      let top = T0.top - d;
      if (top + T0.height > innerHeight - 12) d += top + T0.height - (innerHeight - 12);
      top = T0.top - d;
      if (top < 12) d -= 12 - top;
    }
    const moved = scrollBy1(d);
    const o = tslug === slug && opener && document.contains(opener) && !opener.closest('[hidden]') ? opener : null;
    (o ?? tcard?.querySelector<HTMLElement>('.pexp'))?.focus({ preventScroll: true });
    if (!anim) { autoScroll(); return; }
    const T = T0 ? shift(T0, moved) : null;
    // choreography (mirror of open): content and rail fade out first while the frame holds; the frame then shrinks
    // onto the card (480 ms, same easing) and dissolves as it lands; the grid fades in underneath
    frame.style.willChange = 'transform, opacity';
    inner.style.willChange = 'opacity';
    const end: Animation[] = [];
    run(inner, [{ opacity: 1 }, { opacity: 0 }], { duration: 130, easing: 'linear', fill: 'forwards' });
    run(rail, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(16px)' }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
    for (const r of [rowsPre, rowsPost]) run(r, [{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
    if (T) {
      end.push(run(frame, [{ transform: 'none' }, { transform: mapTo(L, T) }], { duration: D, delay: HOLD, fill: 'forwards' }));
      end.push(run(frame, [{ opacity: 1 }, { opacity: 0 }], { duration: 190, delay: HOLD + D - 190, easing: 'linear', fill: 'forwards' }));
    } else {
      end.push(run(frame, [{ opacity: 1 }, { opacity: 0 }], { duration: 260, delay: HOLD, easing: 'linear', fill: 'forwards' }));
    }
    for (const el of [grid, tog, pall]) if (el) run(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 380, delay: 140, easing: 'linear', fill: 'backwards' });
    const done = () => {
      if (busy !== done) return;
      busy = null;
      stopAnims();
      frame.style.willChange = inner.style.willChange = '';
      stage.hidden = true;
      stage.style.cssText = '';
      autoScroll();
    };
    busy = done;
    Promise.all(end.map((a) => a.finished)).then(done, () => {});
  }

  function requestClose() {
    if (pushed) { pushed = false; history.back(); } // popstate -> sync() animates the close
    else { history.replaceState(null, '', location.pathname + location.search); close(true); }
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape' && cur) { e.preventDefault(); requestClose(); }
  }
  function sync() {
    const want = hashSlug();
    if (want) {
      const card = cardOf(want);
      if (card?.hidden) setExpanded(true, false);
      if (!cur) open(want, null, false);
      else if (want !== cur) switchTo(want);
    } else if (cur) { pushed = false; manualScroll(); close(true); }
  }

  closeBtn.addEventListener('click', requestClose);
  tabs.forEach((t) => t.addEventListener('click', () => switchTo(t.dataset.slug!)));
  rows.forEach((r) => r.addEventListener('click', () => {
    const s = r.dataset.slug!;
    if (r.hasAttribute('data-panel')) { if (s !== cur) switchTo(s); }
    else { target = s; requestClose(); } // no panel (CVM++): close onto its card
  }));
  rail.addEventListener('keydown', (e) => {
    const k = e.target as HTMLElement;
    if (!k.classList.contains('ptab') || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const vis = tabs.filter((x) => !x.hidden);
    const d = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
    vis[(vis.indexOf(k as HTMLButtonElement) + d + vis.length) % vis.length]?.focus();
  });
  addEventListener('popstate', sync);
  addEventListener('hashchange', sync);
  addEventListener('pagehide', autoScroll); // a reload restores scroll as usual
  sync(); // deep link

  return { open: (slug: string, from: HTMLElement | null) => open(slug, from) };
}
