import { error } from '@sveltejs/kit';
import { localeCodes } from '#lib/locales.js';

/**
 * One published entry by slug, in the page's language. `available` lists the languages it is
 * published in, for the language switch and hreflang links.
 *
 * Reads go through `locals.cms`, never the server's own `cms`: it acts as the visitor, in the
 * address's language, and shows an editor's drafts in the live preview.
 * @template {import('gluon-cms/types').CollectionSlug} C
 * @param {App.Locals} locals @param {C} collection @param {string} slug
 */
export async function entryBySlug(locals, collection, slug) {
  const where = { slug: { equals: slug } };
  const [{ docs }, ...counts] = await Promise.all([
    locals.cms.find({ collection, where, depth: 2, limit: 1 }),
    ...localeCodes.map((locale) => locals.cms.count({ collection, where, locale: /** @type {any} */ (locale) }))
  ]);
  if (!docs.length) error(404, 'Not found');
  return { doc: docs[0], available: localeCodes.filter((_, i) => counts[i].totalDocs > 0) };
}

/** @param {App.Locals} locals @param {string} slug */
export async function loadPage(locals, slug) {
  const { doc, available } = await entryBySlug(locals, 'pages', slug);
  return { page: doc, available };
}
