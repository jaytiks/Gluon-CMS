import { building } from '$app/env';
import { cms } from '#lib/server/cms.js';
import { refuseFlood } from '#lib/server/limits.js';
// Here, so that the background check runs from the start and not from the first donation on.
import '#lib/server/payments.js';

const HEADERS = {
  'content-security-policy': "frame-ancestors 'self'; object-src 'none'; base-uri 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin'
};

/** @param {Parameters<typeof cms.handle>[0]} input */
export async function handle(input) {
  // Prerendering opens the database lazily; the hook needs it before the first page reads content.
  if (building) await cms.ready();
  else {
    const refused = await refuseFlood(input.event);
    if (refused) return refused;
  }
  const response = await cms.handle(input);
  // Gluon sets these on the admin panel and the API. The site's own pages, which include sign-in
  // and account pages, may not be framed by other sites either (the admin panel's preview may).
  for (const [name, value] of Object.entries(HEADERS)) if (!response.headers.has(name)) response.headers.set(name, value);
  return response;
}
