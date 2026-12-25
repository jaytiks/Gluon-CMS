import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Where an operation came from, for the audit log: the HTTP request around it (if any) and the
 * entry point. `cms.handle` and the REST handler set it; Local API calls made outside a request
 * (scripts, seeders, jobs) have none and are recorded with origin `local`.
 *
 * @typedef {Object} RequestContext
 * @property {'rest' | 'admin' | 'local' | 'cli'} origin
 * @property {string | null} ip
 * @property {string | null} userAgent
 * @property {import('../http/authenticate.js').RequestAuth | null} auth  who signed the request
 */

/** @type {AsyncLocalStorage<RequestContext>} */
const storage = new AsyncLocalStorage();

/**
 * Run `fn` with a request context. Values not given are inherited from the surrounding
 * context (a REST call inside `cms.handle` keeps the address the hook found).
 * @template T
 * @param {Partial<RequestContext>} ctx
 * @param {() => T} fn
 * @returns {T}
 */
export function runWithRequestContext(ctx, fn) {
  const parent = storage.getStore();
  /** @type {RequestContext} */
  const next = {
    origin: ctx.origin ?? parent?.origin ?? 'local',
    ip: ctx.ip ?? parent?.ip ?? null,
    userAgent: ctx.userAgent ?? parent?.userAgent ?? null,
    auth: ctx.auth ?? parent?.auth ?? null
  };
  return storage.run(next, fn);
}

/**
 * Run `fn` as Gluon's own work: not part of the request that happened to start it.
 * @template T @param {() => T} fn @returns {T}
 */
export function outsideRequest(fn) {
  return storage.exit(fn);
}

/** The current request context, or null outside a request. @returns {RequestContext | null} */
export function currentRequestContext() {
  return storage.getStore() ?? null;
}

/**
 * The visitor's address from a SvelteKit event, if the adapter can tell.
 * @param {any} event
 * @returns {string | null}
 */
export function eventClientAddress(event) {
  try {
    return typeof event?.getClientAddress === 'function' ? event.getClientAddress() : null;
  } catch {
    return null;
  }
}
