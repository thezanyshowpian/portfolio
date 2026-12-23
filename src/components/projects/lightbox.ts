// Figure lightbox: tap an image in a project story to see it at a readable size. One dialog, created on first use.
// Pan = the native scroll of the container, zoom = native pinch (touch-action: pan-x pan-y pinch-zoom). Closes with
// the X, Esc (only the lightbox: the panel behind keeps its own Esc), the backdrop, or Back (one history entry with
// the SAME url, so the panel's hash logic never sees it).
let root: HTMLElement | null = null;
let opener: HTMLElement | null = null;
let pushed = false;
let htmlOverflow = '';

function onKey(e: KeyboardEvent) {
  if (!root) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
  if (e.key !== 'Tab') return;
  const items = [...root.querySelectorAll<HTMLElement>('.lb-x, .lb-sc')];
  const i = items.indexOf(document.activeElement as HTMLElement);
  const n = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i < 0 || i === items.length - 1 ? 0 : i + 1);
  e.preventDefault();
  items[n].focus({ preventScroll: true });
}
const onPop = () => close(true);
const onFocusIn = (e: FocusEvent) => {
  if (root && !root.contains(e.target as Node)) root.querySelector<HTMLElement>('.lb-x')!.focus({ preventScroll: true });
};

export function close(viaPop = false) {
  if (!root) return;
  removeEventListener('keydown', onKey, true);
  removeEventListener('popstate', onPop);
  document.removeEventListener('focusin', onFocusIn);
  root.remove();
  root = null;
  document.documentElement.style.overflow = htmlOverflow;
  const o = opener;
  opener = null;
  if (o?.isConnected) o.focus({ preventScroll: true });
  if (pushed && !viaPop) history.back();
  pushed = false;
}

export function openLightbox(btn: HTMLElement) {
  const img = btn.querySelector('img');
  if (!img || root) return;
  opener = btn;
  const cap = btn.closest('figure')?.querySelector('figcaption')?.textContent || img.alt;
  root = document.createElement('div');
  root.className = 'lb';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-labelledby', 'lb-cap');
  const label = document.createElement('p');
  label.id = 'lb-cap';
  label.className = 'sr-only';
  label.textContent = cap;
  const x = document.createElement('button');
  x.type = 'button';
  x.className = 'lb-x';
  x.setAttribute('aria-label', 'Close image');
  x.textContent = '\u2715';
  const sc = document.createElement('div');
  sc.className = 'lb-sc';
  sc.tabIndex = 0;
  sc.setAttribute('role', 'group');
  sc.setAttribute('aria-label', 'Image, scroll to pan');
  const big = new Image();
  big.src = img.currentSrc || img.src;
  big.alt = img.alt;
  if (img.getAttribute('width')) { big.width = +img.getAttribute('width')!; big.height = +img.getAttribute('height')!; big.style.setProperty('--nw', String(big.width)); }
  sc.append(big);
  root.append(label, x, sc);
  x.addEventListener('click', () => close());
  sc.addEventListener('click', (e) => { if (e.target !== big) close(); });
  history.pushState({ lb: 1 }, '', location.href);
  pushed = true;
  htmlOverflow = document.documentElement.style.overflow;
  document.documentElement.style.overflow = 'hidden';
  document.body.append(root);
  addEventListener('keydown', onKey, true);
  addEventListener('popstate', onPop);
  document.addEventListener('focusin', onFocusIn);
  x.focus({ preventScroll: true });
}
