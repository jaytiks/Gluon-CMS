import { authenticate, bindToRequest } from './authenticate.js';
import { previewCookieName, readCookie, sessionCookieName, sessionCookieOptions } from './cookies.js';
import { previewToken } from './preview.js';
import { adminLanguageOf, localeDir, siteLocale } from './language.js';
import { eventClientAddress, runWithRequestContext } from '../audit/context.js';

/**
 * The SvelteKit `handle` hook (`cms.handle`). For every request it:
 * - signs in the user from the session cookie or API key (only when one is sent) and sets
 *   `event.locals.user`;
 * - sets `event.locals.cms`, a Local API that acts as that user;
 * - sets `event.locals.preview` while the user's admin panel shows a live preview, and then
 *   makes `locals.cms` read drafts the user may see (responses are then not cached and may only
 *   be framed by this site);
 * - sets `event.locals.locale`, the content locale of site pages (`/ar/...` → 'ar'), which
 *   `locals.cms` reads in by default;
 * - fills `%gluon.lang%` and `%gluon.dir%` in app.html: the admin interface language on admin
 *   pages, the content locale elsewhere;
 * - re-sends the session cookie when its expiry was extended;
 * - adds security headers to responses from the admin panel and the REST API;
 * - for pages `gluon start` renders again, notes which route answered.
 *
 * It has no import from `@sveltejs/kit`, so it can be tested with a plain object as `event`.
 * @param {any} cms
 */
export function createHandle(cms) {
  const { admin, api } = cms.config.routes;
  const under = (path, base) => path === base || path.startsWith(`${base.replace(/\/$/, '')}/`);

  /** @param {{ event: any, resolve: (event: any, opts?: any) => Promise<Response> }} input */
  return async function handle({ event, resolve }) {
    // Set only when `gluon start` renders a page again (see refresh/render.js). Visitors cannot set it.
    const marker = event.platform?.gluonRefresh;
    if (marker) {
      marker.routeId = event.route?.id ?? null;
      if (marker.only && !marker.only.has(marker.routeId)) return new Response(null, { status: 404 });
    }
    const auth = await authenticate(cms, event.request);
    const previewCookie = auth.session ? readCookie(event.request.headers.get('cookie'), previewCookieName(event.url)) : null;
    const preview = Boolean(previewCookie && previewCookie === previewToken(cms, auth.session.id));
    const path = event.url.pathname;
    const inAdmin = under(path, admin);
    const inApi = under(path, api);
    const locale = inAdmin || inApi ? null : siteLocale(cms, path);
    const lang = inAdmin ? adminLanguageOf(cms, event.request) : (locale ?? 'en');
    const dir = inAdmin ? (lang === 'ar' ? 'rtl' : 'ltr') : localeDir(cms, locale);
    event.locals.user = auth.user;
    event.locals.preview = preview;
    event.locals.locale = locale;
    event.locals.cms = bindToRequest(cms, auth, { preview, locale });
    event.locals.gluon = { cms, auth };
    if (auth.refreshed && auth.token) {
      event.cookies.set(sessionCookieName(event.url), auth.token, sessionCookieOptions(event.url, auth.session.expiresAt));
    }

    // Who and where, for the audit log of anything this request changes.
    const requestContext = {
      origin: /** @type {'admin' | 'rest' | 'local'} */ (inAdmin ? 'admin' : inApi ? 'rest' : 'local'),
      ip: cms.clientAddress ? cms.clientAddress(event) : eventClientAddress(event),
      userAgent: event.request.headers.get('user-agent'),
      auth
    };
    const response = await runWithRequestContext(requestContext, () =>
      resolve(event, {
        transformPageChunk: ({ html }) => html.replaceAll('%gluon.lang%', lang).replaceAll('%gluon.dir%', dir)
      })
    );
    if (preview && !inAdmin && !inApi) {
      try {
        response.headers.set('cache-control', 'private, no-store');
        if (!response.headers.has('content-security-policy')) response.headers.set('content-security-policy', "frame-ancestors 'self'");
      } catch {
        // immutable headers
      }
    }
    if (inAdmin || inApi) {
      try {
        response.headers.set('x-content-type-options', 'nosniff');
        response.headers.set('referrer-policy', 'same-origin');
        if (inAdmin) {
          response.headers.set('x-frame-options', 'DENY');
          response.headers.set('cross-origin-opener-policy', 'same-origin');
          // Not kept by the browser either: after signing out, "back" must not show the page.
          response.headers.set('cache-control', 'private, no-store');
          if (!response.headers.has('content-security-policy')) {
            response.headers.set('content-security-policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'");
          }
        }
      } catch {
        // Some responses (e.g. from fetch) have immutable headers; leave them as they are.
      }
    }
    return response;
  };
}
