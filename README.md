# Portfolio — Md Adnan Khalid

Astro + TypeScript static site (plain CSS, vanilla TS). Normal view: transformer hero, scroll-driven curve-fitting story, projects, skills terminal, blog card, contact network. Kwazy mode is coming.

## Run

```bash
npm install
npm run dev       # http://localhost:4321
npm run build     # static output in dist/
npm run preview   # serve dist/
```

## Content

All copy lives in `src/content/` and is read only through `src/lib/content.ts`. Colours live only in `src/styles/tokens.css`; use `var(--...)` everywhere else.

### Add a project

Create one file, `src/content/projects/<slug>.md`, with frontmatter (num, meta, title, summary, result, tags, more, soon, order). It appears in the grid sorted by `order`; `more: true` hides it behind "show more". The body is reserved for a future case study.
