// Standalone config for the pipeline specs: no web servers needed (pages are served by page.route).
// Run: npx playwright test -c tests/pipeline/playwright.config.ts   (PIPELINE_SHOTS=<dir> also writes the screenshots there)
// The main config also picks these specs up in its chromium project.
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], browserName: 'chromium' },
});
