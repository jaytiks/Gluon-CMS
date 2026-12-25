import { S3StorageError } from './client.js';
import { checkSecret } from './options.js';

/** Credentials are asked for again this long before they expire. */
const MARGIN_MS = 5 * 60_000;

/**
 * Fixed credentials, or those of a function: its answer is kept until 5 minutes before its
 * `expiration` (for good without one), and concurrent requests share one call.
 *
 * @param {any} source  an object, or an async function returning one
 * @param {number} timeout  ms to wait for the function
 */
export function credentialsProvider(source, timeout) {
  if (typeof source !== 'function') {
    return { get: async () => source, forget: () => {} };
  }
  /** @type {{ value: any, until: number } | null} */
  let cached = null;
  /** @type {Promise<any> | null} */
  let pending = null;

  async function load() {
    let timer;
    let result;
    try {
      result = await Promise.race([
        source(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Object.assign(new Error(), { name: 'TimeoutError' })), timeout);
        })
      ]);
    } catch (err) {
      // Its message is not passed on: it may quote a token.
      const name = String(/** @type {any} */ (err)?.name ?? 'Error');
      throw new S3StorageError(`the credentials function failed (${/^\w{1,60}$/.test(name) ? name : 'Error'}).`);
    } finally {
      clearTimeout(timer);
    }
    const { accessKeyId, secretAccessKey, sessionToken, expiration } = result ?? {};
    if (!accessKeyId || !secretAccessKey) {
      throw new S3StorageError('the credentials function returned no accessKeyId and secretAccessKey.');
    }
    checkSecret(accessKeyId, 'credentials.accessKeyId');
    checkSecret(secretAccessKey, 'credentials.secretAccessKey');
    if (sessionToken) checkSecret(sessionToken, 'credentials.sessionToken');
    let until = Infinity;
    if (expiration !== undefined && expiration !== null) {
      until = new Date(expiration).getTime() - MARGIN_MS;
      if (Number.isNaN(until)) throw new S3StorageError('the `expiration` of the credentials function is not a date.');
    }
    const value = { accessKeyId, secretAccessKey, sessionToken: sessionToken || undefined };
    cached = { value, until };
    return value;
  }

  return {
    async get() {
      if (cached && Date.now() < cached.until) return cached.value;
      pending ??= load().finally(() => {
        pending = null;
      });
      return pending;
    },
    forget() {
      cached = null;
    }
  };
}
