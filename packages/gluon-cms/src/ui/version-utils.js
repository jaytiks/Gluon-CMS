import { labelText } from '../admin/shared/labels.js';
import { adminHref } from '../admin/shared/paths.js';
import { findCollection, findGlobal } from './context.js';
import { adminLang, t } from './i18n.js';

/**
 * Shared by the version history views: what the history belongs to, and how to describe a
 * version.
 * @param {any} admin
 * @param {any} data  the page data of a 'versions' or 'version' view
 */
export function historyContext(admin, data) {
  const isGlobal = Boolean(data.target.global);
  const entity = isGlobal ? findGlobal(admin.config, data.target.global) : findCollection(admin.config, data.target.collection);
  const locales = admin.config.localization?.locales ?? [];
  const isDefault = !data.locale || data.locale === admin.config.localization?.defaultLocale;
  const localeQuery = isDefault ? '' : `?locale=${data.locale}`;
  const docHref = (isGlobal ? adminHref(admin.base, 'globals', entity.slug) : adminHref(admin.base, 'collections', entity.slug, data.target.id)) + localeQuery;
  const historyHref = (isGlobal
    ? adminHref(admin.base, 'globals', entity.slug, 'versions')
    : adminHref(admin.base, 'collections', entity.slug, data.target.id, 'versions')) + localeQuery;
  const titleField = isGlobal ? null : entity.admin.useAsTitle;
  const raw = isGlobal ? labelText(entity.label, adminLang, entity.slug) : titleField && titleField !== 'id' ? data.doc?.[titleField] : data.doc?.id;
  const title = typeof raw === 'string' && raw.trim() ? raw : typeof raw === 'number' ? String(raw) : t('untitled');
  /** @param {string} id */
  const versionHref = (id) =>
    (isGlobal
      ? adminHref(admin.base, 'globals', entity.slug, 'versions', id)
      : adminHref(admin.base, 'collections', entity.slug, data.target.id, 'versions', id)) + localeQuery;
  /** @param {string} code */
  const langLabel = (code) => locales.find((/** @type {any} */ l) => l.code === code)?.label ?? code;
  /** @param {any} v  a version record */
  const describe = (v) => {
    if (v.status === 'published') {
      if (v.publishedLocale && v.publishedLocale !== '*' && locales.length > 1) return t('versionPublishedLang', { lang: langLabel(v.publishedLocale) });
      return t('versionPublished');
    }
    return v.autosave ? t('versionAutosave') : t('versionDraft');
  };
  /** @param {any} v */
  const authorOf = (v) => (v.author ? (data.authors?.[v.author.id] ?? t('unknownAuthor')) : t('noAuthor'));
  return { isGlobal, entity, locales, docHref, historyHref, versionHref, title, describe, authorOf, drafts: Boolean(entity.versions?.drafts) };
}
