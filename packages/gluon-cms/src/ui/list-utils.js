import { labelText } from '../admin/shared/labels.js';
import { adminLang, t } from './i18n.js';

/** Operators offered in the filter editor, per field type. */
const OPERATORS = {
  text: ['like', 'equals', 'not_equals', 'exists'],
  number: ['equals', 'not_equals', 'greater_than', 'less_than', 'greater_than_equal', 'less_than_equal', 'exists'],
  date: ['greater_than', 'less_than', 'exists'],
  checkbox: ['equals'],
  select: ['equals', 'not_equals', 'exists'],
  selectMany: ['contains', 'exists']
};

/** @param {string} op */
export const operatorLabel = (op) => t(`op_${op}`);

const KIND = /** @type {Record<string, keyof typeof OPERATORS>} */ ({
  text: 'text',
  textarea: 'text',
  email: 'text',
  number: 'number',
  date: 'date',
  checkbox: 'checkbox',
  select: 'select'
});

/**
 * Fields the list can be filtered by: top-level scalar fields and the scalar fields of groups
 * (`seo.title`).
 * @param {any[]} fields
 */
export function filterableFields(fields) {
  /** @type {{ path: string, label: string, field: any, operators: string[] }[]} */
  const out = [];
  /** @param {any[]} list @param {string} prefix @param {string} labelPrefix */
  const walk = (list, prefix, labelPrefix) => {
    for (const f of list) {
      if (f.type === 'tabs') {
        for (const tab of f.tabs) walk(tab.fields, prefix, labelPrefix);
        continue;
      }
      if (f.type === 'row' || f.type === 'collapsible') {
        walk(f.fields, prefix, labelPrefix);
        continue;
      }
      if (f.admin?.hidden || f.name === 'id') continue;
      const path = prefix ? `${prefix}.${f.name}` : f.name;
      const label = labelPrefix + labelText(f.label, adminLang, f.name);
      if (f.type === 'group') {
        walk(f.fields, path, `${label} › `);
        continue;
      }
      const kind = f.type === 'select' && f.hasMany ? 'selectMany' : KIND[f.type];
      if (kind) out.push({ path, label, field: f, operators: OPERATORS[kind] });
    }
  };
  walk(fields, '', '');
  return out;
}

/**
 * Text for one list cell.
 * @param {any} field
 * @param {unknown} value
 * @param {(iso: string) => string} formatDate
 */
export function cellText(field, value, formatDate) {
  if (value === null || value === undefined || value === '') return '';
  if (!field) return typeof value === 'object' ? '' : String(value);
  switch (field.type) {
    case 'checkbox':
      return value ? t('yes') : t('no');
    case 'date':
      return formatDate(String(value));
    case 'select': {
      const label = (/** @type {unknown} */ v) => {
        const o = field.options.find((/** @type {any} */ x) => x.value === v);
        return o ? labelText(o.label, adminLang, String(v)) : String(v);
      };
      return Array.isArray(value) ? value.map(label).join(', ') : label(value);
    }
    case 'number':
      return new Intl.NumberFormat(`${adminLang}-u-nu-latn`).format(/** @type {number} */ (value));
    default:
      if (Array.isArray(value)) return t('itemsCount', { n: value.length });
      if (typeof value === 'object') return '';
      return String(value);
  }
}

/**
 * Read a nested value by dotted path.
 * @param {any} obj
 * @param {string} path
 */
export const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
