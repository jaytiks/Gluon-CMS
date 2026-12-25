/**
 * The admin panel's server side, for `src/routes/(cms)/admin/[...path]/+page.server.js`:
 *
 *   export { load, actions } from 'gluon-cms/sveltekit/admin';
 *
 * Needs `cms.handle` in src/hooks.server.js.
 */
export { load } from '../admin/load.js';
export { actions } from '../admin/actions.js';
