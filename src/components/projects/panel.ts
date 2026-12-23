// Case-study panel v2: the card expands IN PLACE inside the Projects section.
// Compositor-only FLIP on the .pframe shell; content crossfades; no scroll lock, no dialog, no per-frame JS.
const EASE = 'cubic-bezier(.2,.8,.2,1)';
type R = { left: number; top: number; width: number; height: number };

export function initPanel(stage: HTMLElement, setExpanded: (open: boolean) => void) {
  const q = <T extends HTMLElement>(s: string) => stage.querySelector<T>(s)!;
  const panel = q<HTMLElement>('#ppanel');
  const frame = q<HTMLElement>('.pframe');
  const inner = q<HTMLElement>('.pinner');
  const rail = q<HTMLElement>('.prail');
  const title = q<HTMLElement>('#ptitle');
  const meta = q<HTMLElement>('#pmeta');
  const body = q<HTMLElement>('#ppbody');
  const status = q<HTMLElement>('#pstatus');
  const closeBtn = q<HTMLButtonElement>('.pclose');
  const tabs = [...stage.querySelectorAll<HTMLButtonElement>('.ptab')];
  const slugs = tabs.map((t) => t.dataset.slug!);
  const grid = document.getElementById('pgrid')!;
  const tog = document.getElementById('pmore-toggle');
  const section = document.getElementById('projects')!;
  const h2 = section.querySelector<HTMLElement>('h2')!;
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cardOf = (slug: string) => document.querySelector<HTMLElement>(`.pcard[data-slug="${slug}"]`);
  const tpl = (slug: string) => document.querySelector<HTMLTemplateElement>(`template[data-panel="${slug}"]`);
  const rect = (e: Element): R => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
  const mapTo = (from: R, to: R) =>
    `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`;
  const instant = (top: number) => scrollTo({ top, behavior: 'instant' as ScrollBehavior });

  let cur: string | null = null;
  let opener: HTMLElement | null = null;
  let pushed = false;
  let anims: Animation[] = [];
  let busy: (() => void) | null = null; // finalises a running open/close animation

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

  function fill(slug: string) {
    const t = tabs.find((x) => x.dataset.slug === slug)!;
    cur = slug;
    title.textContent = t.dataset.title ?? '';
    meta.textContent = t.dataset.meta ?? '';
    panel.setAttribute('aria-label', `${t.dataset.title} case study`);
    tabs.forEach((x) => (x.hidden = x === t));
    const tp = tpl(slug);
    body.replaceChildren(tp ? tp.content.cloneNode(true) : '');
    body.scrollTop = 0;
    status.textContent = `Showing ${t.dataset.title}`;
  }

  // keep the "Projects" heading at the same viewport y after a layout swap (instant, never smooth)
  const anchor = (y0: number) => {
    const d = h2.getBoundingClientRect().top - y0;
    if (Math.abs(d) > 0.5) instant(scrollY + d);
  };
  const freeze = (el: HTMLElement, r: R) => {
    el.style.cssText = `position:fixed;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;margin:0;pointer-events:none`;
  };
  const setOpener = (slug: string) => {
    const b = cardOf(slug)?.querySelector<HTMLElement>('.pexp');
    b?.setAttribute('aria-expanded', 'true');
  };
  const clearOpeners = () => document.querySelectorAll('.pexp[aria-controls="ppanel"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));

  function open(slug: string, from: HTMLElement | null, animate = true) {
    if (cur) { if (slug !== cur) switchTo(slug); return; }
    busy?.();
    opener = from ?? cardOf(slug)?.querySelector<HTMLElement>('.pexp') ?? null;
    if (animate) { history.pushState({ project: slug }, '', `#project-${slug}`); pushed = true; }
    const card = cardOf(slug);
    const anim = animate && !reduce();
    const F = anim && card && !card.hidden && card.getClientRects().length ? rect(card) : null;
    const y0 = h2.getBoundingClientRect().top;
    const G = F ? rect(grid) : null;
    fill(slug);
    setOpener(slug);
    document.addEventListener('keydown', onKey);
    if (G) freeze(grid, G); else grid.hidden = true;
    if (tog) tog.hidden = true;
    stage.hidden = false;
    if (animate) {
      anchor(y0);
      const r = panel.getBoundingClientRect();
      if (r.bottom > innerHeight) {
        const need = Math.min(r.bottom - innerHeight, r.top - 12);
        if (need > 0) instant(scrollY + need);
      }
    } else {
      section.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });
    }
    title.focus({ preventScroll: true });
    if (!F || !G) { stage.hidden = false; return; }
    const L = rect(panel);
    frame.style.willChange = 'transform';
    inner.style.willChange = 'opacity';
    const a = run(frame, [{ transform: mapTo(L, F) }, { transform: 'none' }], { duration: 480 });
    run(inner, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 170, easing: 'ease-out', fill: 'backwards' });
    run(rail, [{ opacity: 0, transform: 'translateX(16px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 120, fill: 'backwards' });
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
    fill(slug);
    history.replaceState(history.state, '', `#project-${slug}`);
    title.focus({ preventScroll: true });
    if (!reduce()) {
      const a = inner.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: EASE });
      a.finished.then(() => a.cancel(), () => {});
    }
  }

  function close(animate: boolean) {
    if (!cur) return;
    const slug = cur;
    cur = null;
    document.removeEventListener('keydown', onKey);
    busy?.();
    stopAnims();
    clearOpeners();
    const o = opener && document.contains(opener) && !opener.closest('[hidden]') ? opener : null;
    const y0 = h2.getBoundingClientRect().top;
    const L = rect(panel);
    const anim = animate && !reduce();
    if (anim) freeze(stage, L);
    grid.style.cssText = '';
    grid.hidden = false;
    if (tog) tog.hidden = false;
    if (!anim) stage.hidden = true;
    anchor(y0);
    const card = cardOf(slug);
    (o ?? card?.querySelector<HTMLElement>('.pexp'))?.focus({ preventScroll: true });
    if (!anim) return;
    const T = card && !card.hidden && card.getClientRects().length ? rect(card) : null;
    frame.style.willChange = 'transform';
    inner.style.willChange = 'opacity';
    const a = T
      ? run(frame, [{ transform: 'none' }, { transform: mapTo(L, T) }], { duration: 400, fill: 'forwards' })
      : run(stage, [{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' });
    run(inner, [{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-in', fill: 'forwards' });
    run(rail, [{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-in', fill: 'forwards' });
    run(grid, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 160, easing: 'linear', fill: 'backwards' });
    const done = () => {
      if (busy !== done) return;
      busy = null;
      stopAnims();
      frame.style.willChange = inner.style.willChange = '';
      stage.hidden = true;
      stage.style.cssText = '';
    };
    busy = done;
    a.finished.then(done, () => {});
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
      if (card?.hidden) setExpanded(true);
      if (!cur) open(want, null, false);
      else if (want !== cur) switchTo(want);
    } else if (cur) { pushed = false; close(true); }
  }

  closeBtn.addEventListener('click', requestClose);
  tabs.forEach((t) => t.addEventListener('click', () => switchTo(t.dataset.slug!)));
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
  sync(); // deep link

  return { open: (slug: string, from: HTMLElement | null) => open(slug, from) };
}
