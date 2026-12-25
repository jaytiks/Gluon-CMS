// Addresses are kept decoded, as adapter-node keys its files.

/** `%25` is left encoded, and a malformed address is returned as is. @param {string} pathname */
export function decodePath(pathname) {
  try {
    return pathname.split('%25').map(decodeURI).join('%25');
  } catch {
    return pathname;
  }
}

/** The inverse of `decodePath`. @param {string} path */
export const encodePath = (path) => path.split('%').map(encodeURI).join('%');

/** The address of a page's `__data.json`. @param {string} path */
export const dataPath = (path) => (path.endsWith('.html') ? `${path}__data.json` : `${path.replace(/\/$/, '')}/__data.json`);

/** For log lines: a decoded address or a page's error message must not start a line of its own. @param {unknown} text */
export const printable = (text) => String(text).replace(/[\p{Cc}\u2028\u2029]/gu, encodeURIComponent);
