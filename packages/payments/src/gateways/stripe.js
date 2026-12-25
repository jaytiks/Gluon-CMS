import { createHmac, timingSafeEqual } from 'node:crypto';
import { ConfigError } from 'gluon-cms';
import { amountText, decimalsOf } from '../currency.js';
import { GatewayError, WebhookRefused, gatewayFetch } from './http.js';

/**
 * Stripe, through Checkout: the payer pays on Stripe's page. It calls Stripe's HTTP API directly,
 * with a fixed API version, so a new version changes nothing here.
 */

const NAME = 'stripe';
const SESSIONS = 'https://api.stripe.com/v1/checkout/sessions';
const VERSION = '2026-12-16.endive';
/** The most that Stripe gives at once. */
const PAGE = 100;
/** How far a webhook's time may be from ours, in seconds. */
const TOLERANCE = 300;

/** The currencies Stripe takes; which of them, depends on the country of the account. */
const CURRENCIES = new Set(
  ('AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BHD BIF BMD BND BOB BRL BSD BWP BYN BZD CAD CDF CHF CLP CNY COP ' +
    'CRC CVE CZK DJF DKK DOP DZD EGP ETB EUR FJD FKP GBP GEL GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR ISK JMD JOD ' +
    'JPY KES KGS KHR KMF KRW KWD KYD KZT LAK LBP LKR LRD LSL MAD MDL MGA MKD MMK MNT MOP MUR MVR MWK MXN MYR MZN NAD NGN ' +
    'NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SEK SGD SHP SLE SOS SRD SZL THB TJS ' +
    'TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VND VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW').split(' ')
);

/**
 * How many of Stripe's units one ISO 4217 minor unit is, where that is not 1. Stripe takes ISK
 * and UGX with two decimals, which must be 00, and MGA without decimals.
 */
const UNITS = new Map([['ISK', 100], ['UGX', 100], ['MGA', 1 / 100]]);

/** What an amount must be a multiple of. MGA has two decimals in ISO 4217. */
const STEPS = new Map([['MGA', 100]]);

/** What `list` gives after a page without a payment of Gluon's: a sign of life, which is ignored. */
const NOTHING = Object.freeze({
  ref: '', paymentId: null, site: null, state: /** @type {const} */ ('open'), amount: 0, currency: '',
  refunded: 0, disputed: false, paidAt: null, paymentRef: null
});

/** The most characters of a product's name, so that a long description cannot stop a payment. */
const MAX_NAME = 250;

/** The languages of Stripe's page. */
const LOCALES = new Set(
  ('ar bg cs da de el en en-GB es es-419 et fi fil fr fr-CA he hr hu id it ja ko lt lv ms mt nb nl pl pt pt-BR ro ru sk sl ' +
    'sv th tr vi zh zh-HK zh-TW').split(' ')
);

/**
 * Take payments with Stripe.
 *
 *   stripe({ secretKey: env.STRIPE_SECRET_KEY, webhookSecret: env.STRIPE_WEBHOOK_SECRET })
 *
 * The webhook endpoint in Stripe needs these events: `checkout.session.completed`,
 * `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
 * `checkout.session.expired`, `charge.refunded`, `refund.updated`, `refund.failed`,
 * `charge.dispute.created`.
 * @param {{ secretKey: string, webhookSecret: string | string[], fetch?: typeof globalThis.fetch }} options
 *   secretKey: a secret or a restricted key, whose prefix says whether it is for tests;
 *   webhookSecret: of the webhook endpoint; both the old and the new one while it is replaced
 * @returns {import('./http.js').Gateway & Required<Pick<import('./http.js').Gateway, 'checkAmount' | 'whyNot' | 'list'>>}
 */
export function stripe({ secretKey, webhookSecret, fetch }) {
  const mode = modeOf(secretKey);
  const secrets = Array.isArray(webhookSecret) ? webhookSecret : [webhookSecret];
  if (!secrets.length || secrets.some((s) => typeof s !== 'string' || !s.trim())) {
    throw new ConfigError(['stripe.webhookSecret: must be the signing secret of the webhook endpoint, or an array of them.']);
  }

  /** @param {string} path @param {RequestInit & { headers?: Record<string, string> }} [init] */
  const request = (path, { headers, ...init } = {}) =>
    gatewayFetch(
      `${SESSIONS}${path}`,
      { ...init, headers: { authorization: `Bearer ${secretKey}`, 'stripe-version': VERSION, ...headers } },
      { name: NAME, fetch, explain }
    );

  return {
    name: NAME,
    mode,
    supports: (currency) => CURRENCIES.has(currency) && !hasThreeDecimals(currency),
    whyNot: (currency) => (hasThreeDecimals(currency) ? 'its documentation does not say how it counts amounts with three decimals.' : null),
    checkAmount,

    async createCheckout(checkout) {
      const problem = checkAmount(checkout.amount, checkout.currency);
      if (problem) throw new GatewayError(`${NAME} does not take this amount: ${problem}`);
      const { id, url } = await request('', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'idempotency-key': `gluon-${checkout.id}` },
        body: new URLSearchParams(fieldsOf(checkout)).toString()
      });
      // Not a fixed host: an account can have its own domain for this page.
      if (!id || !URL.canParse(url) || new URL(url).protocol !== 'https:') throw new GatewayError(`${NAME} gave no address to pay at.`);
      return { ref: id, url };
    },

    async fetch(ref) {
      const query = new URLSearchParams({ 'expand[]': 'payment_intent.latest_charge' });
      return snapshotOf(await request(`/${encodeURIComponent(ref)}?${query}`));
    },

    async readWebhook({ headers, rawBody }) {
      if (!isGenuine(headers.get('stripe-signature') ?? '', rawBody, secrets)) throw new WebhookRefused();
      const event = JSON.parse(new TextDecoder().decode(rawBody));
      const ref = event.livemode === (mode === 'live') ? refOf(event) : null;
      return { refs: ref ? [ref] : [] };
    },

    async *list({ from, to }) {
      // Stripe has whole seconds. Rounded up, these find the sessions made from `from` until `to`.
      const query = new URLSearchParams({
        'expand[]': 'data.payment_intent.latest_charge',
        'created[gte]': String(Math.ceil(from.getTime() / 1000)),
        'created[lt]': String(Math.ceil(to.getTime() / 1000)),
        limit: String(PAGE)
      });
      /** @type {unknown} */
      let unreadable;
      for (;;) {
        const answer = await request(`?${query}`);
        const data = answer?.data;
        if (!Array.isArray(data)) throw new GatewayError(`${NAME} answered without a list.`, { retryable: true });
        let gave = false;
        for (const session of data) {
          // The account can have other sessions too, such as those of subscriptions.
          if (!session.metadata?.gluon_payment) continue;
          let snapshot;
          try {
            snapshot = snapshotOf(session);
          } catch (err) {
            // The others can still be compared.
            unreadable ??= err;
            continue;
          }
          yield snapshot;
          gave = true;
        }
        if (!answer.has_more || !data.length) break;
        if (!gave) yield NOTHING;
        query.set('starting_after', data[data.length - 1].id);
      }
      if (unreadable) throw unreadable;
    }
  };
}

/** @param {unknown} key @returns {'live' | 'test'} */
function modeOf(key) {
  const mode = typeof key === 'string' ? key.match(/^[sr]k_(live|test)_[!-~]+$/)?.[1] : null;
  if (!mode) throw new ConfigError(['stripe.secretKey: must be a key that begins with sk_test_, rk_test_, sk_live_ or rk_live_.']);
  return /** @type {'live' | 'test'} */ (mode);
}

/**
 * Stripe lists BHD, JOD, KWD, OMR and TND, but its documentation has no rule for their amounts
 * (December 2026), and a wrong guess charges ten times too much. Before allowing one, confirm in
 * test mode that a `unit_amount` of 1000 is shown and charged as 1.000 and not as 10.00, that
 * `amount_total` and `amount_refunded` count the same way, and whether the last digit must be 0.
 * @param {string} currency
 */
const hasThreeDecimals = (currency) => decimalsOf(currency) === 3;

/** @param {number} amount @param {string} currency */
function checkAmount(amount, currency) {
  const step = STEPS.get(currency) ?? 1;
  return amount % step ? `Must be a multiple of ${amountText(step, currency)}.` : null;
}

/** An amount in ISO 4217 minor units, as Stripe counts it. @param {number} amount @param {string} currency */
const toStripe = (amount, currency) => Math.round(amount * (UNITS.get(currency) ?? 1));

/** The other way. Not rounded, so that a part of a unit is not taken for a whole one. @param {number} amount @param {string} currency */
const fromStripe = (amount, currency) => {
  const units = UNITS.get(currency) ?? 1;
  return units < 1 ? amount * Math.round(1 / units) : amount / units;
};

/**
 * The fields of a new session. They depend on nothing but the checkout, not even on the time,
 * because Stripe refuses a repeated request that differs from the first.
 * @param {import('./http.js').Checkout} checkout
 * @returns {Record<string, string>}
 */
function fieldsOf({ id, site, amount, currency, purpose, description, payer, locale, returnUrl, cancelUrl, expiresAt }) {
  const price = 'line_items[0][price_data]';
  return {
    mode: 'payment',
    'line_items[0][quantity]': '1',
    [`${price}[currency]`]: currency.toLowerCase(),
    [`${price}[unit_amount]`]: String(toStripe(amount, currency)),
    [`${price}[product_data][name]`]: shorten(description?.trim() || purpose?.trim() || 'Payment'),
    client_reference_id: id,
    ...(payer?.email ? { customer_email: payer.email } : {}),
    success_url: returnUrl,
    cancel_url: cancelUrl,
    // Between 30 minutes and 24 hours from now, says Stripe. `start` gives an hour.
    expires_at: String(Math.floor(Date.parse(expiresAt) / 1000)),
    locale: localeOf(locale),
    ...(purpose === 'donation' ? { submit_type: 'donate' } : {}),
    // Otherwise Stripe can offer the payer another currency, at a higher price.
    'adaptive_pricing[enabled]': 'false',
    'metadata[gluon_payment]': id,
    'metadata[gluon_site]': site,
    // Stripe copies these to the charge, so that its events say whose it is.
    'payment_intent_data[metadata][gluon_payment]': id,
    'payment_intent_data[metadata][gluon_site]': site
  };
}

/** By whole characters, since half of an emoji is not text. @param {string} text */
function shorten(text) {
  const characters = [...text];
  return characters.length > MAX_NAME ? `${characters.slice(0, MAX_NAME - 1).join('')}…` : text;
}

/** The language for Stripe's page: the full code, else the language alone, else the browser's. @param {string} [locale] */
function localeOf(locale) {
  try {
    const { baseName, language } = new Intl.Locale(locale ?? '');
    return [baseName, language].find((code) => LOCALES.has(code)) ?? 'auto';
  } catch {
    return 'auto';
  }
}

/**
 * A session in Gluon's words. Its payment intent and that one's latest charge must be expanded.
 * @param {any} session
 * @returns {import('../state.js').Snapshot}
 */
function snapshotOf(session) {
  const { id, metadata, amount_total: total, payment_intent: intent } = session;
  const currency = (session.currency ?? '').toUpperCase();
  const charge = intent?.latest_charge;
  const state = stateOf(session);
  // Without this, a refund that is known already would be taken back.
  if (state === 'paid' && !(Number.isInteger(charge?.amount_refunded) && charge.amount_refunded >= 0 && typeof charge.disputed === 'boolean')) {
    throw new GatewayError(
      `${NAME} did not say what was refunded or disputed. The likely cause is a restricted key that cannot read charges or payment intents.`,
      { retryable: true }
    );
  }
  const refunded = fromStripe(charge?.amount_refunded ?? 0, currency);
  if (!Number.isInteger(refunded)) throw new GatewayError(`${NAME} gave a refunded amount that is not a whole number of ${currency} units.`);
  return {
    ref: id,
    paymentId: metadata?.gluon_payment ?? null,
    site: metadata?.gluon_site ?? null,
    state,
    amount: fromStripe(total ?? 0, currency),
    currency,
    refunded,
    disputed: Boolean(charge?.disputed),
    // A session does not say when it was paid.
    paidAt: state === 'paid' && charge?.created ? new Date(charge.created * 1000).toISOString() : null,
    paymentRef: idOf(intent)
  };
}

/** @param {any} session @returns {import('../state.js').Snapshot['state']} */
function stateOf({ status, payment_status: payment, payment_intent: intent }) {
  if (payment === 'paid') return 'paid';
  if (status === 'expired') return 'expired';
  // The payer has finished, and then a bank payment that takes days has failed. While the session
  // is still open, the same status of the intent only means that a card was declined.
  if (status === 'complete' && payment === 'unpaid' && intent?.status === 'requires_payment_method') return 'failed';
  return 'open';
}

/** The id of a linked object, which Stripe gives as the id or as the object. @param {any} linked @returns {string | null} */
const idOf = (linked) => (typeof linked === 'string' ? linked : linked?.id ?? null);

/**
 * Which payment an event is about, or null if none of Gluon's can be.
 * @param {any} event
 * @returns {import('./http.js').WebhookRef | null}
 */
function refOf({ type, data }) {
  const object = data?.object;
  if (typeof type !== 'string' || !object) return null;
  const { gluon_payment: payment, gluon_site: name } = object.metadata ?? {};
  // Only what Gluon has marked can be a payment that is missing here.
  const marks = payment ? { paymentId: payment, ...(name ? { site: name } : {}) } : {};
  if (type.startsWith('checkout.session.')) return payment ? { ref: object.id, ...marks } : null;
  if (type === 'charge.refunded' || type.startsWith('refund.') || type.startsWith('charge.dispute.')) {
    const paymentRef = idOf(object.payment_intent);
    return paymentRef ? { paymentRef, ...marks } : null;
  }
  return null;
}

/**
 * Whether one of the secrets has signed this body, and not long ago. Only `v1` signatures count.
 * @param {string} header  such as `t=1798765432,v1=…,v1=…,v0=…`, with more entries in any order
 * @param {Uint8Array} rawBody
 * @param {string[]} secrets
 */
function isGenuine(header, rawBody, secrets) {
  const entries = header.split(',').map((entry) => entry.trim().split('='));
  const time = entries.find(([key]) => key === 't')?.[1] ?? '';
  if (!/^\d{1,12}$/.test(time)) return false;
  const given = entries.filter(([key]) => key === 'v1').map(([, value]) => Buffer.from(value ?? ''));
  const signed = secrets.some((secret) => {
    const expected = Buffer.from(createHmac('sha256', secret).update(`${time}.`).update(rawBody).digest('hex'));
    return given.some((signature) => signature.length === expected.length && timingSafeEqual(signature, expected));
  });
  return signed && Math.abs(Math.floor(Date.now() / 1000) - Number(time)) <= TOLERANCE;
}

/**
 * What the log may say of an error: Stripe's `type` and `code`, but not its `message`, which can
 * quote what was sent.
 * @param {number} status @param {any} body
 */
function explain(status, body) {
  const words = [body?.error?.type, body?.error?.code].filter((word) => typeof word === 'string' && /^[a-z0-9_]{1,60}$/.test(word));
  const refused = status === 401 || status === 403 ? ': it refused the key' : '';
  return `${words.length ? ` (${words.join(', ')})` : ''}${refused}`;
}
