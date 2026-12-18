// STUB (p1-1). Ticket p1-2 replaces the bodies; signatures are final.
import type { BlogPost, Handle, Profile, Project, SkillGroup } from './types';

const profile: Profile = {
  name: 'Md Adnan Khalid',
  siteName: 'adnan.khalid',
  subtitle: '',
  tagline: 'I build things that',
  about: [],
  facts: [],
  handles: [],
  resume: { href: '/resume.pdf', filename: 'résumé.pdf' },
  photo: { src: '/about.webp', alt: 'Md Adnan Khalid at Inter IIT Tech Meet 15.0', caption: 'inter iit tech meet 15.0' },
};

export async function getProfile(): Promise<Profile> { return profile; }
export async function getHandles(): Promise<Handle[]> { return profile.handles; }
export async function getProjects(): Promise<Project[]> { return []; }
export async function getSkills(): Promise<SkillGroup[]> { return []; }
export async function getBlogPosts(): Promise<BlogPost[]> { return []; }
