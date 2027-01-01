// Keeps keyboard focus on something useful after an action: disabling, hiding or re-rendering the control that was used
// drops focus to <body>.
export const usable = (e: Element | null | undefined): e is HTMLElement =>
  !!e && e !== document.body && e.isConnected && !(e as HTMLButtonElement).disabled && e.getClientRects().length > 0;

type Target = HTMLElement | null | undefined | (() => HTMLElement | null | undefined);

/** Focuses the first usable target, but only if focus has been lost: it never takes it from where the user is. */
export function refocus(...targets: Target[]): void {
  if (usable(document.activeElement)) return;
  for (const [i, t] of targets.entries()) {
    const e = typeof t === 'function' ? t() : t;
    if (!usable(e)) continue;
    // back on the control that was used: do not move the page under the user. Elsewhere: show where focus went.
    e.focus({ preventScroll: i === 0 });
    return;
  }
}
