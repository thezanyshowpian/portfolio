// Generates a throwaway Pages project dir for LOCAL edge tests: a wrangler.toml WITHOUT [ai],
// with the D1 binding (and optionally R2), plus a symlink to the real functions/ folder.
//
// Findings (wrangler 4.176.0, verified empirically):
//  1. `wrangler pages dev` with the checked-in wrangler.toml ([ai] present) tries "Establishing remote connection"
//     and fails without a Cloudflare login/API token. [ai] is always remote, even in local dev. So tests must not use it.
//  2. `wrangler pages dev -c <file>` is rejected ("Pages does not support custom paths for the Wrangler configuration file").
//     And a generated dir INSIDE the site git repo is ignored in favour of the repo's wrangler.toml, so the generated
//     project dir lives under os.tmpdir() (outside any git repo) and is run with cwd there.
//  3. `wrangler d1 migrations apply DB --local --persist-to X` and `wrangler pages dev --persist-to X` share the same
//     SQLite state as long as the database_id is identical (same id as wrangler.toml); migrations applied before the
//     server starts are visible to it.
// Nothing here touches a remote Cloudflare account; HOME is pointed at an empty dir to prove no login is needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EDGE_PORTS, FAKE_JWKS_PORT } from './ports.mjs';

export { FAKE_JWKS_PORT };

export const SITE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const DB_ID = 'b3c7422c-286d-434f-93e5-8ef64c962ffb';
export const PREVIEW_SECRET = 'edge-test-preview-secret';
export const TURNSTILE_SITE_KEY = '1x00000000000000000000AA';
/** The dev-r2 server takes comments; its siteverify is a local fake (serve-edge.mjs) on this port. */
export const verifierPort = (port) => port + 10000;

/** variant: dev-r2 | dev-nor2 | dev-home | dev-home-edit | prod | prod-off. The two home variants are dev-r2 with their own state. */
export function variantFor(port) {
  return { [EDGE_PORTS.devR2]: 'dev-r2', [EDGE_PORTS.devNoR2]: 'dev-nor2', [EDGE_PORTS.prod]: 'prod', [EDGE_PORTS.prodOff]: 'prod-off', [EDGE_PORTS.homePlain]: 'dev-home', [EDGE_PORTS.homeEdit]: 'dev-home-edit' }[port];
}

export function makeProject(port, variant = variantFor(port)) {
  if (!variant) throw new Error(`unknown edge port ${port}`);
  const dir = path.join(os.tmpdir(), `portfolio-edge-${port}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'home'), { recursive: true });
  const persist = path.join(SITE, '.wrangler', `test-${port}`);
  fs.rmSync(persist, { recursive: true, force: true });
  const toml = [
    'name = "adnankhalid-edge-test"',
    'compatibility_date = "2026-12-01"',
    `pages_build_output_dir = ${JSON.stringify(path.join(SITE, 'dist'))}`,
    '[[d1_databases]]',
    'binding = "DB"',
    'database_name = "portfolio-db"',
    `database_id = "${DB_ID}"`,
    `migrations_dir = ${JSON.stringify(path.join(SITE, 'migrations'))}`,
    ...(['dev-r2', 'dev-home', 'dev-home-edit'].includes(variant) ? ['[[r2_buckets]]', 'binding = "ASSETS_BUCKET"', 'bucket_name = "portfolio-assets"'] : []),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'wrangler.toml'), toml);
  fs.symlinkSync(path.join(SITE, 'functions'), path.join(dir, 'functions'));

  const bindings = [];
  if (variant.startsWith('dev')) bindings.push('ADMIN_DEV=1', `PREVIEW_SECRET=${PREVIEW_SECRET}`);
  if (variant === 'dev-r2') bindings.push(`TURNSTILE_SITE_KEY=${TURNSTILE_SITE_KEY}`, 'TURNSTILE_SECRET=edge-test-secret', `TURNSTILE_VERIFY_URL=http://127.0.0.1:${verifierPort(port)}/siteverify`);
  if (variant === 'prod') {
    bindings.push('ACCESS_TEAM_DOMAIN=testteam', 'ACCESS_AUD=test-aud-tag', `ACCESS_JWKS_URL=http://127.0.0.1:${FAKE_JWKS_PORT}/certs`, `PREVIEW_SECRET=${PREVIEW_SECRET}`);
  }
  const env = { ...process.env, HOME: path.join(dir, 'home'), XDG_CONFIG_HOME: path.join(dir, 'home', '.config'), WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false' };
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.CLOUDFLARE_ACCOUNT_ID;
  return { dir, persist, bindings, env, variant };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2] ?? EDGE_PORTS.devR2);
  const p = makeProject(port);
  console.log(JSON.stringify({ dir: p.dir, persist: p.persist, bindings: p.bindings.map((b) => b.split('=')[0]) }, null, 2));
}
