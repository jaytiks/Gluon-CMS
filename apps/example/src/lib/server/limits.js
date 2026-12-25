import { cms } from './cms.js';

/** Public writes: how many one address may make, and in how many seconds. */
const LIMITS = { messages: { max: 5, window: 600 }, customers: { max: 10, window: 3600 } };
/** Searches read the whole index, and Gluon does not limit them. Generous: results follow the typing. */
const SEARCHES = { max: 120, window: 60 };

/** The API path as Gluon reads it: empty segments are ignored and escapes decoded. @param {string} pathname */
function apiCollection(pathname) {
  const [api, collection, ...rest] = pathname.split('/').filter(Boolean);
  if (api !== 'api' || !collection || rest.length) return null;
  try {
    return decodeURIComponent(collection);
  } catch {
    return null;
  }
}

/** What a request counts towards. @param {import('@sveltejs/kit').RequestEvent} event */
function limitOf({ request, url, route }) {
  const collection = apiCollection(url.pathname);
  if (collection === 'search' || route.id === '/(site)/[[lang=lang]]/search') return { name: 'search', ...SEARCHES };
  if (request.method !== 'POST' || !collection || !Object.hasOwn(LIMITS, collection)) return null;
  return { name: collection, ...LIMITS[/** @type {keyof typeof LIMITS} */ (collection)] };
}

/**
 * Refuse a search, contact message or sign-up from an address that has sent too many. Counts are
 * kept in Gluon's rate limit store. Returns null when the request may go on.
 * @param {import('@sveltejs/kit').RequestEvent} event
 */
export async function refuseFlood(event) {
  const limit = limitOf(event);
  if (!limit) return null;
  const hits = await cms.rateLimiter.store.hit(`site:${limit.name}:${cms.clientAddress(event) ?? 'unknown'}`, limit.window);
  if (hits <= limit.max) return null;
  return Response.json({ errors: [{ message: 'Too many attempts. Wait a while and try again.' }] }, { status: 429, headers: { 'retry-after': String(limit.window) } });
}
