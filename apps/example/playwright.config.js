import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT ?? 4198);

/**
 * End-to-end tests for the example site, as it would be deployed: a production build with
 * NODE_ENV=production, migrations applied at startup and the seeded content. SQLite by default;
 * set E2E_DATABASE_URL to an empty Postgres database to run the same tests there.
 */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  timeout: 30_000,
  expect: { timeout: 5_000 },
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: process.env.CI ? undefined : 'chrome',
    viewport: { width: 1280, height: 900 },
    trace: 'retain-on-failure'
  },
  webServer: {
    command: 'node e2e/serve.js',
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: { PORT: String(PORT) }
  }
});
