import { redirect } from '@sveltejs/kit';
import { defaultLocale } from '#lib/locales.js';
import { loadPage } from '#lib/server/content.js';
import { localePath } from '#lib/site.js';

export function load({ locals, params }) {
  // The front page has one address.
  if (params.slug === 'home') redirect(308, localePath(locals.locale ?? defaultLocale, '/'));
  return loadPage(locals, params.slug);
}
