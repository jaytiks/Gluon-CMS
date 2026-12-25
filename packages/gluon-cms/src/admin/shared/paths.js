/**
 * Admin panel URLs. Pure functions shared by the server (`load`, actions) and the browser.
 */

/**
 * @typedef {(
 *   | { view: 'dashboard' }
 *   | { view: 'login' }
 *   | { view: 'mfa' }
 *   | { view: 'forgot' }
 *   | { view: 'reset', token: string }
 *   | { view: 'firstUser' }
 *   | { view: 'account' }
 *   | { view: 'mfaSetup' }
 *   | { view: 'search' }
 *   | { view: 'list', collection: string }
 *   | { view: 'trash', collection: string }
 *   | { view: 'edit', collection: string, id: string | null }
 *   | { view: 'global', global: string }
 *   | { view: 'versions', collection?: string, id?: string, global?: string }
 *   | { view: 'version', collection?: string, id?: string, global?: string, versionId: string }
 *   | { view: 'notFound' }
 * )} AdminRoute
 */

/** Views that work without signing in. */
export const PUBLIC_VIEWS = new Set(['login', 'mfa', 'forgot', 'reset', 'firstUser']);

/**
 * Turn the `[...path]` route parameter into a view.
 * @param {string} path  e.g. "collections/insights/123"
 * @returns {AdminRoute}
 */
export function parseAdminPath(path) {
  const s = (path ?? '').split('/').filter(Boolean);
  const [a, b, c, d, e] = s;
  if (s.length === 0) return { view: 'dashboard' };
  if (s.length === 1 && a === 'login') return { view: 'login' };
  if (s.length === 2 && a === 'login' && b === 'verify') return { view: 'mfa' };
  if (s.length === 1 && a === 'forgot-password') return { view: 'forgot' };
  if (s.length === 2 && a === 'reset') return { view: 'reset', token: b };
  if (s.length === 1 && a === 'create-first-user') return { view: 'firstUser' };
  if (s.length === 1 && a === 'account') return { view: 'account' };
  if (s.length === 1 && a === 'search') return { view: 'search' };
  if (s.length === 2 && a === 'account' && b === 'two-factor') return { view: 'mfaSetup' };
  if (a === 'collections' && b && s.length === 2) return { view: 'list', collection: b };
  // Like `create`, `trash` is never a document id.
  if (a === 'collections' && b && c === 'trash') {
    return s.length === 3 ? { view: 'trash', collection: b } : { view: 'notFound' };
  }
  if (a === 'collections' && b && c && s.length === 3) {
    return { view: 'edit', collection: b, id: c === 'create' ? null : c };
  }
  if (a === 'collections' && b && c && c !== 'create' && d === 'versions') {
    if (s.length === 4) return { view: 'versions', collection: b, id: c };
    if (s.length === 5) return { view: 'version', collection: b, id: c, versionId: e };
  }
  if (a === 'globals' && b && s.length === 2) return { view: 'global', global: b };
  if (a === 'globals' && b && c === 'versions') {
    if (s.length === 3) return { view: 'versions', global: b };
    if (s.length === 4) return { view: 'version', global: b, versionId: d };
  }
  return { view: 'notFound' };
}

/**
 * Build an admin URL.
 * @param {string} base  routes.admin, e.g. "/admin"
 * @param {...(string | null | undefined)} parts
 */
export function adminHref(base, ...parts) {
  const root = base.replace(/\/$/, '');
  const rest = parts.filter((p) => p !== null && p !== undefined && p !== '').map((p) => encodeURIComponent(String(p)));
  return rest.length ? `${root}/${rest.join('/')}` : root || '/';
}

/**
 * Where to go after signing in. Only paths inside the admin panel are accepted, so a crafted
 * link cannot send the user to another site (open redirect).
 * @param {unknown} target
 * @param {string} base
 * @param {{ allowPublic?: boolean }} [options]  allowPublic: the sign-in pages are allowed too
 *   (after choosing the interface language on one of them)
 */
export function safeRedirect(target, base, { allowPublic = false } = {}) {
  const root = base.replace(/\/$/, '') || '/';
  if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//') || target.includes('\\')) {
    return root;
  }
  let url;
  try {
    url = new URL(target, 'http://gluon.invalid');
  } catch {
    return root;
  }
  if (url.origin !== 'http://gluon.invalid') return root;
  const inside = url.pathname === root || url.pathname.startsWith(`${root}/`);
  if (!inside) return root;
  const last = url.pathname.slice(root.length);
  if (/^\/logout/.test(last)) return root;
  if (!allowPublic && /^\/(login|forgot-password|reset\/|create-first-user)/.test(last)) return root;
  return url.pathname + url.search;
}
