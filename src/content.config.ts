import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

export const handleSchema = z.object({ label: z.string(), display: z.string(), href: z.string() });
export const profileSchema = z.object({
  name: z.string(),
  siteName: z.string(),
  subtitle: z.string(),
  tagline: z.string(),
  about: z.array(z.string()).min(1),
  facts: z.array(z.object({ key: z.string(), value: z.string() })),
  handles: z.array(handleSchema).min(1),
  resume: z.object({ href: z.string(), filename: z.string() }),
  photo: z.object({ src: z.string(), alt: z.string(), caption: z.string() }),
});
export const skillsSchema = z.object({
  groups: z.array(z.object({ folder: z.string(), items: z.array(z.string()).min(1) })).min(1),
});
const linkSchema = z.union([z.string().url(), z.string().regex(/^\/[^/]/)]);
export const projectSchema = z.object({
  num: z.string(), meta: z.string(), title: z.string(), summary: z.string(), result: z.string(),
  tags: z.array(z.string()), order: z.number(),
  repo: linkSchema.optional(), report: linkSchema.optional(),
  presentation: linkSchema.optional(), demo: linkSchema.optional(), live: linkSchema.optional(),
  highlights: z.array(z.string()).default([]),
  gallery: z.array(z.object({ src: z.string(), alt: z.string(), width: z.number().default(800), height: z.number().default(600) })).default([]),
});
export const blogSchema = z.object({
  title: z.string(), url: z.string().url(), tag: z.string(), date: z.string(), readTime: z.string(),
  summary: z.string(), parts: z.array(z.string()), byline: z.string(), image: z.string().url().optional(),
});

export const collections = {
  profile: defineCollection({ loader: glob({ pattern: 'profile.json', base: './src/content/profile' }), schema: profileSchema }),
  skills: defineCollection({ loader: glob({ pattern: 'skills.json', base: './src/content/skills' }), schema: skillsSchema }),
  projects: defineCollection({ loader: glob({ pattern: '*.md', base: './src/content/projects' }), schema: projectSchema }),
  blog: defineCollection({ loader: glob({ pattern: '*.json', base: './src/content/blog' }), schema: blogSchema }),
};
