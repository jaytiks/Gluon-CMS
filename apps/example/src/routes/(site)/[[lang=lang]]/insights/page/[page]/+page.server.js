import { error, redirect } from '@sveltejs/kit';
import { loadInsights } from '#lib/server/content.js';
import { asLocale, localePath } from '#lib/site.js';

// Each page of the list has its own address, so it can be prerendered. The links between them lead the build here.
export function load({ locals, params }) {
  if (!/^[1-9]\d{0,5}$/.test(params.page)) error(404, 'Not found');
  if (params.page === '1') redirect(308, localePath(asLocale(locals.locale), '/insights'));
  return loadInsights(locals, Number(params.page));
}
