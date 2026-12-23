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
npm run check:lm                   # all language-model checks (core, precomputed, predict, cloud, hero)
npm run functions:build            # compile functions/ with wrangler to check they build
```

`npm run test:e2e` accepts Playwright flags after `--`, for example `npx playwright test --grep @hero` to run only the hero tests.

## Deploy (Cloudflare Pages + Workers AI)

### What runs where

- The static site is served from `dist/`.
- `functions/api/predict.ts` is a Pages Function. Custom hero taglines call it; the default tagline never does.
- Model: `@cf/google/gemma-4-26b-a4b-it`, thinking off, JSON mode.

### Human steps (agents never do these)

1. `npx wrangler login`
2. Create the Pages project: in the dashboard, connect the GitHub repo with build command `npm run build` and output directory `dist`. Or run `npx wrangler pages deploy dist`.
3. AI binding: `wrangler.toml` has `[ai] binding = "AI"`, but Cloudflare's docs conflict on whether Pages reads it. Also add it in the dashboard: Pages project > Settings > Bindings > Add > Workers AI, variable name `AI` (Production and Preview).
4. If the toml is not used, set the variables below in the dashboard too.

### Local dev

```bash
npm run build && npx wrangler pages dev dist --ai=AI
```

This calls Workers AI on your real account even locally and uses (bills) neurons. Without `--ai` the endpoint answers 503 disabled.

### Variables

| Variable | Meaning |
| --- | --- |
| `PREDICT_ENABLED` | Kill switch. `"1"` is on; anything else returns 503 and the hero falls back to scripted. |
| `DAILY_CAP` | Model calls per UTC day (1100). |
| `UPSTREAM_TIMEOUT_MS` | Timeout for the model call (4000). |
| `ALLOWED_ORIGINS` | Extra allowed origins. Same-origin is always allowed. |

### Cost

- The free allocation is 10,000 neurons per day, resetting at 00:00 UTC.
- `gemma-4-26b-a4b-it` costs 9,091 neurons per million input tokens and 27,273 per million output tokens.
- One call is about 620 input tokens worst case and at most 96 output tokens: about 7.2 neurons typical, 8.6 worst case.
- `DAILY_CAP` of 1100 keeps worst case near 9,460 neurons (8.6 x 1100) and typical use near 7,920 (7.2 x 1100), under the 10,000 free allocation.
- Each custom tagline costs at most 3 calls (the browser memoises), so at least 366 custom taglines a day.
- Repeat requests are served from the Cache API for 24 hours and cost nothing.

### Keep the account on the Workers Free plan

On Free, Workers AI stops with an error (code 3036) after 10,000 neurons and the function answers 429 until midnight UTC. On Workers Paid, usage bills at $0.011 per 1,000 neurons instead, and the in-function cap (per data centre, approximate) is then the only guard.

### Rate limit

Add one WAF rate-limiting rule in the dashboard (Security > WAF > Rate limiting rules): match URI path equals `/api/predict`, count by IP, for example 10 requests per 10 seconds, action Block for 10 seconds. This needs the site on a custom domain in a Cloudflare zone; it is not possible on `*.pages.dev`. The Free plan allows one such rule.

### Check usage

Dashboard > AI > Workers AI analytics (neurons per day).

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
order: 4
num: "04"
meta: "jun 2026"
title: "CVM++"
summary: "One or two sentences describing the project."
result: "9 phases · 6 test suites"
tags: ["c++17", "compilers"]
repo: "https://github.com/you/repo"        # optional
highlights: ["Extra bullet shown under show more."]
---
```

| Field | Type | Meaning |
| --- | --- | --- |
| `order` | number | Sort position in the grid (lowest first) |
| `num` | string | Label shown on the card, for example `"04"` |
| `meta` | string | Date or context line, for example `"jun 2026"` |
| `title`, `summary`, `result` | string | Card text |
| `tags` | string[] | Tag chips |
| `repo`, `report`, `presentation`, `live` | url (optional) | Links shown in the card's "show more" panel (new tab) |
| `highlights` | string[] (optional) | Extra bullets in the panel |
| `gallery` | `{src, alt, width?, height?}[]` (optional) | Photos from `public/projects/<slug>/`; the block is hidden when empty |

A card with none of the optional fields has no "show more" button.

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
6. Pages also picks up `functions/` (the `/api/predict` endpoint for custom hero taglines). Add the Workers AI binding and variables as described in "Deploy (Cloudflare Pages + Workers AI)" above; without the binding the endpoint answers 503 and the hero uses its scripted fallback.
