import { expect, test } from '@playwright/test';

/** @param {import('@playwright/test').Page} page */
const titles = (page) => page.locator('main ol h2');

test('the header leads to a search of waters, articles and pages', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Search' }).click();
  await expect(page).toHaveURL('/search');
  const box = page.getByRole('searchbox', { name: 'What are you looking for?' });
  await expect(box).toBeFocused();
  // Results follow the typing, and the address can be shared.
  await box.pressSequentially('tritium');
  await expect(titles(page)).toHaveText(['The long way down']);
  await expect(page.getByRole('status')).toHaveText('1 result for “tritium”');
  await expect(page.locator('mark')).toHaveText('tritium');
  await expect(page).toHaveURL('/search?q=tritium');
  await expect(box).toBeFocused();
  await titles(page).getByRole('link').click();
  await expect(page).toHaveURL('/insights/the-long-way-down');
});

test('titles come first, and every word has to match', async ({ page }) => {
  await page.goto('/search?q=DEEP+source');
  await expect(titles(page).first()).toHaveText('Deep Source');
  // Words the seed only has in a section of a page, and in a product's details.
  await page.goto('/search?q=lamb');
  await expect(titles(page).first()).toHaveText('Deep Source');
  await page.goto('/search?q=bus+tastings');
  await expect(titles(page)).toHaveText(['Visit us']);
  await page.goto('/search?q=tritium+lamb');
  await expect(page.getByRole('status')).toHaveText('No results for “tritium lamb”');
});

test('Arabic is found however it is spelled', async ({ page }) => {
  // The product is أول الثلج; people leave out the hamza, and may add vowel signs.
  for (const q of ['اول الثلج', 'أوّل الثَّلج', 'ثلج اول']) {
    await page.goto(`/ar/search?q=${encodeURIComponent(q)}`);
    await expect(titles(page).first()).toHaveText('أول الثلج');
  }
  await expect(titles(page).first().getByRole('link')).toHaveAttribute('href', '/ar/products/first-snow');
});

test('staff notes and drafts are not found, and markup in a search is only text', async ({ page, request }) => {
  await page.goto(`/ar/search?q=${encodeURIComponent('يوم عند النبع')}`);
  await expect(titles(page).filter({ hasText: 'يوم عند النبع' })).toHaveCount(0);
  // From the internal notes on First Snow.
  await page.goto('/search?q=promising');
  await expect(page.getByRole('status')).toHaveText('No results for “promising”');
  await page.goto('/search?q=%3Cimg+src%3Dx%3E');
  await expect(page.locator('main img')).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('<img src=x>');
  for (const q of ['', '%25', '.*', 'a'.repeat(5000)]) expect((await request.get(`/search?q=${q}`)).status()).toBe(200);
});

test('searching works without JavaScript', async ({ browser }) => {
  const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  await page.goto('/ar/search');
  await page.getByRole('searchbox').fill('الثلج');
  await page.getByRole('button', { name: 'بحث' }).click();
  await expect(titles(page).first()).toHaveText('أول الثلج');
});
