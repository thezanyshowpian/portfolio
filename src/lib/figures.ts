// Post-processes rendered markdown HTML: a paragraph holding only an image becomes
// <figure><button.fzoom><img loading=lazy decoding=async width height></button><figcaption>title</figcaption></figure>
// (the button opens the lightbox; it is a bare wrapper, so the figure box is unchanged).
// Width/height come from the frontmatter `gallery` entry with the same src (CLS 0).
type G = { src: string; width: number; height: number };
const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? m[1] : undefined;
};

export function figurize(html: string, gallery: G[]): string {
  return html.replace(/<p>\s*(<img\b[^>]*>)\s*<\/p>/g, (_all, img: string) => {
    const src = attr(img, 'src');
    if (!src) return _all;
    const alt = attr(img, 'alt') ?? '';
    const title = attr(img, 'title');
    const g = gallery.find((x) => x.src === src);
    const dims = g ? ` width="${g.width}" height="${g.height}"` : '';
    const cap = title ? `<figcaption>${title}</figcaption>` : '';
    return `<figure><button type="button" class="fzoom" aria-label="Enlarge image: ${alt}"><img src="${src}" alt="${alt}"${dims} loading="lazy" decoding="async"></button>${cap}</figure>`;
  });
}
