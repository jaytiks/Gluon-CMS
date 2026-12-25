/**
 * Redaction for everything Gluon logs (console messages and the audit log). Secrets are replaced
 * by `[REDACTED]` before a value leaves the process:
 *
 * - object keys that name a secret (password, token, secret, API key, cookie, authorization,
 *   TOTP/MFA secrets, hashes, reset links…), at any depth;
 * - in strings: password reset links (`…/reset/<token>`), secret query parameters
 *   (`?token=…`), `Authorization` values (`Bearer …`, `… API-Key …`), Gluon API keys (`gk_…`),
 *   session cookies, JWTs, `password=…` pairs, and long random-looking runs of characters
 *   (tokens, hashes, keys);
 * - `Headers`, `Request` and `URL` objects, and `Error`s (message, stack and cause).
 *
 * Redaction is best effort and errs on the side of removing too much: it never throws, and it
 * never changes the value it is given (it returns a copy).
 */

export const REDACTED = '[REDACTED]';

/** Keys whose values are secrets, whatever they hold. */
const SECRET_KEY =
  /pass(word|wd|phrase)?$|^pwd$|secret|token|api[-_]?key|apikey|^key$|keyhash|authorization|^auth$|cookie|session(id)?$|totp|otp|mfa|recovery[-_]?codes?|credential|private[-_]?key|signature|hash$|^salt$|reset(url|link|token)?$/i;

/** Keys that look like secret keys but hold harmless values. */
const SAFE_KEY = /^(tokenExpiration|expiresAt|resetExpiresAt|sessionCount|passwordPolicy|lastUsedAt|apiKeyId|apiKeyName|apiKeys)$/i;

/** Query parameters whose values are secrets. */
const SECRET_PARAM =
  /^(token|access_token|refresh_token|id_token|code|key|api_key|apikey|secret|password|pass|pwd|signature|sig|session|otp|totp|reset)$/i;

const STRING_RULES = /** @type {Array<[RegExp, string | ((...m: string[]) => string)]>} */ ([
  // Password reset links: …/reset/<token>
  [/(\/reset\/)[^\s/?#"'<>]+/gi, `$1${REDACTED}`],
  // Authorization header values.
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REDACTED}`],
  [/\b([a-z][a-z0-9-]*\s+API-Key)\s+\S+/gi, `$1 ${REDACTED}`],
  // Gluon API keys.
  [/\bgk_[A-Za-z0-9_-]+/g, `gk_${REDACTED}`],
  // Session cookies (and any cookie whose name says it is a session or token).
  [/((?:__Host-|__Secure-)?[\w-]*(?:session|token|auth|sid)[\w-]*=)[^;\s,"']+/gi, `$1${REDACTED}`],
  // Secret query parameters.
  [
    /([?&])([A-Za-z_]+)=([^&#\s"'<>]*)/g,
    (/** @type {string} */ _m, sep, name, value) => `${sep}${name}=${SECRET_PARAM.test(name) && value ? REDACTED : value}`
  ],
  // key=value or key: value pairs that name a secret.
  [
    /\b((?:pass(?:word|wd|phrase)?|pwd|secret|token|api[-_]?key|totp[-_]?secret|otp|authorization|cookie)["']?\s*[=:]\s*["']?)([^\s"',;&]+)/gi,
    `$1${REDACTED}`
  ],
  // JWTs.
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, REDACTED],
  // scrypt / argon / bcrypt hashes.
  [/\$(?:scrypt|argon2(?:id|i|d)?|2[aby])\$[^\s"']+/g, REDACTED],
  // Long random-looking runs (tokens, HMACs, keys): 32+ characters of base64url or hex.
  [/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g, (/** @type {string} */ m) => (looksLikeToken(m) ? REDACTED : m)]
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A token rather than an id, a slug or a long word: all hex (32+ characters), or base64url-like
 * text that mixes upper case, lower case and digits with few separators. UUIDs (document ids)
 * are kept.
 * @param {string} s
 */
function looksLikeToken(s) {
  if (UUID.test(s)) return false;
  if (/^[0-9a-f]{32,}$/i.test(s)) return true;
  const separators = (s.match(/[-_]/g) ?? []).length;
  const bare = s.replace(/[-_]/g, '');
  return separators / s.length <= 0.2 && /[A-Z]/.test(bare) && /[a-z]/.test(bare) && /[0-9]/.test(bare);
}

/**
 * Remove secrets from a string.
 * @param {string} text
 * @returns {string}
 */
export function redactString(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const [re, replacement] of STRING_RULES) out = out.replace(re, /** @type {any} */ (replacement));
  return out;
}

/**
 * Remove secrets from a URL (path tokens and secret query parameters).
 * @param {string | URL} url
 */
export function redactUrl(url) {
  return redactString(String(url));
}

/**
 * Headers as a plain object, with credentials removed.
 * @param {Headers | Record<string, any> | null | undefined} headers
 */
export function redactHeaders(headers) {
  if (!headers) return {};
  /** @type {Record<string, any>} */
  const out = {};
  const entries = typeof (/** @type {any} */ (headers).entries) === 'function' && !(Array.isArray(headers))
    ? [.../** @type {any} */ (headers).entries()]
    : Object.entries(headers);
  for (const [k, v] of entries) {
    out[k] = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)$/i.test(k) ? REDACTED : redact(v);
  }
  return out;
}

/**
 * A copy of `value` with secrets removed. Handles strings, plain objects, arrays, Errors,
 * Headers, Request, URL, Map and Set; cycles and very deep values are cut short.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function redact(value) {
  try {
    return /** @type {T} */ (walk(value, 0, new WeakSet()));
  } catch {
    return /** @type {any} */ (REDACTED);
  }
}

const MAX_DEPTH = 10;

/** @param {any} value @param {number} depth @param {WeakSet<object>} seen @returns {any} */
function walk(value, depth, seen) {
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  if (depth > MAX_DEPTH) return '[Truncated]';
  seen.add(value);
  try {
    if (value instanceof Error) return redactError(value, depth, seen);
    if (typeof Headers !== 'undefined' && value instanceof Headers) return redactHeaders(value);
    if (typeof Request !== 'undefined' && value instanceof Request) {
      return { method: value.method, url: redactUrl(value.url), headers: redactHeaders(value.headers) };
    }
    if (value instanceof URL) return redactUrl(value);
    if (value instanceof Date) return value;
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return `[${value.constructor?.name ?? 'Binary'}]`;
    if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1, seen));
    if (value instanceof Map) {
      return new Map([...value].map(([k, v]) => [k, isSecretKey(k) ? REDACTED : walk(v, depth + 1, seen)]));
    }
    if (value instanceof Set) return new Set([...value].map((v) => walk(v, depth + 1, seen)));
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isSecretKey(k) && v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' ? REDACTED : walk(v, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/** @param {unknown} key */
function isSecretKey(key) {
  return typeof key === 'string' && SECRET_KEY.test(key) && !SAFE_KEY.test(key);
}

/**
 * An Error of the same class with message, stack and cause redacted; extra own properties are
 * kept (redacted), so `console.error` still shows a useful error.
 * @param {Error} err @param {number} depth @param {WeakSet<object>} seen
 */
function redactError(err, depth, seen) {
  const copy = Object.create(Object.getPrototypeOf(err));
  Object.defineProperty(copy, 'message', { value: redactString(err.message), writable: true, configurable: true });
  if (err.stack) Object.defineProperty(copy, 'stack', { value: redactString(err.stack), writable: true, configurable: true });
  if (err.name && !Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(err), 'name')) copy.name = err.name;
  if ('cause' in err && err.cause !== undefined) {
    Object.defineProperty(copy, 'cause', { value: walk(err.cause, depth + 1, seen), writable: true, configurable: true });
  }
  for (const [k, v] of Object.entries(err)) {
    if (k === 'message' || k === 'stack' || k === 'cause') continue;
    copy[k] = isSecretKey(k) && v ? REDACTED : walk(v, depth + 1, seen);
  }
  return copy;
}
