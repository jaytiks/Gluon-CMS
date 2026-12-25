/**
 * Field type definitions shared by config checking, the table model, validation and the read
 * pipeline.
 */

/** Fields that hold data. */
export const DATA_FIELD_TYPES = /** @type {const} */ ([
  'text',
  'textarea',
  'email',
  'number',
  'checkbox',
  'select',
  'date',
  'richText',
  'upload',
  'relationship',
  'array',
  'group',
  'blocks'
]);

/** Fields that only arrange other fields in the admin panel; they hold no data of their own. */
export const LAYOUT_FIELD_TYPES = /** @type {const} */ (['row', 'collapsible', 'tabs']);

export const FIELD_TYPES = [...DATA_FIELD_TYPES, ...LAYOUT_FIELD_TYPES];

/** Field types stored as a single scalar column. */
export const SCALAR_TYPES = new Set(['text', 'textarea', 'email', 'number', 'checkbox', 'date', 'select']);

/** Field types whose value is a text-like scalar that can serve as a document title. */
export const TITLE_TYPES = new Set(['text', 'textarea', 'email', 'number', 'date', 'select']);

const COMMON_KEYS = [
  'name',
  'type',
  'label',
  'required',
  'unique',
  'index',
  'localized',
  'defaultValue',
  'validate',
  'access',
  'hidden',
  'admin',
  'custom'
];

/** Allowed config keys per field type (used to catch typos in the config). */
export const FIELD_KEYS = /** @type {Record<string, string[]>} */ ({
  text: [...COMMON_KEYS, 'minLength', 'maxLength'],
  textarea: [...COMMON_KEYS, 'minLength', 'maxLength'],
  email: [...COMMON_KEYS],
  number: [...COMMON_KEYS, 'min', 'max', 'integer'],
  checkbox: [...COMMON_KEYS],
  select: [...COMMON_KEYS, 'options', 'hasMany', 'minRows', 'maxRows'],
  date: [...COMMON_KEYS],
  richText: [...COMMON_KEYS, 'features'],
  upload: [...COMMON_KEYS, 'relationTo', 'hasMany', 'minRows', 'maxRows', 'filterOptions'],
  relationship: [...COMMON_KEYS, 'relationTo', 'hasMany', 'minRows', 'maxRows', 'filterOptions'],
  array: [...COMMON_KEYS, 'fields', 'minRows', 'maxRows', 'labels'],
  group: [...COMMON_KEYS, 'fields'],
  blocks: [...COMMON_KEYS, 'blocks', 'minRows', 'maxRows', 'labels'],
  row: ['type', 'fields', 'admin'],
  collapsible: ['type', 'label', 'fields', 'admin'],
  tabs: ['type', 'tabs', 'admin']
});

export const isLayoutField = (/** @type {any} */ field) => LAYOUT_FIELD_TYPES.includes(field.type);

/** @param {{ type: string }} field */
export const isRelationshipField = (field) => field.type === 'relationship' || field.type === 'upload';

/**
 * The data fields at one level, with layout fields (row, collapsible, tabs) flattened away.
 * @param {any[]} fields
 * @returns {any[]}
 */
export function dataFields(fields) {
  const cached = cache.get(fields);
  if (cached) return cached;
  /** @type {any[]} */
  const out = [];
  for (const field of fields) {
    if (field.type === 'tabs') {
      for (const tab of field.tabs ?? []) out.push(...dataFields(tab.fields ?? []));
    } else if (isLayoutField(field)) {
      out.push(...dataFields(field.fields ?? []));
    } else {
      out.push(field);
    }
  }
  cache.set(fields, out);
  return out;
}
const cache = new WeakMap();

/**
 * A unique, indexed text field for URLs. In the admin panel it is filled from another field.
 * Same slug in every language, so it is never localized.
 * @param {{ name?: string, from?: string, required?: boolean, admin?: object }} [options]
 */
export function slugField(options = {}) {
  const { name = 'slug', from = 'title', required = true, admin = {} } = options;
  return {
    name,
    type: 'text',
    required,
    unique: true,
    index: true,
    maxLength: 200,
    admin: { position: 'sidebar', slugFrom: from, ...admin },
    validate: (/** @type {unknown} */ value) =>
      value === null ||
      value === undefined ||
      value === '' ||
      (typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) ||
      'Use lowercase letters (a–z), digits and single hyphens only.'
  };
}
