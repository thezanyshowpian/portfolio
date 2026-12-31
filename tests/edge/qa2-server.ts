// A private `wrangler pages dev` for one QA spec file, so that writes never touch the shared edge servers (other specs
// assert on their content). Local D1/R2 only, isolated HOME. Needs dist/, which the config's webServers have built.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SITE, makeProject } from '../../scripts/dev/make-wrangler-test.mjs';
import { PORT_BASE, inspectorPort } from '../../scripts/dev/ports.mjs';

const wrangler = path.join(SITE, 'node_modules', '.bin', 'wrangler');

const free = (port: number) =>
  new Promise<boolean>((ok) => {
    const s = net.createServer();
    s.once('error', () => ok(false));
    s.listen(port, '127.0.0.1', () => s.close(() => ok(true)));
  });
/**
 * Private servers listen on PORT_BASE+20000 .. +20009 (inspectors 5000 above), five ports per Playwright worker. Bases 10
 * apart give ranges that do not overlap, nor any fixed port or inspector port of a base less than 5000 away.
 */
const FIRST = PORT_BASE + 20_000;
async function freePort(): Promise<number> {
  const slice = FIRST + (Number(process.env.TEST_PARALLEL_INDEX ?? 0) % 2) * 5;
  for (let p = slice; p < slice + 5; p++) {
    if (inspectorPort(p) <= 65_535 && (await free(p)) && (await free(inspectorPort(p)))) return p;
  }
  throw new Error(`no free private port in ${slice}..${slice + 4} (PORT_BASE ${PORT_BASE})`);
}

export type Server = { port: number; sql: (q: string) => void; stop: () => Promise<void> };

/** upTo: apply only migrations numbered <= upTo (0 = none). noDb: no D1 binding at all. */
export async function startServer(o: { upTo?: number; noDb?: boolean } = {}): Promise<Server> {
  const port = await freePort();
  const proj = makeProject(port, 'dev-r2');
  const toml = path.join(proj.dir, 'wrangler.toml');
  let conf = fs.readFileSync(toml, 'utf8');
  if (o.noDb) conf = conf.replace(/\[\[d1_databases\]\][\s\S]*?(?=\[\[r2_buckets\]\])/, '');
  if (o.upTo !== undefined) {
    const dir = path.join(proj.dir, 'migrations');
    fs.mkdirSync(dir);
    const all = path.join(SITE, 'migrations');
    for (const f of fs.readdirSync(all)) if (Number(f.slice(0, 4)) <= o.upTo) fs.copyFileSync(path.join(all, f), path.join(dir, f));
    conf = conf.replace(/migrations_dir = .*/, `migrations_dir = ${JSON.stringify(dir)}`);
  }
  fs.writeFileSync(toml, conf);
  if (!o.noDb && o.upTo !== 0) {
    const m = spawnSync(wrangler, ['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', proj.persist], { cwd: proj.dir, env: proj.env, encoding: 'utf8' });
    if (m.status !== 0) throw new Error(`migrations failed\n${m.stdout}\n${m.stderr}`);
  }
  let log = '';
  const args = ['pages', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', String(inspectorPort(port)), '--persist-to', proj.persist, ...proj.bindings.flatMap((b: string) => ['--binding', b])];
  const child: ChildProcess = spawn(wrangler, args, { cwd: proj.dir, env: proj.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout?.on('data', (c) => (log += c));
  child.stderr?.on('data', (c) => (log += c));
  const stop = async () => {
    if (child.exitCode === null && child.pid) {
      const gone = new Promise((r) => child.once('exit', r));
      process.kill(-child.pid, 'SIGTERM'); // our own process group: wrangler and its workerd
      await Promise.race([gone, new Promise((r) => setTimeout(r, 10_000))]);
    }
    fs.rmSync(proj.persist, { recursive: true, force: true });
    fs.rmSync(proj.dir, { recursive: true, force: true });
  };
  for (let i = 0; ; i++) {
    if (await fetch(`http://localhost:${port}/favicon.svg`).then((r) => r.ok, () => false)) break;
    if (i > 240 || child.exitCode !== null) {
      await stop();
      throw new Error(`private server did not start\n${log.slice(-3000)}`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  /** Writes straight into the local D1 file (only for rows no route can create, e.g. usage rows). */
  const sql = (q: string) => {
    const dir = path.join(proj.persist, 'v3', 'd1', 'miniflare-D1DatabaseObject');
    const db = new DatabaseSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite')!));
    try {
      db.exec('PRAGMA busy_timeout=5000');
      db.exec(q);
    } finally {
      db.close();
    }
  };
  return { port, sql, stop };
}
