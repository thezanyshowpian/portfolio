// Lighthouse (mobile) on the home page as functions/index.ts serves it with edited content. Needs a build in dist/.
//   PORT_BASE=4600 node tests/edge/content-lh.mjs           same budgets as tests/lighthouse/run.mjs
//   PORT_BASE=4600 node tests/edge/content-lh.mjs --check   only starts the servers and checks that the edit is served
import { spawn } from 'node:child_process';
import path from 'node:path';
import { EDGE_PORTS, PREVIEW_PORT } from '../../scripts/dev/ports.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const port = EDGE_PORTS.homeEdit;
const URL_ = `http://localhost:${port}/`;
const up = (u) => fetch(u).then((r) => r.ok, () => false);
const wait = async (u) => {
  for (let i = 0; i < 120; i++) { if (await up(u)) return; await new Promise((r) => setTimeout(r, 1000)); }
  throw new Error(`${u} did not start`);
};
for (const p of [PREVIEW_PORT, port]) if (await up(`http://localhost:${p}/`)) throw new Error(`port ${p} is already in use; set PORT_BASE to a free base`);

const preview = spawn('node_modules/.bin/astro', ['preview', '--port', String(PREVIEW_PORT), '--host', 'localhost', '--ignore-lock'], { cwd: root, stdio: 'ignore' });
const edge = spawn(process.execPath, ['scripts/dev/serve-edge.mjs', String(port)], { cwd: root, stdio: 'ignore' });
let chrome;
try {
  await wait(`http://localhost:${PREVIEW_PORT}/`);
  await wait(URL_);
  const put = await fetch(`${URL_}api/admin/content/1`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` }, body: JSON.stringify({ expected_version: 0, data: { subtitle: 'Edited subtitle' } }) });
  const res = await fetch(URL_);
  if (put.status !== 200 || !(await res.text()).includes('Edited subtitle')) throw new Error(`the edit is not served (PUT ${put.status})`);
  console.log(`edited page served, x-cache ${res.headers.get('x-cache')}, x-render-ms ${res.headers.get('x-render-ms')}`);
  if (!process.argv.includes('--check')) {
    const [{ launch }, { default: lighthouse }, { chromium }] = await Promise.all([import('chrome-launcher'), import('lighthouse'), import('@playwright/test')]);
    chrome = await launch({ chromePath: chromium.executablePath(), chromeFlags: ['--headless=new', '--no-sandbox'] });
    const budget = { performance: 90, accessibility: 100, 'best-practices': 95 };
    const runs = [];
    for (let i = 0; i < 3; i++) {
      const { lhr } = await lighthouse(URL_, { port: chrome.port, output: 'json', onlyCategories: Object.keys(budget), formFactor: 'mobile' });
      runs.push(Object.fromEntries(Object.keys(budget).map((k) => [k, Math.round(lhr.categories[k].score * 100)])));
      console.log(JSON.stringify(runs[i]), 'LCP', lhr.audits['largest-contentful-paint'].displayValue, 'CLS', lhr.audits['cumulative-layout-shift'].displayValue);
    }
    for (const [k, min] of Object.entries(budget)) {
      const median = runs.map((r) => r[k]).sort((a, b) => a - b)[1];
      console.log(`${k}: ${median} (at least ${min})`);
      if (median < min) process.exitCode = 1;
    }
  }
} finally {
  await chrome?.kill();
  edge.kill('SIGTERM');
  preview.kill('SIGTERM');
}
