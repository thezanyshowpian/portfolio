import { run, pushHistory, suggestions, type SkillFolder, type Line } from './commands';

export function initTerminal(): void {
  const root = document.getElementById('term');
  const outEl = document.getElementById('tout');
  const tin = document.getElementById('tin') as HTMLInputElement | null;
  const chips = document.getElementById('chips');
  const data = document.getElementById('skills-data');
  const psEl = root?.querySelector('.tline .ps');
  if (!root || !outEl || !tin || !chips || !data || !psEl) return;
  const out: HTMLElement = outEl;
  const skills: SkillFolder[] = JSON.parse(data.textContent || '[]');
  const prompt = psEl.textContent || '';
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const history: string[] = [];
  let hIdx = 0;
  let draft = '';
  let token = 0;

  const scroll = () => { out.scrollTop = out.scrollHeight; };
  const span = (cls: string, text: string, hidden = false) => {
    const s = document.createElement('span');
    if (cls) s.className = cls;
    if (hidden) s.setAttribute('aria-hidden', 'true');
    s.textContent = text;
    return s;
  };
  const addLine = (line: Line) => {
    const d = document.createElement('div');
    for (const g of line) {
      if (g.k === 'glyph') d.appendChild(span('dim', g.t, true));
      else d.appendChild(span(g.k === 'plain' ? '' : g.k, g.t));
    }
    out.appendChild(d);
    scroll();
  };
  const echo = (cmd: string) => {
    const d = document.createElement('div');
    const sr = span('sr-only', '$ ');
    d.appendChild(sr);
    d.appendChild(span('ps', prompt, true));
    d.appendChild(document.createTextNode(' '));
    d.appendChild(span('cmd', cmd));
    out.appendChild(d);
    scroll();
  };

  function exec(raw: string): void {
    const c = raw.trim();
    if (!c) return;
    pushHistory(history, c);
    hIdx = history.length;
    draft = '';
    echo(c);
    const r = run(c, skills);
    if (r.clear) { out.textContent = ''; return; }
    r.lines.forEach(addLine);
  }

  const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

  suggestions(skills).forEach((q) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = '$ ' + q;
    b.setAttribute('aria-label', `Run command: ${q}`);
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const my = ++token;
      tin.value = '';
      if (!reduce.matches) {
        for (const ch of q) {
          if (my !== token) return;
          tin.value += ch;
          await sleep(35);
        }
        if (my !== token) return;
        await sleep(150);
        if (my !== token) return;
      }
      tin.value = q;
      exec(q);
      tin.value = '';
    });
    chips.appendChild(b);
  });

  tin.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      token++;
      exec(tin.value);
      tin.value = '';
    } else if (e.key === 'ArrowUp') {
      if (!history.length) return;
      e.preventDefault();
      if (hIdx === history.length) draft = tin.value;
      hIdx = Math.max(0, hIdx - 1);
      tin.value = history[hIdx];
    } else if (e.key === 'ArrowDown') {
      if (hIdx >= history.length) return;
      e.preventDefault();
      hIdx++;
      tin.value = hIdx === history.length ? draft : history[hIdx];
    }
  });

  root.addEventListener('click', (e) => {
    if ((e.target as Element).closest('.chip')) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    tin.focus({ preventScroll: true });
  });
}
