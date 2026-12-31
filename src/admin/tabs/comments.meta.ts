// ready: false hides the tab (see types.ts).
import type { TabMeta } from './types.ts';

const meta: TabMeta = { label: 'Comments', ready: true, badge: (api) => api<{ pending: number | null }>('GET', '/comments/pending').then((r) => r.pending) };
export default meta;
