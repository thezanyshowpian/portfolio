// Cache-key helpers shared by admin and public routes.
/** Key for a single post page: includes the post version and the build id so saves and deploys bust it. */
export function cacheKey(origin: string, slug: string, version: number, buildId: string): string {
  return `${origin}/blog/${encodeURIComponent(slug)}?v=${version}&b=${encodeURIComponent(buildId)}`;
}
/** Key for the /blog index: keyed on the global content_version. */
export function indexCacheKey(origin: string, contentVersion: number | string, buildId: string): string {
  return `${origin}/blog?cv=${contentVersion}&b=${encodeURIComponent(buildId)}`;
}
