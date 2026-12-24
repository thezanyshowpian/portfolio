// Markdown to sanitised HTML. marked and DOMPurify are loaded on first use, so only /admin ever downloads them.
export type AssetInfo = { width: number; height: number; alt?: string };
type Renderer = (md: string, assets: Map<string, AssetInfo>) => string;

let ready: Promise<Renderer> | null = null;

export function loadRenderer(): Promise<Renderer> {
  ready ??= Promise.all([import('marked'), import('dompurify')]).then(([m, p]) => {
    const purify = p.default;
    return (md, assets) => {
      const raw = m.marked.parse(md, { async: false, gfm: true }) as string;
      const clean = purify.sanitize(raw, { USE_PROFILES: { html: true } });
      const doc = new DOMParser().parseFromString(`<body>${clean}</body>`, 'text/html');
      doc.querySelectorAll('img').forEach((img) => {
        const info = assets.get(img.getAttribute('src') ?? '');
        if (info) {
          img.setAttribute('width', String(info.width));
          img.setAttribute('height', String(info.height));
        }
        img.setAttribute('loading', 'lazy');
        img.setAttribute('decoding', 'async');
      });
      doc.querySelectorAll('a[href^="http"]').forEach((a) => a.setAttribute('rel', 'noopener'));
      return doc.body.innerHTML;
    };
  });
  return ready;
}
