// The site under test: its environment, and asking e2e/serve.js to restart it.
import { randomBytes } from 'node:crypto';
import { expect } from '@playwright/test';
import { ADMIN } from './admin.js';

/** The environment of a production site on `port`, with the throwaway database. @param {string | number} port */
export const environment = (port) => ({
  ...process.env,
  NODE_ENV: 'production',
  PORT: String(port),
  ORIGIN: `http://localhost:${port}`,
  // A local production test over plain HTTP: the only case this opt-out is meant for.
  GLUON_ALLOW_INSECURE_HTTP: 'true',
  // Donations go through the test gateway, never a real one: not even if this machine has a key.
  GLUON_ALLOW_TEST_PAYMENTS: 'true',
  STRIPE_SECRET_KEY: '',
  BODY_SIZE_LIMIT: '25M',
  GLUON_SECRET: randomBytes(32).toString('base64url'),
  DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'file:.data/e2e.db',
  UPLOADS_DIR: '.data/e2e-uploads',
  SEED_ADMIN_EMAIL: ADMIN.email,
  SEED_ADMIN_PASSWORD: ADMIN.password
});

/** Kill the site and start the same build again. @param {import('@playwright/test').TestInfo} info */
export async function restart(info) {
  info.setTimeout(90_000);
  const url = new URL(String(info.project.use.baseURL));
  const response = await fetch(`http://localhost:${Number(url.port) + 100}`, { method: 'POST' });
  expect(response.status, await response.text()).toBe(200);
}
