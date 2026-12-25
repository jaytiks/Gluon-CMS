import { expect, test } from '@playwright/test';

const password = 'long-enough-for-a-test';

test('favorites move into a new account, in the reader’s language', async ({ page }) => {
  // The page's own heart; the other waters below it have theirs.
  const heart = (/** @type {string} */ name) => page.locator('.bottle').getByRole('button', { name });
  await page.goto('/products/deep-source');
  await heart('Add to favorites').click();
  // From one product straight to another: each heart shows its own product.
  await page.goto('/insights/how-to-read-a-water-label');
  await page.getByRole('article').getByRole('link', { name: 'Valley Still' }).click();
  await expect(heart('Add to favorites')).toBeVisible();
  await page.evaluate(() => {
    const link = Object.assign(document.createElement('a'), { href: '/products/deep-source', textContent: 'straight to the other' });
    document.querySelector('main')?.append(link);
  });
  await page.getByRole('link', { name: 'straight to the other' }).click();
  await expect(heart('Remove from favorites')).toBeVisible();

  await page.goto('/ar/account');
  await expect(page.locator('main article h2')).toHaveText(['المنبع العميق']);

  await page.goto('/login');
  await expect(page).toHaveTitle('Log in | Gluon Springs');
  await page.getByRole('button', { name: 'New here?' }).click();
  await expect(page.getByText('At least 12 characters.')).toBeVisible();
  await page.getByLabel('Name').fill('A customer');
  await page.getByLabel('Email').fill('customer@example.test');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL('/account');
  await expect(page.locator('main article h2')).toHaveText(['Deep Source']);

  // One request for the whole page, however many products it shows.
  let requests = 0;
  page.on('request', (request) => (requests += new URL(request.url()).pathname === '/favorites' ? 1 : 0));
  await page.goto('/products');
  await expect(page.getByRole('button', { name: 'Remove from favorites' })).toHaveCount(1);
  expect(requests).toBe(1);
  await page.getByRole('button', { name: 'Remove from favorites' }).click();
  await expect(page.getByRole('button', { name: 'Remove from favorites' })).toHaveCount(0);

  await page.goto('/account');
  await expect(page.getByText('You have not saved any products yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/login');
});

test('a customer can ask for a password link, and a bad link is refused', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forgot your password?');
  await page.getByLabel('Email').fill('customer@example.test');
  await page.getByRole('button', { name: 'Send link' }).click();
  await expect(page.getByRole('status')).toContainText('a link is on its way');

  await page.goto('/reset-password#not-a-token');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(page.getByRole('alert')).toContainText('The link may have expired');
});

test.describe('before the page’s script runs', () => {
  test.use({ javaScriptEnabled: false });
  for (const path of ['/login', '/forgot-password', '/reset-password', '/contact'])
    test(`${path} cannot put what was typed in the address`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator('main form')).toHaveAttribute('method', 'post');
      await expect(page.locator('main form button.button')).toBeDisabled();
    });
});
