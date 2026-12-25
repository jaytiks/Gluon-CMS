/**
 * Labels in the config are a string or one string per admin language: `{ en: 'Insight', ar: 'مقال' }`.
 */

/**
 * @param {unknown} label
 * @param {string} [lang]
 * @param {string} [fallback]
 * @returns {string}
 */
export function labelText(label, lang = 'en', fallback = '') {
  if (typeof label === 'string') return label;
  if (label && typeof label === 'object') {
    const byLang = /** @type {Record<string, unknown>} */ (label);
    const value = byLang[lang] ?? byLang.en ?? Object.values(byLang)[0];
    if (typeof value === 'string') return value;
  }
  return fallback;
}

/**
 * A URL slug from a title: lowercase a–z, digits and single hyphens (accents are dropped,
 * other scripts are removed), matching `slugField`'s rule.
 * @param {string} text
 */
export function slugify(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200)
    .replace(/-+$/, '');
}
