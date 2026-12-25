import { randomBytes } from 'node:crypto';

/**
 * A UUIDv7: 48-bit millisecond timestamp followed by random bits. Sortable by creation time,
 * not guessable, and the same format on every database.
 * @returns {string}
 */
export function uuidv7() {
  const bytes = randomBytes(16);
  let ms = Date.now();
  // Strictly increasing within this process: same millisecond → bump a 12-bit sequence.
  if (ms <= uuidState.ms) {
    ms = uuidState.ms;
    uuidState.seq++;
    if (uuidState.seq > 0xfff) {
      ms++;
      uuidState.seq = 0;
    }
  } else {
    uuidState.seq = bytes[7] & 0x7ff;
  }
  uuidState.ms = ms;
  let ts = ms;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = ts & 0xff;
    ts = Math.floor(ts / 256);
  }
  bytes[6] = 0x70 | ((uuidState.seq >> 8) & 0x0f); // version 7 + high bits of sequence
  bytes[7] = uuidState.seq & 0xff;
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
const uuidState = { ms: 0, seq: 0 };

/**
 * `publishedAt` → `published_at`, `site-settings` → `site_settings`.
 * @param {string} name
 */
export function toSnakeCase(name) {
  return name
    .replace(/[-\s]+/g, '_')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/**
 * `insights` → `Insights`, `site-settings` → `Site settings`, `publishedAt` → `Published at`.
 * @param {string} name
 */
export function toLabel(name) {
  const words = toSnakeCase(name).split('_').filter(Boolean);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** @param {unknown} value @returns {value is Record<string, any>} */
export function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Deep clone of JSON-like data (plain objects, arrays, primitives, Dates as ISO strings).
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function cloneData(value) {
  if (Array.isArray(value)) return /** @type {any} */ (value.map(cloneData));
  if (value instanceof Date) return /** @type {any} */ (value.toISOString());
  if (isPlainObject(value)) {
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = cloneData(v);
    return /** @type {any} */ (out);
  }
  return value;
}

/** @param {unknown} value */
export function isEmpty(value) {
  return value === null || value === undefined || value === '';
}

/**
 * Run async hook-like functions in order, passing the previous result along.
 * @template T
 * @param {Array<(arg: any) => any>} fns
 * @param {T} initial
 * @param {(value: T) => object} buildArgs
 * @returns {Promise<T>}
 */
export async function runChain(fns, initial, buildArgs) {
  let value = initial;
  for (const fn of fns) {
    const result = await fn(buildArgs(value));
    if (result !== undefined) value = result;
  }
  return value;
}
