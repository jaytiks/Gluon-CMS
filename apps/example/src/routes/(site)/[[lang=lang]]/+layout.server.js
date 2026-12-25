import { asLocale } from '#lib/site.js';

// Every public page is built ahead of time. Signed-in details are fetched in the browser.
// 'auto' keeps the routes on the server too: for entries published since the last build, and for
// "not found" pages.
export const prerender = 'auto';

export async function load({ locals }) {
  const [navigation, footer, settings] = await Promise.all([
    locals.cms.findGlobal({ slug: 'navigation' }),
    locals.cms.findGlobal({ slug: 'footer' }),
    locals.cms.findGlobal({ slug: 'site-settings' })
  ]);
  return {
    navigation,
    footer,
    settings,
    locale: asLocale(locals.locale),
    preview: Boolean(locals.preview)
  };
}
