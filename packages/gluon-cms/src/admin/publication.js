import { changedSharedFields, sameContent } from '../operations/drafts.js';
import { dataFields, isRelationshipField } from '../fields/index.js';
import { richTextToPlainText } from '../richtext/render.js';

/**
 * Publication state of one document for the edit view: per locale 'published', 'changed'
 * (published, with newer draft edits) or 'draft', and which shared fields differ from what is
 * published (they go live with any locale). Read straight from the tables: the caller has
 * already checked that the user may see the document's drafts.
 * @param {any} cms
 * @param {any} entity  entity storage with drafts
 * @param {string | null} id  the document's id (null: a global never saved)
 * @returns {Promise<null | { statuses: Record<string, 'published' | 'changed' | 'draft'>, sharedChanged: string[] }>}
 */
export async function publicationInfo(cms, entity, id) {
  if (!entity.published) return null;
  const codes = cms.config.localization?.localeCodes ?? null;
  const keys = codes ?? ['*'];
  if (!id) return { statuses: Object.fromEntries(keys.map((k) => [k, 'draft'])), sharedChanged: [] };
  const [draft] = await cms.adapter.findByIDs({ entity, ids: [id], locales: codes ?? [] });
  const [pub] = await cms.adapter.findByIDs({ entity: entity.published, ids: [id], locales: codes ?? [] });
  /** @type {Record<string, 'published' | 'changed' | 'draft'>} */
  const statuses = {};
  for (const key of keys) {
    const locale = codes ? key : null;
    const live = Boolean(pub && (locale === null ? pub._publishedAt : pub._publishedAt?.[locale]));
    statuses[key] = !live ? 'draft' : draft && sameContent(entity, draft, pub, locale) ? 'published' : 'changed';
  }
  return { statuses, sharedChanged: draft ? changedSharedFields(entity, draft, pub) : [] };
}

/**
 * The fields that differ between an old version and the current draft, for a side-by-side view.
 * Both documents are as the Local API returns them to this user (one locale, fields they may
 * not read already removed).
 * Values are `{ text }`, or `{ rows: n }` for arrays; `edited` marks a change the summaries do not
 * show (a row edited inside an array). Wording is left to the panel, which may be in Arabic.
 * @param {any[]} fields  the entity's sanitized fields
 * @param {any} before  the version's content
 * @param {any} after   the current document
 * @param {(slug: string, id: string) => string | null} titleOf  a linked document's title, if known
 * @returns {Array<{ path: string, before: DiffValue, after: DiffValue, edited: boolean }>}
 */
export function versionDiff(fields, before, after, titleOf) {
  /** @type {Array<{ path: string, before: DiffValue, after: DiffValue, edited: boolean }>} */
  const rows = [];
  const walk = (/** @type {any[]} */ list, /** @type {any} */ x, /** @type {any} */ y, /** @type {string} */ prefix) => {
    for (const f of dataFields(list)) {
      if (f.system || f.hidden || f.admin?.hidden) continue;
      const path = prefix ? `${prefix}.${f.name}` : f.name;
      if (f.type === 'group') {
        walk(f.fields, x?.[f.name] ?? {}, y?.[f.name] ?? {}, path);
        continue;
      }
      if (!(f.name in (x ?? {})) && !(f.name in (y ?? {}))) continue;
      if (JSON.stringify(x?.[f.name] ?? null) === JSON.stringify(y?.[f.name] ?? null)) continue;
      const a = display(f, x?.[f.name], titleOf);
      const b = display(f, y?.[f.name], titleOf);
      rows.push({ path, before: a, after: b, edited: JSON.stringify(a) === JSON.stringify(b) });
    }
  };
  walk(fields, before, after, '');
  return rows;
}

/** @typedef {{ text: string } | { rows: number }} DiffValue */

/**
 * A field value as short text.
 * @returns {DiffValue}
 */
function display(field, value, titleOf) {
  return field.type === 'array' && Array.isArray(value) ? { rows: value.length } : { text: displayText(field, value, titleOf) };
}

/** @returns {string} */
function displayText(field, value, titleOf) {
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) return '';
  if (isRelationshipField(field)) {
    const list = field.hasMany ? value : [value];
    return list
      .map((/** @type {any} */ item) => {
        const slug = typeof item === 'object' && item ? item.relationTo : field.relationTo;
        const id = typeof item === 'object' && item ? item.value : item;
        return titleOf(slug, id) ?? id;
      })
      .join(', ');
  }
  if (field.type === 'richText') return richTextToPlainText(value, { maxLength: 400 });
  if (field.type === 'blocks') {
    return value
      .map((/** @type {any} */ row) => {
        const label = field.blocks.find((/** @type {any} */ b) => b.slug === row?.blockType)?.labels?.singular;
        return typeof label === 'string' ? label : (label?.en ?? row?.blockType ?? '?');
      })
      .join(', ');
  }
  if (field.type === 'checkbox') return value ? '✓' : '✗';
  if (Array.isArray(value)) return value.join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
