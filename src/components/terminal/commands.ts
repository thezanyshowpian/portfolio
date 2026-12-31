// Pure command logic: no DOM access.
export interface SkillFolder { folder: string; items: string[] }
export type SegKind = 'plain' | 'dir' | 'dim' | 'err' | 'glyph';
export interface Seg { t: string; k: SegKind }
export type Line = Seg[];
export type Result = { clear: true } | { clear?: false; lines: Line[] };

const seg = (t: string, k: SegKind = 'plain'): Seg => ({ t, k });

const SUGGESTIONS = ['ls skills', 'ls skills/ml-data', 'cat skills/maths', 'ls skills/quant', 'help'];
/** The chips. A folder that no longer exists (skills are editable) gives its place to one that is not suggested yet. */
export function suggestions(skills: SkillFolder[]): string[] {
  const have = new Set(skills.map((s) => s.folder));
  const free = skills.map((s) => s.folder).filter((f) => !SUGGESTIONS.some((q) => q.endsWith(`/${f}`)));
  return SUGGESTIONS.flatMap((q) => {
    const f = q.split('/')[1];
    if (!f || have.has(f)) return q;
    const other = free.shift();
    return other ? q.replace(f, other) : [];
  });
}
export const HISTORY_MAX = 50;

export function run(raw: string, skills: SkillFolder[]): Result {
  const c = raw.trim();
  if (!c) return { lines: [] };
  const [cmd, arg = ''] = c.split(/\s+/);
  const a = arg.replace(/\/$/, '');
  if (cmd === 'clear') return { clear: true };
  if (cmd === 'help') {
    return { lines: [[seg('ls skills · ls skills/<folder> · cat skills/<folder> · clear', 'dim')]] };
  }
  if (cmd === 'ls' || cmd === 'cat') {
    if (a === '' || a === '.' || a === '~') return { lines: [[seg('skills/', 'dir')]] };
    if (a === 'skills') {
      const lines: Line[] = [[seg('skills/', 'dir')]];
      skills.forEach((s, i) => {
        lines.push([
          seg(i === skills.length - 1 ? '└── ' : '├── ', 'glyph'),
          seg((s.folder + '/').padEnd(11), 'dir'),
          seg(s.items.join(' · ')),
        ]);
      });
      return { lines };
    }
    const k = a.replace(/^skills\//, '');
    const f = skills.find((s) => s.folder === k);
    if (f) return { lines: [[seg(f.items.join('   '))]] };
    return { lines: [[seg(`${cmd}: ${a}: No such file or directory`, 'err')]] };
  }
  if (cmd === 'sudo') return { lines: [[seg('sudo: permission denied', 'err')]] };
  return { lines: [[seg(`${cmd}: command not found`, 'err'), seg(' — try help', 'dim')]] };
}

// In-memory history helper. Returns new index (history.length = "fresh line").
export function pushHistory(h: string[], cmd: string): void {
  if (!cmd.trim()) return;
  h.push(cmd);
  if (h.length > HISTORY_MAX) h.splice(0, h.length - HISTORY_MAX);
}
