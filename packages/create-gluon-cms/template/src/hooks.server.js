import { cms } from '#lib/server/cms.js';

const HEADERS = {
  'content-security-policy': "frame-ancestors 'self'; object-src 'none'; base-uri 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin'
};

/** @param {Parameters<typeof cms.handle>[0]} input */
export async function handle(input) {
  const response = await cms.handle(input);
  // Gluon sets its own on the admin panel and the API; these are for the site's pages.
  for (const [name, value] of Object.entries(HEADERS)) if (!response.headers.has(name)) response.headers.set(name, value);
  return response;
}
