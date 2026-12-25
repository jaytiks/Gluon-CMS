import { asLocale, productFilters } from '#lib/site.js';

// The filter form's address without JavaScript, so it depends on the query and is never prerendered.
export const prerender = false;

export async function load({ locals, url }) {
  const { docs } = await locals.cms.find({ collection: 'products', sort: 'title', limit: 100, depth: 1 });
  return { products: docs, filters: productFilters(url.searchParams), locale: asLocale(locals.locale) };
}
