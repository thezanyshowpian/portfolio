// The original texts (files in src/content), bundled into this lazy chunk: the editor starts from them and compares with them.
import profileFile from '../../content/profile/profile.json';
import skillsFile from '../../content/skills/skills.json';
import type { ProjectData } from '../../server/content-render.ts';
import type { Profile, SkillGroup } from '../../lib/types.ts';
import { SECTION_IDS, projectId, type Kind } from '../../server/content-types.ts';

export type Value = { data: unknown; markdown: string };
export type Section = { id: number; kind: Kind; slug: string | null; label: string; original: Value; /** Created in the admin: no original text. */ added?: boolean };

const profile = profileFile as Profile;
const files = import.meta.glob<{ frontmatter: Partial<ProjectData> & { order: number }; rawContent(): string }>('../../content/projects/*.md', { eager: true });

const projects = Object.entries(files)
  .map(([file, m]) => {
    const { order, ...f } = m.frontmatter;
    const data: ProjectData = {
      num: f.num ?? '', meta: f.meta ?? '', title: f.title ?? '', summary: f.summary ?? '', result: f.result ?? '', tags: f.tags ?? [],
      ...Object.fromEntries((['repo', 'report', 'presentation', 'demo', 'live'] as const).filter((k) => f[k]).map((k) => [k, f[k]])),
      highlights: f.highlights ?? [],
      gallery: (f.gallery ?? []).map((g) => ({ src: g.src, alt: g.alt, width: g.width ?? 800, height: g.height ?? 600 })),
    };
    return { slug: file.replace(/^.*\/|\.md$/g, ''), order, data, markdown: m.rawContent().trim() };
  })
  .sort((a, b) => a.order - b.order);

/** A project made in the admin. id 0 and slug null until it is saved for the first time. */
export const addedProject = (id = 0, slug: string | null = null, num = ''): Section => ({
  id, kind: 'project', slug, label: 'New project', added: true,
  original: { data: { num, meta: '', title: '', summary: '', result: '', tags: [], highlights: [], gallery: [] } satisfies ProjectData, markdown: '' },
});

const fixed = (kind: keyof typeof SECTION_IDS, label: string, data: unknown): Section => ({ id: SECTION_IDS[kind], kind, slug: null, label, original: { data, markdown: '' } });

export const sections: Section[] = [
  fixed('subtitle', 'Subtitle', { subtitle: profile.subtitle }),
  fixed('about', 'About', { about: profile.about, photo: { alt: profile.photo.alt, caption: profile.photo.caption } }),
  fixed('handles', 'Contact links', { handles: profile.handles }),
  fixed('skills', 'Skills', { groups: (skillsFile as { groups: SkillGroup[] }).groups }),
  fixed('order', 'Project order', { slugs: projects.map((p) => p.slug) }),
  ...projects.map((p): Section => ({ id: projectId(p.slug), kind: 'project', slug: p.slug, label: p.data.title, original: { data: p.data, markdown: p.markdown } })),
];
