import { getCollection } from 'astro:content';
import type { BlogPost, Handle, Profile, Project, SkillGroup } from './types';
import { profileSchema, skillsSchema } from '../content.config';
import { figurize } from './figures';
import profileRaw from '../content/profile/profile.json';
import skillsRaw from '../content/skills/skills.json';

// profile + skills are read synchronously (contract ruling 5) and validated with the same zod schemas.
const profile: Profile = profileSchema.parse(profileRaw);
const skills: SkillGroup[] = skillsSchema.parse(skillsRaw).groups;

export function getProfile(): Profile { return profile; }
export function getHandles(): Handle[] { return profile.handles; }
export function getSkills(): SkillGroup[] { return skills; }
export function getShell(): { user: string; host: string } { return { user: 'adnan', host: 'portfolio' }; }

export async function getProjects(): Promise<Project[]> {
  const entries = await getCollection('projects');
  return entries
    .map((e: { id: string; data: object }) => ({ slug: e.id, ...e.data }) as Project)
    .sort((a, b) => a.order - b.order);
}

/** Projects with a non-empty markdown body get a case-study panel (CVM++ has none). Figures post-processed with real dims. */
export async function getProjectPanels(): Promise<{ slug: string; html: string }[]> {
  const entries = await getCollection('projects');
  const out: { slug: string; html: string }[] = [];
  for (const e of entries as any[]) {
    if (!(e.body ?? '').trim()) continue;
    out.push({ slug: e.id, html: figurize(e.rendered?.html ?? '', e.data.gallery ?? []) });
  }
  return out;
}

export async function getBlogPosts(): Promise<BlogPost[]> {
  const entries = await getCollection('blog');
  return entries
    .map((e: { id: string; data: object }) => ({ slug: e.id, ...e.data }) as BlogPost)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}
