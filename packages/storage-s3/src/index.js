import { randomBytes } from 'node:crypto';
import { createClient, discard, failure, readText, S3StorageError } from './client.js';
import { credentialsProvider } from './credentials.js';
import { missing, readOptions } from './options.js';
import { encode, encodePath } from './sigv4.js';
import { parseList } from './xml.js';

/** @typedef {import('./options.js').S3StorageOptions} S3StorageOptions */
/** @typedef {import('./options.js').S3Credentials} S3Credentials */

/**
 * The adapter, in the shape of Gluon's `StorageAdapter`.
 * @typedef {Object} S3Storage
 * @property {'s3'} name
 * @property {string} [location]  the place, without secrets
 * @property {() => void} prepare  throws on missing settings; sends nothing
 * @property {(file: { key: string, body: Uint8Array, contentType: string, cacheControl?: string,
 *   contentDisposition?: string, overwrite?: boolean }) => Promise<void>} put
 * @property {(key: string, range?: { start: number, end: number }) => Promise<null | {
 *   body: ReadableStream<Uint8Array>, size: number, totalSize: number, etag: string | null,
 *   lastModified: Date | null }>} get
 * @property {(key: string) => Promise<null | { totalSize: number, etag: string | null,
 *   lastModified: Date | null }>} stat
 * @property {(key: string) => Promise<boolean>} has
 * @property {(key: string) => Promise<void>} delete  no error if missing
 * @property {(options?: { prefix?: string }) => AsyncIterable<{ key: string, size: number }>} list
 * @property {(key: string) => string} [publicURL]  only with the `publicURL` option
 */

// The same rule as the core's checkKey (which it does not export).
const KEY_RE = /^[a-z][a-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const validKey = (key) => typeof key === 'string' && KEY_RE.test(key) && !key.includes('..');

function checkKey(key) {
  if (!validKey(key)) throw new S3StorageError('invalid storage key.');
  return key;
}

/** @param {unknown} value @param {string} name */
function headerValue(value, name) {
  if (typeof value !== 'string' || !/^[\x20-\x7e]+$/.test(value)) {
    throw new S3StorageError(`\`${name}\` must be a line of plain ASCII text.`);
  }
  return value;
}

const taken = () => Object.assign(new S3StorageError('a file with this name already exists.'), { code: 'EEXIST' });

/** @returns {ReadableStream<Uint8Array>} */
const emptyStream = () => new ReadableStream({ start: (controller) => controller.close() });

/** @param {Headers} headers */
function fileInfo(headers) {
  const modified = new Date(headers.get('last-modified') ?? NaN);
  return { etag: headers.get('etag'), lastModified: Number.isNaN(modified.getTime()) ? null : modified };
}

/** @param {string | null} value @returns {number | null} */
const length = (value) => (value && /^\d+$/.test(value) ? Number(value) : null);

/**
 * Uploaded files in an S3-compatible bucket. The bucket can stay private: Gluon serves the files
 * and applies read access, unless `publicURL` is set.
 *
 * @param {S3StorageOptions} [options]
 * @returns {S3Storage}
 */
export function s3Storage(options = {}) {
  const config = readOptions(options);
  const { bucket, prefix, endpoint, publicBase, conditionalWrites } = config;
  const provider = credentialsProvider(config.credentials, config.timeout);
  const client = createClient({
    region: config.region,
    timeout: config.timeout,
    credentials: provider.get,
    expired: provider.forget
  });

  const bucketURL = config.forcePathStyle
    ? `${endpoint.origin}/${encode(bucket)}`
    : `${endpoint.protocol}//${bucket}.${endpoint.host}`;
  /** Keys being written without a condition, so that one process never writes one twice at once. */
  const writing = new Set();

  function prepare() {
    const names = missing(config);
    if (names.length) throw new S3StorageError(`missing ${names.join(', ')}.`);
  }

  const urlOf = (key) => `${bucketURL}/${encodePath(prefix + key)}`;
  const fail = (action, answer) => failure(action, answer, { bucket });

  /** HEAD: the answer has no body, so only the status tells what happened. */
  async function head(key) {
    const answer = await client.request({ method: 'HEAD', url: urlOf(key) });
    if (answer.status === 404) return null;
    if (answer.status !== 200) throw fail('looking up a file', answer);
    return answer.headers;
  }

  async function stat(key) {
    checkKey(key);
    prepare();
    const headers = await head(key);
    if (!headers) return null;
    const totalSize = length(headers.get('content-length'));
    if (totalSize === null) throw new S3StorageError('the storage did not say how large a file is.');
    return { totalSize, ...fileInfo(headers) };
  }

  async function write(key, body, headers, conditional) {
    const id = randomBytes(16).toString('hex');
    const answer = await client.request({
      method: 'PUT',
      url: urlOf(key),
      body,
      headers: { ...headers, 'x-amz-meta-gluon-put': id, ...(conditional ? { 'if-none-match': '*' } : {}) }
    });
    if (answer.status >= 200 && answer.status < 300) return;
    if (conditional && answer.status === 412) {
      // An earlier attempt may have stored the file, and only its answer was lost.
      if (answer.attempt > 1 && (await head(key))?.get('x-amz-meta-gluon-put') === id) return;
      throw taken();
    }
    if (conditional && (answer.status === 501 || answer.code === 'NotImplemented')) {
      throw new S3StorageError(
        'this provider does not support conditional writes (501 NotImplemented). Set `conditionalWrites: false`.',
        { status: answer.status, s3Code: answer.code }
      );
    }
    throw fail('storing a file', answer);
  }

  /**
   * @param {Object} file
   * @param {string} file.key
   * @param {Uint8Array} file.body
   * @param {string} file.contentType
   * @param {string} [file.cacheControl]  stored only with `publicURL`
   * @param {string} [file.contentDisposition]
   * @param {boolean} [file.overwrite]  replace a file of the same name
   */
  async function put({ key, body, contentType, cacheControl, contentDisposition, overwrite = false }) {
    checkKey(key);
    prepare();
    if (!(body instanceof Uint8Array)) throw new S3StorageError('`body` must be a Uint8Array.');
    /** @type {Record<string, string>} */
    const headers = { 'content-type': headerValue(contentType, 'contentType') };
    // Always stored, so that an SVG does not open as a page if the bucket is made public later.
    if (contentDisposition) headers['content-disposition'] = headerValue(contentDisposition, 'contentDisposition');
    // Without a public URL Gluon sends this itself, by the read access of the moment.
    if (publicBase && cacheControl) headers['cache-control'] = headerValue(cacheControl, 'cacheControl');
    if (overwrite || conditionalWrites) return write(key, body, headers, !overwrite);
    if (writing.has(key)) throw taken();
    writing.add(key);
    try {
      if (await head(key)) throw taken();
      await write(key, body, headers, false);
    } finally {
      writing.delete(key);
    }
  }

  /**
   * @param {string} key
   * @param {{ start: number, end: number }} [range]
   */
  async function get(key, range) {
    checkKey(key);
    prepare();
    const answer = await client.request({
      method: 'GET',
      url: urlOf(key),
      headers: range ? { range: `bytes=${range.start}-${range.end}` } : {},
      // The body is handed on as it arrives.
      read: async (response) => response
    });
    if (answer.status === 404 && answer.code === 'NoSuchKey') return null;
    if (answer.status === 416) {
      // S3 has no range of an empty object.
      const info = await stat(key);
      if (!info) return null;
      if (info.totalSize === 0) return { ...info, body: emptyStream(), size: 0 };
      throw new S3StorageError('the range asked for is outside the file.', { status: 416 });
    }
    const response = /** @type {Response} */ (answer.value);
    if (!response) throw fail('reading a file', answer);

    let size = length(answer.headers.get('content-length'));
    let totalSize = size;
    if (answer.status === 206) {
      const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(answer.headers.get('content-range') ?? '');
      size = match ? Number(match[2]) - Number(match[1]) + 1 : null;
      totalSize = match ? Number(match[3]) : null;
    }
    if (size === null || totalSize === null) {
      await discard(response);
      throw new S3StorageError('the storage did not say how large a file is.');
    }
    // A whole file for a part of it would be sent on with the wrong headers.
    if (range && answer.status !== 206 && totalSize > 0 && (range.start > 0 || range.end < totalSize - 1)) {
      await discard(response);
      throw new S3StorageError('the storage ignored the range of a request.', { status: answer.status });
    }
    return { body: response.body ?? emptyStream(), size, totalSize, ...fileInfo(answer.headers) };
  }

  async function has(key) {
    return (await stat(key)) !== null;
  }

  /** @param {string} key */
  async function remove(key) {
    checkKey(key);
    prepare();
    const answer = await client.request({ method: 'DELETE', url: urlOf(key) });
    const gone = answer.status === 404 && answer.code !== 'NoSuchBucket';
    if (!gone && !(answer.status >= 200 && answer.status < 300)) throw fail('deleting a file', answer);
  }

  /**
   * Every key that starts with `prefix`, without the folder of the bucket. Objects that are not
   * named like a Gluon file (folder markers, files of others) are left out.
   * @param {{ prefix?: string }} [options]
   * @returns {AsyncGenerator<{ key: string, size: number }, void, void>}
   */
  async function* list({ prefix: start = '' } = {}) {
    prepare();
    const full = prefix + start;
    let token = null;
    do {
      const answer = await client.request({
        method: 'GET',
        url: config.forcePathStyle ? bucketURL : `${bucketURL}/`,
        query: {
          'list-type': '2',
          ...(full ? { prefix: full } : {}),
          ...(token ? { 'continuation-token': token } : {})
        },
        read: (response) => readText(response, client.maxListBytes)
      });
      if (answer.value === undefined) throw fail('listing files', answer);
      const page = parseList(answer.value);
      if (!page || (page.truncated && (!page.token || page.token === token))) {
        throw new S3StorageError('the storage did not answer with a list of files.');
      }
      for (const { key, size } of page.objects) {
        if (!key.startsWith(full)) continue;
        const name = key.slice(prefix.length);
        if (validKey(name)) yield { key: name, size };
      }
      token = page.truncated ? page.token : null;
    } while (token);
  }

  /** @type {S3Storage} */
  const adapter = {
    name: 's3',
    /** The place, without secrets. */
    location: bucket ? `s3:${endpoint.origin}/${bucket}${prefix ? `/${prefix.slice(0, -1)}` : ''}` : undefined,
    prepare,
    put,
    get,
    stat,
    has,
    delete: remove,
    list
  };
  if (publicBase !== null) {
    adapter.publicURL = (key) => `${publicBase}/${encodePath((config.publicURLIncludesPrefix ? prefix : '') + key)}`;
  }
  return adapter;
}
