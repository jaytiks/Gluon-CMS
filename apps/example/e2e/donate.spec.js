import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { ADMIN } from './admin.js';

/**
 * Donations, through the test gateway. One address may start 10 payments in 10 minutes, so this
 * file must start fewer.
 */

const EDITOR = { email: 'e2e-editor@example.test', password: 'only-for-the-e2e-database' };
const NUMBER = /R-\d{4}-[2-9A-HJKMNP-TV-Z]{8}/;

/** What each language's pages say. */
const WORDS = {
  en: { path: '/donate', other: 'Another amount', amount: 'Amount in dirhams', email: 'Email', submit: 'Continue to payment', thanks: 'Thank you' },
  ar: { path: '/ar/donate', other: 'مبلغ آخر', amount: 'المبلغ بالدرهم', email: 'البريد الإلكتروني', submit: 'المتابعة إلى الدفع', thanks: 'شكراً لك' }
};

/** @typedef {import('@playwright/test').Page} Page */

/** @param {Page} page @param {'en' | 'ar'} [language] */
async function fillIn(page, language = 'en') {
  const words = WORDS[language];
  await page.goto(words.path);
  await page.getByLabel(words.email).fill('donor@example.test');
}

/** Send the form, and check that the test gateway's page is next. @param {Page} page @param {'en' | 'ar'} [language] */
async function toCheckout(page, language = 'en') {
  await page.getByRole('button', { name: WORDS[language].submit }).click();
  await expect(page).toHaveURL(/\/payments\/test\?ref=/);
  await expect(page.getByText('No money is taken.')).toBeVisible();
}

/** @param {Page} page */
async function expectAccessible(page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
}

/** @param {Page} page */
async function expectNoSidewaysScrolling(page) {
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
}

test('a donation in English, from the form to the receipt number', async ({ page }) => {
  await fillIn(page);
  await expectAccessible(page);
  await page.getByRole('radio', { name: 'AED 250' }).check();
  await toCheckout(page);
  await expect(page.getByText('AED 250.00')).toBeVisible();

  const back = page.waitForResponse((r) => new URL(r.url()).pathname === '/donate/thanks');
  await page.getByRole('button', { name: 'Pay' }).click();
  const headers = (await back).headers();
  expect(headers['cache-control']).toBe('no-store');
  expect(headers['referrer-policy']).toBe('no-referrer');

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Thank you');
  await expect(page.locator('main')).toContainText('AED 250.00');
  await expect(page.locator('main')).toContainText(NUMBER);
  // The address names the payment, and nothing on the page names the payer.
  await expect(page.locator('main')).not.toContainText('donor@example.test');
  await expectAccessible(page);
  await expectNoSidewaysScrolling(page);
});

test('a donation of another amount, in Arabic', async ({ page, request, baseURL }) => {
  await fillIn(page, 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByLabel('المبلغ بالدرهم')).toBeHidden();
  await page.getByRole('radio', { name: 'مبلغ آخر' }).check();
  // With the digits and the decimal sign of an Arabic keyboard.
  await page.getByLabel('المبلغ بالدرهم').fill('١٠٫٥');
  await expectAccessible(page);
  await toCheckout(page, 'ar');
  await expect(page.locator('strong')).toContainText('10.50');
  await page.getByRole('button', { name: 'Pay' }).click();
  await expect(page).toHaveURL(/\/ar\/donate\/thanks\?payment=/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('شكراً لك');
  await expect(page.locator('main')).toContainText('10.50');
  await expect(page.locator('main')).toContainText(NUMBER);
  // The receipt says what the payment is for in these words.
  expect((await request.post('/api/users/login', { headers: { origin: String(baseURL) }, data: ADMIN })).status()).toBe(200);
  const { docs } = await (await request.get('/api/payments?sort=-createdAt&limit=1')).json();
  expect(docs[0]).toMatchObject({ locale: 'ar', amount: 1050, description: 'تبرع لينابيع غلوون' });
  await expectAccessible(page);
  await expectNoSidewaysScrolling(page);
});

test('a payer who comes back without paying is not told that it is paid', async ({ page }) => {
  await fillIn(page);
  await toCheckout(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your payment is not confirmed yet');
  await expect(page.locator('main')).not.toContainText(NUMBER);
  await expectAccessible(page);
  // The same address again asks again, and never pays by itself.
  await page.getByRole('link', { name: 'Check again' }).click();
  await expect(page).toHaveURL(/\/donate\/thanks\?payment=/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your payment is not confirmed yet');
});

test('a payment that fails says so, and leads back to the form', async ({ page }) => {
  await fillIn(page);
  await toCheckout(page);
  await page.getByRole('button', { name: 'Fail' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('The payment did not go through');
  await expect(page.locator('main')).not.toContainText(NUMBER);
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Try again' }).click();
  await expect(page).toHaveURL('/donate');
});

test('a wrong amount is refused in words, and nothing typed is lost', async ({ page }) => {
  for (const [typed, message] of [
    ['10.555', 'such as 75 or 10.50'],
    ['ten', 'such as 75 or 10.50'],
    ['1e3', 'such as 75 or 10.50'],
    ['9.99', 'between AED 10 and AED 50,000'],
    ['50000.01', 'between AED 10 and AED 50,000']
  ]) {
    await fillIn(page);
    await page.getByLabel('Name').fill('Salma');
    await page.getByRole('radio', { name: 'Another amount' }).check();
    await page.getByLabel('Amount in dirhams').fill(typed);
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(page.getByRole('alert')).toContainText(message);
    await expect(page).toHaveURL('/donate');
    await expect(page.getByRole('radio', { name: 'Another amount' })).toBeChecked();
    await expect(page.getByLabel('Amount in dirhams')).toHaveValue(typed);
    await expect(page.getByLabel('Amount in dirhams')).toBeFocused();
    await expect(page.getByLabel('Email')).toHaveValue('donor@example.test');
    await expect(page.getByLabel('Name')).toHaveValue('Salma');
  }
  await expectAccessible(page);

  await page.goto('/ar/donate');
  await page.getByRole('radio', { name: 'مبلغ آخر' }).check();
  await page.getByLabel('المبلغ بالدرهم').fill('5');
  await page.getByLabel('البريد الإلكتروني').fill('donor@example.test');
  await page.getByRole('button', { name: 'المتابعة إلى الدفع' }).click();
  await expect(page.getByRole('alert')).toContainText('50,000');
  await expectAccessible(page);
});

test('what is entered while the page still loads is kept', async ({ page }) => {
  // Otherwise a donor on a slow connection would give 100 AED after choosing 250.
  let release = () => {};
  const loading = new Promise((resolve) => (release = () => resolve(undefined)));
  await page.route('**/_app/**/*.js', async (route) => {
    await loading;
    await route.continue();
  });
  await page.goto('/donate', { waitUntil: 'commit' });
  await page.getByRole('radio', { name: 'Another amount' }).check();
  await page.getByLabel('Amount in dirhams').fill('75');
  await page.getByLabel('Name (optional)').fill('Mariam Haddad');
  await page.getByLabel('Email').fill('mariam@example.test');
  release();
  await page.waitForLoadState('networkidle');

  await expect(page.getByRole('radio', { name: 'Another amount' })).toBeChecked();
  await expect(page.getByLabel('Amount in dirhams')).toHaveValue('75');
  await expect(page.getByLabel('Name (optional)')).toHaveValue('Mariam Haddad');
  await expect(page.getByLabel('Email')).toHaveValue('mariam@example.test');
});

test('an address that names no payment shows none', async ({ page }) => {
  for (const query of ['', '?payment=paid', `?payment=${'A'.repeat(43)}`]) {
    await page.goto(`/donate/thanks${query}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('We cannot find this payment');
    await expect(page.locator('main')).not.toContainText(NUMBER);
  }
});

test('webhooks reach the payments, not the pages', async ({ request }) => {
  // As a gateway sends them: no cookies, and no Origin header.
  const send = async (/** @type {string} */ gateway) => {
    const response = await request.post(`/payments/webhook/${gateway}`, { data: { ref: 'x' }, maxRedirects: 0 });
    return [response.status(), await response.text()];
  };
  expect(await send('test')).toEqual([400, 'The webhook was refused.']);
  expect(await send('nothing')).toEqual([404, 'There is no such gateway.']);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('a donation works, and so does a refused amount', async ({ page }) => {
    await fillIn(page);
    await page.getByRole('radio', { name: 'Another amount' }).check();
    await page.getByLabel('Amount in dirhams').fill('0');
    await page.getByRole('button', { name: 'Continue to payment' }).click();
    await expect(page.getByRole('alert')).toContainText('between AED 10 and AED 50,000');
    await expect(page.getByLabel('Amount in dirhams')).toHaveValue('0');
    await page.getByLabel('Amount in dirhams').fill('75');
    await toCheckout(page);
    await page.getByRole('button', { name: 'Pay' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Thank you');
    await expect(page.locator('main')).toContainText('AED 75.00');
    await expect(page.locator('main')).toContainText(NUMBER);
  });
});

test('an administrator can read payments but not change them, and an editor cannot see them', async ({ page, browser, baseURL }) => {
  const headers = { origin: String(baseURL) };
  await fillIn(page);
  await page.getByRole('radio', { name: 'AED 250' }).check();
  await toCheckout(page);
  await page.getByRole('button', { name: 'Pay' }).click();
  const number = (await page.locator('main').innerText()).match(NUMBER)?.[0];
  expect(number).toBeTruthy();

  const admin = await browser.newPage({ baseURL });
  expect((await admin.request.post('/api/users/login', { headers, data: ADMIN })).status()).toBe(200);
  await admin.goto(`/admin/collections/payments?q=${number}`);
  await admin.locator('.g-admin[data-ready="true"]').waitFor();
  await admin.getByRole('row', { name: '250.00 AED' }).getByRole('link').click();
  await expect(admin.getByRole('heading', { level: 1 })).toHaveText('250.00 AED');
  await expect(admin.getByLabel('Receipt number')).toHaveValue(String(number));
  await expect(admin.getByLabel('Payer email')).toHaveValue('donor@example.test');
  await expect(admin.getByRole('button', { name: /save|delete/i })).toHaveCount(0);

  const created = await admin.request.post('/api/users', { headers, data: { ...EDITOR, name: 'Editor', roles: ['editor'] } });
  expect(created.status(), await created.text()).toBe(201);
  const editor = await browser.newPage({ baseURL });
  expect((await editor.request.post('/api/users/login', { headers, data: EDITOR })).status()).toBe(200);
  await editor.goto('/admin');
  await expect(editor.getByRole('link', { name: 'Contact messages' }).first()).toBeVisible();
  await expect(editor.getByRole('link', { name: 'Payments' })).toHaveCount(0);
  await editor.goto('/admin/collections/payments');
  await expect(editor.getByRole('heading', { level: 1 })).toHaveText('No access');
  await expect(editor.locator('body')).not.toContainText('250.00 AED');
  expect((await editor.request.get('/api/payments')).status()).toBe(403);
});
