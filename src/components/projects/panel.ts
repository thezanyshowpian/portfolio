// Case-study panel: grows from the clicked card, vertical tabs on the right, hash deep-link.
const EASE = 'cubic-bezier(.2,.8,.2,1)';

export function initPanel(panel: HTMLElement, setExpanded: (open: boolean) => void) {
  const title = panel.querySelector<HTMLElement>('#ptitle')!;
  const body = panel.querySelector<HTMLElement>('#ppbody')!;
  const closeBtn = panel.querySelector<HTMLButtonElement>('.pclose')!;
  const tabs = [...panel.querySelectorAll<HTMLButtonElement>('.ptab')];
  const slugs = tabs.map((t) => t.dataset.slug!);
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const cardOf = (slug: string) => document.querySelector<HTMLElement>(`.pcard[data-slug="${slug}"]`);
  const tpl = (slug: string) => document.querySelector<HTMLTemplateElement>(`template[data-panel="${slug}"]`);

  document.body.appendChild(panel); // sibling of page content so the page can be made inert
  let cur: string | null = null;
  let opener: HTMLElement | null = null;
  let pushed = false;
  let anim: Animation | null = null;
  let inerted: HTMLElement[] = [];

  const hashSlug = () => {
    const m = /^#project-([a-z0-9-]+)$/.exec(location.hash);
    return m && slugs.includes(m[1]) ? m[1] : null;
  };
  const rectClip = (slug: string) => {
    const c = cardOf(slug);
    if (!c || c.hidden) return null;
    const r = c.getBoundingClientRect();
    const w = document.documentElement.clientWidth;
    if (r.width === 0 || r.bottom < 0 || r.top > innerHeight) return null;
    return `inset(${Math.max(0, r.top)}px ${Math.max(0, w - r.right)}px ${Math.max(0, innerHeight - r.bottom)}px ${Math.max(0, r.left)}px round 14px)`;
  };
  const FULL = 'inset(0px 0px 0px 0px round 0px)';

  function lock() {
    document.documentElement.classList.add('plock');
    if (inerted.length) return;
    inerted = [...document.body.children].filter((e): e is HTMLElement => e instanceof HTMLElement && e !== panel && !e.inert && e.tagName !== 'SCRIPT');
    inerted.forEach((e) => (e.inert = true));
  }
  function unlock() {
    document.documentElement.classList.remove('plock', 'plock-done');
    dispatchEvent(new Event('resize')); // let the backdrop catch up once
    inerted.forEach((e) => (e.inert = false));
    inerted = [];
  }

  function show(slug: string, animate: boolean) {
    cur = slug;
    const t = tabs.find((x) => x.dataset.slug === slug)!;
    title.textContent = t.dataset.title ?? '';
    tabs.forEach((x) => {
      const on = x === t;
      x.setAttribute('aria-selected', String(on));
      x.tabIndex = on ? 0 : -1;
    });
    body.setAttribute('aria-labelledby', t.id);
    const tp = tpl(slug);
    body.replaceChildren(tp ? tp.content.cloneNode(true) : '');
    body.scrollTop = 0;
    if (animate && !reduce()) {
      body.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: EASE });
    }
  }

  function open(slug: string, from: HTMLElement | null, animate = true) {
    if (cur) { if (slug !== cur) { show(slug, true); history.replaceState(history.state, '', `#project-${slug}`); } return; }
    anim?.cancel(); anim = null;
    opener = from ?? cardOf(slug)?.querySelector<HTMLElement>('.pexp') ?? null;
    if (animate) { history.pushState({ project: slug }, '', `#project-${slug}`); pushed = true; }
    const from_ = animate ? rectClip(slug) : null;
    show(slug, false);
    panel.hidden = false;
    lock();
    if (animate && !reduce()) {
      anim = from_
        ? panel.animate([{ clipPath: from_ }, { clipPath: FULL }], { duration: 480, easing: EASE })
        : panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, easing: EASE });
      const a = anim;
      a.finished.then(() => { if (cur && anim === a) document.documentElement.classList.add('plock-done'); }, () => {});
    } else document.documentElement.classList.add('plock-done');
    title.focus({ preventScroll: true });
  }

  function close(animate: boolean) {
    if (!cur) return;
    const slug = cur;
    cur = null;
    const finish = () => {
      if (cur) return; // reopened meanwhile
      panel.hidden = true;
      anim = null;
      unlock();
      const o = opener && document.contains(opener) && !opener.closest('[hidden]') ? opener : cardOf(slug)?.querySelector<HTMLElement>('.pexp');
      o?.focus({ preventScroll: true });
    };
    anim?.cancel();
    document.documentElement.classList.remove('plock-done');
    if (animate && !reduce()) {
      const to = rectClip(slug);
      anim = to
        ? panel.animate([{ clipPath: FULL }, { clipPath: to }], { duration: 400, easing: EASE, fill: 'forwards' })
        : panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, easing: EASE, fill: 'forwards' });
      anim.finished.then(finish, () => {});
    } else finish();
  }

  function requestClose() {
    if (pushed) { pushed = false; history.back(); } // popstate -> sync() animates the close
    else { history.replaceState(null, '', location.pathname + location.search); close(true); }
  }

  function sync() {
    const want = hashSlug();
    if (want) {
      const card = cardOf(want);
      if (card?.hidden) setExpanded(true);
      if (!cur) open(want, null, false);
      else if (want !== cur) show(want, true);
    } else if (cur) { pushed = false; close(true); }
  }

  closeBtn.addEventListener('click', requestClose);
  tabs.forEach((t) => t.addEventListener('click', () => open(t.dataset.slug!, null)));
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); requestClose(); return; }
    const k = e.target as HTMLElement;
    if (k.classList.contains('ptab') && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const d = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
      const n = tabs[(tabs.indexOf(k as HTMLButtonElement) + d + tabs.length) % tabs.length];
      n.focus(); n.click();
      return;
    }
    if (e.key !== 'Tab') return;
    const f = [...panel.querySelectorAll<HTMLElement>('button, a[href], [tabindex]:not([tabindex="-1"])')].filter((x) => !x.closest('[hidden]') && x.getClientRects().length);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === title)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  addEventListener('popstate', sync);
  addEventListener('hashchange', sync);
  sync(); // deep link

  return { open: (slug: string, from: HTMLElement | null) => open(slug, from) };
}
