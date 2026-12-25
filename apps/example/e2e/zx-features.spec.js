import { expect, test } from '@playwright/test';
import { Conflict } from 'gluon-cms';
import { POST } from '../src/routes/favorites/+server.js';
import { ADMIN } from './admin.js';

/**
 * Edit conflicts, the trash, scheduled publishing and search, in the admin and on the built site.
 * Everything changed here is put back.
 */

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').APIRequestContext} Api */

/** An administrator over REST, signed in once: an address may only sign in a few times a minute. @type {Api} */
let api;

test.beforeAll(async ({ playwright }, info) => {
  const baseURL = String(info.project.use.baseURL);
  api = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL } });
  const response = await api.post('/api/users/login', { data: ADMIN });
  expect(response.status(), await response.text()).toBe(200);
});
test.afterAll(() => api.dispose());

/** @param {Page} page @param {string} path */
async function admin(page, path) {
  await page.context().addCookies((await api.storageState()).cookies);
  await page.goto(`/admin${path}`);
  await page.locator('.g-admin[data-ready="true"]').waitFor();
}
/** @param {string} collection @param {string} slug @returns {Promise<any>} the latest draft */
async function entry(collection, slug) {
  const response = await api.get(`/api/${collection}?where[slug][equals]=${slug}&depth=0&draft=true`);
  return (await response.json()).docs[0];
}
/** Waits for the built pages to follow a change. @param {() => Promise<void>} check */
const eventually = (check, timeout = 15_000) => expect(check).toPass({ timeout });
/** @param {Page} page */
const titles = (page) => page.locator('main ol h2');

test('two editors change one product, and both changes are kept', async ({ page, context }) => {
  const product = await entry('products', 'first-snow');
  const url = `/collections/products/${product.id}`;
  const other = await context.newPage();
  await admin(page, url);
  await admin(other, url);

  await other.getByLabel('Goes well with').fill('Pears and quiet');
  await other.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(other.getByRole('status').getByText(/saved/i)).toBeVisible();

  await page.getByRole('textbox', { name: 'Summary' }).fill('Snow, a little later.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'This was changed while you were editing' });
  await expect(dialog.getByRole('listitem')).toHaveText(['Goes well with']);
  await dialog.getByRole('button', { name: 'Save my changes' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);

  const visitor = other;
  await eventually(async () => {
    await visitor.goto('/products/first-snow');
    await expect(visitor.locator('main')).toContainText('Snow, a little later.', { timeout: 1000 });
    await expect(visitor.locator('main')).toContainText('Pears and quiet', { timeout: 1000 });
  });
  const back = await api.patch(`/api/products/${product.id}`, { data: { summary: product.summary, pairsWith: product.pairsWith } });
  expect(back.status()).toBe(200);
});

test('an article goes to the trash and comes back, on the site too', async ({ page, request }) => {
  const { id, title } = await entry('insights', 'how-to-read-a-water-label');
  const address = '/insights/how-to-read-a-water-label';
  const footer = async () => (await (await request.get('/')).text()).includes(`href="${address}"`);
  expect(await footer()).toBe(true);

  await admin(page, `/collections/insights/${id}`);
  const stale = await page.context().newPage();
  await admin(stale, `/collections/insights/${id}`);
  await page.getByRole('button', { name: 'Move to trash' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Move to trash' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Insights' })).toBeVisible();

  // Off the site, the links to it are left out, and it is not found.
  await eventually(async () => {
    expect((await request.get(address)).status()).toBe(404);
    expect(await footer()).toBe(false);
  });
  await stale.getByRole('textbox', { name: 'Title' }).fill('Lost in the trash');
  await stale.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(stale.getByRole('alert').filter({ hasText: 'This is in the trash' })).toBeVisible();
  await page.goto('/search?q=dolomite+biography');
  await expect(titles(page)).toHaveCount(0);

  await admin(page, '/collections/insights/trash');
  // The seed left one there too.
  await expect(page.getByRole('row').filter({ hasText: 'A seventh water?' })).toBeVisible();
  await page.getByRole('button', { name: `Restore ${title}`, exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: title })).toHaveCount(0);
  await eventually(async () => {
    expect((await request.get(address)).status()).toBe(200);
    expect(await footer()).toBe(true);
  });
  expect((await entry('insights', 'how-to-read-a-water-label')).title).toBe(title);
});

test('the planned article goes on the site by itself, in both languages', async ({ page, request }) => {
  // The site looks for what is due every 30 seconds.
  test.setTimeout(90_000);
  const slug = 'an-evening-at-the-spring-house';
  const { id } = await entry('insights', slug);
  await admin(page, `/collections/insights/${id}`);
  const plan = page.getByRole('list', { name: 'Scheduled', exact: true });
  await expect(plan.getByRole('listitem')).toHaveCount(2);
  expect((await request.get(`/insights/${slug}`)).status()).toBe(404);
  await page.goto('/search?q=lamps+tea');
  await expect(titles(page)).toHaveCount(0);

  const response = await api.post(`/api/insights/${id}/schedule`, { data: { publishAt: new Date(Date.now() + 1500).toISOString() }, params: { locale: 'all' } });
  expect(response.status(), await response.text()).toBe(200);
  await eventually(async () => {
    expect((await request.get(`/insights/${slug}`)).status()).toBe(200);
    expect((await request.get(`/ar/insights/${slug}`)).status()).toBe(200);
    expect(await (await request.get('/insights')).text()).toContain('An evening at the spring house');
  }, 60_000);
  await page.goto('/search?q=lamps+tea');
  await expect(titles(page)).toHaveText(['An evening at the spring house']);

  expect((await api.post(`/api/insights/${id}/unpublish`, { params: { locale: 'all' } })).status()).toBe(200);
  await eventually(async () => expect((await request.get(`/insights/${slug}`)).status()).toBe(404));
});

test('editors search everything from any page, staff notes excepted', async ({ page }) => {
  await admin(page, '');
  const box = page.getByRole('searchbox', { name: 'Search all content' });
  await box.fill('flasks bench');
  await box.press('Enter');
  await expect(page.getByRole('main').getByRole('link', { name: /Six flasks of tinted samples/ })).toBeVisible();
  await admin(page, '/search?q=promising');
  await expect(page.getByRole('main').getByRole('listitem').filter({ hasText: 'First Snow' })).toHaveCount(0);
});

test('a heart pressed while another device saves one: both are kept', async () => {
  // The route itself, with a customer that another device changes between the read and the save.
  const products = [{ id: '1', slug: 'first-snow' }, { id: '2', slug: 'deep-source' }];
  const customer = { favorites: /** @type {string[]} */ ([]), updatedAt: 'a' };
  let saves = 0;
  const cms = {
    find: async () => ({ docs: [products[0]] }),
    findByID: async (/** @type {any} */ { depth }) => ({ ...customer, favorites: depth ? products.filter((p) => customer.favorites.includes(p.id)) : [...customer.favorites] }),
    update: async (/** @type {any} */ { data, expectedUpdatedAt }) => {
      if (++saves === 1) Object.assign(customer, { favorites: ['2'], updatedAt: 'b' });
      if (expectedUpdatedAt && expectedUpdatedAt !== customer.updatedAt) throw new Conflict(customer.updatedAt);
      Object.assign(customer, data, { updatedAt: 'c' });
    }
  };
  const request = new Request('http://localhost/favorites', { method: 'POST', body: JSON.stringify({ add: ['first-snow'] }) });
  const response = await POST(/** @type {any} */ ({ locals: { cms, user: { id: 'me', collection: 'customers' } }, request }));
  expect((await response.json()).slugs.sort()).toEqual(['deep-source', 'first-snow']);
  expect(saves).toBe(2);
});
