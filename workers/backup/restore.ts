// Turns a backup into SQL:  node --experimental-strip-types workers/backup/restore.ts <backup> [out.sql]
// <backup> is the file from the dashboard's Download button, or a folder holding manifest.json and part-*.jsonl.
// It only writes a file; applying it is a separate wrangler command (see RESTORE.md).
import fs from 'node:fs';
import path from 'node:path';
import { restoreSql } from '../../src/server/backup-restore.ts';

const [src, out = 'restore.sql'] = process.argv.slice(2);
if (!src) {
  console.error('usage: node --experimental-strip-types workers/backup/restore.ts <backup file or folder> [out.sql]');
  process.exit(1);
}
let text: string;
if (fs.statSync(src).isDirectory()) {
  const manifest = fs.readFileSync(path.join(src, 'manifest.json'), 'utf8');
  const parts = Array.from({ length: JSON.parse(manifest).parts as number }, (_, i) => fs.readFileSync(path.join(src, `part-${String(i + 1).padStart(5, '0')}.jsonl`), 'utf8'));
  text = manifest + parts.join('');
} else text = fs.readFileSync(src, 'utf8');

const r = restoreSql(text);
fs.writeFileSync(out, r.statements.join('\n') + '\n');
for (const w of r.warnings) console.warn('warning:', w);
console.log(`${out}: ${r.statements.length} statements, ${r.rows} rows from backup ${r.manifest.run}.`);
console.log(`Apply to a database migrated with exactly these files:\n  ${r.manifest.migrations.join(', ')}`);
