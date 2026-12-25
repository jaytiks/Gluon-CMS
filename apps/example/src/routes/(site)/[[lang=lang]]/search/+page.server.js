import { search } from '#lib/server/search.js';
import { asLocale } from '#lib/site.js';

// The answer depends on the question, so this page is made on request.
export const prerender = false;

export async function load({ locals, url }) {
  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  return { query, ...(await search(locals, query)), locale: asLocale(locals.locale) };
}
