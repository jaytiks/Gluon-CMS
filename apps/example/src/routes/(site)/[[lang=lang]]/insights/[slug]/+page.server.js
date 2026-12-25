import { slugEntries } from '#lib/server/entries.js';
import { entryBySlug } from '#lib/server/content.js';
import { asLocale } from '#lib/site.js';

export const entries = () => slugEntries('insights');

export async function load({ locals, params }) {
  const { doc, available } = await entryBySlug(locals, 'insights', params.slug);
  return { insight: doc, available, locale: asLocale(locals.locale) };
}
