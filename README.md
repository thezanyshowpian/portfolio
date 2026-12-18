# Portfolio: Md Adnan Khalid

A single-page static portfolio built with Astro and TypeScript, using plain CSS and vanilla TS with no UI framework. It has a transformer hero, a scroll-driven curve-fitting backdrop, a projects grid, a skills terminal, a blog card and a contact network. The page is dark by default and has a light theme. All copy comes from files in `src/content/`.

## Stack

- Astro 7 (static output) and TypeScript
- Plain CSS with design tokens in `src/styles/tokens.css`
- Content collections validated with zod (`src/content.config.ts`)
- Playwright and axe for end-to-end and accessibility tests, Lighthouse for performance checks

## Prerequisites

Node.js 22.23.4 or newer (required by Astro), with npm. `package.json` does not pin a version. The commands below were verified on Node 26. The `.ts` hero checks run directly with `node`, which needs a Node version that strips TypeScript types (22.18+ or newer).

## Run

```bash
npm install
npm run dev       # dev server at http://localhost:4321
npm run build     # static output in dist/
npm run preview   # serve dist/ locally
```

## Tests

```bash
npx playwright install chromium    # one-time browser download
npm run test:e2e                   # Playwright; builds and serves the site on port 4399 itself
npm run test:lh                    # Lighthouse (performance, accessibility, best practices)
node src/components/hero/model.check.ts       # transformer model against golden cases
node src/components/hero/predictor.check.ts   # next-token predictor check
```

`npm run test:e2e` accepts Playwright flags after `--`, for example `npx playwright test --grep @hero` to run only the hero tests.

## Project structure

```
public/                 static files served as-is (favicon.svg, about.webp, resume.pdf)
src/content.config.ts   zod schemas for every collection
src/content/            all editable copy
  profile/profile.json
  skills/skills.json
  projects/*.md
  blog/*.json
src/lib/content.ts      the only place content is read (getProfile, getProjects, ...)
src/styles/             tokens.css (colours and themes), global.css
src/components/         hero, fit (curve-fitting backdrop), nav, sections, terminal, contact
src/layouts/Base.astro  page shell
src/pages/index.astro   the single page
tests/                  Playwright specs and the Lighthouse runner
```

## Editing content

Content is read only through `src/lib/content.ts`. A file that does not match its schema fails the build with a clear error.

### Add a project

Create `src/content/projects/<slug>.md`. Only the frontmatter is used; the body is reserved for a future case study.

```md
---
order: 3
num: "04"
meta: "jun 2026"
title: "CVM++"
summary: "One or two sentences describing the project."
result: "9 phases · 6 test suites"
tags: ["c++17", "compilers"]
more: true
soon: false
---
```

| Field | Type | Meaning |
| --- | --- | --- |
| `order` | number | Sort position in the grid (lowest first) |
| `num` | string | Label shown on the card, for example `"04"` |
| `meta` | string | Date or context line, for example `"jun 2026"` |
| `title`, `summary`, `result` | string | Card text |
| `tags` | string[] | Tag chips |
| `more` | boolean (default `false`) | `true` puts the card behind the "show more" control |
| `soon` | boolean (default `false`) | `true` renders a "coming soon" placeholder card |

### Add or update the blog card

The card shows one post: the newest by `date`. Add or edit a file in `src/content/blog/`, for example `src/content/blog/my-post.json`.

```json
{
  "title": "How to Train your Model",
  "url": "https://example.com/blog/post",
  "tag": "machine learning",
  "date": "14 Oct 2026",
  "readTime": "37 min read",
  "summary": "A short description.",
  "parts": ["Part one", "Part two"],
  "byline": "with Co-author · Club name",
  "image": "https://example.com/cover.png"
}
```

`url` must be a valid URL. `image` is optional and must be a URL if present. `date` must be parseable by `Date.parse` (the format shown works) because it decides which post is newest. All other fields are required.

### Profile, handles, skills and resume

- `src/content/profile/profile.json` holds `name`, `siteName`, `subtitle`, `tagline`, `about` (array of paragraphs), `facts` (key/value rows), `handles`, `resume` and `photo`. The `about` text and the `now` fact are still placeholders in square brackets; replace them.
- Handles are `{ "label", "display", "href" }` objects (use a `mailto:` href for email). They feed the contact network and the terminal.
- `src/content/skills/skills.json` has `groups`, each `{ "folder", "items": [...] }`. Each group appears as a folder in the skills terminal.
- Resume: replace `public/resume.pdf` and keep `resume.href` as `/resume.pdf`. `resume.filename` is the download name.
- Photo: replace `public/about.webp` and update `photo.alt` and `photo.caption`.

## Theming

Every colour is a CSS custom property in `src/styles/tokens.css`, and that is the only file in `src` allowed to contain hex values. Elsewhere use `var(--...)`.

- The `:root` block is the dark theme (`--bg`, `--panel`, `--text`, `--muted`, `--trace`, `--accent`, the `--q`/`--k`/`--v`/`--o` attention colours, `--term-*` terminal colours and `--glow-*` effects).
- The `:root[data-theme="light"]` block overrides the same tokens for the light theme and turns the glows off. When you add a token to `:root`, add its light value there too.

## Deploy to Cloudflare Pages

The site is a static build and needs no adapter. The source is at github.com/thezanyshowpian/portfolio.

1. Push the repository to GitHub.
2. In Cloudflare, go to Workers & Pages, create a Pages project and connect the GitHub repository.
3. Use these build settings:
   - Framework preset: Astro
   - Build command: `npm run build`
   - Build output directory: `dist`
4. Under Settings, Variables and Secrets, add the environment variable `NODE_VERSION` with value `22` (or newer) for both Production and Preview.
5. Save and deploy. Later pushes to the production branch redeploy automatically.
