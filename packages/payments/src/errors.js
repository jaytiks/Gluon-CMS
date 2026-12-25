import { GatewayError } from './gateways/http.js';

/** What may be said about an error in the log, and which errors are timeouts. */

/** How many causes are followed. */
const MAX_CAUSES = 5;

/** An error of this package. Its message is fixed text and ids, never payer data. */
export class PaymentsError extends Error {
  /** @param {string} code @param {string} message @param {ErrorOptions} [options] */
  constructor(code, message, options) {
    super(message, options);
    this.name = 'PaymentsError';
    this.code = code;
  }
}

/**
 * Whether the CMS itself refused something. Not by class: a built SvelteKit site has `gluon-cms`
 * in its bundle, while this package imports its own copy, so the classes differ.
 * @param {any} err
 */
export const isGluonError = (err) => err instanceof Error && Number.isInteger(/** @type {any} */ (err).status);

/** What `onPaid` threw, with its causes. @type {WeakSet<object>} */
const fromSite = new WeakSet();

/** An error, then its cause, and so on. @param {any} err @returns {any[]} */
function chain(err) {
  const out = [];
  for (let e = err; e instanceof Error && out.length < MAX_CAUSES && !out.includes(e); e = e.cause) out.push(e);
  return out;
}

/** Remember that `onPaid` threw this: whatever its class, its message can hold anything. @param {unknown} err */
export function markFromSite(err) {
  for (const e of chain(err)) fromSite.add(e);
}

/** Whether `onPaid` threw this. @param {unknown} err */
export const isFromSite = (err) => chain(err).some((e) => fromSite.has(e));

/** Whether the message is known to be free of payer data. @param {any} err */
const isSafe = (err) => err instanceof PaymentsError || (err instanceof GatewayError && !fromSite.has(err));

/** A name or code, unless it looks like something else. @param {unknown} v */
const word = (v) => ((typeof v === 'string' || typeof v === 'number') && /^[\w$.-]{1,60}$/.test(String(v)) ? String(v) : null);

/** The code or name that says most about an error, for one line of text. @param {any} err */
export const reasonOf = (err) =>
  err instanceof Error ? word(/** @type {any} */ (err.cause)?.code) ?? word(/** @type {any} */ (err).code) ?? word(err.name) ?? 'Error' : 'not an Error';

/** The names an error can have when its stack is made, before its class sets another. */
const BUILT_IN = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError'];
/** A frame with a real place: a file, or a builtin such as `JSON.parse (<anonymous>)`. */
const FRAME =
  /^\s+at (?:.*\((?:file:\/\/|node:|\/|[A-Za-z]:[\\/]).*:\d+:\d+\)|(?:async )?(?:file:\/\/|node:|\/|[A-Za-z]:[\\/]).*:\d+:\d+|(?:new [\w$]+|[\w$]+(?:\.[\w$]+)+) \(<anonymous>\))$/;
const MAX_FRAME = 1000;

/**
 * The stack frames without the message, which is the first lines of `stack` and can hold lines
 * that look like frames. If the message was changed after the stack was made, where the old one
 * ends is not known. So there are frames only if `stack` begins with the name and this message,
 * and a real frame follows at once.
 * @param {any} err
 */
function framesOf({ name, code, stack, message }) {
  if (typeof stack !== 'string' || typeof message !== 'string') return '';
  for (const title of [name, ...BUILT_IN]) {
    // Node puts the code of its own errors after the name, and leaves the colon out when there is no message.
    const headers = [`${title}: ${message}\n`, `${title} [${code}]: ${message}\n`, ...(message ? [] : [`${title}\n`])];
    for (const header of headers) {
      if (!stack.startsWith(header)) continue;
      const lines = stack.slice(header.length).split('\n');
      if (lines[0].length > MAX_FRAME || !FRAME.test(lines[0])) return '';
      return lines.filter((line) => /^\s+at \S/.test(line)).map((line) => `\n${line}`).join('');
    }
  }
  return '';
}

/**
 * An error for the log: name, code and stack frames, and the same of its causes. The message is
 * left out unless it is a gateway's or this package's own, since others can quote the payer.
 * @param {unknown} err
 * @returns {string}
 */
export function describeError(err) {
  const errors = chain(err);
  if (!errors.length) return 'not an Error';
  return errors
    .map((e) => {
      if (isSafe(e)) return `${e.name}: ${e.message}`;
      const code = word(e.code);
      return `${word(e.name) ?? 'Error'}${code ? ` (${code})` : ''}${framesOf(e)}`;
    })
    .join('\ncaused by ');
}

/**
 * Whether something did not answer in time: our own limit, or what mail and HTTP libraries report.
 * @param {unknown} err
 */
export const isTimeout = (err) =>
  chain(err).some(
    ({ name, code, message }) =>
      name === 'TimeoutError' ||
      code === 'ETIMEDOUT' ||
      code === 'ESOCKETTIMEDOUT' ||
      /^UND_ERR_\w+_TIMEOUT$/.test(code) ||
      // Nodemailer gives every socket error this code.
      (code === 'ESOCKET' && /ETIMEDOUT|time(d )?out/i.test(message))
  );
