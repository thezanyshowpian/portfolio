// Runs every src/server/**/*.check.ts and src/admin/**/*.check.ts, each in its own Node process.
// A new check file is picked up without editing package.json.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const files = ['src/server', 'src/admin']
  .flatMap((dir) => fs.readdirSync(path.join(root, dir), { recursive: true }).map((f) => path.join(dir, String(f))))
  .filter((f) => f.endsWith('.check.ts'))
  .sort();
if (!files.length) {
  console.error('check:admin found no *.check.ts files');
  process.exit(1);
}
const failed = files.filter((f) => {
  console.log(`\n> ${f}`);
  return spawnSync(process.execPath, [f], { cwd: root, stdio: 'inherit' }).status !== 0;
});
console.log(`\ncheck:admin: ${files.length - failed.length}/${files.length} files passed`);
if (failed.length) {
  console.error('failed:\n  ' + failed.join('\n  '));
  process.exit(1);
}
