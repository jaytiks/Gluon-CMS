import { slugEntries } from '#lib/server/entries.js';
import { redirect } from '@sveltejs/kit';
import { loadPage } from '#lib/server/content.js';
import { asLocale, localePath } from '#lib/site.js';

export const entries = () => slugEntries('pages');

export function load({ locals, params }) {
  // The front page has one address.
  if (params.slug === 'home') redirect(308, localePath(asLocale(locals.locale), '/'));
  return loadPage(locals, params.slug);
}
