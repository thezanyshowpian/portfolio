// SPIKE: parameterised Lighthouse mobile run. Usage: node tests/lighthouse/run-url.mjs <url> [runs]
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';
import { chromium } from '@playwright/test';
const URL = process.argv[2]; const N = Number(process.argv[3] ?? 3);
const chrome = await launch({ chromePath: chromium.executablePath(), chromeFlags: ['--headless=new', '--no-sandbox'] });
try {
  const runs = [];
  for (let i = 0; i < N; i++) {
    const r = await lighthouse(URL, { port: chrome.port, output: 'json', onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'], formFactor: 'mobile' });
    const c = r.lhr.categories, a = r.lhr.audits;
    runs.push({ p: c.performance.score * 100, a: c.accessibility.score * 100, b: c['best-practices'].score * 100, s: c.seo.score * 100, cls: a['cumulative-layout-shift'].numericValue, tbt: a['total-blocking-time'].numericValue, lcp: a['largest-contentful-paint'].numericValue, fcp: a['first-contentful-paint'].numericValue,
      bad: Object.values(a).filter((x) => x.score !== null && x.score < 1 && x.details && x.scoreDisplayMode === 'binary').map((x) => x.id) });
  }
  const med = (k) => runs.map((r) => r[k]).sort((x, y) => x - y)[Math.floor(N / 2)];
  console.log(JSON.stringify({ url: URL, perf: runs.map((r) => r.p), a11y: runs.map((r) => r.a), bp: runs.map((r) => r.b), seo: runs.map((r) => r.s), med: { cls: med('cls'), tbt: med('tbt'), lcp: Math.round(med('lcp')), fcp: Math.round(med('fcp')) }, failing: [...new Set(runs.flatMap((r) => r.bad))] }));
} finally { await chrome.kill(); }
