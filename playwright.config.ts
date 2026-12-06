import { defineConfig } from '@playwright/test';

import { FIXTURE_PORT } from './tests/e2e/fixture-server';

/**
 * E2E tests load the built extension into Playwright's bundled Chromium (branded Chrome 137+
 * no longer allows --load-extension). Run via `pnpm e2e`, which builds first.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  timeout: 60_000,
  use: {
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `node tests/e2e/fixture-server.ts ${FIXTURE_PORT}`,
    url: `http://127.0.0.1:${FIXTURE_PORT}/health`,
    reuseExistingServer: !process.env.CI,
  },
});
