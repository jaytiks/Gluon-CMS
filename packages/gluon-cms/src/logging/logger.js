import { redact } from './redact.js';

/**
 * Gluon's own server log. Every message and value goes through `redact` first, so passwords,
 * reset links, session tokens, API keys and similar secrets never reach the console (or the log
 * collector reading it).
 *
 * Tests and hosts can send the output elsewhere with `setLogOutput` (any object with `info`,
 * `warn` and `error`, like `console`).
 */

/** @typedef {{ info: (...args: any[]) => void, warn: (...args: any[]) => void, error: (...args: any[]) => void, debug?: (...args: any[]) => void }} LogOutput */

/** @type {LogOutput} */
let output = console;

/**
 * Send Gluon's log somewhere other than `console`. Returns the previous output.
 * @param {LogOutput | null} next  null restores `console`
 * @returns {LogOutput}
 */
export function setLogOutput(next) {
  const previous = output;
  output = next ?? console;
  return previous;
}

/** @param {'info' | 'warn' | 'error' | 'debug'} level */
const emit = (level) => (/** @type {any[]} */ ...args) => {
  const safe = args.map((a) => redact(a));
  try {
    const fn = output[level] ?? output.info;
    fn.apply(output, safe);
  } catch {
    // Logging must never break the request.
  }
};

export const logger = {
  info: emit('info'),
  warn: emit('warn'),
  error: emit('error'),
  debug: emit('debug'),
  /**
   * Development only: print a message without redaction (the password reset link when no email
   * is configured). Refused, and redacted, when NODE_ENV is production.
   * @param {Record<string, string | undefined>} env
   * @param {...any} args
   */
  devUnredacted(env, ...args) {
    if (env?.NODE_ENV === 'production') return logger.warn(...args);
    try {
      output.info.apply(output, args);
    } catch {
      // ignore
    }
  }
};
