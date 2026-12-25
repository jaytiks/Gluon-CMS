/**
 * The session cookie. Over HTTPS it is `__Host-gluon_session`: the browser then insists on
 * `Secure`, `Path=/` and no `Domain`, so a subdomain cannot set or overwrite it. Over plain HTTP
 * (local development) the prefix is not allowed, so the name is `gluon_session`.
 * @param {URL} url
 */
export function sessionCookieName(url) {
  return url.protocol === 'https:' ? '__Host-gluon_session' : 'gluon_session';
}

/**
 * Options for the session cookie, shaped for SvelteKit's `cookies.set`.
 * @param {URL} url
 * @param {string | null} expiresAt  ISO time; null clears the cookie
 */
export function sessionCookieOptions(url, expiresAt) {
  const maxAge = expiresAt ? Math.max(0, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)) : 0;
  return { path: '/', httpOnly: true, sameSite: /** @type {const} */ ('lax'), secure: url.protocol === 'https:', maxAge };
}

/**
 * A `Set-Cookie` header value for the session cookie.
 * @param {URL} url
 * @param {string} value
 * @param {string | null} expiresAt
 */
export function sessionSetCookie(url, value, expiresAt) {
  const o = sessionCookieOptions(url, expiresAt);
  const parts = [`${sessionCookieName(url)}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${o.maxAge}`];
  if (o.secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * The live preview cookie: set by the admin panel while its preview panel is open, so pages
 * show that editor's drafts. Its value is an HMAC of the session id, so it only works together
 * with the session it was made for, and ends with it.
 * @param {URL} url
 */
export function previewCookieName(url) {
  return url.protocol === 'https:' ? '__Host-gluon_preview' : 'gluon_preview';
}

/** @param {URL} url @param {number} maxAge  seconds; 0 clears the cookie */
export function previewCookieOptions(url, maxAge) {
  return { path: '/', httpOnly: true, sameSite: /** @type {const} */ ('strict'), secure: url.protocol === 'https:', maxAge };
}

/**
 * Read one cookie from a `Cookie` header.
 * @param {string | null} header
 * @param {string} name
 */
export function readCookie(header, name) {
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    if (part.slice(0, i).trim() === name) {
      const value = part.slice(i + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * The pending two-factor sign-in (admin panel): set after a correct password, exchanged for a
 * session with a code. Not a session itself. `__Host-` over HTTPS, like the session cookie.
 * @param {URL} url
 */
export function mfaCookieName(url) {
  return url.protocol === 'https:' ? '__Host-gluon_mfa' : 'gluon_mfa';
}

/** @param {URL} url @param {string | null} expiresAt  ISO time; null clears the cookie */
export function mfaCookieOptions(url, expiresAt) {
  return { ...sessionCookieOptions(url, expiresAt), sameSite: /** @type {const} */ ('strict') };
}
