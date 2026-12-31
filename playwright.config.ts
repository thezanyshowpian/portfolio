import { defineConfig, devices } from '@playwright/test';
import { EDGE_PORTS, PORT_BASE_OVERRIDDEN, PREVIEW_PORT as PORT } from './scripts/dev/ports.mjs';

// All ports derive from PORT_BASE (scripts/dev/ports.mjs). Default base: reuse servers already running. Overridden base:
// never reuse, so a busy port is an error instead of silently testing another checkout's build.
const reuseExistingServer = !PORT_BASE_OVERRIDDEN;
export default defineConfig({
  testDir: './tests',
  testMatch: /.*\.spec\.ts/,
  timeout: 60_000,
  retries: 0,
  workers: 2,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${PORT}`, ...devices['Desktop Chrome'] },
  projects: [
    { name: 'chromium', testIgnore: /edge\//, use: { browserName: 'chromium' } },
    // Edge project: wrangler pages dev servers (local D1/R2 only). Tests pass explicit URLs (see tests/edge/helpers.ts).
    { name: 'edge', testMatch: /edge\/.*\.spec\.ts/, use: { baseURL: undefined } },
  ],
  webServer: [
    {
      command: `npm run build && npm run preview -- --port ${PORT} --host localhost --ignore-lock`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer,
      timeout: 180_000,
    },
    // Default ports: 4398 dev bypass + D1 + R2, 4397 dev bypass + D1 (no R2), 4396 prod-like (Access JWT, fake JWKS), 4395 prod-like with ACCESS_* unset.
    // Each waits for the build above (serve-edge polls the preview), wipes its own state and applies migrations itself.
    ...[EDGE_PORTS.devR2, EDGE_PORTS.devNoR2, EDGE_PORTS.prod, EDGE_PORTS.prodOff].map((p) => ({
      command: `node scripts/dev/serve-edge.mjs ${p}`,
      url: `http://localhost:${p}/`,
      reuseExistingServer,
      timeout: 240_000,
    })),
  ],
});
// Run everything:        npx playwright test
// Skip hero (pre-landing): npx playwright test --grep-invert @hero
// Only hero:              npx playwright test --grep @hero
