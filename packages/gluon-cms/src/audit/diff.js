import { dataFields } from '../fields/index.js';

/**
 * Names of the top-level fields whose value differs between two views of a document. Only names
 * are returned: the audit log never stores field values (except permission fields, see
 * `permissionChanges`).
 * @param {any[]} fields
 * @param {Record<string, any> | null} before  null on create: every field with a value counts
 * @param {Record<string, any> | null} after
 * @returns {string[]}
 */
export function changedFieldNames(fields, before, after) {
  /** @type {string[]} */
  const out = [];
  for (const f of dataFields(fields)) {
    if (f.system || !f.name) continue;
    const a = before ? before[f.name] : undefined;
    const b = after ? after[f.name] : undefined;
    if (stable(a) !== stable(b)) out.push(f.name);
  }
  return out;
}

/**
 * Permission fields (by default `roles`) that changed, with their old and new values. These
 * values are recorded because "who gave whom admin rights" is the point of the audit log.
 * @param {string[]} changed  from changedFieldNames
 * @param {string[]} permissionFields
 * @param {Record<string, any> | null} before
 * @param {Record<string, any> | null} after
 */
export function permissionChanges(changed, permissionFields, before, after) {
  return changed
    .filter((name) => permissionFields.includes(name))
    .map((field) => ({ field, from: plain(before?.[field]), to: plain(after?.[field]) }));
}

const plain = (v) => (v === undefined ? null : Array.isArray(v) ? [...v] : v);

/** A comparable string: object keys sorted, empty values equal. */
function stable(value) {
  if (value === undefined || value === null || value === '') return 'null';
  if (Array.isArray(value)) return value.length ? `[${value.map(stable).join(',')}]` : 'null';
  if (typeof value === 'object') {
    if (value instanceof Date) return JSON.stringify(value.toISOString());
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(value[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}
