import { QueryError } from '../errors.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 8;
const MAX_PARAMS = 500;
const MAX_INDEX = 100;

/**
 * Parse a query string with bracket notation into nested objects and arrays:
 * `where[or][0][slug][equals]=a&depth=0` → `{ where: { or: [{ slug: { equals: 'a' } }] }, depth: '0' }`.
 * Values stay strings; the operations convert them to each field's type. Keys that could pollute
 * prototypes are refused, as are very deep or very large queries.
 *
 * @param {URLSearchParams} params
 * @returns {Record<string, any>}
 */
export function parseQuery(params) {
  /** @type {Record<string, any>} */
  const root = Object.create(null);
  let count = 0;
  for (const [rawKey, value] of params) {
    if (++count > MAX_PARAMS) throw new QueryError('The query string has too many parameters.');
    const path = splitKey(rawKey);
    if (path.length > MAX_DEPTH) throw new QueryError(`"${rawKey}" is nested too deeply.`);
    let node = root;
    for (let i = 0; i < path.length; i++) {
      const key = path[i];
      const last = i === path.length - 1;
      if (Array.isArray(node)) {
        const index = key === '' ? node.length : Number(key);
        if (!Number.isInteger(index) || index < 0 || index > MAX_INDEX) throw new QueryError(`Invalid index in "${rawKey}".`);
        if (last) node[index] = value;
        else node = node[index] ??= nextContainer(path[i + 1]);
      } else {
        if (key === '') throw new QueryError(`Invalid key "${rawKey}".`);
        if (last) {
          // Repeated keys (`sort=a&sort=b`) become a list.
          node[key] = key in node ? [].concat(node[key], value) : value;
        } else {
          const existing = node[key];
          if (existing === undefined || typeof existing === 'string') node[key] = nextContainer(path[i + 1]);
          node = node[key];
        }
      }
    }
  }
  return toPlain(root);
}

function nextContainer(nextKey) {
  return nextKey === '' || /^\d+$/.test(nextKey) ? [] : Object.create(null);
}

/** `a[b][0][]` → ['a', 'b', '0', '']. */
function splitKey(raw) {
  const first = raw.indexOf('[');
  const head = first === -1 ? raw : raw.slice(0, first);
  const parts = [head];
  if (first !== -1) {
    const re = /\[([^\[\]]*)\]/g;
    let m;
    let end = first;
    while ((m = re.exec(raw)) && m.index === end) {
      parts.push(m[1]);
      end = re.lastIndex;
    }
    if (end !== raw.length) throw new QueryError(`Invalid key "${raw}".`);
  }
  for (const p of parts) if (FORBIDDEN_KEYS.has(p)) throw new QueryError(`"${p}" is not allowed in the query string.`);
  return parts;
}

/** Null-prototype objects (safe while building) → ordinary objects; holes in arrays removed. */
function toPlain(node) {
  if (Array.isArray(node)) return node.filter((v) => v !== undefined).map(toPlain);
  if (node && typeof node === 'object') {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(node)) out[k] = toPlain(v);
    return out;
  }
  return node;
}

/**
 * Parse JSON from a query parameter (`?where={"slug":{"equals":"a"}}`), refusing prototype keys.
 * @param {string} text
 * @param {string} name
 */
export function parseJsonParam(text, name) {
  try {
    return JSON.parse(text, (k, v) => {
      if (FORBIDDEN_KEYS.has(k)) throw new QueryError(`"${k}" is not allowed.`);
      return v;
    });
  } catch (err) {
    if (err instanceof QueryError) throw err;
    throw new QueryError(`${name} is not valid JSON.`);
  }
}
