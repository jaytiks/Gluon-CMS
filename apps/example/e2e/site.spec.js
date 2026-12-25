import { expect, test } from '@playwright/test';

test('the home page is built from sections, in English', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('It rained here forty years ago');
  await expect(page).toHaveTitle('Natural mineral water from the Orlay valley | Gluon Springs');
  for (const heading of ['Same rain, different journeys', 'What happens on the way down', 'Find your water', 'Checked before breakfast', 'From the journal', 'The door is open'])
    await expect(page.getByRole('heading', { level: 2, name: heading })).toBeVisible();
  // Pictures come in several sizes, and really load.
  const hero = page.getByRole('img', { name: /^Dawn over the Orlay valley/ });
  await expect(hero).toHaveAttribute('srcset', /1024w/);
  expect(await hero.evaluate((/** @type {HTMLImageElement} */ img) => img.decode().then(() => img.naturalWidth))).toBeGreaterThan(0);
});

test('the Arabic home page reads right to left, with Western digits', async ({ page }) => {
  await page.goto('/ar');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('أمطرت هنا قبل أربعين عاماً');
  // Mirrored: the brand is right of the language link.
  const brand = await page.getByRole('link', { name: 'ينابيع غلوون', exact: true }).boundingBox();
  const language = await page.getByRole('link', { name: 'English' }).boundingBox();
  expect(brand?.x).toBeGreaterThan(language?.x ?? Infinity);
  const body = await page.locator('body').innerText();
  expect(body).toContain('310');
  expect(body).not.toMatch(/[٠-٩]/);
});

test('navigation and footer come from the globals', async ({ page }) => {
  await page.goto('/');
  const menu = page.getByRole('navigation', { name: 'Main' });
  await expect(menu.getByRole('link')).toHaveText(['Our waters', 'The source', 'Journal', 'Visit us', 'Contact us']);
  await menu.getByRole('link', { name: 'The source' }).click();
  await expect(page).toHaveURL('/source');
  await expect(menu.getByRole('link', { name: 'The source' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('One valley. Six ways up.');
  await expect(page.getByRole('contentinfo')).toContainText('hello@gluonsprings.example');
  // Footer links point at chosen entries, in the visitor's language.
  const footer = page.getByRole('navigation', { name: 'Footer' });
  await expect(footer.getByRole('link', { name: 'How to read a water label' })).toHaveAttribute('href', '/insights/how-to-read-a-water-label');
  await page.goto('/ar');
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'كيف تقرأ ملصق المياه' })).toHaveAttribute('href', '/ar/insights/how-to-read-a-water-label');
});

test('the language link keeps the visitor on the same page', async ({ page }) => {
  await page.goto('/products/deep-source');
  await page.getByRole('link', { name: 'العربية' }).click();
  await expect(page).toHaveURL('/ar/products/deep-source');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('المنبع العميق');
  await page.getByRole('link', { name: 'English' }).click();
  await expect(page).toHaveURL('/products/deep-source');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
});

test('products are filtered and sorted by mineral', async ({ page }) => {
  await page.goto('/products');
  const names = page.locator('main article h2');
  await expect(names).toHaveText(['Deep Source', 'First Snow', 'Hill Sparkling', 'Old Seam', 'Ridge Sparkling', 'Valley Still']);

  await page.getByLabel('Sort by').selectOption({ label: 'Calcium, highest first' });
  // 310, 168, 96…: as text, 96 would come first.
  await expect(names).toHaveText(['Deep Source', 'Old Seam', 'Ridge Sparkling', 'Hill Sparkling', 'Valley Still', 'First Snow']);

  await page.getByLabel('Low sodium').check();
  await expect(names).toHaveText(['Ridge Sparkling', 'Hill Sparkling', 'Valley Still', 'First Snow']);

  await page.getByLabel('Range').selectOption('mineral-rich');
  await expect(page.getByRole('status')).toHaveText('No products match these filters.');
  // The address can be shared, and the menu link starts again.
  await expect(page).toHaveURL('/products?range=mineral-rich&sort=calcium&lowSodium=1');
  await page.reload();
  await expect(page.getByLabel('Range')).toHaveValue('mineral-rich');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Our waters' }).click();
  await expect(page).toHaveURL('/products');
  await expect(names).toHaveCount(6);
  // Filters survive a shared link, and unknown values are ignored.
  await page.goto('/products?range=nope&sort=password');
  await expect(names).toHaveCount(6);
});

test('a product page lists its minerals', async ({ page }) => {
  await page.goto('/products/deep-source');
  const table = page.getByRole('table', { name: 'Mineral composition' });
  await expect(table.getByRole('row', { name: 'Calcium 310' })).toBeVisible();
  await expect(table.getByRole('row', { name: 'Total dissolved solids 1,320' })).toBeVisible();
});

test('laboratory reports can be downloaded as PDF', async ({ page, request }) => {
  await page.goto('/products/old-seam');
  const href = await page.getByRole('link', { name: /Download the report/ }).getAttribute('href');
  const file = await request.get(String(href));
  expect(file.headers()['content-type']).toBe('application/pdf');
  expect((await file.body()).subarray(0, 5).toString()).toBe('%PDF-');
});

test('an article shows its author, reading time and what to read next', async ({ page }) => {
  await page.goto('/insights/the-long-way-down');
  await expect(page.getByText(/\d min read/).first()).toBeVisible();
  await expect(page.getByText('By Lina Haddad')).toBeVisible();
  await expect(page.locator('blockquote')).toHaveCount(1);
  await page.getByRole('link', { name: 'How to read a water label' }).first().click();
  await expect(page).toHaveURL('/insights/how-to-read-a-water-label');
});

test('questions open to show their answers', async ({ page }) => {
  await page.goto('/questions');
  const answer = page.getByText('It only runs while the snow is melting.');
  await expect(answer).toBeHidden();
  await page.getByText('Why can I not find First Snow?').click();
  await expect(answer).toBeVisible();
});

test('on a phone, the menu is behind a button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  const link = page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Visit us' });
  await expect(link).toBeHidden();
  // The name, search and menu button share one line, on the narrowest phones too.
  await page.setViewportSize({ width: 360, height: 800 });
  expect((await page.locator('header').boundingBox())?.height).toBeLessThan(80);
  await page.getByRole('button', { name: 'Menu' }).click();
  await link.click();
  await expect(page).toHaveURL('/visit');
  await expect(link).toBeHidden();
});

test('an article links to products in the reader’s language', async ({ page }) => {
  await page.goto('/ar/insights/how-to-read-a-water-label');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('كيف تقرأ ملصق المياه');
  await page.getByRole('article').getByRole('link', { name: 'المنبع العميق' }).click();
  await expect(page).toHaveURL('/ar/products/deep-source');
});

test('an article published only in English is not on the Arabic site', async ({ page }) => {
  await page.goto('/insights');
  await expect(page.locator('main article h2')).toHaveText(['A day at the spring', 'The spring house is open again', 'What a water taster does all day', 'Ninety grams', 'Cold is not always better', 'The long way down']);
  await page.goto('/ar/insights');
  await expect(page.locator('main article h2').first()).toHaveText('بيت النبع يفتح أبوابه من جديد');
  await page.getByRole('link', { name: 'الأقدم' }).click();
  await expect(page).toHaveURL('/ar/insights/page/2');
  await expect(page.locator('main article h2')).toHaveCount(1);

  expect((await page.goto('/ar/insights/a-day-at-the-spring'))?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('الصفحة غير موجودة');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');

  // The English page does not send visitors or search engines to it.
  expect((await page.goto('/insights/a-day-at-the-spring'))?.status()).toBe(200);
  await expect(page.locator('link[rel=alternate][hreflang=ar]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'العربية' })).toHaveAttribute('href', '/ar');
  await page.goto('/insights/lighter-bottles');
  await expect(page.locator('link[rel=alternate][hreflang=ar]')).toHaveAttribute('href', /\/ar\/insights\/lighter-bottles$/);
});

test('the public API gives visitors content, but no drafts or accounts', async ({ request }) => {
  const products = await (await request.get('/api/products?limit=1')).json();
  expect(products.totalDocs).toBe(6);
  // Staff notes on a product stay with the staff.
  expect(products.docs[0]).not.toHaveProperty('internalNotes');
  const drafts = await request.get('/api/insights?locale=ar&draft=true&limit=100');
  expect(await drafts.text()).not.toContain('يوم عند النبع');
  expect((await request.get('/api/users')).status()).toBeGreaterThanOrEqual(400);
});

test('the contact page is a CMS page, and its form sends a message', async ({ page }) => {
  await page.goto('/ar/contact');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('اتصل بنا');
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Contact us' }).click();
  await expect(page).toHaveURL('/contact');
  await expect(page).toHaveTitle('Contact us | Gluon Springs');
  await page.getByLabel('Name').fill('A visitor');
  await page.getByLabel('Email').fill('visitor@example.test');
  await page.getByLabel('Subject').fill('Delivery');
  await page.getByLabel('Message').fill('Do you deliver?');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('status')).toContainText('your message was sent');
});

test('built pages carry the real address of the site', async ({ page, baseURL }) => {
  await page.goto('/ar/products');
  await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', `${baseURL}/ar/products`);
  await expect(page.locator('link[rel=alternate][hreflang=en]')).toHaveAttribute('href', `${baseURL}/products`);
});

test('addresses that do not exist are 404', async ({ page }) => {
  expect((await page.goto('/nothing-here'))?.status()).toBe(404);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  expect((await page.goto('/ar/not/a/page'))?.status()).toBe(404);
  await page.goto('/home');
  await expect(page).toHaveURL('/');
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  test('the site reads and filters', async ({ page }) => {
    await page.goto('/products');
    await page.getByLabel('Range').selectOption('still');
    await page.getByRole('button', { name: 'Apply' }).click();
    await expect(page.locator('main article h2')).toHaveText(['First Snow', 'Valley Still']);
  });
});
