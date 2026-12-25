// Shared by the server and the browser. Content comes from the CMS; only the words that belong to
// the design live here.
import { defaultLocale, localeCodes } from './locales.js';

/** Interface words by language. Every language in locales.js needs its own. */
const words = {
  en: {
    skip: 'Skip to content',
    menu: 'Main',
    openMenu: 'Menu',
    footer: 'Footer',
    languages: 'Languages',
    preview: 'Preview: drafts are shown',
    newTab: '(opens in a new tab)',
    notFound: 'Page not found',
    notFoundText: 'This page does not exist, or is not published in this language.',
    problem: 'Something went wrong',
    home: 'Go to the home page'
  },
  ar: {
    skip: 'انتقل إلى المحتوى',
    menu: 'الرئيسية',
    openMenu: 'القائمة',
    footer: 'التذييل',
    languages: 'اللغات',
    preview: 'معاينة: تظهر المسودات',
    newTab: '(يُفتح في علامة تبويب جديدة)',
    notFound: 'الصفحة غير موجودة',
    notFoundText: 'هذه الصفحة غير موجودة، أو لم تُنشر بهذه اللغة.',
    problem: 'حدث خطأ ما',
    home: 'اذهب إلى الصفحة الرئيسية'
  }
};

/** @param {string} locale @returns {typeof words.en} */
export const texts = (locale) => words[/** @type {keyof typeof words} */ (locale)] ?? words.en;

/** The language of an address. @param {string} pathname */
export function localeOf(pathname) {
  const first = pathname.split('/')[1];
  return localeCodes.includes(first) ? first : defaultLocale;
}

/** A site path in a language: /about → /ar/about. @param {string} locale @param {string} path */
export function localePath(locale, path) {
  if (locale === defaultLocale) return path || '/';
  return `/${locale}${path === '/' ? '' : path}`;
}

/** The same path without its language. @param {string} pathname */
export function basePath(pathname) {
  const locale = localeOf(pathname);
  return locale === defaultLocale ? pathname : pathname.slice(locale.length + 1) || '/';
}

/** Numbers and dates use Western digits in every language. @param {string} locale */
const intl = (locale) => (locale === 'en' ? 'en-GB' : `${locale}-u-nu-latn`);

/** @param {string} locale @param {string} iso */
export const formatDate = (locale, iso) =>
  new Intl.DateTimeFormat(intl(locale), { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso));

/**
 * Where each collection's entries live on the site. A collection with its own pages needs a line
 * here, or links to its entries show as plain text.
 * @type {Record<string, (slug: string) => string>}
 */
const addresses = {
  pages: (slug) => (slug === 'home' ? '/' : `/${slug}`)
};

/**
 * The address of a linked entry, or null when it cannot be shown: deleted, or not published in
 * this language. Fits the `internalHref` of `RichText`.
 * @param {string} locale
 */
export const entryHref = (locale) => (/** @type {{ relationTo: string, value: any } | null | undefined} */ ref) => {
  const slug = typeof ref?.value === 'object' ? ref.value?.slug : null;
  return slug && addresses[ref.relationTo] ? localePath(locale, addresses[ref.relationTo](slug)) : null;
};

/** Where a link's fields lead (`linkFields` in cms.config.js), or null. @param {string} locale @param {any} link */
export function linkHref(locale, link) {
  if (link?.entry) return entryHref(locale)(link.entry);
  const href = link?.href?.trim();
  if (!href) return null;
  return href.startsWith('/') ? localePath(locale, href) : href;
}
