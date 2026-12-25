import { expect, test } from '@playwright/test';

/** Runs last: it uses up this address's allowance. */
test('one address cannot flood the contact form or sign-up', async ({ page, request }) => {
  const message = { name: 'Bot', email: 'bot@example.test', subject: 'Hi', message: 'Hi' };
  const messages = [];
  // An extra slash reaches the same collection, so it counts too.
  for (let i = 0; i < 8; i++) messages.push((await request.post(i % 2 ? '/api//messages' : '/api/messages', { data: message })).status());
  expect(messages.at(-1)).toBe(429);
  const signUps = [];
  for (let i = 0; i < 12; i++) signUps.push((await request.post('/api/customers', { data: { name: 'Bot', email: `bot${i}@example.test`, password: 'long-enough-for-a-test' } })).status());
  expect(signUps.at(-1)).toBe(429);

  await page.goto('/contact');
  for (const label of ['Name', 'Subject', 'Message']) await page.getByLabel(label).fill('x');
  await page.getByLabel('Email').fill('x@example.test');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('alert')).toContainText('Too many attempts');
});

test('one address cannot flood the search, and the rest of the site goes on', async ({ request }) => {
  let status = 200;
  // The page and the API count together. Other tests have searched too, so the exact number is not known.
  for (let i = 0; status === 200 && i < 200; i++) status = (await request.get(i % 2 ? '/api/search?q=rain' : '/ar/search?q=rain')).status();
  expect(status).toBe(429);
  expect((await request.get('/products')).status()).toBe(200);
});
