import { defaultLocale } from '#lib/locales.js';

export async function load({ locals }) {
  const [navigation, footer, settings] = await Promise.all([
    locals.cms.findGlobal({ slug: 'navigation' }),
    locals.cms.findGlobal({ slug: 'footer' }),
    locals.cms.findGlobal({ slug: 'site-settings' })
  ]);
  return { navigation, footer, settings, locale: locals.locale ?? defaultLocale, preview: Boolean(locals.preview) };
}
