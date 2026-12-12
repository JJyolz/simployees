import { defineConfig, devices } from '@playwright/test';

const PORT = 4390;
/** The first-run wizard spec's own server. */
const WIZARD_PORT = Number(process.env.SIMPLOYEES_E2E_WIZARD_PORT ?? 4393);

/**
 * End-to-end tests. The server runs from source with the mock runtime and a scripted scenario
 * (tests/e2e/start-server.mjs, temp data dir) and serves the built web app; `npm run e2e` builds it first.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: 'tests/e2e/test-results',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: [['list']],
  use: { baseURL: `http://127.0.0.1:${PORT}`, viewport: { width: 1440, height: 1000 }, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } } }],
  webServer: [
    {
      // shared by every spec: the first-run wizard is marked done (in memory) so pages open directly
      command: 'node tests/e2e/start-server.mjs',
      url: `http://127.0.0.1:${PORT}/api/health`,
      env: { SIMPLOYEES_PORT: String(PORT), SIMPLOYEES_TEST_SKIP_WIZARD: '1' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // m6-demo-wizard.spec.ts only: its own fresh data dir, so the first run (and the demo switch) start clean
      command: 'node tests/e2e/start-server.mjs',
      url: `http://127.0.0.1:${WIZARD_PORT}/api/health`,
      env: { SIMPLOYEES_PORT: String(WIZARD_PORT), SIMPLOYEES_TEST_SKIP_WIZARD: '0' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
