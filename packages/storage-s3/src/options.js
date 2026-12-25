import { S3StorageError } from './client.js';

/**
 * Check the options of `s3Storage`. Wrong types and unknown names throw at once; a missing bucket
 * or missing credentials do not, because SvelteKit builds without secrets (see `missing`).
 */

/**
 * @typedef {Object} S3Credentials
 * @property {string} accessKeyId
 * @property {string} secretAccessKey
 * @property {string} [sessionToken]
 * @property {Date | string} [expiration]  only from a function: asked again 5 minutes before it
 */

/**
 * @typedef {Object} S3StorageOptions
 * @property {string} [bucket]  required
 * @property {string} [region]  default 'us-east-1'; 'auto' for Cloudflare R2
 * @property {string} [endpoint]  origin of another provider; default Amazon S3
 * @property {S3Credentials | (() => Promise<S3Credentials>)} [credentials]  required
 * @property {string} [prefix]  folder in the bucket
 * @property {boolean} [forcePathStyle]  default true with `endpoint`, else false
 * @property {string} [publicURL]  base URL of a public bucket or CDN: files are then linked there,
 *   without access checks
 * @property {boolean} [publicURLIncludesPrefix]  default true
 * @property {boolean} [conditionalWrites]  default true; false for providers without `If-None-Match`
 * @property {number} [timeout]  ms to wait for an answer, per attempt; default 30000
 * @property {boolean} [allowInsecureHTTP]  allow an `http:` endpoint that is not on this machine
 */

const NAMES = [
  'bucket', 'region', 'endpoint', 'credentials', 'prefix', 'forcePathStyle', 'publicURL',
  'publicURLIncludesPrefix', 'conditionalWrites', 'timeout', 'allowInsecureHTTP'
];
const CREDENTIALS = ['accessKeyId', 'secretAccessKey', 'sessionToken'];

/** @param {string} message @returns {never} */
const fail = (message) => {
  throw new S3StorageError(message);
};

const absent = (value) => value === undefined || value === null || value === '';

/** @returns {any} */
function typed(options, name, type, fallback) {
  const value = options[name];
  if (value === undefined) return fallback;
  if (typeof value !== type) fail(`\`${name}\` must be a ${type}.`);
  return value;
}

/** A string option where empty (an unset environment variable) means not given. */
function text(options, name) {
  if (absent(options[name])) return '';
  return typed(options, name, 'string', '');
}

/** An http(s) URL without credentials, query or fragment. The value is never in the message. */
function parseURL(value, name) {
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(`\`${name}\` is not a URL.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') fail(`\`${name}\` must start with https:// or http://.`);
  if (url.username || url.password || url.search || url.hash) fail(`\`${name}\` must not have credentials, a query or a "#".`);
  return url;
}

const isLoopback = (host) => host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(\.\d+){3}$/.test(host);

/**
 * Keys and tokens go into a header or a signature: a space or line break is always a mistake.
 * @param {any} value @param {string} name
 */
export function checkSecret(value, name) {
  if (typeof value !== 'string') fail(`\`${name}\` must be a string.`);
  if (!/^[\x21-\x7e]*$/.test(value)) fail(`\`${name}\` has spaces, line breaks or other characters that cannot be in it.`);
}

/** @param {any} options */
export function readOptions(options = {}) {
  if (!options || typeof options !== 'object') fail('the options must be an object.');
  for (const name of Object.keys(options)) if (!NAMES.includes(name)) fail(`unknown option \`${name}\`.`);

  const bucket = text(options, 'bucket');
  if (bucket && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/.test(bucket)) fail('`bucket` must be the name of a bucket, without a path or URL.');

  const region = text(options, 'region') || 'us-east-1';
  if (!/^[A-Za-z0-9-]+$/.test(region)) fail('`region` must be a name such as "eu-west-1".');

  const allowInsecureHTTP = typed(options, 'allowInsecureHTTP', 'boolean', false);
  const endpointText = text(options, 'endpoint');
  const endpoint = parseURL(endpointText || `https://s3.${region}.amazonaws.com`, 'endpoint');
  if (endpoint.pathname !== '/') fail('`endpoint` must be an origin such as "https://host:port", without a path.');
  if (endpoint.protocol === 'http:' && !allowInsecureHTTP && !isLoopback(endpoint.hostname)) {
    fail('`endpoint` uses http:, which sends files unencrypted. Use https:, or set `allowInsecureHTTP: true` on a private network.');
  }

  const isIP = endpoint.hostname.startsWith('[') || /^\d+(\.\d+){3}$/.test(endpoint.hostname);
  let forcePathStyle = typed(options, 'forcePathStyle', 'boolean', undefined);
  if (forcePathStyle === undefined) {
    // A name with dots does not match the certificate of *.s3.<region>.amazonaws.com.
    forcePathStyle = Boolean(endpointText) || bucket.includes('.');
  }
  if (!forcePathStyle) {
    if (isIP) fail('`forcePathStyle: false` needs an `endpoint` with a host name, not an address.');
    if (bucket && !/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(bucket)) {
      fail('`bucket` cannot be part of a host name. Set `forcePathStyle: true`.');
    }
  }

  let prefix = text(options, 'prefix').replace(/^\/+|\/+$/g, '');
  // fetch would resolve "." and "..", and send another path than the one signed.
  if (prefix && prefix.split('/').some((part) => part === '' || part === '.' || part === '..' || /[\x00-\x1f\x7f]/.test(part))) {
    fail('`prefix` must be a folder such as "site-a" or "sites/a".');
  }
  if (prefix) prefix += '/';

  let publicBase = null;
  const publicText = text(options, 'publicURL');
  if (publicText) {
    const url = parseURL(publicText, 'publicURL');
    publicBase = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  }

  const timeout = typed(options, 'timeout', 'number', 30_000);
  if (!(timeout > 0 && timeout <= 2_147_483_647)) fail('`timeout` must be a number of milliseconds above 0.');

  const credentials = options.credentials;
  if (!absent(credentials) && typeof credentials !== 'function') {
    if (typeof credentials !== 'object') fail('`credentials` must be an object or an async function.');
    for (const [name, value] of Object.entries(credentials)) {
      if (!CREDENTIALS.includes(name)) fail(`unknown option \`credentials.${name}\`.`);
      if (!absent(value)) checkSecret(value, `credentials.${name}`);
    }
  }

  return {
    bucket,
    region,
    endpoint,
    forcePathStyle,
    prefix,
    publicBase,
    publicURLIncludesPrefix: typed(options, 'publicURLIncludesPrefix', 'boolean', true),
    conditionalWrites: typed(options, 'conditionalWrites', 'boolean', true),
    timeout,
    credentials: absent(credentials) ? null : credentials
  };
}

/**
 * The required settings that are not there. Credentials from a function are checked when it is
 * called.
 * @param {ReturnType<typeof readOptions>} config
 */
export function missing({ bucket, credentials }) {
  const names = bucket ? [] : ['bucket'];
  if (typeof credentials !== 'function') {
    for (const name of ['accessKeyId', 'secretAccessKey']) {
      if (!(/** @type {any} */ (credentials)?.[name])) names.push(`credentials.${name}`);
    }
  }
  return names;
}
