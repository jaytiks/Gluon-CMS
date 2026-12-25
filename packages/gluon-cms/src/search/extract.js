/**
 * Which words of a document go into the search index.
 *
 * Hidden fields and fields with `access.read`, with everything inside them, are never among
 * them: what can be searched can be guessed.
 */
import { dataFields } from '../fields/index.js';
import { labelText } from '../admin/shared/labels.js';
import { richTextToPlainText } from '../richtext/render.js';

/** Raise when the same content would now be indexed differently: existing indexes are rebuilt. */
export const INDEX_VERSION = 1;
const BODY_LIMIT = 100_000;

/** Field types whose text is indexed wherever they are. `email` and `select` only when named. */
const TEXT_TYPES = new Set(['text', 'textarea', 'richText']);

/** @param {any} field */
export const isSearchable = (field) => !field.hidden && !field.access?.read;

/**
 * The lists of fields inside a group, array or blocks field.
 * @param {any} field @returns {any[][]}
 */
const inner = (field) =>
  field.type === 'blocks' ? field.blocks.map((b) => dataFields(b.fields)) : field.type === 'group' || field.type === 'array' ? [dataFields(field.fields)] : [];

/** Whether a field is, or holds, text that may be indexed. @param {any} field @returns {boolean} */
export const holdsText = (field) => isSearchable(field) && (TEXT_TYPES.has(field.type) || inner(field).some((list) => list.some(holdsText)));

/** The field at a dotted path through groups, or null when it may not be indexed. */
function fieldAt(fields, path) {
  let list = dataFields(fields);
  let field = null;
  for (const name of path.split('.')) {
    if (field && field.type !== 'group') return null;
    if (field) list = dataFields(field.fields);
    field = list.find((f) => f.name === name);
    if (!field || !isSearchable(field)) return null;
  }
  return field;
}

/** A value that is only a link says nothing to a reader. */
const isLink = (text) => /^(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|tel:|www\.|[/#]|\.\.?\/)\S*$/i.test(text);

function optionLabel(field, value, locale) {
  const option = field.options.find((o) => o.value === value);
  if (!option) return '';
  const lang = locale ?? 'en';
  return labelText(option.label, option.label?.[lang] !== undefined ? lang : lang.split('-')[0], option.value);
}

/**
 * The display text of one language of a document. `view` is what `localizeDoc` returns; fields
 * may be missing from it.
 * @param {any} collectionConfig
 * @param {Record<string, any>} view
 * @param {string | null} [locale]
 * @returns {{ title: string, body: string }}
 */
export function extractText(collectionConfig, view, locale) {
  const { search, fields } = collectionConfig;
  if (!search) return { title: '', body: '' };

  const titleField = search.title ? fieldAt(fields, search.title) : null;
  let title = '';
  if (titleField) {
    const value = view?.[titleField.name];
    if (typeof value === 'string') title = titleField.type === 'select' ? optionLabel(titleField, value, locale) : value;
  }

  /** @type {string[]} */
  const pieces = [];
  let length = 0;
  const add = (text) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean || isLink(clean)) return;
    pieces.push(clean);
    length += clean.length + 1;
  };

  const collect = (field, value, named) => {
    if (length > BODY_LIMIT || value === null || value === undefined || !isSearchable(field)) return;
    switch (field.type) {
      case 'text':
      case 'textarea':
        if (typeof value === 'string') add(value);
        break;
      case 'email':
        if (named && typeof value === 'string') add(value);
        break;
      case 'select':
        if (named) for (const v of [value].flat()) add(optionLabel(field, v, locale));
        break;
      case 'richText':
        add(richTextToPlainText(value));
        break;
      case 'group':
        for (const child of dataFields(field.fields)) collect(child, value[child.name], false);
        break;
      case 'array':
      case 'blocks':
        if (!Array.isArray(value)) break;
        for (const row of value) {
          const list = field.type === 'array' ? field.fields : field.blocksBySlug.get(row?.blockType)?.fields;
          if (list) for (const child of dataFields(list)) collect(child, row?.[child.name], false);
        }
    }
  };

  for (const path of search.fields) {
    const field = path === search.title ? null : fieldAt(fields, path);
    if (field) collect(field, path.split('.').reduce((value, name) => value?.[name], view), true);
  }

  let body = pieces.join(' ').slice(0, BODY_LIMIT);
  // Not half of a surrogate pair.
  if (/[\ud800-\udbff]$/.test(body)) body = body.slice(0, -1);
  return { title, body };
}

/** What of a field reaches the index, or null for nothing. */
function describe(field, named) {
  if (!isSearchable(field)) return null;
  const head = [field.name, field.type, Boolean(field.localized)];
  if (TEXT_TYPES.has(field.type) || (named && field.type === 'email')) return head;
  if (named && field.type === 'select') return [...head, field.options.map((o) => [o.value, o.label])];
  const list = (fields) => dataFields(fields).map((f) => describe(f, false)).filter(Boolean);
  if (field.type === 'group' || field.type === 'array') {
    const children = list(field.fields);
    return children.length ? [...head, children] : null;
  }
  if (field.type === 'blocks') {
    const blocks = field.blocks.map((b) => [b.slug, list(b.fields)]).filter(([, children]) => children.length);
    return blocks.length ? [...head, blocks] : null;
  }
  return null;
}

/**
 * A string that changes when a collection's index must be rebuilt.
 * @param {any} collectionConfig
 */
export function searchSettings(collectionConfig) {
  const { search, fields } = collectionConfig;
  if (!search) return '';
  const at = (path) => {
    const field = fieldAt(fields, path);
    return [path, field ? describe(field, true) : null];
  };
  return JSON.stringify({ version: INDEX_VERSION, title: search.title ? at(search.title) : null, fields: search.fields.map(at) });
}
