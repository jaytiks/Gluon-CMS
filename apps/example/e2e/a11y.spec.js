import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const paths = ['/', '/source', '/sustainability', '/visit', '/questions', '/contact', '/login', '/account', '/forgot-password', '/reset-password', '/products/filter', '/search', '/search?q=water', '/search?q=zzz', '/products', '/products/deep-source', '/insights', '/insights/how-to-read-a-water-label'];
for (const path of [...paths, ...paths.map((p) => (p === '/' ? '/ar' : `/ar${p}`)), '/nothing-here']) {
  test(`no WCAG 2.1 AA problems found on ${path}`, async ({ page }) => {
    await page.goto(path);
    const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
  });
}

for (const path of ['/', '/ar', '/products', '/ar/products/deep-source', '/visit', '/ar/search?q=ماء', '/ar/insights/how-to-read-a-water-label'])
  test(`no sideways scrolling on a phone: ${path}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(path);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  });

test('the first Tab reaches a skip link', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#content')).toBeFocused();
});
