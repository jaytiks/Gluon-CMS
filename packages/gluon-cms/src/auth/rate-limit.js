import { createHash } from 'node:crypto';
import { networkOf, normalizeIP } from '../http/client-address.js';

/**
 * Rate limits for login and password reset.
 *
 * A store is any object with
 *
 *   hit(key: string, windowSeconds: number) → Promise<number>
 *
 * that records one hit for `key` and returns how many hits the key has had in the current
 * window, this one included. It must be atomic: two servers hitting the same key at once must
 * both be counted. Stores may also have `cleanup() → Promise<void>` to drop expired keys.
 * Gluon ships `memoryRateLimitStore` (one process) and a database store (`store: 'database'`,
 * shared by every server using the same database). See docs/auth.md for a Redis example.
 *
 * Each attempt is counted in up to three buckets, and is refused if any is over its limit:
 * - the client's address (`max`);
 * - its /24 (IPv4) or /64 (IPv6) network (`max × perNetwork`), so rotating through many
 *   addresses in one network does not reset the count;
 * - the email address being tried (`max`), so spreading attempts on one account over many
 *   addresses does not either.
 */

/**
 * A sliding-window rate limiter kept in memory. Fine for one server process.
 *
 * When more than `maxKeys` keys are tracked, expired keys go first, then keys with a single
 * hit (what a spray of made-up addresses produces), oldest first; keys being hammered are
 * evicted last. This keeps an attacker from flushing the counter they are being limited by.
 */
export function memoryRateLimitStore({ maxKeys = 10_000 } = {}) {
  /** Hits remembered per key: far above any limit, and it keeps a flood from filling the memory. */
  const maxHits = 10_000;
  /** @type {Map<string, { hits: number[], window: number }>} */
  const entries = new Map();

  /** @param {number} now */
  function evict(now) {
    const target = Math.floor(maxKeys * 0.9);
    for (const [k, e] of entries) {
      if (e.hits[e.hits.length - 1] <= now - e.window * 1000) entries.delete(k);
    }
    if (entries.size <= target) return;
    for (const [k, e] of entries) {
      if (e.hits.length <= 1) entries.delete(k);
      if (entries.size <= target) return;
    }
    for (const k of entries.keys()) {
      entries.delete(k);
      if (entries.size <= target) return;
    }
  }

  return {
    /**
     * Record a hit and return how many hits the key has in the window, this one included.
     * @param {string} key
     * @param {number} windowSeconds
     */
    async hit(key, windowSeconds) {
      const now = Date.now();
      const since = now - windowSeconds * 1000;
      const hits = entries.get(key)?.hits ?? [];
      const live = hits.findIndex((t) => t > since); // oldest first, so usually the first one
      if (live !== 0) hits.splice(0, live === -1 ? hits.length : live);
      hits.push(now);
      if (hits.length > maxHits) hits.shift();
      entries.delete(key); // re-insert so Map order is least recently used first
      entries.set(key, { hits, window: windowSeconds });
      if (entries.size > maxKeys) evict(now);
      return hits.length;
    },
    /** Drop keys whose window has passed. */
    async cleanup() {
      const now = Date.now();
      for (const [k, e] of entries) {
        if (e.hits[e.hits.length - 1] <= now - e.window * 1000) entries.delete(k);
      }
    },
    /** Number of keys tracked (for tests). */
    get size() {
      return entries.size;
    }
  };
}

/**
 * A store in Gluon's database (`rateLimit.store: 'database'`). The table is created by the
 * adapter; the store is reached once the database is open.
 * @param {() => Promise<any>} getAdapter
 */
export function databaseRateLimitStore(getAdapter) {
  const store = async () => {
    const adapter = await getAdapter();
    if (!adapter?.rateLimits) {
      throw new Error('Gluon: rateLimit.store is "database", but the database adapter has no rate limit table. Update @gluon-cms/db-sqlite or @gluon-cms/db-postgres and run your migrations.');
    }
    return adapter.rateLimits;
  };
  return {
    /** @param {string} key @param {number} windowSeconds */
    async hit(key, windowSeconds) {
      return (await store()).hit(key, windowSeconds);
    },
    async cleanup() {
      return (await store()).cleanup();
    }
  };
}

/** One-time warnings, per process. */
const warned = new Set();
/** @param {string} id @param {string} message */
function warnOnce(id, message) {
  if (warned.has(id)) return;
  warned.add(id);
  console.warn(message);
}

/**
 * @param {Record<string, any>} config  sanitized `rateLimit` config
 * @param {{ secret?: string | null, production?: boolean, adapterName?: string, getAdapter?: () => Promise<any> }} [context]
 */
export function createRateLimiter(config, context = {}) {
  /** @type {{ hit: (key: string, windowSeconds: number) => Promise<number>, cleanup?: () => Promise<void> }} */
  let store;
  if (config.store === 'database') {
    if (!context.getAdapter) throw new Error('Gluon: rateLimit.store "database" needs the CMS database.');
    store = databaseRateLimitStore(context.getAdapter);
  } else if (config.store && config.store !== 'memory') {
    store = config.store;
  } else {
    store = memoryRateLimitStore();
    if (context.production && context.adapterName === 'postgres' && !config.storeExplicit) {
      warnOnce(
        'memory-store',
        'Gluon: rate limits are counted in memory, per server process. With several servers, set rateLimit.store to "database" ' +
          '(or your own shared store), or set it to "memory" to silence this warning. See docs/deployment.md.'
      );
    }
  }

  /** Email addresses are hashed so stores (and their logs) never hold them in plain text. */
  const accountKey = (/** @type {string} */ email) =>
    createHash('sha256').update(`gluon-rate-limit\0${context.secret ?? ''}\0`).update(email.trim().toLowerCase()).digest('base64url').slice(0, 32);

  return {
    store,
    /**
     * @param {'login' | 'forgotPassword' | 'resetPassword'} action
     * @param {string | null | undefined} clientAddress
     * @param {{ account?: unknown }} [extra]  the email address being tried, when there is one
     * @returns {Promise<{ ok: true } | { ok: false, retryAfter: number }>}
     */
    async check(action, clientAddress, extra = {}) {
      const rule = config[action];
      if (!rule) return { ok: true };
      const refused = { ok: /** @type {false} */ (false), retryAfter: rule.window };

      const address = normalizeIP(clientAddress);
      /** @type {[string, number][]} */
      const buckets = [];
      if (address) {
        buckets.push([`${action}:ip:${address}`, rule.max]);
        const network = config.perNetwork ? networkOf(address) : null;
        if (network) buckets.push([`${action}:net:${network}`, rule.max * config.perNetwork]);
      } else {
        warnOnce(
          'unknown-address',
          `Gluon: a ${action} request had no usable client address, so it was ${config.unknownAddress === 'block' ? 'refused' : 'counted in one shared "unknown" rate limit bucket'}. ` +
            'Check trustedProxies and your adapter (adapter-node ADDRESS_HEADER/XFF_DEPTH). See docs/deployment.md#behind-a-reverse-proxy.'
        );
        if (config.unknownAddress === 'block') return refused;
        buckets.push([`${action}:ip:unknown`, rule.max]);
      }
      if (config.perAccount && typeof extra.account === 'string' && extra.account.trim()) {
        buckets.push([`${action}:account:${accountKey(extra.account)}`, rule.max]);
      }

      const counts = await Promise.all(buckets.map(([key]) => store.hit(key, rule.window)));
      return counts.some((n, i) => n > buckets[i][1]) ? refused : { ok: true };
    }
  };
}
