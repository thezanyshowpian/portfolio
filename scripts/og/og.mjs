// Renders public/og.png (1200x630) from template.html. Colours are read from src/styles/tokens.css (dark :root).
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const tokens = readFileSync(join(root, 'src/styles/tokens.css'), 'utf8');
const dark = tokens.match(/:root\s*\{([^}]*)\}/)[1];
const profile = JSON.parse(readFileSync(join(root, 'src/content/profile/profile.json'), 'utf8'));
const tagline = `${profile.tagline} learn fast`;
const words = tagline.split(' ');
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const html = readFileSync(join(root, 'scripts/og/template.html'), 'utf8')
  .replace('/*TOKENS*/', `:root{${dark}}`)
  .replace('/*NAME*/', esc(profile.name))
  .replace('/*TAG_HEAD*/', esc(words.slice(0, -2).join(' ')))
  .replace('/*TAG_TAIL*/', esc(words.slice(-2).join(' ')));

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html);
const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: 1200, height: 630 } });
await browser.close();
writeFileSync(join(root, 'public/og.png'), png);
console.log(`public/og.png ${png.length} bytes`);
