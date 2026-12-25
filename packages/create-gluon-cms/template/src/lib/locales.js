// The site's languages, for cms.config.js, the routes and the language switch. The default
// language has no prefix in addresses; the others do (/ar/about). Text direction follows the code.

/** @type {{ code: string, label: string }[]} */
export const locales = __LOCALES__;

export const defaultLocale = '__DEFAULT_LOCALE__';

export const localeCodes = locales.map((l) => l.code);
