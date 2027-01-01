// The Dashboard tab: overview numbers and backups. Read-only apart from "Back up now", so it is never dirty.
export { default as css } from './dashboard.css?inline'; // injected by registry.ts (Astro drops CSS of lazy chunks)
import type { Overview, RunSummary } from '../../server/dashboard.ts';
import { refocus } from '../focus.ts';
import type { TabContext, TabHandle } from './types.ts';

type Step = { run: RunSummary; done: boolean; busy: boolean };

const ERRORS: Record<string, string> = {
  r2_unavailable: 'File storage (R2) is not connected, so backups are off. See the Admin section of the README.',
  not_found: 'That backup is no longer stored. Press Refresh.',
  server_error: 'The server could not do that. Check that database migration 0008 has been applied, then try again.',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}

const size = (b: number | null) => (b === null ? 'unknown' : b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 ** 2).toFixed(1)} MB`);
const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const card = (id: string, title: string, ...kids: Node[]) => el('section', { class: 'dcard', id: `dashboard-${id}`, 'aria-labelledby': `dashboard-${id}-h` }, el('h3', { id: `dashboard-${id}-h` }, title), ...kids);
const facts = (rows: [string, string][]) => el('dl', {}, ...rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]));
const note = (text: string, cls = 'muted') => el('p', { class: cls }, text);

function postsCard(d: Overview) {
  const p = d.posts;
  if (!p) return card('posts', 'Posts', note('Post counts could not be read.'));
  return card(
    'posts',
    'Posts',
    facts([['Published', String(p.published)], ['Drafts', String(p.draft)], ['Scheduled', String(p.scheduled)], ['In the trash', String(p.trashed)]]),
    note(p.next ? `Next: "${p.next.title}" on ${when(p.next.publish_at)}.` : 'Nothing is scheduled.'),
  );
}

function storageCard(d: Overview) {
  const s = d.storage;
  return card(
    'storage',
    'Storage and documents',
    facts([
      ['Images and videos', s.media_bytes === null ? 'unknown' : `${size(s.media_bytes)} in ${s.media_files} files`],
      ['Database', size(s.db_bytes)],
      ['Stored backups', size(s.backup_bytes)],
      ['Documents', d.documents ? `${d.documents.total} (${d.documents.enabled} in use)` : 'not set up yet'],
    ]),
  );
}

function aiCard(d: Overview) {
  const a = d.ai;
  if (!a) return card('ai', 'AI calls', note('No usage data. Apply database migration 0008.'));
  const max = Math.max(1, ...a.days.map((x) => x.calls));
  const rows = a.days.map((x) => {
    const bar = el('span', { class: 'dbar', 'aria-hidden': 'true' });
    bar.style.width = `${(100 * x.calls) / max}%`;
    return el('tr', {}, el('th', { scope: 'row' }, x.day.slice(5)), el('td', { class: 'dtrack' }, bar), el('td', { class: 'dnum' }, String(x.calls)), el('td', { class: 'dnum' }, String(x.answered)));
  });
  const head = el('tr', {}, el('th', { scope: 'col' }, 'Day'), el('th', { scope: 'col' }, el('span', { class: 'dsr' }, 'Chart')), el('th', { scope: 'col' }, 'Calls'), el('th', { scope: 'col' }, 'Answered'));
  return card(
    'ai',
    'AI calls',
    note(`Today: ${a.today >= a.count_ceiling ? `${a.count_ceiling} or more (counting stops there)` : a.today} of ${a.cap} (DAILY_CAP).${a.enabled ? '' : ' Predictions are switched off (PREDICT_ENABLED).'}`, 'dbig'),
    note(`The daily cap is enforced per Cloudflare data centre; this count is for all of them. One visitor may cause ${a.visitor_limit} calls a day. Days are UTC.`),
    el('table', { class: 'dchart' }, el('caption', { class: 'dsr' }, 'AI calls in the last 14 days'), el('thead', {}, head), el('tbody', {}, ...rows)),
  );
}

function commentsCard(d: Overview) {
  const c = d.comments;
  if (!c) return card('comments', 'Comments', note('No comment data. Apply database migration 0009.'));
  return card('comments', 'Comments', note(c.pending ? `${c.pending} waiting for your approval (see the Comments tab).` : 'Nothing waiting for approval.', 'dbig'), note(`${c.approved} published.`));
}

function auditCard(d: Overview) {
  if (!d.audit) return card('audit', 'Recent changes', note('The audit log could not be read.'));
  if (!d.audit.length) return card('audit', 'Recent changes', note('Nothing yet.'));
  return card('audit', 'Recent changes', el('ul', { class: 'dlist' }, ...d.audit.map((e) => el('li', {}, el('span', { class: 'muted' }, when(e.at)), ` ${e.action} ${e.entity}: ${e.summary}`))));
}

export function mount(container: HTMLElement, ctx: TabContext): TabHandle {
  const fail = (e: unknown) => ctx.say(ctx.describe(e, ERRORS), 'err');
  const refresh = el('button', { type: 'button', class: 'btn', id: 'dashboard-refresh' }, 'Refresh');
  const backupNow = el('button', { type: 'button', class: 'btn primary', id: 'dashboard-backup-now' }, 'Back up now');
  const progress = el('p', { class: 'muted', id: 'dashboard-progress', role: 'status' });
  const backupBody = el('div', { id: 'dashboard-backup-body' });
  const about = note(
    'A backup is a copy of the database (posts, site text, documents, comments and the change log), not of uploaded images, videos or résumé files. One is made automatically every night; the newest of each of the last 14 days is kept. "Back up now" makes an extra copy, for example before a big change; the newest 5 of those are kept as well.',
    'hint',
  );
  about.id = 'dashboard-backup-about';
  const backupCard = card('backup', 'Backups', about, backupBody, el('div', { class: 'row' }, backupNow), progress);
  const cards = el('div', { class: 'dgrid' });
  container.append(el('div', { class: 'row' }, el('h2', {}, 'Dashboard'), refresh), cards);
  cards.append(note('Loading...'));
  let working = false;

  /** Fetches the parts one by one (each request stays small on the server) and saves them as one file. */
  async function download(run: RunSummary, button: HTMLButtonElement) {
    button.disabled = true;
    try {
      const chunks: Blob[] = [];
      const paths = ['manifest', ...Array.from({ length: run.parts }, (_, i) => `parts/${i + 1}`)];
      for (const [i, p] of paths.entries()) {
        progress.textContent = `Downloading ${i + 1} of ${paths.length}...`;
        const r = await fetch(`/api/admin/dashboard/backups/${run.id}/${p}`, { credentials: 'same-origin' });
        if (!r.ok) throw new Error(String(r.status));
        chunks.push(await r.blob());
      }
      const url = URL.createObjectURL(new Blob(chunks, { type: 'application/x-ndjson' }));
      el('a', { href: url, download: `portfolio-backup-${run.name}.jsonl` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      progress.textContent = 'Download ready. Keep the file private: it holds drafts and the audit log.';
    } catch {
      progress.textContent = 'The download did not finish. Try again.';
      ctx.say('The backup could not be downloaded.', 'err');
    } finally {
      button.disabled = false;
      refocus(button, backupNow);
    }
  }

  function renderBackup(d: Overview) {
    const b = d.backup;
    backupBody.replaceChildren();
    backupNow.disabled = working || !b.r2 || !b.ready;
    if (!b.r2) return void backupBody.append(note(ERRORS.r2_unavailable, 'hint warn'));
    if (!b.ready) return void backupBody.append(note('Backups need database migration 0008.', 'hint warn'));
    const ok = b.last_ok;
    if (b.stale) backupBody.append(note(ok ? 'Warning: the last good backup is more than 48 hours old.' : 'Warning: there is no good backup yet.', 'hint warn'));
    if (ok) {
      backupBody.append(facts([['Last good backup', when(ok.finished_at ?? ok.started_at)], ['Size', `${size(ok.bytes)}, ${ok.rows} rows`], ['Status', ok.consistent ? 'complete' : 'complete, but edited while copying']]));
    }
    if (b.last && b.last.status !== 'ok') {
      backupBody.append(note(`Latest run (${when(b.last.started_at)}): ${b.last.status}${b.last.error ? `, ${b.last.error}` : ''}.`, b.last.status === 'failed' ? 'hint warn' : 'muted'));
    }
    const stored = b.runs.filter((r) => r.status === 'ok');
    if (stored.length) {
      backupBody.append(
        el(
          'ul',
          { class: 'dlist', 'aria-label': 'Stored backups' },
          ...stored.map((r) => {
            const button = el('button', { type: 'button', class: 'btn small', 'aria-label': `Download backup of ${when(r.started_at)}` }, 'Download');
            button.addEventListener('click', () => void download(r, button));
            return el('li', {}, el('span', {}, `${when(r.started_at)} (${r.source}, ${size(r.bytes)})`), button);
          }),
        ),
      );
    }
  }

  async function load() {
    try {
      const d = await ctx.api<Overview>('GET', '/dashboard');
      // the cards are drawn anew, and the backup card moves: keep the focus on the same button
      const held = (cards.contains(document.activeElement) && (document.activeElement as HTMLElement)) || null;
      const label = held?.getAttribute('aria-label');
      renderBackup(d);
      cards.replaceChildren(backupCard, commentsCard(d), aiCard(d), postsCard(d), storageCard(d), auditCard(d));
      if (held) refocus(held, () => (label ? cards.querySelector<HTMLElement>(`[aria-label="${label}"]`) : null), backupNow, refresh);
    } catch (e) {
      cards.replaceChildren(note('The dashboard could not be loaded. Press Refresh to try again.'));
      fail(e);
    }
  }

  async function runBackup() {
    working = true;
    backupNow.disabled = true;
    progress.textContent = 'Starting the backup...';
    try {
      let s = await ctx.api<Step>('POST', '/dashboard/backup', {});
      let waits = 0;
      while (!s.done) {
        s = await ctx.api<Step>('POST', '/dashboard/backup', { run: s.run.id });
        progress.textContent = `Backing up: ${s.run.parts} parts, ${size(s.run.bytes)}...`;
        if (s.busy || s.run.error) {
          if (++waits > 60) throw new Error('busy');
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      const good = s.run.status === 'ok';
      progress.textContent = good ? `Backup finished: ${s.run.rows} rows, ${size(s.run.bytes)}.` : `The backup failed: ${s.run.error ?? 'unknown error'}.`;
      ctx.say(progress.textContent, good ? 'ok' : 'err');
    } catch (e) {
      progress.textContent = 'The backup is not finished. Press "Back up now" to continue it; the nightly job also resumes it.';
      fail(e);
    } finally {
      working = false;
      await load();
      refocus(backupNow, refresh);
    }
  }

  backupNow.addEventListener('click', () => void runBackup());
  refresh.addEventListener('click', () => void load());
  void load();
  return { isDirty: () => false, onShow: () => void load() };
}
