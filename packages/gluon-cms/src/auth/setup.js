import { createHash, timingSafeEqual } from 'node:crypto';
import { Forbidden } from '../errors.js';
import { flagOn } from '../config/production.js';

/**
 * Who may create the first administrator on an empty database, over the web
 * (`POST /api/<users>/first-register` and the admin's "create the first account" screen).
 *
 * - `open`: anyone who arrives first. The default in development, so `pnpm dev` works as before.
 * - `token`: whoever knows `GLUON_SETUP_TOKEN` (set in the server's environment, used once).
 * - `locked`: nobody over the web. The default in production: create the account with
 *   `gluon create-admin` (or a script using the Local API) before the site is public.
 *
 * In production `GLUON_ALLOW_OPEN_FIRST_USER=true` restores `open`, for a deployment that is not
 * reachable by anyone else yet. A setup token always wins.
 *
 * @param {any} cms
 * @returns {'open' | 'token' | 'locked'}
 */
export function firstUserMode(cms) {
  const env = cms.env ?? {};
  if (env.GLUON_SETUP_TOKEN) return 'token';
  if (env.NODE_ENV !== 'production') return 'open';
  return flagOn(env.GLUON_ALLOW_OPEN_FIRST_USER) ? 'open' : 'locked';
}

export const FIRST_USER_LOCKED =
  'Creating the first account over the web is turned off in production. ' +
  'Run `npx gluon create-admin --email you@example.com` on the server, or set GLUON_SETUP_TOKEN and enter it here.';
export const SETUP_TOKEN_INVALID = 'The setup token is missing or incorrect.';

/** Compare two strings in constant time (hashing first, so different lengths leak nothing). */
export function sameSecret(expected, given) {
  if (typeof expected !== 'string' || typeof given !== 'string' || !expected || !given) return false;
  const a = createHash('sha256').update(expected).digest();
  const b = createHash('sha256').update(given).digest();
  return timingSafeEqual(a, b);
}

/**
 * Throw unless this request may create the first user over the web.
 * @param {any} cms
 * @param {unknown} setupToken  what the visitor supplied, if anything
 */
export function assertFirstUserAllowed(cms, setupToken) {
  const mode = firstUserMode(cms);
  if (mode === 'open') return;
  if (mode === 'locked') throw new Forbidden(FIRST_USER_LOCKED);
  if (!sameSecret(cms.env.GLUON_SETUP_TOKEN, typeof setupToken === 'string' ? setupToken.trim() : '')) {
    throw new Forbidden(SETUP_TOKEN_INVALID);
  }
}

/**
 * The values of the `roles` field that make a user an administrator: every option, as the first
 * user gets. `undefined` when the collection has no `roles` select field.
 * @param {any} entity  the auth collection's model entity
 */
export function allRoles(entity) {
  const roles = entity.config.fields.find((/** @type {any} */ f) => f.name === 'roles' && f.type === 'select');
  if (!roles) return undefined;
  return roles.hasMany ? roles.options.map((/** @type {any} */ o) => o.value) : roles.options[0].value;
}
