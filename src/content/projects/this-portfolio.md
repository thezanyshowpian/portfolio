---
order: 5
num: "05"
meta: "dec 2026"
title: "This portfolio"
summary: "A fast static site whose header is a working picture of how a language model predicts the next word."
result: "Lighthouse 100/100/100 · live on Cloudflare Pages"
tags: ["astro", "typescript", "llm"]
repo: "https://github.com/thezanyshowpian/portfolio"
live: "https://adnankhalid.pages.dev"
highlights:
  - "Transformer hero: the default tagline uses real Qwen2.5-0.5B probabilities computed offline."
  - "Custom taglines call Gemma through Cloudflare Workers AI, with a sanitiser, banned-word list, résumé retrieval (RAG), a daily cap and a cache."
  - "Scroll story trains small MLPs live in the browser inside a Web Worker."
  - "Astro on Cloudflare Pages; tested with Playwright and axe; Lighthouse 100/100/100 on mobile."
---

## The problem

A portfolio has two jobs that pull against each other. It has to load instantly and be easy to read, and it also has to show that its author can build something real. Many do one: a plain list of projects, or a heavy showcase that is slow on a phone.

I wanted a fast static site whose first screen is itself a piece of work in AI and ML. The idea was to make the header a working picture of how a language model predicts the next word, then keep everything else light enough to score full marks on performance and accessibility checks.

## The approach

The site is built with Astro and TypeScript, which turns pages into plain HTML at build time and sends JavaScript only where it is needed. Styling is plain CSS with design tokens: every colour is a CSS variable in one file, so switching between dark and light themes is a single attribute change and the SVG diagrams recolour with no script.

The first frame of the header diagram is drawn at build time, so the page paints correctly even before any script runs. Animations touch only opacity, stroke offsets and transforms, so they do not shift the layout, and the animation starts only after the page has loaded and gone idle. Motion respects the reduced-motion setting.

For the live part I chose Cloudflare Pages for hosting and a Cloudflare Pages Function for the one server-side feature, because it keeps everything on one free platform with a deploy on every push.

## What I built

The header shows a tagline split into tokens, passing through embeddings, attention and a small feed-forward network, ending in a bar chart of likely next words. For the default tagline, the candidate words and probabilities come from Qwen2.5-0.5B, a small open language model, computed offline and stored as a file. The demo continuation is curated: the words "learn" and "fast" are pinned to the top of their bars, and the real ranks are recorded in the data file. The attention and embedding details in the diagram are schematic, not read from a model.

If a visitor types their own tagline, a serverless function asks Gemma, hosted on Cloudflare Workers AI, for likely next words. Gemma supplies the words, and the bar heights are computed in my code, not by Gemma. Before anything is sent, a sanitiser limits length and characters and rejects instruction-injection patterns, and a banned-word list filters the output. A small retrieval step (BM25 keyword ranking over a few chunks of my résumé) keeps the suggested words grounded in my own material. A daily cap of 1,100 requests and a cache protect the free quota, and a switch turns the endpoint off, in which case the header falls back to a scripted run.

Further down, a scroll story shows noisy data from a sine curve, a straight-line fit with an uncertainty band, and small neural networks fitting the curve better as they grow. The networks really train live in the browser inside a Web Worker, so the main thread stays responsive.

The rest of the page has a terminal-style skills section, a contact section drawn as a small neural network, a résumé viewer and project cards generated from markdown files that are validated at build time.

## Results

Lighthouse on mobile scores 100 for performance, accessibility and best practices, as the median of three local runs of the production build. These were not measured against the live site. Cumulative layout shift was 0.015 in those runs. The site is tested with Playwright end-to-end tests, automated accessibility checks with axe (no serious issues in either theme) and plain Node checks that compare the TypeScript and Python versions of the guardrails and retrieval code. It is live on Cloudflare Pages.

## What I learned

Performance and a visual showpiece are compatible if the first frame is static and heavy work waits until after load. Hosted models changed under me too: the models first planned for the endpoint were marked deprecated, which pushed me to choose Gemma and to read provider docs before depending on them. I also hit a build failure because Cloudflare's function bundler could not read JSON import attributes, and fixed it by generating plain TypeScript modules. A test run that seemed to hang was my laptop sleeping, which taught me to gather evidence before changing code.

Open gaps: there is no automated test gate on push, and I have not run Lighthouse against the live URL. Both are next steps.
