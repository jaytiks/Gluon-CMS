/**
 * REST API route handlers for SvelteKit. Mount them in `src/routes/api/[...path]/+server.js`:
 *
 *   export { GET, POST, PATCH, DELETE, OPTIONS } from 'gluon-cms/sveltekit/rest';
 *
 * They find the CMS through `event.locals.gluon`, which `cms.handle` sets in hooks.server.js.
 */

/** @param {any} event */
async function handler(event) {
  const gluon = event.locals?.gluon;
  if (!gluon) {
    throw new Error(
      'Gluon: event.locals.gluon is missing. Add cms.handle to src/hooks.server.js: export const handle = cms.handle;'
    );
  }
  // From trustedProxies when set (docs/deployment.md#behind-a-reverse-proxy); null when unknown,
  // and then rate limits count the request in a shared bucket.
  const clientAddress = gluon.cms.clientAddress(event);
  return gluon.cms.rest(event.request, { auth: gluon.auth, clientAddress });
}

export const GET = handler;
export const POST = handler;
export const PATCH = handler;
export const DELETE = handler;
export const OPTIONS = handler;
