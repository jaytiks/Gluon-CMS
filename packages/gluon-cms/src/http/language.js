import { readCookie } from './cookies.js';

/**
 * Languages: the admin interface language (a per-browser choice, default `admin.language`) and
 * the site's content locale (from the first segment of the URL path, `/ar/...`).
 */

export const ADMIN_LANG_COOKIE = 'gluon_admin_lang';
const ADMIN_LANGUAGES = new Set(['en', 'ar']);

/**
 * @param {any} cms
 * @param {string | null | undefined} cookieValue
 * @returns {'en' | 'ar'}
 */
export function adminLanguage(cms, cookieValue) {
  return /** @type {any} */ (cookieValue && ADMIN_LANGUAGES.has(cookieValue) ? cookieValue : cms.config.admin.language ?? 'en');
}

/** @param {any} cms @param {Request} request */
export function adminLanguageOf(cms, request) {
  return adminLanguage(cms, readCookie(request.headers.get('cookie'), ADMIN_LANG_COOKIE));
}

/**
 * The content locale a site URL asks for: its first path segment when that is a configured
 * locale code (`/ar/about` → 'ar'), else the default locale. Null without localization.
 * @param {any} cms
 * @param {string} pathname
 */
export function siteLocale(cms, pathname) {
  const loc = cms.config.localization;
  if (!loc) return null;
  const first = pathname.split('/')[1] ?? '';
  return loc.localeCodes.includes(first) ? first : loc.defaultLocale;
}

/** @param {any} cms @param {string | null} code */
export function localeDir(cms, code) {
  return cms.config.localization?.locales.find((/** @type {any} */ l) => l.code === code)?.dir ?? 'ltr';
}
