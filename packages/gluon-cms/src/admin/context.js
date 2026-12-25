import { fail } from '@sveltejs/kit';
import { FolderNotEmpty, Forbidden, GluonError, NotFound, Unauthorized, ValidationError } from '../errors.js';
import { sessionCookieName, sessionCookieOptions } from '../http/cookies.js';

/**
 * Helpers shared by the admin panel's `load` and form actions.
 */

/**
 * The CMS and the request's sign-in, set by `cms.handle`.
 * @param {any} event
 * @returns {{ cms: any, auth: import('../http/authenticate.js').RequestAuth }}
 */
export function gluonFrom(event) {
  const gluon = event.locals?.gluon;
  if (!gluon?.cms) {
    throw new Error('Gluon: add `export const handle = cms.handle;` to src/hooks.server.js before mounting the admin panel.');
  }
  return gluon;
}

/**
 * The signed-in user, if they belong to the admin user collection.
 * @param {any} cms
 * @param {import('../http/authenticate.js').RequestAuth} auth
 */
export function adminUser(cms, auth) {
  const user = auth.user;
  return user && user.collection === cms.config.admin.user ? user : null;
}

/** @param {any} event @param {string} token @param {string} expiresAt */
export function setSessionCookie(event, token, expiresAt) {
  event.cookies.set(sessionCookieName(event.url), token, sessionCookieOptions(event.url, expiresAt));
}

/** @param {any} event */
export function clearSessionCookie(event) {
  event.cookies.set(sessionCookieName(event.url), '', sessionCookieOptions(event.url, null));
}

/**
 * The visitor's address, using `trustedProxies` when the CMS is given.
 * @param {any} event @param {any} [cms]
 */
export function clientAddress(event, cms) {
  if (cms?.clientAddress) return cms.clientAddress(event);
  try {
    return event.getClientAddress();
  } catch {
    return null;
  }
}

/**
 * Form actions that rely on the session cookie must come from this site. SvelteKit checks this
 * too, but only in production builds; this check also runs in development.
 * @param {any} event
 */
export function checkOrigin(event) {
  const origin = event.request.headers.get('origin');
  if (origin && origin !== event.url.origin) throw new Forbidden('Cross-site request refused.');
  if (event.request.headers.get('sec-fetch-site') === 'cross-site') throw new Forbidden('Cross-site request refused.');
}

/**
 * Turn a Gluon error into a form action failure. Bugs and outages are re-thrown, so SvelteKit
 * logs them and shows its error page.
 * @param {unknown} err
 * @param {Record<string, any>} [extra]
 */
export function toFailure(err, extra = {}) {
  if (err instanceof ValidationError) {
    return fail(400, { ...extra, message: 'Please correct the errors below.', errors: err.errors });
  }
  if (err instanceof Unauthorized) return fail(401, { ...extra, message: err.message, signedOut: true });
  if (err instanceof Forbidden) return fail(403, { ...extra, message: err.message });
  if (err instanceof NotFound) return fail(404, { ...extra, message: err.message });
  if (err instanceof FolderNotEmpty) return fail(409, { ...extra, message: err.message, contents: err.contents });
  if (err instanceof GluonError && err.status < 500) return fail(err.status, { ...extra, message: err.message });
  throw err;
}

/**
 * The content locale from `?locale=` (or a form field), if it is one of the configured locales.
 * @param {any} cms
 * @param {string | null | undefined} requested
 */
export function contentLocale(cms, requested) {
  const loc = cms.config.localization;
  if (!loc) return undefined;
  return requested && loc.localeCodes.includes(requested) ? requested : loc.defaultLocale;
}
