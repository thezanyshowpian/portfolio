// Track B owns this file. STUB: replace the body of mount() (contract in types.ts).
export { default as css } from './content.css?inline'; // injected by registry.ts (Astro drops CSS of lazy chunks)
import type { TabContext, TabHandle } from './types.ts';

export function mount(container: HTMLElement, _ctx: TabContext): TabHandle {
  const h = document.createElement('h2');
  h.textContent = 'Site content';
  container.append(h);
  return { isDirty: () => false };
}
