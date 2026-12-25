/**
 * Run `fn`, and give up waiting for it after `ms`. What it started goes on, but its result is
 * ignored.
 * @template T
 * @param {() => T | Promise<T>} fn
 * @param {number} ms
 * @param {() => Error} timeoutError
 * @returns {Promise<T>}
 */
export async function withTimeLimit(fn, ms, timeoutError) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(timeoutError()), ms);
  });
  try {
    return await /** @type {Promise<T>} */ (Promise.race([fn(), timeout]));
  } finally {
    clearTimeout(timer);
  }
}
