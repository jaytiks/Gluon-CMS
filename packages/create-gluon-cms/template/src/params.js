import { defaultLocale, localeCodes } from './lib/locales.js';

/** The optional language at the start of an address: /ar/about. The default language has none. */
const lang = {
  '~standard': {
    version: /** @type {const} */ (1),
    vendor: 'site',
    validate: (/** @type {unknown} */ value) =>
      typeof value === 'string' && value !== defaultLocale && localeCodes.includes(value)
        ? { value }
        : { issues: [{ message: 'Not a site language.' }] }
  }
};

export const params = { lang };
