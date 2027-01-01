// ready: false hides the tab (see types.ts).
import type { TabMeta } from './types.ts';

/** The number(s) on the tab button: waiting for approval, and in spam (real comments can land there). */
export const waiting = (pending: number | null, spam: number | null | undefined) => (spam ? `${pending ? `${pending}, ` : ''}${spam} spam` : pending);

const meta: TabMeta = { label: 'Comments', ready: true, badge: (api) => api<{ pending: number | null; spam?: number | null }>('GET', '/comments/pending').then((r) => waiting(r.pending, r.spam)) };
export default meta;
