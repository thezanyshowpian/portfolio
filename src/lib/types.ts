export interface Handle { label: string; display: string; href: string }
export interface Fact { key: string; value: string }
export interface Profile {
  name: string; siteName: string; subtitle: string; tagline: string;
  about: string[]; facts: Fact[]; handles: Handle[];
  resume: { href: string; filename: string };
  photo: { src: string; alt: string; caption: string };
}
export interface Project {
  slug: string; num: string; meta: string; title: string; summary: string;
  result: string; tags: string[]; order: number;
  repo?: string; report?: string; presentation?: string; demo?: string; live?: string;
  highlights: string[]; gallery: { src: string; alt: string; width: number; height: number }[];
}
export interface SkillGroup { folder: string; items: string[] }
export interface BlogPost {
  slug: string; title: string; url: string; tag: string; date: string;
  readTime: string; summary: string; parts: string[]; byline: string; image?: string;
}
