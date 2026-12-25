import { error } from '@sveltejs/kit';
import { asLocale } from '#lib/site.js';

/**
 * One published entry by slug, in the page's language. `available` says which languages have it,
 * for the language switcher and hreflang links.
 * @template {'pages' | 'insights' | 'products'} C
 * @param {App.Locals} locals @param {C} collection @param {string} slug
 */
export async function entryBySlug(locals, collection, slug) {
  const where = { slug: { equals: slug } };
  const [{ docs }, en, ar] = await Promise.all([
    locals.cms.find({ collection, where, depth: 2, limit: 1 }),
    locals.cms.count({ collection, where, locale: 'en' }),
    locals.cms.count({ collection, where, locale: 'ar' })
  ]);
  if (!docs.length) error(404, 'Not found');
  return { doc: docs[0], available: { en: en.totalDocs > 0, ar: ar.totalDocs > 0 } };
}

/**
 * A page and what its sections need: "latest insights" sections get their articles here, so the
 * components only render.
 * @param {App.Locals} locals @param {string} slug
 */
export async function loadPage(locals, slug) {
  const { doc, available } = await entryBySlug(locals, 'pages', slug);
  const layout = await Promise.all(
    (doc.layout ?? []).map(async (/** @type {any} */ block) => {
      if (block.blockType !== 'insightsTeaser') return block;
      const { docs } = await locals.cms.find({ collection: 'insights', sort: '-publishedAt', limit: block.count ?? 3, depth: 1 });
      return { ...block, insights: docs };
    })
  );
  return { page: { ...doc, layout }, available, locale: asLocale(locals.locale) };
}

const INSIGHTS_PER_PAGE = 6;

/**
 * One page of the list of articles, newest first.
 * @param {App.Locals} locals @param {number} page
 */
export async function loadInsights(locals, page) {
  const [result, en, ar] = await Promise.all([
    locals.cms.find({ collection: 'insights', sort: '-publishedAt', limit: INSIGHTS_PER_PAGE, page, depth: 1 }),
    locals.cms.count({ collection: 'insights', locale: 'en' }),
    locals.cms.count({ collection: 'insights', locale: 'ar' })
  ]);
  if (page > 1 && !result.docs.length) error(404, 'Not found');
  const has = (/** @type {number} */ total) => page === 1 || total > (page - 1) * INSIGHTS_PER_PAGE;
  return {
    insights: result.docs,
    page,
    totalPages: result.totalPages,
    available: { en: has(en.totalDocs), ar: has(ar.totalDocs) },
    locale: asLocale(locals.locale)
  };
}
