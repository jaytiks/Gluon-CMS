import { labelText } from '../admin/shared/labels.js';
import { adminLang, t } from './i18n.js';

/** Layout fields arrange other fields and hold no data. */
export const isLayout = (/** @type {any} */ f) => f.type === 'row' || f.type === 'collapsible' || f.type === 'tabs';

/**
 * Data fields reachable at one level (through rows, collapsibles and tabs).
 * @param {any[]} fields
 * @returns {any[]}
 */
export function dataFieldsOf(fields) {
  const out = [];
  for (const f of fields ?? []) {
    if (f.type === 'tabs') for (const tab of f.tabs ?? []) out.push(...dataFieldsOf(tab.fields));
    else if (isLayout(f)) out.push(...dataFieldsOf(f.fields));
    else out.push(f);
  }
  return out;
}

/**
 * Give groups an object and arrays a list, so the form can bind to them without creating them
 * on the fly (which would make a freshly opened form look changed).
 * @param {any[]} fields
 * @param {any} value
 * @returns {Record<string, any>}
 */
export function normalize(fields, value) {
  const obj = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  for (const f of dataFieldsOf(fields)) {
    if (f.type === 'group') obj[f.name] = normalize(f.fields, obj[f.name]);
    else if (f.type === 'array') {
      const rows = Array.isArray(obj[f.name]) ? obj[f.name] : [];
      obj[f.name] = rows.map((/** @type {any} */ r) => normalizeRow(f.fields, r));
    } else if (f.type === 'blocks') {
      const rows = Array.isArray(obj[f.name]) ? obj[f.name] : [];
      obj[f.name] = rows.map((/** @type {any} */ r) => {
        const block = f.blocks?.find((/** @type {any} */ b) => b.slug === r?.blockType);
        return normalizeRow(block?.fields ?? [], r);
      });
    } else if ((f.type === 'relationship' || f.type === 'upload') && f.hasMany && !Array.isArray(obj[f.name])) {
      obj[f.name] = [];
    } else if (f.type === 'select' && f.hasMany && !Array.isArray(obj[f.name])) obj[f.name] = [];
  }
  return obj;
}

/** @param {any[]} fields @param {any} row */
function normalizeRow(fields, row) {
  const r = normalize(fields, row);
  if (typeof r.id !== 'string' || !r.id) r.id = rowId();
  return r;
}

/** A new array row, with the fields' static default values. @param {any[]} fields */
export function emptyRow(fields) {
  return normalizeRow(fields, withDefaults(fields, {}));
}

/**
 * Fill in the fields' static default values (function defaults run on the server).
 * @param {any[]} fields @param {Record<string, any>} obj
 */
export function withDefaults(fields, obj) {
  for (const f of dataFieldsOf(fields)) {
    if (f.type === 'group') obj[f.name] = withDefaults(f.fields, obj[f.name] ?? {});
    else if (obj[f.name] === undefined && f.defaultValue !== undefined) obj[f.name] = structuredClone(f.defaultValue);
  }
  return obj;
}

/** A copy of a row with new ids (its own and those of nested rows). @param {any} row */
export function duplicateRow(row) {
  const copy = JSON.parse(JSON.stringify(row));
  const renew = (/** @type {any} */ v) => {
    if (Array.isArray(v)) v.forEach(renew);
    else if (v && typeof v === 'object') {
      if (typeof v.id === 'string') v.id = rowId();
      Object.values(v).forEach(renew);
    }
  };
  renew(copy);
  return copy;
}

let counter = 0;
/** Row ids. `crypto.randomUUID` needs a secure context, which a tablet on the LAN may not be. */
export function rowId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' && globalThis.isSecureContext) {
    return crypto.randomUUID();
  }
  counter += 1;
  return `r${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Join a path prefix and a name.
 * @param {string} prefix
 * @param {string | number} name
 */
export const joinPath = (prefix, name) => (prefix ? `${prefix}.${name}` : String(name));

/**
 * `aria-describedby` for a field: its description and its error, when present.
 * @param {any} field
 * @param {string} id
 * @param {string | undefined} error
 * @param {string} [extra]  another id, e.g. a hint
 */
export function describedBy(field, id, error, extra) {
  const ids = [];
  if (field.admin?.description) ids.push(`${id}-desc`);
  if (extra) ids.push(extra);
  if (error) ids.push(`${id}-err`);
  return ids.length ? ids.join(' ') : undefined;
}

/** Whether `path` is `prefix` or inside it. @param {string} path @param {string} prefix */
export const within = (path, prefix) => path === prefix || path.startsWith(`${prefix}.`);

/**
 * A readable name for an error path: "Links › Link 2 › URL".
 * @param {any[]} fields
 * @param {string} path
 */
export function labelForPath(fields, path) {
  if (!path) return t('documentError');
  if (path === 'password') return t('password');
  if (path === 'confirm') return t('confirmPassword');
  if (path === 'currentPassword') return t('currentPassword');
  if (path === 'file') return t('file');
  const parts = path.split('.');
  /** @type {string[]} */
  const out = [];
  let level = fields;
  /** @type {any} */
  let arrayField = null;
  for (const part of parts) {
    if (/^\d+$/.test(part) && arrayField) {
      out.push(t('rowN', { x: labelText(arrayField.labels?.singular, adminLang, t('row')), n: Number(part) + 1 }));
      continue;
    }
    const f = dataFieldsOf(level).find((x) => x.name === part);
    if (!f) {
      out.push(part);
      break;
    }
    out.push(labelText(f.label, adminLang, f.name));
    arrayField = f.type === 'array' || f.type === 'blocks' ? f : null;
    level = f.type === 'blocks' ? (f.blocks ?? []).flatMap((/** @type {any} */ b) => b.fields) : (f.fields ?? []);
  }
  return out.join(' › ');
}

/**
 * Data field names reachable in a list of fields (for tabs: which tab holds a path).
 * @param {any[]} fields
 */
export const namesOf = (fields) => new Set(dataFieldsOf(fields).map((f) => f.name));

/**
 * Paths of the fields shared by every language (not localized), e.g. `slug`, `seo.image`.
 * They go live with any language's publish.
 * @param {any[]} fields
 * @param {string} [prefix]
 * @returns {string[]}
 */
export function sharedPaths(fields, prefix = '') {
  /** @type {string[]} */
  const out = [];
  for (const f of dataFieldsOf(fields)) {
    if (f.system || f.localized) continue;
    const path = prefix ? `${prefix}.${f.name}` : f.name;
    if (f.type === 'group') out.push(...sharedPaths(f.fields ?? [], path));
    else out.push(path);
  }
  return out;
}

/** @param {any} obj @param {string} path */
export const valueAt = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

/**
 * A field's value without row ids, so that rows stored without one (`normalize` invents an id each
 * time) do not look changed.
 * @param {any} field @param {any} value
 * @returns {any}
 */
function withoutRowIds(field, value) {
  if ((field.type !== 'array' && field.type !== 'blocks') || !Array.isArray(value)) return value;
  return value.map((row) => {
    const sub = field.type === 'blocks' ? (field.blocks?.find((/** @type {any} */ b) => b.slug === row?.blockType)?.fields ?? []) : field.fields;
    const out = { ...row };
    delete out.id;
    for (const f of dataFieldsOf(sub)) out[f.name] = withoutRowIds(f, out[f.name]);
    return out;
  });
}

/**
 * Equal content: key order does not matter, and a missing value is the same as null.
 * @param {any} a @param {any} b
 * @returns {boolean}
 */
function sameValue(a, b) {
  if (a === b || (a == null && b == null)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && a.length !== b.length) return false;
  return Object.keys({ ...a, ...b }).every((k) => sameValue(a[k], b[k]));
}

/**
 * Paths of the fields that differ between two normalized documents. Groups are compared field by
 * field (`seo.title`); arrays, blocks and rich text whole. System fields are left out.
 * @param {any[]} fields
 * @param {any} before
 * @param {any} after
 * @param {string} [prefix]
 * @returns {string[]}
 */
export function changedPaths(fields, before, after, prefix = '') {
  /** @type {string[]} */
  const out = [];
  for (const f of dataFieldsOf(fields)) {
    if (f.system) continue;
    const path = joinPath(prefix, f.name);
    const a = before?.[f.name];
    const b = after?.[f.name];
    if (f.type === 'group') out.push(...changedPaths(f.fields ?? [], a, b, path));
    else if (!sameValue(withoutRowIds(f, a), withoutRowIds(f, b))) out.push(path);
  }
  return out;
}

/**
 * My changes on top of the latest version: `theirs`, with every field I changed since `base` set
 * to my value. A new document; the three given ones are left alone.
 * @param {any[]} fields
 * @param {any} base
 * @param {any} mine
 * @param {any} theirs
 * @returns {Record<string, any>}
 */
export function mergeChanges(fields, base, mine, theirs) {
  const out = structuredClone(theirs);
  for (const path of changedPaths(fields, base, mine)) {
    const keys = path.split('.');
    const name = /** @type {string} */ (keys.pop());
    const parent = keys.reduce((o, k) => (o[k] ??= {}), out);
    // A cleared field is sent as null: a missing key would leave their value in place.
    parent[name] = structuredClone(valueAt(mine, path) ?? null);
  }
  return out;
}
