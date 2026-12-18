import { getCollection } from 'astro:content';
import type { BlogPost, Handle, Profile, Project, SkillGroup } from './types';
import { profileSchema, skillsSchema } from '../content.config';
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

export async function getBlogPosts(): Promise<BlogPost[]> {
  const entries = await getCollection('blog');
  return entries
    .map((e: { id: string; data: object }) => ({ slug: e.id, ...e.data }) as BlogPost)
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}
