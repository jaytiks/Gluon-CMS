import { error, redirect } from '@sveltejs/kit';
import { entryBySlug, loadPage } from '#lib/server/content.js';
import { asLocale, publicPath } from '#lib/site.js';

// Live preview: the public pages are prerendered, so an editor's drafts are shown at /preview/... instead.
export const prerender = false;

export async function load({ locals, params, url }) {
  // Everyone else gets the public page.
  if (!locals.preview) redirect(307, publicPath(url.pathname));
  const [first, second, ...rest] = params.path.split('/');
  if (first === 'insights' && second && !rest.length) {
    const { doc, available } = await entryBySlug(locals, 'insights', second);
    return { insight: doc, available, locale: asLocale(locals.locale) };
  }
  if (second !== undefined) error(404, 'Not found');
  return loadPage(locals, first || 'home');
}
