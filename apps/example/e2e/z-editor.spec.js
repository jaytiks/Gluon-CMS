import { expect, test } from '@playwright/test';
import { ADMIN } from './admin.js';

/** An editor finishes the Arabic translation that the seed left as a draft. Runs last: it changes content. */
test('an editor previews and publishes an Arabic article, and it appears on the site', async ({ page, browser }) => {
  const ready = page.locator('.g-admin[data-ready="true"]');
  const visitor = await (await browser.newContext()).newPage();
  const article = '/ar/insights/a-day-at-the-spring';

  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto('/admin/collections/insights');
  await ready.waitFor();
  await page.getByRole('link', { name: 'A day at the spring' }).click();
  await expect(page).toHaveURL(/insights\/[0-9a-f-]{36}$/);
  await page.goto(`${page.url()}?locale=ar`);
  await ready.waitFor();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('يوم عند النبع');

  // Publishing checks required fields in Arabic, and refuses.
  await page.getByRole('button', { name: 'Publish العربية' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'There is a problem' })).toBeVisible();
  expect((await visitor.goto(article))?.status()).toBe(404);

  await page.getByRole('textbox', { name: 'Summary' }).fill('من أول عينة في الصباح إلى آخر شحنة في اليوم.');
  await page.getByRole('textbox', { name: 'Article' }).click();
  await page.keyboard.type('يبدأ اليوم بعينة.');
  await page.getByRole('button', { name: 'Publish العربية' }).click();
  await expect(page.getByRole('status').getByText('Published.')).toBeVisible();

  expect((await visitor.goto(article))?.status()).toBe(200);
  await expect(visitor.getByRole('heading', { level: 1 })).toHaveText('يوم عند النبع');
  await expect(visitor.getByText('يبدأ اليوم بعينة.')).toBeVisible();
  // The article has its own address at once; the list, built earlier, is updated a moment later.
  await expect(async () => {
    await visitor.goto('/ar/insights');
    await expect(visitor.locator('main article h2').first()).toHaveText('يوم عند النبع', { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
});

test('the sections of a long page stay inside their column in the editor', async ({ page }) => {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/collections/pages');
  await page.locator('.g-admin[data-ready="true"]').waitFor();
  await page.locator('main').getByRole('link', { name: 'Gluon Springs', exact: true }).click();
  await expect(page).toHaveURL(/pages\/[0-9a-f-]{36}$/);
  const panel = page.getByRole('tabpanel', { name: 'Content' });
  await expect(panel.locator('.g-array').first()).toBeVisible();
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
});

test('live preview shows a page as it is typed, to the editor only', async ({ page, browser }) => {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/collections/pages');
  await page.locator('.g-admin[data-ready="true"]').waitFor();
  await page.getByRole('link', { name: 'Contact us' }).click();
  await expect(page).toHaveURL(/pages\/[0-9a-f-]{36}$/);
  await page.getByRole('button', { name: /preview/i }).first().click();
  const frame = page.frameLocator('iframe');
  await expect(frame.getByRole('heading', { level: 1 })).toHaveText('Contact us');
  await page.getByRole('textbox', { name: 'Title' }).first().fill('Write to us');
  await expect(frame.getByRole('heading', { level: 1 })).toHaveText('Write to us');

  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto('/contact');
  await expect(visitor.getByRole('heading', { level: 1 })).toHaveText('Contact us');
  // Preview addresses show visitors the public page.
  await visitor.goto('/preview/contact');
  await expect(visitor).toHaveURL('/contact');
});

test('menu links: chosen from a list, or a custom link that can open in a new tab', async ({ page }) => {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/globals/navigation');
  await page.locator('.g-admin[data-ready="true"]').waitFor();

  const rows = page.locator('.g-array-row');
  await expect(rows.first().getByLabel('Link to')).toHaveValue('products');
  // Only the field for the chosen kind of link is shown.
  await expect(rows.first().getByLabel('Custom link')).toHaveCount(0);

  // A product, picked from the list.
  await page.getByRole('button', { name: 'Add link' }).click();
  const product = rows.nth(5);
  await product.getByLabel('Label').fill('Deep Source');
  await expect(product.getByLabel('Link to')).toHaveValue('entry');
  await product.getByLabel('Collection').selectOption('products');
  const search = product.getByRole('combobox', { name: 'Choose product' });
  await search.fill('Deep');
  await expect(page.getByRole('option', { name: /Deep Source/ })).toBeVisible();
  await search.press('ArrowDown');
  await search.press('Enter');

  // A custom link: unsafe addresses are refused.
  await page.getByRole('button', { name: 'Add link' }).click();
  const custom = rows.nth(6);
  await custom.getByLabel('Label').fill('Water report');
  await custom.getByLabel('Link to').selectOption('custom');
  await expect(custom.getByLabel('Page, product or article')).toHaveCount(0);
  await custom.getByLabel('Custom link').fill('javascript:alert(1)');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(custom.getByText('Use a path such as /about, or an address that starts with https://.')).toBeVisible();
  await custom.getByLabel('Custom link').fill('https://example.test/report');
  await custom.getByLabel('Open in a new tab').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').getByText(/saved/i)).toBeVisible();

  const visitor = await (await page.context().browser()?.newContext())?.newPage();
  if (!visitor) throw new Error('no browser');
  const menu = visitor.getByRole('navigation', { name: 'Main' });
  await expect(async () => {
    await visitor.goto('/');
    await expect(menu.getByRole('link')).toHaveText(['Our waters', 'The source', 'Journal', 'Visit us', 'Contact us', 'Deep Source', /^Water report/], { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(menu.getByRole('link', { name: 'Deep Source' })).toHaveAttribute('href', '/products/deep-source');
  const report = menu.getByRole('link', { name: 'Water report (opens in a new tab)' });
  await expect(report).toHaveAttribute('href', 'https://example.test/report');
  await expect(report).toHaveAttribute('target', '_blank');
  await expect(report).toHaveAttribute('rel', 'noopener noreferrer');
  // Links that open in the same tab stay as they were.
  await expect(menu.getByRole('link', { name: 'Deep Source' })).not.toHaveAttribute('target', /.*/);
  // The Arabic menu is its own list, unchanged.
  await visitor.goto('/ar');
  await expect(visitor.getByRole('navigation').first().getByRole('link')).toHaveCount(5);
});

test('footer links use the same choices and new-tab toggle', async ({ page }) => {
  await page.goto('/admin/login');
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.goto('/admin/globals/footer');
  await page.locator('.g-admin[data-ready="true"]').waitFor();

  const rows = page.locator('.g-array-row');
  await expect(rows.first().getByLabel('Link to')).toHaveValue('entry');
  await page.getByRole('button', { name: 'Add link' }).click();
  const added = rows.nth(3);
  await added.getByLabel('Label').fill('All our waters');
  await added.getByLabel('Link to').selectOption('products');
  await added.getByLabel('Open in a new tab').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').getByText(/saved/i)).toBeVisible();

  const footer = page.getByRole('navigation', { name: 'Footer' });
  const link = footer.getByRole('link', { name: 'All our waters (opens in a new tab)' });
  await expect(async () => {
    await page.goto('/');
    await expect(link).toHaveAttribute('href', '/products', { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(link).toHaveAttribute('target', '_blank');
});
