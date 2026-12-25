import { verifyApiKey, verifySession } from '../auth/operations.js';
import { readCookie, sessionCookieName } from './cookies.js';

/**
 * @typedef {Object} RequestAuth
 * @property {any} user                  the signed-in user, with `collection`, or null
 * @property {{ id: string, expiresAt: string } | null} session
 * @property {'cookie' | 'apiKey' | null} via
 * @property {string | null} token       the session token (to re-send the cookie when refreshed)
 * @property {boolean} refreshed         the session's expiry was extended
 * @property {boolean} invalidApiKey     an Authorization header was sent but did not match a key
 * @property {{ id: string, name: string } | null} [apiKey]  the API key used, when via is 'apiKey'
 */

/** @type {RequestAuth} */
const ANONYMOUS = Object.freeze({ user: null, session: null, via: null, token: null, refreshed: false, invalidApiKey: false });

/**
 * Work out who is making a request: an API key in `Authorization: <collection> API-Key <key>`,
 * otherwise the session cookie. Nothing is looked up when neither is present.
 * @param {any} cms
 * @param {Request} request
 * @returns {Promise<RequestAuth>}
 */
export async function authenticate(cms, request) {
  if (!cms.adapter.auth) return ANONYMOUS;
  const header = request.headers.get('authorization');
  if (header) {
    const m = /^([a-z][a-z0-9-]*) API-Key (\S+)$/.exec(header.trim());
    const found = m ? await verifyApiKey(cms, m[2]) : null;
    if (!found || found.user.collection !== m[1]) return { ...ANONYMOUS, invalidApiKey: true };
    return { ...ANONYMOUS, user: found.user, via: 'apiKey', apiKey: found.apiKey };
  }
  const url = new URL(request.url);
  const token = readCookie(request.headers.get('cookie'), sessionCookieName(url));
  if (!token) return ANONYMOUS;
  const result = await verifySession(cms, token);
  if (!result) return ANONYMOUS;
  return { user: result.user, session: result.session, via: 'cookie', token, refreshed: result.refreshed, invalidApiKey: false };
}

/**
 * A Local API that acts as the request's user by default (`locals.cms`). Passing `user`,
 * `overrideAccess` or `req` explicitly still works. In live preview (`preview`), reads return
 * drafts where the user may read them. Reads default to the page's content `locale`.
 * @param {any} cms
 * @param {RequestAuth} auth
 * @param {{ preview?: boolean, locale?: string | null }} [options]
 */
export function bindToRequest(cms, auth, { preview = false, locale = null } = {}) {
  const as = (fn) => (/** @type {any} */ args = {}) =>
    fn({ ...(args.req ? {} : { user: auth.user, session: auth.session }), ...args });
  const defaults = { ...(preview ? { preview: true } : {}), ...(locale ? { locale } : {}) };
  const read = (fn) => (/** @type {any} */ args = {}) => as(fn)(args.req ? args : { ...defaults, ...args });
  return {
    user: auth.user,
    preview,
    locale,
    find: read(cms.find),
    findByID: read(cms.findByID),
    search: read(cms.search),
    count: read(cms.count),
    create: as(cms.create),
    update: as(cms.update),
    delete: as(cms.delete),
    restore: as(cms.restore),
    findGlobal: read(cms.findGlobal),
    updateGlobal: as(cms.updateGlobal)
  };
}
