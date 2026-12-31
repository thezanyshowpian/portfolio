// Preview of one section: the whole home page as the server would build it, cut down to that section. It is shown in a
// fully sandboxed frame (no scripts), so the parts the page draws with scripts are filled in here.
import { run } from '../../components/terminal/commands.ts';
import type { SkillsData } from '../../server/content-render.ts';
import type { Section } from './content-repo.ts';

const CSS = `
  section.s { min-height: 0; padding: 24px 0; }
  .fitwrap, #hero .model, #cmlp, .modal { display: none !important; }
  .contact-list { position: static !important; width: auto !important; height: auto !important; clip-path: none !important; }
`;

export function previewDoc(html: string, sec: Section): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const root = doc.documentElement;
  const theme = document.documentElement.getAttribute('data-theme') ?? 'dark';
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;

  if (sec.kind === 'skills') {
    const groups = JSON.parse(doc.getElementById('skills-data')?.textContent ?? '[]') as SkillsData['groups'];
    const r = run('ls skills', groups);
    for (const line of r.clear ? [] : r.lines) {
      const div = doc.createElement('div');
      for (const s of line) {
        const span = doc.createElement('span');
        span.className = s.k === 'glyph' ? 'dim' : s.k === 'plain' ? '' : s.k;
        span.textContent = s.t;
        div.append(span);
      }
      doc.getElementById('tout')?.append(div);
    }
  }
  if (sec.kind === 'order' || sec.kind === 'project') doc.querySelectorAll<HTMLElement>('.pcard').forEach((c) => (c.hidden = sec.kind === 'project' && c.dataset.slug !== sec.slug));
  if (sec.kind === 'project') {
    const tpl = doc.querySelector<HTMLTemplateElement>(`template[data-panel="${sec.slug}"]`);
    const stage = doc.getElementById('pstage');
    if (tpl && stage) {
      stage.hidden = false;
      const tab = doc.querySelector<HTMLElement>(`.ptab[data-slug="${sec.slug}"]`);
      doc.getElementById('ptitle')!.textContent = tab?.dataset.title ?? '';
      doc.getElementById('pmeta')!.textContent = tab?.dataset.meta ?? '';
      doc.getElementById('ppbody')!.append(tpl.content.cloneNode(true));
    }
    doc.querySelectorAll('.pdetail').forEach((d) => d.classList.add('open'));
    doc.getElementById('pmore-toggle')?.remove();
  }

  const show = { subtitle: 'hero', about: 'about', handles: 'contact', skills: 'skills', order: 'projects', project: 'projects' }[sec.kind];
  for (const e of [...(doc.getElementById('main')?.children ?? [])]) if (e.id !== show && e.localName !== 'style') e.remove();
  doc.querySelector('nav.topnav')?.remove();
  doc.querySelectorAll('script').forEach((s) => s.remove());
  const style = doc.createElement('style');
  style.textContent = CSS;
  doc.head.append(style);
  return `<!doctype html>${root.outerHTML}`;
}
