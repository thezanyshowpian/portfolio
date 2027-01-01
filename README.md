# Portfolio: Md Adnan Khalid

A single-page static portfolio built with Astro and TypeScript, using plain CSS and vanilla TS with no UI framework. It has a transformer hero, a scroll-driven curve-fitting backdrop, a projects grid, a skills terminal, a blog card and a contact network. The page is dark by default and has a light theme. The copy comes from files in `src/content/`; parts of the home page can also be edited in the admin, and those edits take precedence (see "Editing content").

## Stack

- Astro 7 (static output) and TypeScript
- Plain CSS with design tokens in `src/styles/tokens.css`
- Content collections validated with zod (`src/content.config.ts`)
- Playwright and axe for end-to-end and accessibility tests, Lighthouse for performance checks
- Cloudflare Pages Functions with D1 (posts, documents, site content, comments, usage counts, revisions, audit) and R2 (blog images, backups) behind Cloudflare Access for the admin page (see "Admin")
- `marked` and DOMPurify in the admin editor only; they are loaded on `/admin` and never reach the public pages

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
npm run test:e2e                   # Playwright; builds and serves the site on port 4399, and also starts the local edge servers (see below)
npm run test:lh                    # Lighthouse (performance, accessibility, best practices)
node src/components/hero/model.check.ts       # transformer model against golden cases
node src/components/hero/predictor.check.ts   # next-token predictor check
npm run check:lm                   # all language-model checks (core, precomputed, predict, cloud, hero)
npm run check:admin                # every src/server/**/*.check.ts and src/admin/**/*.check.ts (Access JWT, preview tokens, html safety, slugs, cache keys, migration upgrade, ...)
npm run functions:build            # compile functions/ with wrangler to check they build
```

`npm run test:e2e` runs five Playwright projects. `chromium` is the public site on `astro preview` (port 4399). `edge` tests the admin API, the admin page and the blog routes against `wrangler pages dev` servers that use a local D1 database and local R2 only (nothing remote, no Cloudflare login). `scripts/dev/serve-edge.mjs <port>` starts each one from a generated config without `[ai]`, because Workers AI is always remote, even locally: 4398 has the dev bypass, D1 and R2; 4397 has the dev bypass and D1 but no R2; 4396 is production-like (Access JWT checked against a fake JWKS server); 4395 is production-like with `ACCESS_*` unset. Each server wipes its own state under `.wrangler/test-<port>` and applies the migrations on start. `home-plain` and `home-edit` run the home page specs again on `wrangler pages dev`, with nothing edited (port 4391) and with edited content (4392); `home-seed` first saves those edits through the admin.

The port numbers above are the defaults. All of them derive from one variable, `PORT_BASE` (default 4390, see `scripts/dev/ports.mjs`): base+0 is the fake JWKS server, base+1 and base+2 serve the home page on wrangler, base+3 and base+4 are used by the two `wrangler dev` specs, base+5 to base+8 are the edge servers (prod-off, prod, no R2, R2) and base+9 is `astro preview` (also used by `npm run test:lh`). To test two checkouts or git worktrees at the same time give each its own base, at least 10 apart, for example `PORT_BASE=4500 npm run test:e2e` and `PORT_BASE=4600 npm run test:e2e`. With a non-default base Playwright never reuses a server that is already listening; it stops with an "already used" error instead. Each edge server also uses inspector port port+5000. Run only the edge project with `npx playwright test --project=edge`. `npm run edge:prep` just prints the generated config for a port.

`npm run test:e2e` accepts Playwright flags after `--`, for example `npx playwright test --grep @hero` to run only the hero tests.

## Deploy (Cloudflare Pages + Workers AI)

### What runs where

- The static site is served from `dist/`.
- `functions/api/predict.ts` is a Pages Function. Custom hero taglines call it; the default tagline never does.
- Model: `@cf/google/gemma-4-26b-a4b-it`, thinking off, JSON mode.

### One-time steps (site owner)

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
| `UPSTREAM_TIMEOUT_MS` | Timeout for the model call (7000). |
| `ALLOWED_ORIGINS` | Extra allowed origins. Same-origin is always allowed. |
| `ACCESS_TEAM_DOMAIN` | Cloudflare Access team name (the part before `.cloudflareaccess.com`). Empty makes the admin API answer 403. |
| `ACCESS_AUD` | Application Audience tag of the Access application covering `/admin*` and `/api/admin*`. |
| `PREVIEW_SECRET` | Secret (not a variable): set with `wrangler pages secret put`. Signs preview links. |
| `TURNSTILE_SITE_KEY` | Public key of the Turnstile widget used by blog comments. Empty hides the form. |
| `TURNSTILE_SECRET` | Secret of the same widget: set with `wrangler pages secret put`. Without it the form is hidden and nothing is accepted. |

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

With D1 bound, one visitor may cause 120 model calls per UTC day. After that `/api/predict` answers 429 to that visitor only and the hero finishes the sentence with its built-in ending. Cached answers keep serving and do not count. A visitor is identified by a keyed hash of the client address (IPv6 by its /64) with a salt that changes daily; no IP address is stored. The limit is not a hard guard: if D1 is missing, slow or failing the call is allowed, and after 3,000 counted calls in a day new ones are no longer counted. `DAILY_CAP` still applies.

A short-term burst limit needs one WAF rate-limiting rule in the dashboard (Security > WAF > Rate limiting rules): match URI path equals `/api/predict`, count by IP, for example 10 requests per 10 seconds, action Block for 10 seconds. This needs the site on a custom domain in a Cloudflare zone; it is not possible on `*.pages.dev`. The Free plan allows one such rule.

### Check usage

Dashboard > AI > Workers AI analytics (neurons per day).

## Project structure

```
public/                 static files served as-is (favicon.svg, about.webp, resume.pdf)
src/content.config.ts   the content collections
src/lib/schemas.ts      zod schemas for every collection (shared with Pages Functions)
content/docs/           the built-in resume and about notes behind the hero predictions
src/content/            the original copy of the site
  profile/profile.json
  skills/skills.json
  projects/*.md
  blog/*.json
src/lib/content.ts      the only place content is read (getProfile, getProjects, ...)
src/styles/             tokens.css (colours and themes), global.css
src/components/         hero, fit (curve-fitting backdrop), nav, sections, terminal, contact
src/layouts/Base.astro  page shell
src/pages/index.astro   the single page
src/pages/admin/        the static admin page (noindex, not linked from the site)
src/admin/              admin client code and stylesheet (loaded only on /admin)
src/server/             admin API, Access JWT check, preview tokens (run inside Pages Functions)
functions/              Pages Functions (/, /api/predict, /api/admin/*, public blog routes)
workers/backup/         the nightly database backup Worker and its restore instructions
migrations/             D1 schema
tests/                  Playwright specs and the Lighthouse runner
```

## Editing content

The build reads content only through `src/lib/content.ts`. A file that does not match its schema fails the build with a clear error.

The subtitle, About text, contact links, skills, project order and the projects themselves can also be edited in the admin ("Site content" under "Admin"). **A saved edit takes precedence over the file:** until you press "Reset to original" for that section, later changes to its file do not show on the home page. The same holds for the prediction notes in `content/docs/` once they have been copied into the Documents tab.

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
- Resume: upload a PDF in the admin (Site content tab, see "Resume" under "Admin"). The file bundled with the site is `public/resume.pdf`; it is served while nothing is uploaded, and whenever the database or R2 cannot be read. Keep `resume.href` as `/resume.pdf`. `resume.filename` is the download name.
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
   - Build command: `npm run build` (not `astro build`: the last step writes the script hashes of the security policy into `dist/_headers`, and without them the pages' inline scripts are blocked)
   - Build output directory: `dist`
4. Under Settings, Variables and Secrets, add the environment variable `NODE_VERSION` with value `22` (or newer) for both Production and Preview.
5. Save and deploy. Later pushes to the production branch redeploy automatically.
6. Blog and admin: see "Admin" below for D1, R2, Cloudflare Access and the preview secret.
7. Pages also picks up `functions/` (the `/api/predict` endpoint for custom hero taglines). Add the Workers AI binding and variables as described in "Deploy (Cloudflare Pages + Workers AI)" above; without the binding the endpoint answers 503 and the hero uses its scripted fallback.

## Admin

`/admin` is a static editor page. It talks to `/api/admin/*`, which runs as a Pages Function and stores posts, documents and site content in D1 and images in R2. Saving writes straight to the live site: there is no staging step. Every write to a post, document or site content section keeps a revision and an audit entry, so mistakes can be undone (see "Undo and history"). Besides the post editor and the Audit tab it has the Documents, Site content, Comments and Dashboard tabs described below.

What the editor does: list posts with status chips and a filter; write Markdown with a live sanitised preview; auto-suggest the slug from the title; post or reference kind (a reference post links out to a page written elsewhere, with a source name); excerpt and tags; upload a cover or inline image (resized in the browser to WebP, long edge at most 1600 px, alt text required); Save draft, Publish, Unpublish, Schedule, Delete (asks to confirm, with Undo delete afterwards), Preview link (valid 24 hours and only for that post, copy button); History with view and restore; an Audit tab.

The page is not linked from anywhere on the site and carries `noindex`. `public/_headers` adds `noindex` and `no-store` for `/admin*`. The backend does not trust the page: every `/api/admin/*` request needs a valid Cloudflare Access token (checked in code, see `src/server/access.ts`) or the API answers 401.

### Before deploying: database and Pages setting

Do both before the code that needs them goes live:

1. Apply the migrations to the live database: `npx wrangler d1 migrations apply portfolio-db --remote`. This includes `0005` to `0010`: `0005_entities.sql` rebuilds the `revisions` table so it can also hold document and site content revisions (all rows and ids are kept) and adds the `docs_version` and `site_version` counters, `0006_docs.sql` adds the documents tables, `0007_site_content.sql` the site content table, `0008_usage_backup.sql` the usage counters and backup runs, and `0009_comments.sql` the comment tables (additive; until it is applied, posts show without a comment section), and `0010_resume.sql` the resume uploads (additive; until it is applied the bundled file is served and uploads answer 503 `not_ready`).
2. In the Pages project, Settings > Runtime, set "Fail open". The home page now runs a Function, and this lets the static page keep serving if the free plan's daily Function requests run out.

### Documents

The Documents tab holds the text the hero's predictions draw on: upload .txt, .md or .pdf (scanned PDFs have no text), check it, save. **Anything uploaded can surface publicly on the home page.** The first time the tab is opened it copies the built-in resume and about notes into the database. From then on, edit them in the tab: changes to `content/docs/` do not affect predictions while any document is switched on. If no document is switched on, or the database is unavailable, the built-in notes are used. Switched-on documents are limited to 4,000 words, 28,000 characters and 150 passages together. The search index can be rebuilt with `INSERT INTO doc_passages_fts(doc_passages_fts) VALUES('rebuild')`.

### Site content

Edit the subtitle, About text, contact links, skills, project order and projects of the home page. The files in `src/content` stay the original; what you save goes on top of them and is live on the next page load. "Preview" shows a draft without saving. Every save is kept under History and can be restored. "Reset to original" goes back to the file. While a section is edited, later changes to its file do not show until you reset it. "New project" adds one; its address (`#project-...`) comes from the first title and never changes. "Remove from site" hides a project but keeps its text and history, and "Put back" shows it again. At least one project stays on the site, and there can be at most 30, counting the removed ones. Not editable here: name, default tagline and resume. Up to 8 contact links; the contact drawing adjusts to their number. If the database is unavailable, visitors get the last edited page or, if that is not at hand, the original. A new file under `functions/` must also be listed in `public/_routes.json`.

### Resume

`/resume.pdf` serves the PDF uploaded last, or the version you restored; "back to the original" serves the file bundled with the site again. At most 5 MB, checked by its first bytes. **The file is public: look for a phone number, roll number or address in it before uploading.** Browsers ask for the current file on every load, so a change shows at once. Every upload is kept in R2 under `resume/` and listed for the signed-in owner only; no public address serves an older version. The backup holds the list of versions and which one is live, not the PDF files themselves (like images, they stay in R2).

### Security headers and old deployments

`public/_headers` holds the Content-Security-Policy of the static pages. `scripts/build/headers.mjs`, the last step of `npm run build`, fills in the hashes of the pages' inline scripts and stops the build on an inline `on...=` handler. Pages made by Functions take the policy from the built page they use, and `functions/_middleware.ts` adds the headers for everything else. A new outside service (script, frame, `fetch`) must be added to the policy first. `astro dev` and `astro preview` do not send these headers; use `wrangler pages dev` to see them.

Cloudflare keeps every deployment online at `https://<hash>.adnankhalid.pages.dev`, with that day's code and the live database. On those addresses the Functions refuse everything (`src/server/host.ts`); only the static home page and resume still show. This also applies to preview deployments of other branches. Deployments made before this rule was added are not covered: delete them in the dashboard.

### Comments

Published posts (not reference posts) have a Comments section. Readers give a name and a comment, no email. Nothing is public until you approve it in the Comments tab; the number on the tab is what is waiting. There you can approve, mark as spam, move to the trash, restore (back to pending), delete for ever (from spam or trash only), reply as "Author" (publishes at once and approves the comment), edit your reply, act on several at once, and close comments on one post or on the whole site. Closed means no new comments; approved ones stay visible.

Comment text is shown as plain text: line breaks are kept, links are not clickable. Comments with three or more links, filled in under 3 seconds or caught by the hidden field go to Spam. Limits: 5 comments an hour and 20 a day per visitor, 40 a day per IPv6 /48 network, 200 waiting for review (then the form pauses), 200 in spam (further spam is dropped), 200 shown on a post. No IP address is stored: the limits use a scrambled code with a new random key each day, removed within 2 days. Comments are part of the nightly backup, so a deleted one can remain in backups for up to 14 days. Post delete "for ever" also deletes its comments.

To switch the form on (owner, once):

1. Apply `0009_comments.sql`: `npx wrangler d1 migrations apply portfolio-db --remote`.
2. In the Cloudflare dashboard open Turnstile and add a widget: mode Managed, hostname `adnankhalid.pages.dev` (the server only accepts a check made on the hostname that receives the comment).
3. Put the widget's site key in `TURNSTILE_SITE_KEY` in `wrangler.toml`.
4. Store the secret: `npx wrangler pages secret put TURNSTILE_SECRET --project-name adnankhalid`.
5. Deploy. A secret only applies to deployments made after it was set.
6. Deploy the backup Worker again (`npx wrangler deploy -c workers/backup/wrangler.toml`), so that a comment arriving during a backup does not make it start over.

Preview deployments use the same database as production, so a comment posted there is a real one.

### Dashboard

Shows post counts, comments waiting, the next scheduled post, storage, AI calls against `DAILY_CAP` (14 days), recent changes and backups. One visitor may cause 120 AI calls per UTC day; no IP address is stored.

### Backups

A separate cron-only Worker (`workers/backup`) copies the database to the R2 bucket under `backups/` every night and keeps 14 days. "Back up now" and Download are on the Dashboard. Backups hold drafts and the audit log, so keep downloads private and keep public bucket access off. Uploaded images and videos are not copied. Deploy and restore steps: `workers/backup/RESTORE.md`. Deploy (owner only): `npx wrangler deploy -c workers/backup/wrangler.toml`.

### Status of the one-time setup

Done for this deployment: the R2 bucket `portfolio-assets` exists and the `[[r2_buckets]]` block is active in `wrangler.toml`; the Cloudflare Access application exists and `ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` are set in `[vars]`. The click-by-click list below is kept as reference for rebuilding the setup; skip steps 1 to 4 unless something is missing. Still needed once: the `PREVIEW_SECRET` secret (step 5).

### One-time setup (click by click)

Dashboard menu names below come from memory of the Cloudflare dashboard and may differ slightly; they were not verified against the live dashboard here. The behaviour of the code was checked against `src/server/*`.

1. Create the R2 bucket.
   1. Cloudflare dashboard > R2 Object Storage. If R2 is not enabled yet, enable it (the free tier is enough; Cloudflare may ask for a payment method).
   2. Create bucket, name it `portfolio-assets`, keep the defaults, confirm.
   (CLI alternative: `npx wrangler r2 bucket create portfolio-assets`.)
2. Bind it in `wrangler.toml`. `wrangler.toml` is the source of truth for Pages bindings, so the matching fields in the dashboard are read-only and you edit the file instead.
   1. Remove the leading `# ` from the three lines of the `[[r2_buckets]]` block (binding `ASSETS_BUCKET`, bucket `portfolio-assets`).
   2. Commit and push. The D1 binding `DB` is already in the file (database `portfolio-db`).
   3. The D1 tables were created by the maintainer with `npx wrangler d1 migrations apply portfolio-db --remote`. You only need that command again if a new file appears in `migrations/`.
   Until the R2 block is enabled, uploads answer 503 `r2_unavailable` and everything else still works. (Historical note: the block first shipped commented out; it is now active because the bucket exists.)
3. Protect the admin with Cloudflare Access (Zero Trust).
   1. Dashboard > Zero Trust. On first use it asks for a team name (this becomes `<team>.cloudflareaccess.com`); pick the free plan.
   2. Access > Applications > Add an application > Self-hosted.
   3. Name it `portfolio-admin`. Add two destinations in the same application: domain `adnankhalid.pages.dev` with path `admin*`, and the same domain with path `api/admin*`. If you want preview deployments covered too, also add `*.adnankhalid.pages.dev` with the same two paths. How Access matches the `*` in paths is not verified here; the API check in step 4 protects the data even if the page itself were reachable.
   4. Policy: name `owner`, action Allow, Include > Emails, enter your email address.
   5. Login methods: One-time PIN (Access emails you a code).
   6. Save. Open the application again and copy the Application Audience (AUD) tag (a long hex string). Note your team name.
4. Give the code the team name and AUD tag. In `wrangler.toml` `[vars]` set
   - `ACCESS_TEAM_DOMAIN = "<team>"`: only the team name, the part before `.cloudflareaccess.com` (the code builds `https://<team>.cloudflareaccess.com` and its `/cdn-cgi/access/certs` URL itself). A full `<team>.cloudflareaccess.com` value will not match.
   - `ACCESS_AUD = "<the AUD tag>"`.
   Commit and push. While either value is empty the API answers 403 `admin_disabled`. The backend verifies the Access token itself (RS256 signature against Cloudflare's published keys, issuer, audience, expiry), so an unprotected preview URL cannot be used to read or change data.
5. Set the preview-link secret. Generate a value and store it as a secret (never in `wrangler.toml`):
   ```bash
   openssl rand -base64 32
   npx wrangler pages secret put PREVIEW_SECRET --project-name adnankhalid
   ```
   Paste the value when asked. Secrets must exist before the deployment that uses them, so redeploy afterwards (push a commit). Whether a secret is scoped to production or preview separately is not verified. Without it, Preview link answers 503 `preview_unavailable`.
6. Visit `https://adnankhalid.pages.dev/admin`, enter your email, then the one-time code Access emails you. The header should read "Signed in as <your email>".

`ADMIN_DEV` is a local-only switch that skips Access and works only for `localhost` and `127.0.0.1`. It must never be added to `wrangler.toml`; the local test servers pass it with `--binding ADMIN_DEV=1`.

### Embeds in a post

Put each embed on its own line. The toolbar has an **Embed** menu (YouTube, Video, X post, GitHub Gist, Blog link card, Blog excerpt); it asks for the link in a small dialog, checks it, and writes the line below at the cursor. You can also type them by hand:

* YouTube: `::youtube[link]`. Any YouTube link form works (watch, `youtu.be`, Shorts, live). It is stored as a plain link and becomes a privacy-friendly (`youtube-nocookie`) player only when the reader clicks it.
* Vimeo: `::video[https://vimeo.com/ID]` (also `vimeo.com/ID/HASH` or `player.vimeo.com/video/ID`). Loads only after a click.
* Your own video: `::video[/media/posts/<slug>/<id>.mp4]{poster="/media/posts/<slug>/<id>.webp"}`. Use Embed, Video, then choose an MP4 or WebM file (at most 50 MB; anything larger belongs on YouTube or Vimeo). The editor reads the size from the file, uploads it with a progress percentage, grabs the first frame as the poster (WebP) and writes the line for you. If the browser cannot make a poster the video is inserted without one. Uploads need R2 and the post needs a title or slug (files are stored under it). The type is decided by the file's first bytes, not its name. Served with HTTP range support so seeking works. Apply `migrations/0004_video_assets.sql` to the database first (`npx wrangler d1 migrations apply portfolio-db --remote`): it widens the allowed file types of the `assets` table and keeps every existing cover, social image and avatar link.
* X post: `::x[https://x.com/<user>/status/<id>]` (`twitter.com` links work too). The text is fetched through the admin server when you preview or save and stored as plain text with a link back to X; if X cannot be reached it falls back to a link card with a warning.
* GitHub Gist: `::gist[link]` (`https://gist.github.com/<user>/<id>`). The code is fetched when you save and stored as a normal code block with a "View gist" link.
* Link card to another blog or page: `::card[link]` or `::card[link]{title="T" desc="D"}`. Shows a preview card (title, description, site name) that links out.
* Quoting an extract from another blog: a container with an end marker, so the quote can span several lines:

```
:::quote[https://other.blog/post]{title="Post title" author="Author" site="Blog name"}
The quoted text, paragraphs and inline formatting only.
:::
```
  `title`, `author` and `site` are optional. Select the text in the editor before choosing Embed, Blog excerpt and it becomes the quote body. A normal `> quote` or a callout also works for ordinary quoting.

A one-line `::quote[...]` is not accepted (no end marker), Anything the editor does not recognise stays as plain text with a warning in the preview.

### Blog data (phase 2.2): migrations, reindex, endpoints

Two additive migrations ship with the blog rework: `migrations/0002_blog.sql` (post columns for derived text, table of contents, series, OG image and soft delete, plus the `authors` and `post_authors` tables) and `migrations/0003_search.sql` (the `posts_fts` full-text index and its sync triggers). Both are purely additive, so the previously deployed code keeps working against a migrated database. Order: apply them to the live database with `npx wrangler d1 migrations apply portfolio-db --remote`, then deploy the matching code, then run the reindex below (the endpoint only exists once the new code is live). Posts edited by the old code in between keep an empty search text until the reindex runs.

After applying, existing posts have an empty search text. Run the reindex once (it re-derives plain text, word count and reading time for every post and rebuilds the search index). It works in chunks, each call returns where to continue:

```js
// from the signed-in admin browser console on /admin (same origin, carries the Access cookie):
let after = 0, r;
do {
  r = await (await fetch('/api/admin/reindex', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ after, limit: 5 }) })).json();
  console.log(r); after = r.next_after;
} while (!r.done);
```
Final response: `{processed, next_after:null, done:true, fts:'rebuilt'}`. Every chunk writes an audit row; no revisions are created because the content does not change. If search ever looks stale, run it again.

D1's `wrangler d1 export` does not support virtual tables (Cloudflare docs), so after 0003 an export is expected to fail on `posts_fts` (and after 0006 on `doc_passages_fts`). Not verified here whether `--no-schema` avoids it. Use the nightly backup instead (see "Backups"). A search index holds no data of its own: `posts_fts` can be recreated from `posts` with `INSERT INTO posts_fts(posts_fts) VALUES('rebuild')` (or the reindex above).

New and changed endpoints (all need the same auth, JSON content type and `Origin` as the rest; errors are `{error, detail?}`):

| Route | What it does |
| --- | --- |
| `GET/POST /api/admin/authors`, `PUT/DELETE /api/admin/authors/:id` | Authors (`name`, `social_url` http(s) only, `avatar_asset_id`). List rows are `{id,name,social_url,avatar_url,post_count}`. DELETE is 409 `author_in_use` while a post uses the author. |
| post body: `authors:[ids]`, `series_name`, `series_part`, `og_asset_id`, `toc:[{id,text,level}]` | `authors` is ordered; unknown id is 422. Published/scheduled posts with a series name need a part (drafts may omit it). `word_count`, `reading_min` and the search text are computed by the server from `html` on every write; values sent by the client are ignored. |
| `POST /api/admin/posts/:id/trash`, `/untrash` | Soft delete: sets `deleted_at`, forces draft, keeps the slug reserved, writes a revision. Untrash brings it back as a draft. `GET /api/admin/posts?trashed=1` lists the trash; the default list hides it. |
| `DELETE /api/admin/posts/:id?expected_version=` | Unchanged: permanent purge (works on live or trashed posts, keeps a final revision). |
| `POST /api/admin/posts/:id/duplicate` | 201, a draft copy titled "<title> (copy)" with slug `<slug>-copy`, `-copy-2`, ... |
| `POST /api/admin/reindex` | Body `{after?, limit?}`; see above. |

### Troubleshooting

| What you see | Meaning | Fix |
| --- | --- | --- |
| 401 `unauthorized` ("not signed in") | No valid Access token reached the API: session expired, wrong `ACCESS_AUD` or team name, or the Access application does not cover `api/admin*`. | Reload `/admin` and sign in again; re-check step 3 destinations and step 4 values. |
| 403 `admin_disabled` | `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is empty in the deployed config. | Fill both in `wrangler.toml`, push, wait for the deploy. |
| 403 `bad_origin` | The request came from a different origin than the page. | Open the admin on the site's own address and reload. |
| 503 `r2_unavailable` | The `ASSETS_BUCKET` binding is missing (step 2) or R2 refused the write. | Create the bucket, uncomment the block, push. |
| 503 `db_unavailable` | The D1 binding `DB` is missing. | Check the `[[d1_databases]]` block and the deploy log. |
| 503 `preview_unavailable` | `PREVIEW_SECRET` is not set. | Step 5, then redeploy. |
| 503 `not_ready` | A resume was uploaded before migration `0010` was applied. | Apply the migrations. |
| 409 `version_conflict` | The post changed in another tab or session since you opened it. | Your text stays in the editor. Copy it, press Load latest version, and merge by hand. |
| 409 `slug_taken` | Another post has that slug (a post in the trash keeps its slug). | Change the slug, or purge the trashed post. |
| 409 `author_in_use` | The author is still attached to posts. | Remove the author from those posts first. |
| 422 `unsafe_html` | The HTML contained something the server blocks (script, iframe, form, event handler attributes, `javascript:` and similar). | Remove it. HTML that the editor did not write itself must be in plain form: lower-case tags, every attribute value in double quotes, no comments. |

### Undo and history

Every save, publish, unpublish, schedule, delete and restore writes a new numbered version and keeps a snapshot. Open a post and use History: View shows an old version's Markdown, Restore applies it as a new latest version (versions never go backwards, so nothing is lost). Restoring changes the content only: a published post stays published, a draft stays a draft, and a schedule stays. Delete keeps the final snapshot, so Undo delete (shown right after deleting) recreates the post as it was, with comments closed if they were closed, unless its slug has since been taken. The comments themselves are not brought back. The Audit tab lists who did what and when. Images are not deleted from R2 when a post is edited or deleted.

### Running it locally

```bash
npm run build && npm run preview -- --port 4399   # terminal 1: the built static site
node scripts/dev/serve-edge.mjs 4398              # terminal 2: local D1 + R2 + dev bypass
```

Then open http://localhost:4398/admin. Everything is local; the state lives in `.wrangler/test-4398` and is wiped each time the server starts. `npm run test:e2e` starts these servers for you.
