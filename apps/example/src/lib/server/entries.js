import { cms } from './cms.js';

/**
 * Every published slug in each site language, for the `entries` of a prerendered dynamic route.
 * English has no address prefix, so it has no `lang`.
 * @param {'pages' | 'insights' | 'products'} collection
 * @returns {Promise<any[]>} SvelteKit's generated param types do not know the `lang` matcher's values
 */
export async function slugEntries(collection) {
  const perLocale = await Promise.all(
    /** @type {const} */ (['en', 'ar']).map(async (locale) => {
      const { docs } = await cms.find({ collection, locale, limit: 1000, depth: 0, overrideAccess: false });
      return docs.map((/** @type {any} */ doc) => (locale === 'ar' ? { lang: /** @type {const} */ ('ar'), slug: doc.slug } : { slug: doc.slug }));
    })
  );
  return perLocale.flat();
}
