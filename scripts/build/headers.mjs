// Last step of `npm run build`: writes the sha256 of every inline script of the built pages into dist/_headers, so that
// the Content-Security-Policy allows those scripts and no others. Fails the build rather than ship a policy that does not fit.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dist = path.resolve(import.meta.dirname, '../../dist');
const TOKEN = '{{INLINE_SCRIPTS}}';
/** Cloudflare Pages ignores longer lines of _headers. */
const MAX_LINE = 2000;
const fail = (message) => {
  console.error(`headers: ${message}`);
  process.exit(1);
};

const pages = fs.readdirSync(dist, { recursive: true }).map(String).filter((f) => f.endsWith('.html')).sort();
const hashes = new Set();
for (const f of pages) {
  const html = fs.readFileSync(path.join(dist, f), 'utf8');
  for (const [, attrs, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const type = /\btype="([^"]*)"/.exec(attrs)?.[1] ?? '';
    const runs = ['', 'module', 'text/javascript', 'application/javascript', 'importmap', 'speculationrules'].includes(type);
    if (!/\bsrc=/.test(attrs) && runs && code) hashes.add(`'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`);
  }
  const handler = /<[a-z][^>]*\son[a-z]+=/i.exec(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ''));
  if (handler) fail(`${f} has an inline event handler, which the policy blocks: ${handler[0].slice(0, 120)}`);
}
if (!pages.includes('index.html') || !hashes.size) fail('no built pages found');

const file = path.join(dist, '_headers');
const source = fs.readFileSync(file, 'utf8');
const rules = source.split('\n').filter((l) => !l.startsWith('#')).join('\n');
if (!rules.includes(TOKEN)) fail(`dist/_headers has no ${TOKEN}`);
const out = rules.replaceAll(TOKEN, [...hashes].sort().join(' ')).replace(/\n{2,}/g, '\n').trimStart();
const long = out.split('\n').find((l) => l.length > MAX_LINE);
if (long) fail(`a line is ${long.length} characters, over the limit of ${MAX_LINE}: ${long.slice(0, 80)}`);
fs.writeFileSync(file, out);
console.log(`headers: ${hashes.size} inline script hashes from ${pages.length} pages, longest line ${Math.max(...out.split('\n').map((l) => l.length))} characters`);
