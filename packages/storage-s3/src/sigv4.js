import { createHash, createHmac } from 'node:crypto';

/**
 * AWS Signature Version 4 for S3, in the `Authorization` header.
 * https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
 */

/** @param {string | Uint8Array} data */
export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** @param {string | Buffer} key @param {string} data */
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

/** Percent-encode everything but `A-Z a-z 0-9 - . _ ~`, as signatures need. @param {string} value */
export function encode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** An object key as a URL path: each segment encoded, the slashes kept. @param {string} path */
export const encodePath = (path) => path.split('/').map(encode).join('/');

/** Query parameters, encoded and sorted by encoded name. @param {Record<string, string>} params */
export function encodeQuery(params) {
  return sortPairs(Object.entries(params).map(([name, value]) => [encode(name), encode(value)]));
}

/** @param {string[][]} pairs encoded names and values */
function sortPairs(pairs) {
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return pairs
    .sort((a, b) => order(a[0], b[0]) || order(a[1], b[1]))
    .map((pair) => pair.join('='))
    .join('&');
}

/**
 * The headers of a signed request: the given ones, plus the date, the payload hash, the session
 * token and `authorization`. `host` is signed but not returned, as `fetch` sets it itself.
 *
 * @param {Object} request
 * @param {string} request.method
 * @param {URL} request.url  path and query already encoded with `encodePath` and `encodeQuery`
 * @param {Record<string, string>} [request.headers]  lowercase names; all of them are signed
 * @param {string} request.payloadHash  SHA-256 of the body, in hex
 * @param {{ accessKeyId: string, secretAccessKey: string, sessionToken?: string }} request.credentials
 * @param {string} request.region
 * @param {Date} [request.date]
 * @returns {Record<string, string>}
 */
export function sign({ method, url, headers = {}, payloadHash, credentials, region, date = new Date() }) {
  const time = date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = time.slice(0, 8);
  /** @type {Record<string, string>} */
  const out = { ...headers, 'x-amz-content-sha256': payloadHash, 'x-amz-date': time };
  if (credentials.sessionToken) out['x-amz-security-token'] = credentials.sessionToken;

  const signed = { ...out, host: url.host };
  const names = Object.keys(signed).sort();
  // S3 takes the path as it is sent: encoded once, not twice as other AWS services do.
  const query = url.search
    .slice(1)
    .split('&')
    .filter(Boolean)
    .map((part) => {
      const at = part.indexOf('=');
      return at < 0 ? [part, ''] : [part.slice(0, at), part.slice(at + 1)];
    });
  const canonical = [
    method,
    url.pathname,
    sortPairs(query),
    ...names.map((name) => `${name}:${String(signed[name]).trim().replace(/ {2,}/g, ' ')}`),
    '',
    names.join(';'),
    payloadHash
  ].join('\n');

  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', time, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), 's3'), 'aws4_request');
  out.authorization =
    `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, ` +
    `SignedHeaders=${names.join(';')}, Signature=${hmac(key, toSign).toString('hex')}`;
  return out;
}
