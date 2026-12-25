import { slugEntries } from '#lib/server/entries.js';
import { entryBySlug } from '#lib/server/content.js';
import { asLocale } from '#lib/site.js';

export const entries = () => slugEntries('products');

export async function load({ locals, params }) {
  const { doc, available } = await entryBySlug(locals, 'products', params.slug);
  // Three others, beginning with the next one in the list.
  const { docs } = await locals.cms.find({ collection: 'products', sort: 'tds', limit: 100, depth: 1 });
  const at = docs.findIndex((/** @type {any} */ p) => p.id === doc.id);
  const others = [...docs.slice(at + 1), ...docs.slice(0, at)].slice(0, 3);
  return { product: doc, others, available, locale: asLocale(locals.locale) };
}
