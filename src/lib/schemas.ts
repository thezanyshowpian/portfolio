// The content schemas, with no `astro:content` import, so Pages Functions validate with the same rules as the build.
// Namespace import on purpose: `import { z }` would pull all of zod's locales into the Functions bundle (+80 KB gzip).
import * as z from 'astro/zod';

export const handleSchema = z.object({ label: z.string(), display: z.string(), href: z.string() });
export const profileSchema = z.object({
  name: z.string(),
  siteName: z.string(),
  subtitle: z.string(),
  tagline: z.string(),
  about: z.array(z.string()).min(1),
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

/** What the admin may edit, by section (src/server/content-validate.ts adds limits and the URL allow-list). */
export const editableSchemas = {
  subtitle: profileSchema.pick({ subtitle: true }).extend({ intro: z.string().optional() }),
  about: z.object({ about: profileSchema.shape.about, photo: profileSchema.shape.photo.omit({ src: true }) }),
  handles: profileSchema.pick({ handles: true }),
  skills: skillsSchema,
  order: z.object({ slugs: z.array(z.string()) }),
  project: projectSchema.omit({ order: true }),
};
