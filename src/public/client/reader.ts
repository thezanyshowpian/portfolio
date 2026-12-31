// Reader enhancements for the public blog. Progressive: the page is complete without this script.
// Runs on every blog page but does nothing unless the page has a post body / share buttons. No heavy libraries;
// the lightbox is a lazy chunk loaded on the first image tap.

function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(text));
  return Promise.resolve(legacyCopy(text));
}
function legacyCopy(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}
function flash(btn: HTMLButtonElement, label: string, ms = 1600) {
  const prev = btn.dataset.label ?? btn.textContent ?? '';
  btn.dataset.label = prev;
  btn.textContent = label;
  clearTimeout(Number(btn.dataset.t));
  btn.dataset.t = String(setTimeout(() => { btn.textContent = prev; }, ms));
}

function codeCopy(body: HTMLElement) {
  body.querySelectorAll<HTMLElement>('.code').forEach((blk) => {
    const bar = blk.querySelector('.code-bar');
    const code = blk.querySelector('pre');
    if (!bar || !code || bar.querySelector('button')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Copy';
    b.setAttribute('aria-label', 'Copy code');
    b.addEventListener('click', () => {
      copyText(code.innerText.replace(/\n$/, '')).then((ok) => flash(b, ok ? 'Copied' : 'Press Ctrl+C'));
    });
    bar.append(b);
  });
}

function zoom(body: HTMLElement) {
  body.querySelectorAll<HTMLImageElement>('.fig img').forEach((img) => {
    if (img.closest('.zoom')) return;
    img.setAttribute('data-zoom', '');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'zoom';
    btn.setAttribute('aria-label', `View image larger${img.alt ? `: ${img.alt}` : ''}`);
    img.replaceWith(btn);
    btn.append(img);
    btn.addEventListener('click', () => {
      import('../../components/projects/lightbox.ts').then((m) => m.openLightbox(btn));
    });
  });
}

function labelChecks(body: HTMLElement) {
  body.querySelectorAll<HTMLInputElement>('li > input[type="checkbox"]').forEach((c) => {
    if (c.getAttribute('aria-label')) return;
    c.setAttribute('aria-label', (c.parentElement?.textContent ?? '').trim().slice(0, 80) || 'Task');
  });
}

function scrollable(body: HTMLElement) {
  body.querySelectorAll<HTMLElement>('pre, .katex-display').forEach((n) => {
    if (n.scrollWidth > n.clientWidth) n.setAttribute('tabindex', '0');
  });
}

function youtube(body: HTMLElement) {
  body.querySelectorAll<HTMLElement>('.embed-yt[data-yt]').forEach((box) => {
    const id = box.dataset.yt ?? '';
    if (!/^[\w-]{11}$/.test(id) || box.querySelector('button')) return;
    const link = box.querySelector<HTMLElement>('a');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'yt-play';
    b.setAttribute('aria-label', 'Play video');
    const s = document.createElement('span');
    s.textContent = 'Play video';
    b.append(s);
    link?.setAttribute('hidden', '');
    box.append(b);
    b.addEventListener('click', () => {
      const f = document.createElement('iframe');
      f.src = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`;
      f.title = 'YouTube video player';
      f.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
      f.setAttribute('allowfullscreen', '');
      f.referrerPolicy = 'strict-origin-when-cross-origin';
      b.replaceWith(f);
      f.focus();
    });
  });
}

function vimeo(body: HTMLElement) {
  body.querySelectorAll<HTMLElement>('.embed-vimeo[data-vimeo]').forEach((box) => {
    const id = box.dataset.vimeo ?? '';
    const hash = box.dataset.vimeoH ?? '';
    if (!/^\d{1,12}$/.test(id) || (hash && !/^[0-9a-f]{6,16}$/.test(hash)) || box.querySelector('button')) return;
    const link = box.querySelector<HTMLElement>('a');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'yt-play';
    b.setAttribute('aria-label', 'Play video');
    const s = document.createElement('span');
    s.textContent = 'Play video';
    b.append(s);
    link?.setAttribute('hidden', '');
    box.append(b);
    b.addEventListener('click', () => {
      const f = document.createElement('iframe');
      f.src = `https://player.vimeo.com/video/${id}?${hash ? `h=${hash}&` : ''}dnt=1&autoplay=1`;
      f.title = 'Vimeo video player';
      f.allow = 'autoplay; fullscreen; picture-in-picture';
      f.setAttribute('allowfullscreen', '');
      f.referrerPolicy = 'strict-origin-when-cross-origin';
      b.replaceWith(f);
      f.focus();
    });
  });
}

function tocAndProgress(body: HTMLElement) {
  const bar = document.querySelector<HTMLElement>('.rprog > i');
  const links = [...document.querySelectorAll<HTMLAnchorElement>('.toc a[href^="#"]')];
  const heads = [...new Set(links.map((a) => a.getAttribute('href')!.slice(1)))]
    .map((id) => document.getElementById(id))
    .filter((e): e is HTMLElement => !!e);
  let queued = false;
  const update = () => {
    queued = false;
    if (bar) {
      const r = body.getBoundingClientRect();
      const total = r.height - innerHeight * 0.5;
      bar.style.transform = `scaleX(${total > 0 ? Math.min(1, Math.max(0, -r.top / total)) : 0})`;
    }
    if (!heads.length) return;
    let cur = '';
    for (const h of heads) {
      if (h.getBoundingClientRect().top <= 120) cur = h.id;
      else break;
    }
    for (const a of links) {
      const on = a.getAttribute('href') === `#${cur}`;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    }
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue, { passive: true });
  update();
  document.querySelector<HTMLDetailsElement>('.toc-top')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('a')) (e.currentTarget as HTMLDetailsElement).open = false;
  });
}

function share() {
  document.querySelectorAll<HTMLButtonElement>('.js-copy').forEach((b) => {
    b.addEventListener('click', () => {
      copyText(b.dataset.url || location.href).then((ok) => flash(b, ok ? 'Link copied' : 'Copy failed'));
    });
  });
}

share();
const commentForm = document.querySelector<HTMLFormElement>('.cm-form');
if (commentForm) {
  import('./comments.ts').then(
    (m) => m.initComments(commentForm),
    () => {
      const status = commentForm.querySelector('.cm-status');
      if (status) status.textContent = 'The comment form could not be loaded. Please reload the page.';
    },
  );
}
const body = document.querySelector<HTMLElement>('.post-body');
if (body) {
  codeCopy(body);
  zoom(body);
  youtube(body);
  vimeo(body);
  labelChecks(body);
  scrollable(body);
  addEventListener('load', () => scrollable(body));
  tocAndProgress(body);
}
