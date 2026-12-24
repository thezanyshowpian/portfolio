// Heading ids: ASCII, lowercase, stable for the same text, unique per post.
export function slugifyHeading(text: string): string {
  let s = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  if (!s) s = 'section';
  // keep ids usable as CSS selectors and clear of the footnote id space
  if (/^[0-9]/.test(s) || /^fn(?:ref)?-\d/.test(s)) s = `h-${s}`;
  return s;
}

/** Returns a function that hands out unique ids. `reserved` ids are never returned. */
export function makeSlugger(reserved: readonly string[] = []): (text: string) => string {
  const used = new Set(reserved);
  return (text) => {
    const base = slugifyHeading(text);
    let id = base;
    for (let n = 1; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  };
}
