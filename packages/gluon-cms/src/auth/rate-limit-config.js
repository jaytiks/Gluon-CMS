import { isPlainObject } from '../utils/index.js';

export const RATE_LIMIT_DEFAULTS = {
  login: { max: 10, window: 60 },
  forgotPassword: { max: 5, window: 900 },
  resetPassword: { max: 10, window: 900 }
};

const OPTION_KEYS = ['store', 'unknownAddress', 'perNetwork', 'perAccount'];

/**
 * Check the `rateLimit` config and fill in defaults.
 *
 * - `store`: `'memory'` (default), `'database'` (a table in Gluon's database, shared by every
 *   server using it) or an object with `hit(key, windowSeconds) → Promise<number>`.
 * - `unknownAddress`: what to do when the client's address is unknown. `'shared'` (default)
 *   counts all such requests in one bucket; `'block'` refuses them.
 * - `perNetwork`: also limit each /24 (IPv4) or /64 (IPv6) network to `max × perNetwork`
 *   (default 5), or `false`.
 * - `perAccount`: also limit attempts per email address across all addresses (default true).
 *
 * @param {any} input @param {(where: string, message: string) => void} problem
 */
export function sanitizeRateLimit(input, problem) {
  const a = input ?? {};
  const defaults = () => ({
    ...RATE_LIMIT_DEFAULTS,
    store: 'memory',
    storeExplicit: false,
    unknownAddress: 'shared',
    perNetwork: 5,
    perAccount: true
  });
  if (!isPlainObject(a)) {
    problem('rateLimit', 'must be an object.');
    return defaults();
  }
  unknownKeys(a, [...Object.keys(RATE_LIMIT_DEFAULTS), ...OPTION_KEYS], problem);
  /** @type {Record<string, any>} */
  const out = defaults();
  for (const [key, def] of Object.entries(RATE_LIMIT_DEFAULTS)) {
    const v = a[key] === false ? false : { ...def, ...(a[key] ?? {}) };
    if (v && (!Number.isInteger(v.max) || v.max < 1 || !Number.isInteger(v.window) || v.window < 1)) {
      problem(`rateLimit.${key}`, 'must be false or { max, window } with whole numbers (window in seconds).');
    }
    out[key] = v;
  }

  if (a.store !== undefined && a.store !== null) {
    out.storeExplicit = true;
    if (a.store === 'memory' || a.store === 'database') out.store = a.store;
    else if (typeof a.store?.hit === 'function') out.store = a.store;
    else {
      problem(
        'rateLimit.store',
        'must be "memory", "database", or an object with a hit(key, windowSeconds) method returning the number of hits in the window.'
      );
    }
  }

  if (a.unknownAddress !== undefined) {
    if (a.unknownAddress === 'shared' || a.unknownAddress === 'block') out.unknownAddress = a.unknownAddress;
    else problem('rateLimit.unknownAddress', 'must be "shared" (one bucket for all requests without an address) or "block".');
  }

  if (a.perNetwork !== undefined) {
    if (a.perNetwork === false || (Number.isInteger(a.perNetwork) && a.perNetwork >= 1)) out.perNetwork = a.perNetwork;
    else problem('rateLimit.perNetwork', 'must be false or a whole number ≥ 1 (the network limit is max × perNetwork).');
  }

  if (a.perAccount !== undefined) {
    if (typeof a.perAccount === 'boolean') out.perAccount = a.perAccount;
    else problem('rateLimit.perAccount', 'must be true or false.');
  }
  return out;
}

/** @param {Record<string, any>} obj @param {string[]} allowed @param {(where: string, message: string) => void} problem */
function unknownKeys(obj, allowed, problem) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) problem('rateLimit', `unknown option "${k}".`);
  }
}
