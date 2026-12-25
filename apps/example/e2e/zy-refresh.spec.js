import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { ADMIN } from './admin.js';
import { environment, restart } from './server.js';

/**
 * `gluon start` renders the built pages again when published content changes. Runs after z-editor:
 * it changes content too.
 */

/** @typedef {import('@playwright/test').APIRequestContext} Api */

/**
 * An administrator over REST. Signed in once for the whole file: an address may only sign in a few
 * times a minute.
 * @type {Api}
 */
let api;

/** The opening hours as the file found them. Tests change them. @type {string} */
let original;

test.beforeAll(async ({ playwright }, info) => {
  const baseURL = String(info.project.use.baseURL);
  api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL } });
  const response = await api.post('/api/users/login', { data: ADMIN });
  expect(response.status(), await response.text()).toBe(200);
  original = await openingHours(api);
});

// Also after a test that failed half-way.
test.afterEach(async () => {
  if ((await openingHours(api)) !== original) await saveSettings(api, { openingHours: original });
});

/** Waits for the refresh that follows a change. @param {() => Promise<void>} check */
const eventually = (check) => expect(check).toPass({ timeout: 15_000 });

/** What a visitor gets. Brotli is asked for, as only the stored and built copies are compressed. @param {Api} visitor @param {string} path */
async function get(visitor, path) {
  const response = await visitor.get(path, { headers: { 'accept-encoding': 'br' } });
  return { status: response.status(), headers: response.headers(), text: await response.text() };
}

/** A stored file, built or refreshed, not a page rendered for this request. @param {{ status: number, headers: Record<string, string> }} response */
function expectStored(response) {
  expect(response.status).toBe(200);
  expect(response.headers['content-encoding']).toBe('br');
  expect(response.headers.etag).toMatch(/\.br"$/);
}

/** @param {Api} api @param {string} slug */
async function article(api, slug) {
  const response = await api.get(`/api/insights?where[slug][equals]=${slug}&depth=0`);
  return (await response.json()).docs[0];
}

/** The data of a new article, with the body of a seeded one. @param {Api} api @param {string} slug @param {string} title */
async function draftOf(api, slug, title) {
  const { body } = await article(api, 'how-to-read-a-water-label');
  return { title, slug, excerpt: 'Written by the end-to-end tests.', body, category: 'news', publishedAt: new Date().toISOString() };
}

/** Creates and publishes an article, and waits until the list and its own copy show it. @param {Api} api @param {Api} visitor @param {string} slug @param {string} title */
async function publish(api, visitor, slug, title) {
  const response = await api.post('/api/insights', { data: await draftOf(api, slug, title) });
  expect(response.status(), await response.text()).toBe(201);
  await eventually(async () => {
    expect((await get(visitor, '/insights')).text).toContain(title);
    expectStored(await get(visitor, `/insights/${slug}`));
  });
  return (await response.json()).doc.id;
}

/** @param {Api} api @param {Record<string, unknown>} data */
async function saveSettings(api, data) {
  const response = await api.post('/api/globals/site-settings', { data });
  expect(response.status(), await response.text()).toBe(200);
}

/** @param {Api} api @returns {Promise<string>} */
const openingHours = async (api) => (await (await api.get('/api/globals/site-settings')).json()).openingHours;

/** Presses the dashboard's "Update site" and waits until the update has finished. @param {import('@playwright/test').Page} page */
async function updateSite(page) {
  await page.context().addCookies((await api.storageState()).cookies);
  await page.goto('/admin');
  await page.locator('.g-admin[data-ready="true"]').waitFor();
  await page.getByRole('button', { name: 'Update site' }).click();
  await expect(page.getByText('The site is up to date.')).toBeVisible();
}

test('publishing updates the page, its data file and the list; a draft changes nothing', async ({ page, request }) => {
  const id = await publish(api, request, 'refresh-first', 'Refresh first title');
  const addresses = ['/insights/refresh-first', '/insights/refresh-first/__data.json', '/insights'];

  expect((await api.patch(`/api/insights/${id}`, { data: { title: 'Refresh second title' } })).status()).toBe(200);
  await eventually(async () => {
    for (const address of addresses) {
      const response = await get(request, address);
      expectStored(response);
      expect(response.text).toContain('Refresh second title');
      expect(response.text).not.toContain('Refresh first title');
    }
  });

  expect((await api.patch(`/api/insights/${id}?draft=true`, { data: { title: 'Refresh draft title' } })).status()).toBe(200);
  // A draft starts no update by itself. This one renders every page while the draft is there.
  await updateSite(page);
  for (const address of addresses) {
    const { text } = await get(request, address);
    expect(text).toContain('Refresh second title');
    expect(text).not.toContain('Refresh draft title');
  }

  expect((await api.delete(`/api/insights/${id}`)).status()).toBe(200);
});

test('unpublishing and deleting stop the page', async ({ request }) => {
  const hidden = await publish(api, request, 'refresh-hidden', 'Refresh hidden article');
  const removed = await publish(api, request, 'refresh-removed', 'Refresh removed article');

  expect((await api.post(`/api/insights/${hidden}/unpublish`)).status()).toBe(200);
  expect((await api.delete(`/api/insights/${removed}`)).status()).toBe(200);

  for (const [slug, title] of [['refresh-hidden', 'Refresh hidden article'], ['refresh-removed', 'Refresh removed article']]) {
    await eventually(async () => {
      expect((await get(request, `/insights/${slug}`)).status).toBe(404);
      // SvelteKit may answer a data request with 200 and say "not found" inside.
      const data = await get(request, `/insights/${slug}/__data.json`);
      expect(data.text).not.toContain(title);
      if (data.status !== 404) expect(data.text).toContain('"status":404');
      expect((await get(request, '/insights')).text).not.toContain(title);
    });
  }

  expect((await api.delete(`/api/insights/${hidden}`)).status()).toBe(200);
});

test('a new article becomes static, also with an Arabic slug', async ({ request }) => {
  // The slug field takes Latin letters only, so no page of this site has an Arabic address.
  const refused = await api.post('/api/insights', { data: await draftOf(api, 'مقال-جديد', 'Refresh Arabic slug') });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).errors).toContainEqual(expect.objectContaining({ path: 'slug' }));

  // publish() checks that the new address has a stored copy.
  const id = await publish(api, request, 'refresh-new', 'Refresh new article');
  expectStored(await get(request, '/insights/refresh-new/__data.json'));
  expect((await api.delete(`/api/insights/${id}`)).status()).toBe(200);
});

test('a changed global is on every page', async ({ request }) => {
  const before = await openingHours(api);
  const addresses = ['/', '/products', '/products/deep-source', '/insights', '/contact'];

  for (const hours of ['Open on refresh days only', before]) {
    await saveSettings(api, { openingHours: hours });
    await eventually(async () => {
      for (const address of addresses) {
        const response = await get(request, address);
        expectStored(response);
        expect(response.text).toContain(hours.split('\n')[0]);
        if (hours === before) expect(response.text).not.toContain('Open on refresh days only');
      }
    });
  }
});

test('after a crash and restart, changes are there and a deleted page is gone', async ({ request }, info) => {
  const before = await openingHours(api);
  // A page that is in the build: its file still has the article after the restart.
  const gone = '/insights/a-day-at-the-spring';
  expect(existsSync(`build/prerendered${gone}.html`)).toBe(true);
  const { id, title } = await article(api, 'a-day-at-the-spring');
  expect((await get(request, `${gone}/__data.json`)).text).toContain(title);

  await saveSettings(api, { openingHours: 'Open after the restart' });
  expect((await api.delete(`/api/insights/${id}`)).status()).toBe(200);
  await restart(info);

  // No waiting here: the first requests are held until the first refresh has ended.
  expect((await get(request, gone)).status).toBe(404);
  // SvelteKit may answer a data request with 200 and say "not found" inside.
  const data = await get(request, `${gone}/__data.json`);
  expect(data.text).not.toContain(title);
  if (data.status !== 404) expect(data.text).toContain('"status":404');
  expect((await get(request, '/visit')).text).toContain('Open after the restart');

  await saveSettings(api, { openingHours: before });
  await eventually(async () => {
    expect((await get(request, '/visit')).text).not.toContain('Open after the restart');
  });
});

test('a refreshed page works in the browser', async ({ page, request }) => {
  // A change first: an unchanged refreshed page is byte for byte the built one.
  const before = await openingHours(api);
  const hours = 'Open in the browser test';
  await saveSettings(api, { openingHours: hours });
  await eventually(async () => {
    for (const address of ['/', '/source/__data.json']) expect((await get(request, address)).text).toContain(hours);
  });

  /** @type {string[]} */
  const errors = [];
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  page.on('pageerror', (error) => errors.push(error.message));

  const response = await page.goto('/');
  expect(response?.headers().etag).toMatch(/\.br"$/);
  await expect(page.getByRole('contentinfo')).toContainText(hours);
  await page.evaluate(() => (/** @type {any} */ (window).__same = true));
  const data = page.waitForResponse((r) => r.url().includes('/source/__data.json'));
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'The source' }).click();
  expect((await data).headers().etag).toMatch(/\.br"$/);
  await expect(page).toHaveURL('/source');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('One valley. Six ways up.');
  // Still the same document: no full page load.
  expect(await page.evaluate(() => /** @type {any} */ (window).__same)).toBe(true);
  await expect(page.getByRole('contentinfo')).toContainText(hours);
  expect(errors).toEqual([]);

  await saveSettings(api, { openingHours: before });
});

test('the dashboard updates the site', async ({ page }) => {
  await updateSite(page);
});

test('node build still serves the site', async ({ baseURL }) => {
  const port = Number(new URL(String(baseURL)).port) + 200;
  // One address only: the server says it listens there only if the port was free, and a request to it
  // then reaches this process and no other.
  const address = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, ['build/index.js'], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...environment(port), HOST: '127.0.0.1' } });
  let output = '';
  server.stdout.on('data', (chunk) => {
    output += chunk;
    process.stdout.write(chunk);
  });
  try {
    await eventually(async () => expect(output).toContain(`Listening on ${address}`));
    expect((await fetch(`${address}/products`)).status).toBe(200);
    // Not prerendered: the server answers it itself.
    const response = await fetch(`${address}/api/products`);
    expect(response.status).toBe(200);
    expect((await response.json()).docs.length).toBeGreaterThan(0);
    expect(server.exitCode).toBeNull();
  } finally {
    if (server.exitCode === null) {
      server.kill();
      await once(server, 'exit');
    }
  }
});
