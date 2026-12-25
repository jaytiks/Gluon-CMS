import { asLocale, entryHref } from '#lib/site.js';

/** What visitors can search, and in the admin also pictures and files (`search` in cms.config.js). */
const COLLECTIONS = /** @type {const} */ (['products', 'insights', 'pages']);
/** Enough for this site. A larger one would show further pages, with `page` and `totalPages`. */
const LIMIT = 50;

/**
 * Published waters, articles and pages that hold every word of the search, best match first.
 * Gluon's index knows the ways Arabic words are spelled, and `locals.cms` only finds what this
 * visitor may read.
 * @param {App.Locals} locals @param {string} query
 */
export async function search(locals, query) {
  const href = entryHref(asLocale(locals.locale));
  const { docs, totalDocs } = await locals.cms.search({ query, collections: [...COLLECTIONS], limit: LIMIT });
  return {
    total: totalDocs,
    results: docs.map(({ collection, titleParts, excerpt, doc }) => ({
      type: /** @type {typeof COLLECTIONS[number]} */ (collection),
      href: String(href({ relationTo: collection, value: doc })),
      colour: /** @type {string | undefined} */ ('colour' in doc ? doc.colour : undefined),
      titleParts,
      excerpt
    }))
  };
}
