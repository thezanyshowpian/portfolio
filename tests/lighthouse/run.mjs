// Lighthouse mobile run against `npm run build && npm run preview`.
// Budgets: performance >= 90, accessibility = 100, best-practices >= 95. Exit 1 on miss.
import { spawn, execSync } from 'node:child_process';
import { launch } from 'chrome-launcher';
import lighthouse from 'lighthouse';
import { chromium } from '@playwright/test';
import { PREVIEW_PORT as PORT } from '../../scripts/dev/ports.mjs';

const URL = `http://localhost:${PORT}/`;
execSync('npm run build', { stdio: 'inherit' });
// Never measure a server somebody else started (another checkout, or a running test suite).
if (await fetch(URL).then(() => true, () => false)) {
  console.error(`port ${PORT} is already in use; set PORT_BASE to a free base`);
  process.exit(1);
}
const srv = spawn('npm', ['run', 'preview', '--', '--port', String(PORT), '--host', 'localhost', '--ignore-lock'], { stdio: 'ignore' });
for (let i = 0; i < 60; i++) { try { if ((await fetch(URL)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
const chrome = await launch({ chromePath: chromium.executablePath(), chromeFlags: ['--headless=new', '--no-sandbox'] });
let fail = false;
try {
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const r = await lighthouse(URL, { port: chrome.port, output: 'json', onlyCategories: ['performance', 'accessibility', 'best-practices'], formFactor: 'mobile' });
    const c = r.lhr.categories;
    runs.push({ p: c.performance.score * 100, a: c.accessibility.score * 100, b: c['best-practices'].score * 100, lhr: r.lhr });
  }
  const med = (k) => runs.map((r) => r[k]).sort((x, y) => x - y)[1];
  const s = { performance: med('p'), accessibility: med('a'), 'best-practices': med('b') };
  console.log('runs (perf/a11y/bp):', runs.map((r) => `${r.p}/${r.a}/${r.b}`).join('  '));
  console.log('median:', JSON.stringify(s));
  const m = runs[0].lhr.audits;
  for (const k of ['first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift', 'speed-index'])
    console.log(' ', k, m[k].displayValue);
  const bad = Object.values(runs[0].lhr.audits).filter((a) => a.score !== null && a.score < 1 && a.details && ['accessibility', 'best-practices'].some((cat) => runs[0].lhr.categories[cat].auditRefs.some((x) => x.id === a.id && x.weight > 0)));
  bad.forEach((a) => console.log('  failing audit:', a.id, '-', a.title));
  const budget = { performance: 90, accessibility: 100, 'best-practices': 95 };
  for (const k in budget) if (s[k] < budget[k]) { console.log(`BUDGET MISS ${k}: ${s[k]} < ${budget[k]}`); fail = true; }
} finally {
  await chrome.kill(); srv.kill();
}
process.exit(fail ? 1 : 0);
