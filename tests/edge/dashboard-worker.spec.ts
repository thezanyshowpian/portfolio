// The backup Worker on a REAL local D1 and R2 (wrangler dev, port base+3), then a restore with `d1 execute --file` into a
// second fresh database. Local only: isolated HOME, no login, nothing remote.
import { expect, test } from '@playwright/test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PORT_BASE, inspectorPort } from '../../scripts/dev/ports.mjs';

const SITE = path.resolve(import.meta.dirname, '../..');
const PORT = PORT_BASE + 3;
const wrangler = path.join(SITE, 'node_modules', '.bin', 'wrangler');

let dir = '';
let server: ChildProcess | undefined;
let env: NodeJS.ProcessEnv;
let config = '';
let log = '';

function run(args: string[]) {
  const r = spawnSync(wrangler, [...args, '-c', config], { cwd: dir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`wrangler ${args.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

const sqlite = (persist: string) => {
  const d = path.join(dir, persist, 'v3', 'd1', 'miniflare-D1DatabaseObject');
  return path.join(d, fs.readdirSync(d).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite')!);
};
function open(persist: string) {
  return new DatabaseSync(sqlite(persist));
}

// Stand-in for tables backup.ts has never heard of: found at run time, FTS rebuilt on restore.
const EXTRA = `
CREATE TABLE gizmos (id INTEGER PRIMARY KEY, title TEXT NOT NULL, enabled INTEGER NOT NULL) STRICT;
CREATE VIRTUAL TABLE gizmos_fts USING fts5(title, content='gizmos', content_rowid='id');
CREATE TRIGGER gizmos_fts_ai AFTER INSERT ON gizmos BEGIN INSERT INTO gizmos_fts(rowid, title) VALUES (new.id, new.title); END;
`;

const nasty = (bytes: number) => {
  const unit = 'it\'s a "test"; -- BEGIN END;\n\u00e9\u4e2d\u{1F600}\\ ';
  return unit.repeat(Math.ceil(bytes / Buffer.byteLength(unit)));
};

const TABLES = ['assets', 'posts', 'revisions', 'audit', 'site_meta', 'authors', 'post_authors', 'docs', 'doc_passages', 'site_content', 'gizmos', 'usage_daily', 'sqlite_sequence'];
const dump = (persist: string, t: string) => {
  const db = open(persist);
  try {
    return db.prepare(`SELECT * FROM ${t}${t === 'sqlite_sequence' ? " WHERE name<>'backup_runs'" : ''}`).all().map((r) => JSON.stringify(r)).sort();
  } finally {
    db.close();
  }
};

function migrate(persist: string) {
  run(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', path.join(dir, persist)]);
  const db = open(persist);
  db.exec(EXTRA);
  db.close();
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);

test.beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'portfolio-backup-'));
  fs.mkdirSync(path.join(dir, 'home'));
  env = { ...process.env, HOME: path.join(dir, 'home'), XDG_CONFIG_HOME: path.join(dir, 'home', '.config'), WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' };
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.CLOUDFLARE_ACCOUNT_ID;
  // The checked-in config, with paths made absolute.
  config = path.join(dir, 'wrangler.toml');
  const toml = fs.readFileSync(path.join(SITE, 'workers/backup/wrangler.toml'), 'utf8');
  fs.writeFileSync(
    config,
    toml
      .replace('main = "index.ts"', `main = ${JSON.stringify(path.join(SITE, 'workers/backup/index.ts'))}`)
      .replace('database_name = "portfolio-db"', `database_name = "portfolio-db"\nmigrations_dir = ${JSON.stringify(path.join(SITE, 'migrations'))}`),
  );
});

test.afterAll(async () => {
  if (server && server.exitCode === null) {
    const gone = new Promise((r) => server!.once('exit', r));
    server.kill('SIGTERM');
    await gone;
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('the config has no public address of any kind', () => {
  const toml = fs.readFileSync(path.join(SITE, 'workers/backup/wrangler.toml'), 'utf8');
  expect(toml).toContain('workers_dev = false');
  expect(toml).toContain('preview_urls = false');
  expect(toml).not.toMatch(/^\s*(route|routes|custom_domain)\b/m);
  expect(fs.readFileSync(path.join(SITE, 'workers/backup/index.ts'), 'utf8')).not.toMatch(/\bfetch\s*\(/);
});

test('cron ticks back up a database with large posts, and the restore reproduces it on D1', async () => {
  migrate('src');
  const db = open('src');
  const ins = (sql: string, ...p: (string | number | null)[]) => db.prepare(sql).run(...p);
  for (let i = 1; i <= 2; i++) ins('INSERT INTO assets (r2_key,mime,bytes,width,height,alt,created_at) VALUES (?,?,?,?,?,?,?)', `posts/a/${i}.webp`, 'image/webp', 10, 1, 1, 'alt', i);
  for (let i = 1; i <= 120; i++) ins('INSERT INTO posts (slug,title,html,markdown,plain,cover_asset_id,og_asset_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)', `p-${i}`, `Post ${i}`, nasty(800), 'm', `zebra ${i}`, 1, 2, i, i);
  // Close to D1's 2 MB row limit.
  ins('UPDATE posts SET html=?, markdown=?, plain=? WHERE id=2', nasty(1_300_000), nasty(450_000), 'walrus ' + nasty(100_000));
  ins('UPDATE assets SET post_id=2 WHERE id=1');
  ins("INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) VALUES ('post',2,1,'create',?,1)", JSON.stringify({ html: nasty(1_500_000) }));
  ins("INSERT INTO authors (name,avatar_asset_id,created_at) VALUES ('A',2,1)");
  ins('INSERT INTO post_authors (post_id,author_id,position) VALUES (2,1,0)');
  ins("INSERT INTO audit (action,entity,summary,actor,at) VALUES ('x','post','s','me',1)");
  ins("INSERT INTO gizmos VALUES (1,'resume okapi',1)");
  // The real documents and site content tables (migrations 0006 and 0007), their revisions and version counters.
  const passage = 'I keep a quokka in the lab.';
  ins("INSERT INTO docs (id,title,source,text,enabled,words,passages,created_at,updated_at) VALUES (1,'notes','typed',?,1,7,1,1,1)", passage);
  ins('INSERT INTO doc_passages (doc_id,pos,text,words) VALUES (1,0,?,7)', passage);
  ins("INSERT INTO site_content (id,kind,slug,data,version,updated_at) VALUES (2,'about',NULL,?,1,1)", JSON.stringify(['about me']));
  ins("INSERT INTO site_content (id,kind,slug,data,markdown,html,version,updated_at) VALUES (1234,'project','big-one','{}',?,?,1,1)", nasty(60_000), nasty(120_000));
  ins("INSERT INTO revisions (entity,entity_id,version,action,snapshot,created_at) VALUES ('doc',1,1,'create','{}',1),('content',2,1,'update','{}',1)");
  ins("UPDATE site_meta SET value='7' WHERE key='docs_version'");
  ins("UPDATE site_meta SET value='4' WHERE key='site_version'");
  ins("INSERT INTO site_meta (key,value) VALUES ('docs_seeded','1')");
  ins("INSERT INTO usage_salt VALUES (1,'SECRET-SALT')");
  ins("INSERT INTO usage_visitors VALUES (1,'VISITOR-HASH',3)");
  ins('INSERT INTO usage_daily (day,checks) VALUES (99999,3)');
  db.close();

  server = spawn(wrangler, ['dev', '-c', config, '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', String(inspectorPort(PORT)), '--persist-to', path.join(dir, 'src')], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout!.on('data', (d) => (log += d));
  server.stderr!.on('data', (d) => (log += d));
  await expect.poll(() => /Ready on/.test(log), { timeout: 60_000, message: 'wrangler dev did not start' }).toBe(true);

  const state = () => {
    const d = new DatabaseSync(sqlite('src'), { readOnly: true });
    try {
      return d.prepare('SELECT name,source,status,parts,rows,bytes,consistent,error FROM backup_runs ORDER BY id').all() as { name: string; source: string; status: string; parts: number; rows: number; bytes: number; consistent: number; error: string | null }[];
    } finally {
      d.close();
    }
  };
  let ticks = 0;
  const took: number[] = [];
  while (state()[0]?.status !== 'ok') {
    const t = performance.now();
    const r = await fetch(`http://127.0.0.1:${PORT}/cdn-cgi/handler/scheduled`);
    took.push(performance.now() - t);
    expect(r.status, log).toBe(200);
    expect(state()[0]?.error ?? null, log).toBeNull();
    expect(++ticks).toBeLessThan(100);
  }
  const [done] = state();
  expect(done).toMatchObject({ source: 'cron', consistent: 1 });
  // Another tick the same day does nothing.
  await fetch(`http://127.0.0.1:${PORT}/cdn-cgi/handler/scheduled`);
  expect(state()).toHaveLength(1);
  const gone = new Promise((r) => server!.once('exit', r));
  server.kill('SIGTERM');
  await gone;

  const folder = path.join(dir, 'backup');
  fs.mkdirSync(folder);
  const files = ['manifest.json', ...Array.from({ length: done.parts }, (_, i) => `part-${String(i + 1).padStart(5, '0')}.jsonl`)];
  for (const f of files) run(['r2', 'object', 'get', `portfolio-assets/backups/${done.name}/${f}`, '--local', '--persist-to', path.join(dir, 'src'), '--file', path.join(folder, f)]);
  const text = files.map((f) => fs.readFileSync(path.join(folder, f), 'utf8')).join('');
  expect(text).not.toContain('SECRET-SALT');
  expect(text).not.toContain('VISITOR-HASH');

  const sql = path.join(dir, 'restore.sql');
  const made = spawnSync(process.execPath, ['--experimental-strip-types', path.join(SITE, 'workers/backup/restore.ts'), folder, sql], { encoding: 'utf8' });
  expect(made.status, made.stderr).toBe(0);
  const longest = Math.max(...fs.readFileSync(sql, 'utf8').split('\n').map((l) => Buffer.byteLength(l)));
  expect(longest).toBeLessThanOrEqual(100_000);

  migrate('dst');
  run(['d1', 'execute', 'DB', '--local', '--persist-to', path.join(dir, 'dst'), '--file', sql]);
  for (const t of TABLES) expect(dump('dst', t), t).toEqual(dump('src', t));
  const d = open('dst');
  expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  const hits = (fts: string, q: string) => d.prepare(`SELECT rowid FROM ${fts} WHERE ${fts} MATCH ?`).all(q).length;
  expect(hits('posts_fts', 'walrus')).toBe(1);
  expect(hits('posts_fts', 'zebra')).toBe(119);
  expect(hits('gizmos_fts', 'okapi')).toBe(1);
  expect(hits('doc_passages_fts', 'quokka')).toBe(1);
  expect(d.prepare("SELECT name FROM sqlite_master WHERE name='_restore_stage'").all()).toEqual([]);
  d.close();
  console.log(`worker: ${ticks} ticks, ${done.parts} parts, ${done.rows} rows, ${done.bytes} bytes; tick wall ms max ${Math.max(...took).toFixed(0)}; longest restore statement ${longest} bytes`);
});

// usage.ts relies on RETURNING and changes() inside a D1 batch, which the node:sqlite double cannot vouch for.
test('the visitor limit and counters behave the same on D1', async () => {
  migrate('usage');
  const entry = path.join(dir, 'usage-probe.ts');
  fs.writeFileSync(
    entry,
    `import { checkVisitor, recordPredict } from ${JSON.stringify(path.join(SITE, 'src/server/usage.ts'))};
export default { async fetch(req, env) { const now = Date.now(); const c = await checkVisitor(env.DB, req, now, 5000); if (c.allowed) await recordPredict(env.DB, 'model', now, 5000); return Response.json(c); } };`,
  );
  const probe = path.join(dir, 'usage.toml');
  fs.writeFileSync(probe, fs.readFileSync(config, 'utf8').replace(/^main = .*$/m, `main = ${JSON.stringify(entry)}`).replace(/\[triggers\]\ncrons = .*\n/, ''));
  log = '';
  server = spawn(wrangler, ['dev', '-c', probe, '--port', String(PORT), '--ip', '127.0.0.1', '--inspector-port', String(inspectorPort(PORT)), '--persist-to', path.join(dir, 'usage')], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout!.on('data', (d) => (log += d));
  server.stderr!.on('data', (d) => (log += d));
  await expect.poll(() => /Ready on/.test(log), { timeout: 60_000 }).toBe(true);
  const hit = async (ip: string) => (await fetch(`http://127.0.0.1:${PORT}/`, { headers: { 'CF-Connecting-IP': ip } })).json();
  // wrangler dev sets CF-Connecting-IP itself for local requests, so all calls count as one visitor or as sent.
  const seen: { allowed: boolean; remaining: number | null }[] = [];
  for (let i = 0; i < 123; i++) seen.push(await hit('203.0.113.5'));
  expect(seen[0]).toEqual({ allowed: true, remaining: 119 });
  expect(seen[119]).toEqual({ allowed: true, remaining: 0 });
  expect(seen.slice(120)).toEqual(Array(3).fill({ allowed: false, remaining: 0 }));
  const gone = new Promise((r) => server!.once('exit', r));
  server.kill('SIGTERM');
  await gone;
  const d = open('usage');
  expect(d.prepare('SELECT checks, model FROM usage_daily').all().map((r) => ({ ...r }))).toEqual([{ checks: 120, model: 120 }]);
  expect(d.prepare('SELECT n FROM usage_visitors').all().map((r) => ({ ...r }))).toEqual([{ n: 120 }]);
  d.close();
});
