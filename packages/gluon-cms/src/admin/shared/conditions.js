/**
 * Declarative field conditions (`admin.condition`), evaluated in the browser to show or hide a
 * field. The shape is checked when the config loads:
 *   { field: 'type', equals: 'video' }
 *   { field: 'type', notEquals: 'none' } · { field: 'type', in: ['a', 'b'] } · { field: 'x', exists: true }
 *   { and: [...] } · { or: [...] }
 */

/**
 * @param {any} condition
 * @param {Record<string, any> | null | undefined} siblingData  the object holding the field
 * @returns {boolean} whether the field is shown
 */
export function evaluateCondition(condition, siblingData) {
  if (!condition) return true;
  if (Array.isArray(condition.and)) return condition.and.every((c) => evaluateCondition(c, siblingData));
  if (Array.isArray(condition.or)) return condition.or.some((c) => evaluateCondition(c, siblingData));
  const value = siblingData?.[condition.field];
  if ('equals' in condition) return same(value, condition.equals);
  if ('notEquals' in condition) return !same(value, condition.notEquals);
  if ('in' in condition) return Array.isArray(condition.in) && condition.in.some((v) => same(value, v));
  if ('exists' in condition) return isSet(value) === Boolean(condition.exists);
  return true;
}

/** @param {unknown} a @param {unknown} b */
function same(a, b) {
  if (Array.isArray(a)) return a.some((x) => x === b);
  return a === b;
}

/** @param {unknown} v */
function isSet(v) {
  if (v === null || v === undefined || v === '' || v === false) return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}
