import { asLocale } from '#lib/site.js';

// Prerendered: every product is loaded once, and the page filters and sorts them in the browser.
export async function load({ locals }) {
  const { docs } = await locals.cms.find({ collection: 'products', sort: 'title', limit: 100, depth: 1 });
  return { products: docs, locale: asLocale(locals.locale) };
}
