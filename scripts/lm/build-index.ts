// node scripts/lm/build-index.ts [--check] : content/docs/*.txt -> public/lm/index.json
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { chunkDoc, buildIndex, overlong } from '../../src/lm/bm25.ts';

const root = new URL('../../', import.meta.url);
const docsDir = new URL('content/docs/', root);
const outFile = new URL('public/lm/index.json', root);
const fail = (m: string): never => { console.error('build-index: ' + m); process.exit(1); };

if (!existsSync(docsDir)) fail('content/docs is missing');
const files = readdirSync(docsDir).filter((f) => f.endsWith('.txt')).sort();
if (!files.length) fail('no .txt files in content/docs');
const chunks = files.flatMap((f) => chunkDoc(f, readFileSync(new URL(f, docsDir), 'utf8').replace(/\r\n/g, '\n')));
const bad = overlong(chunks);
if (bad.length) fail('blocks over maxWords (re-split the doc): ' + bad.join(', '));
const out = JSON.stringify(buildIndex(chunks)) + '\n';

if (process.argv.includes('--check')) {
  if (!existsSync(outFile) || readFileSync(outFile, 'utf8') !== out) fail('public/lm/index.json is out of date; run without --check');
  console.log('build-index --check ok (' + chunks.length + ' chunks)');
} else {
  mkdirSync(new URL('public/lm/', root), { recursive: true });
  writeFileSync(outFile, out);
  console.log('wrote public/lm/index.json (' + chunks.length + ' chunks)');
}
