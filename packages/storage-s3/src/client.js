import { encodeQuery, sha256, sign } from './sigv4.js';
import { element } from './xml.js';

/** Signed requests to one bucket: time limit, retries and errors that are safe to log. */

const ATTEMPTS = 3;
/** Error answers and list pages are small: never read more than this. */
const MAX_ERROR_BYTES = 64 * 1024;
const MAX_LIST_BYTES = 16 * 1024 * 1024;
const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const RETRY_CODE = new Set(['RequestTimeout', 'SlowDown', 'ConditionalRequestConflict']);
const EMPTY_HASH = sha256('');

/** The message never has a key, a token or a header in it. */
export class S3StorageError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, s3Code?: string | null }} [details]
   */
  constructor(message, { status, s3Code } = {}) {
    super(`Gluon S3 storage: ${message}`);
    this.name = 'S3StorageError';
    this.status = status;
    this.s3Code = s3Code ?? undefined;
  }
}

/**
 * @typedef {Object} Answer
 * @property {number} status
 * @property {Headers} headers
 * @property {string | null} code  the S3 error code of an answer that is not 2xx
 * @property {string} text  the body of an answer that is not 2xx
 * @property {any} value  what `read` returned, for a 2xx answer
 * @property {number} attempt
 */

/**
 * Read a body as text, up to a limit, and let the connection go.
 * @param {Response} response @param {number} limit
 */
export async function readText(response, limit) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** Let go of a body nobody will read. @param {Response} response */
export async function discard(response) {
  await response.body?.cancel().catch(() => {});
}

/** @param {number} attempt */
const backoff = (attempt) => new Promise((done) => setTimeout(done, 100 * 2 ** (attempt - 1) * (0.5 + Math.random() / 2)));

/**
 * @param {Object} options
 * @param {string} options.region
 * @param {number} options.timeout
 * @param {() => Promise<{ accessKeyId: string, secretAccessKey: string, sessionToken?: string }>} options.credentials
 * @param {() => void} options.expired  the provider said that the credentials are no longer good
 */
export function createClient({ region, timeout, credentials, expired }) {
  /**
   * One request, repeated while the failure may pass. The time limit is for the answer to
   * start (and for `read`), never for a body that is handed on.
   *
   * @param {Object} request
   * @param {string} request.method
   * @param {string} request.url  without the query
   * @param {Record<string, string>} [request.query]
   * @param {Record<string, string>} [request.headers]
   * @param {Uint8Array} [request.body]
   * @param {(response: Response) => Promise<any>} [request.read]  takes over the body of a 2xx
   *   answer; without it the body is discarded
   * @returns {Promise<Answer>}  also for answers that are not 2xx
   */
  async function request({ method, url, query, headers = {}, body, read = discard }) {
    const target = new URL(query ? `${url}?${encodeQuery(query)}` : url);
    const payloadHash = body ? sha256(body) : EMPTY_HASH;
    for (let attempt = 1; ; attempt++) {
      const last = attempt >= ATTEMPTS;
      const keys = await credentials();
      const signed = sign({
        method,
        url: target,
        // Not signed: proxies change it. It keeps sizes and ranges those of the file itself.
        headers,
        payloadHash,
        credentials: keys,
        region
      });
      signed['accept-encoding'] = 'identity';

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        const response = await fetch(target, {
          method,
          headers: signed,
          body: /** @type {any} */ (body),
          redirect: 'manual',
          // Else fetch adds "cache-control: no-cache" to a conditional request, and S3 would store
          // it with the file.
          cache: 'force-cache',
          signal: controller.signal
        });
        const { status } = response;
        if (response.ok) {
          const value = await read(response);
          return { status, headers: response.headers, code: null, text: '', value, attempt };
        }
        // The status is enough to go on with, if the body of an error does not arrive.
        const text = await readText(response, MAX_ERROR_BYTES).catch(() => '');
        const code = safeCode(element(text, 'Code'));
        if (code === 'ExpiredToken' || code === 'InvalidAccessKeyId' || code === 'InvalidToken') expired();
        if (!last && (RETRY_STATUS.has(status) || RETRY_CODE.has(code ?? ''))) {
          await backoff(attempt);
          continue;
        }
        return { status, headers: response.headers, code, text, value: undefined, attempt };
      } catch (err) {
        if (err instanceof S3StorageError) throw err;
        if (!last) {
          await backoff(attempt);
          continue;
        }
        // What `fetch` throws can quote the address or a header, so only its code is passed on.
        const cause = /** @type {any} */ (err)?.cause?.code ?? /** @type {any} */ (err)?.code;
        throw new S3StorageError(
          controller.signal.aborted
            ? `the storage did not answer within ${timeout} ms.`
            : `the storage could not be reached${/^[A-Z][A-Z0-9_]+$/.test(cause) ? ` (${cause})` : ''}.`
        );
      } finally {
        clearTimeout(timer);
      }
    }
  }

  return { request, maxListBytes: MAX_LIST_BYTES };
}

/** @param {string | null} code @returns {string | null} only what can be an error code */
const safeCode = (code) => (code && /^[A-Za-z0-9.]{1,64}$/.test(code) ? code : null);

/**
 * The error for an answer that was not expected.
 * @param {string} action  what was being done, e.g. "storing a file"
 * @param {Answer} answer
 * @param {{ bucket: string }} options
 */
export function failure(action, { status, code, headers, text }, { bucket }) {
  const details = { status, s3Code: code };
  const answered = `${status}${code ? ` ${code}` : ''}`;
  if (code === 'NoSuchBucket') {
    return new S3StorageError(`the bucket "${bucket}" does not exist (${answered}). Check \`bucket\`, \`endpoint\` and \`region\`.`, details);
  }
  if ((status >= 300 && status < 400) || code === 'PermanentRedirect' || code === 'AuthorizationHeaderMalformed' ||
    // How HEAD, which has no body, says that the region is wrong.
    (status === 400 && !code && headers.has('x-amz-bucket-region'))) {
    const found = headers.get('x-amz-bucket-region') ?? element(text, 'Region');
    const region = found && /^[A-Za-z0-9-]{1,40}$/.test(found) ? found : null;
    return new S3StorageError(
      `${action} failed: the bucket "${bucket}" is served somewhere else (${answered}). ` +
        (region ? `Set \`region\` to "${region}".` : 'Check `region` and `endpoint`.'),
      details
    );
  }
  if (code === 'RequestTimeTooSkewed') {
    return new S3StorageError(`${action} failed (${answered}): the clock of this server is wrong.`, details);
  }
  if (code === 'SignatureDoesNotMatch') {
    return new S3StorageError(`${action} failed (${answered}): check \`credentials.secretAccessKey\`.`, details);
  }
  if (status === 403) {
    return new S3StorageError(
      `access denied while ${action} (${answered}). Check the credentials, and that they may read, write, ` +
        `delete and list in the bucket "${bucket}" (without the right to list, a missing file is also "access denied").`,
      details
    );
  }
  return new S3StorageError(`${action} failed: the storage answered ${answered}.`, details);
}
