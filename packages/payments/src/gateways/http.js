import { withTimeLimit } from '../time-limit.js';

/** What every gateway adapter shares: its two errors, and requests with a time limit. */

/** For a whole call of an adapter, which can make several requests. */
const ADAPTER_MS = 30_000;

/**
 * One payment gateway.
 * @typedef {Object} Gateway
 * @property {string} name  used in the webhook address and stored on each payment
 * @property {'live' | 'test'} mode
 * @property {boolean} [testOnly]  takes no money: production refuses it
 * @property {(currency: string) => boolean} supports
 * @property {(currency: string) => string | null} [whyNot]
 *   why it does not take a currency, if there is more to say: the end of a sentence, for the payer
 *   and the log
 * @property {(amount: number, currency: string) => string | null} [checkAmount]
 *   what is wrong with an amount in a currency it takes, in words for the payer, or null. Asked
 *   before a payment is stored
 * @property {(checkout: Checkout) => Promise<{ ref: string, url: string }>} createCheckout
 *   safe to repeat with the same `id`, if the gateway allows it
 * @property {(ref: string) => Promise<import('../state.js').Snapshot>} fetch
 * @property {(webhook: { headers: Headers, rawBody: Uint8Array }) => Promise<{ refs: WebhookRef[] }>} readWebhook
 *   throws WebhookRefused if the webhook is not genuine
 * @property {(period: { from: Date, to: Date }) => AsyncIterable<import('../state.js').Snapshot>} [list]
 *   the payments made from `from` until `to`. It must give something at least every 30 seconds, or
 *   it is taken to hang: when it finds nothing for a while, such as in a whole page of payments that
 *   are not Gluon's, it gives a snapshot with `paymentId: null`, which is ignored
 */

/**
 * A payment that a webhook is about, by one of its two references.
 * @typedef {Object} WebhookRef
 * @property {string} [ref]  what `createCheckout` gave
 * @property {string} [paymentRef]  the `paymentRef` of its snapshot, if the webhook has no `ref`
 * @property {string} [paymentId]  Gluon's id, if the webhook has it: finds a payment whose
 *   reference is not known here yet
 * @property {string} [site]  the site's name, if the webhook has it. Sites can share an account, so
 *   without it a payment that is not in Gluon is ignored
 */

/**
 * @typedef {Object} Checkout
 * @property {string} id  Gluon's payment id, to be read back as `paymentId`
 * @property {string} site  the site's name, to be read back
 * @property {number} amount  in minor units
 * @property {string} currency
 * @property {string} [purpose]
 * @property {string} [description]
 * @property {{ name?: string, email?: string }} [payer]
 * @property {string} [locale]
 * @property {string} returnUrl
 * @property {string} cancelUrl
 * @property {string} expiresAt  ISO 8601
 */

/** The webhook does not come from the gateway. */
export class WebhookRefused extends Error {
  constructor(message = 'The webhook is not genuine.') {
    super(message);
    this.name = 'WebhookRefused';
  }
}

/** The gateway gave no usable answer. The message never has a key, an address or a body in it. */
export class GatewayError extends Error {
  /**
   * @param {string} message
   * @param {{ retryable?: boolean, notFound?: boolean }} [options]
   */
  constructor(message, { retryable = false, notFound = false } = {}) {
    super(message);
    this.name = 'GatewayError';
    /** The same request may succeed later. */
    this.retryable = retryable;
    /** The gateway has no such payment. */
    this.notFound = notFound;
  }
}

/**
 * Say that these gateways do not take a currency, and why.
 * @param {Iterable<Gateway>} gateways @param {string} currency
 */
export function notTaken(gateways, currency) {
  return [...gateways]
    .map((gateway) => {
      const why = gateway.whyNot?.(currency);
      return `${gateway.name} does not take ${currency}${why ? `: ${why}` : '.'}`;
    })
    .join(' ');
}

/**
 * Call an adapter, and give up if it never answers.
 * @template T
 * @param {Gateway} gateway
 * @param {() => Promise<T>} call
 * @returns {Promise<T>}
 */
export function askAdapter({ name }, call) {
  return withTimeLimit(call, ADAPTER_MS, () => new GatewayError(`${name} did not answer in time.`, { retryable: true }));
}

/**
 * Ask a gateway something and read its JSON answer.
 * @param {string | URL} url
 * @param {RequestInit} init
 * @param {{ name: string, timeout?: number, fetch?: typeof globalThis.fetch, explain?: (status: number, body: any) => string }} options
 *   name: the gateway's, for messages; timeout: in ms, for the whole answer; explain: what the
 *   message says after the status of an error, from its JSON body, or undefined if it has none. It
 *   must not quote what was sent
 * @returns {Promise<any>}
 */
export async function gatewayFetch(url, init, { name, timeout = 15_000, fetch = globalThis.fetch, explain = () => '' }) {
  const signal = AbortSignal.timeout(timeout);
  // What `fetch` throws can quote the address or a header, so it is not passed on.
  const unreachable = () =>
    new GatewayError(signal.aborted ? `${name} did not answer in time.` : `${name} could not be reached.`, { retryable: true });

  let response;
  let body;
  try {
    response = await fetch(url, { ...init, signal });
    body = await response.text();
  } catch {
    throw unreachable();
  }
  const { ok, status } = response;
  if (!ok) {
    throw new GatewayError(`${name} answered with status ${status}${explain(status, parse(body))}.`, {
      // 409: the same request is still going on, for one.
      retryable: status === 409 || status === 429 || status >= 500,
      notFound: status === 404
    });
  }
  const answer = parse(body);
  if (answer === undefined) throw new GatewayError(`${name} answered with something other than JSON.`, { retryable: true });
  return answer;
}

/** @param {string} body @returns {any} undefined if it is not JSON */
function parse(body) {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
