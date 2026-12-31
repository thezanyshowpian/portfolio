import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { blogSchema, profileSchema, projectSchema, skillsSchema } from './lib/schemas.ts';

export { blogSchema, handleSchema, profileSchema, projectSchema, skillsSchema } from './lib/schemas.ts';

export const collections = {
  profile: defineCollection({ loader: glob({ pattern: 'profile.json', base: './src/content/profile' }), schema: profileSchema }),
  skills: defineCollection({ loader: glob({ pattern: 'skills.json', base: './src/content/skills' }), schema: skillsSchema }),
  projects: defineCollection({ loader: glob({ pattern: '*.md', base: './src/content/projects' }), schema: projectSchema }),
  blog: defineCollection({ loader: glob({ pattern: '*.json', base: './src/content/blog' }), schema: blogSchema }),
};
