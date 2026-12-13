import { defineConfig, devices } from '@playwright/test';

/**
 * The browser gate runs against a real deployment, reached over loopback inside the
 * application container's own network namespace. That address is what makes the
 * `__Host-` credential cookies apply exactly as they would over HTTPS.
 */
export default defineConfig({
  testDir: './test/e2e',
  // Nothing is written into the repository; a report would be an artifact nobody reads.
  outputDir: process.env['VALTALLY_E2E_OUTPUT'] ?? '/tmp/valtally-playwright',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: true,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: {
    actionTimeout: 15_000,
    baseURL: process.env['VALTALLY_E2E_BASE_URL'] ?? 'http://127.0.0.1:8080',
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
