import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env.PW_PORT ?? 4399);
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
      reuseExistingServer: true,
      timeout: 180_000,
    },
    // 4398 dev bypass + D1 + R2, 4397 dev bypass + D1 (no R2), 4396 prod-like (Access JWT, fake JWKS), 4395 prod-like with ACCESS_* unset.
    // Each waits for the build above (serve-edge polls the preview), wipes its own state and applies migrations itself.
    ...[4398, 4397, 4396, 4395].map((p) => ({
      command: `node scripts/dev/serve-edge.mjs ${p}`,
      url: `http://localhost:${p}/`,
      reuseExistingServer: true,
      timeout: 240_000,
    })),
  ],
});
// Run everything:        npx playwright test
// Skip hero (pre-landing): npx playwright test --grep-invert @hero
// Only hero:              npx playwright test --grep @hero
