// node scripts/lm/gen-data.ts [--check] : mirrors the JSON files the model code needs into plain .ts modules
// (src/lm/data/*.ts). Cloudflare's Pages Functions bundler cannot parse `import ... with { type: 'json' }`,
// and Node needs that syntax for JSON, so both import these generated modules instead.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';

const root = new URL('../../', import.meta.url);
const SOURCES: Record<string, string> = {
  config: 'src/lm/config.json',
  index: 'public/lm/index.json',
  profile: 'src/content/profile/profile.json',
};
const check = process.argv.includes('--check');
const outDir = new URL('src/lm/data/', root);
let stale: string[] = [];

for (const [name, src] of Object.entries(SOURCES)) {
  const json = JSON.parse(readFileSync(new URL(src, root), 'utf8'));
  const out = `// Generated from ${src} by scripts/lm/gen-data.ts. Do not edit.\nexport default ${JSON.stringify(json)};\n`;
  const file = new URL(name + '.ts', outDir);
  if (check) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== out) stale.push(name);
  } else {
    mkdirSync(outDir, { recursive: true });
    writeFileSync(file, out);
  }
}
if (check && stale.length) {
  console.error('gen-data: out of date (' + stale.join(', ') + '); run node --experimental-strip-types scripts/lm/gen-data.ts');
  process.exit(1);
}
console.log(check ? 'gen-data --check ok' : 'wrote src/lm/data/*.ts');
