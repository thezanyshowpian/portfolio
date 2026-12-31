// Starts one local edge test server: node scripts/dev/serve-edge.mjs <port>
// Wipes state, applies migrations to a fresh local D1, (prod variant) serves a fake JWKS, then runs `wrangler pages dev`.
// Requires dist/ to exist (the chromium webServer builds it first).
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { FAKE_JWKS_PORT, SITE, makeProject } from './make-wrangler-test.mjs';
import { PREVIEW_PORT, inspectorPort } from './ports.mjs';

const port = Number(process.argv[2]);
const proj = makeProject(port);
const wrangler = path.join(SITE, 'node_modules', '.bin', 'wrangler');
const run = (args) => spawnSync(wrangler, args, { cwd: proj.dir, env: proj.env, encoding: 'utf8' });

// dist/ is produced by the chromium webServer's build; wait for its preview to answer before starting.
for (let i = 0; i < 240; i++) {
  const ok = await fetch(`http://localhost:${PREVIEW_PORT}/`).then((r) => r.ok, () => false);
  if (ok) break;
  await new Promise((r) => setTimeout(r, 1000));
}

const mig = run(['d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', proj.persist]);
if (mig.status !== 0) {
  console.error(mig.stdout, mig.stderr);
  process.exit(1);
}

let jwks;
if (proj.variant === 'prod') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pub = { ...publicKey.export({ format: 'jwk' }), kid: 'edge-k1', alg: 'RS256', use: 'sig' };
  const rogue = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.mkdirSync(path.join(SITE, '.wrangler'), { recursive: true });
  fs.writeFileSync(
    path.join(SITE, '.wrangler', 'edge-keys.json'),
    JSON.stringify({ kid: 'edge-k1', teamDomain: 'testteam', aud: 'test-aud-tag', privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }), roguePem: rogue.privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
  );
  jwks = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ keys: [pub], public_cert: {}, public_certs: [] }));
  });
  // A busy JWKS port must fail here, before wrangler is spawned: otherwise the server would check tokens against
  // another checkout's keys, or be left orphaned.
  await new Promise((resolve, reject) => {
    jwks.once('error', reject);
    jwks.listen(FAKE_JWKS_PORT, '127.0.0.1', resolve);
  });
}

const args = ['pages', 'dev', '--port', String(port), '--ip', '127.0.0.1', '--inspector-port', String(inspectorPort(port)), '--persist-to', proj.persist, ...proj.bindings.flatMap((b) => ['--binding', b])];
const child = spawn(wrangler, args, { cwd: proj.dir, env: proj.env, stdio: ['ignore', 'inherit', 'inherit'] });
const stop = () => {
  child.kill('SIGTERM');
  jwks?.close();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.on('exit', (c) => {
  jwks?.close();
  process.exit(c ?? 0);
});
