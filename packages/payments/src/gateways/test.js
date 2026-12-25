import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { formatAmount } from '../currency.js';
import { GatewayError, WebhookRefused } from './http.js';

const NAME = 'test';
const SIGNATURE = 'x-test-signature';

/** @param {string} secret @param {string | Uint8Array} body */
const sign = (secret, body) => createHmac('sha256', secret).update(body).digest('hex');

const ENTITIES = /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' });
const escapeHtml = (/** @type {unknown} */ text) => String(text ?? '').replace(/[&<>"']/g, (c) => ENTITIES[c]);

/**
 * A gateway for development and automated tests. It takes no money, keeps its payments in memory
 * and forgets them when the server stops. Production refuses it.
 *
 * Serve its checkout page at `checkoutPath` with `handleCheckout`. Tests use `control` to do what
 * a payer, or the gateway's dashboard, would do.
 * @param {{ secret?: string, checkoutPath?: string }} [options]
 *   secret: signs the webhooks; a random one by default
 */
export function testGateway({ secret = randomBytes(32).toString('hex'), checkoutPath = '/payments/test' } = {}) {
  /** @type {Map<string, any>} */
  const payments = new Map();
  /** @type {Array<{ method: string, error: any }>} */
  const failures = [];
  const calls = { createCheckout: 0, fetch: 0, readWebhook: 0, list: 0 };

  const called = (/** @type {keyof typeof calls} */ method) => {
    calls[method]++;
    const i = failures.findIndex((f) => f.method === method);
    if (i >= 0) throw failures.splice(i, 1)[0].error;
  };
  const get = (/** @type {string} */ ref) => {
    const payment = payments.get(ref);
    if (!payment) throw new GatewayError(`${NAME} has no payment "${ref}".`, { notFound: true });
    return payment;
  };
  /** @returns {import('../state.js').Snapshot} */
  const snapshot = ({ ref, paymentId, site, state, amount, currency, refunded, disputed, paidAt, paymentRef }) => ({
    ref, paymentId, site, state, amount, currency, refunded, disputed, paidAt, paymentRef
  });

  const control = {
    /** The payer pays. `over` changes what the gateway reports, e.g. `{ amount: 1 }`. */
    pay(/** @type {string} */ ref, /** @type {Record<string, any>} */ over = {}) {
      const payment = get(ref);
      const paidAt = payment.paidAt ?? new Date().toISOString();
      Object.assign(payment, { state: 'paid', paidAt, paymentRef: `pay_${ref}` }, over);
    },
    fail(/** @type {string} */ ref) {
      get(ref).state = 'failed';
    },
    expire(/** @type {string} */ ref) {
      get(ref).state = 'expired';
    },
    /** `amount` is the total refunded so far; a smaller one than before is a refund that failed. */
    refund(/** @type {string} */ ref, /** @type {number} */ amount) {
      get(ref).refunded = amount;
    },
    dispute(/** @type {string} */ ref) {
      get(ref).disputed = true;
    },
    /** The next call of `method` throws `error`. */
    failNext(
      /** @type {keyof typeof calls} */ method,
      /** @type {any} */ error = new GatewayError(`${NAME} was told to fail.`, { retryable: true })
    ) {
      failures.push({ method, error });
    },
    /** The webhook this gateway would send, signed with `signedWith` if given. */
    webhookFor(/** @type {string} */ ref, signedWith = secret) {
      const body = JSON.stringify({ ref, paymentId: payments.get(ref)?.paymentId, site: payments.get(ref)?.site });
      return new Request(`https://example.com/payments/webhook/${NAME}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [SIGNATURE]: sign(signedWith, body) },
        body
      });
    },
    /** How often each method was called. */
    calls
  };

  return {
    name: NAME,
    mode: /** @type {'test'} */ ('test'),
    testOnly: true,
    supports: (/** @type {string} */ _currency) => true,

    /** @param {import('./http.js').Checkout} checkout */
    async createCheckout({ id, site, amount, currency, description, locale, returnUrl, cancelUrl }) {
      called('createCheckout');
      let payment = [...payments.values()].find((p) => p.checkoutId === id);
      if (!payment) {
        const ref = `test_${randomBytes(9).toString('hex')}`;
        const url = new URL(checkoutPath, returnUrl);
        url.searchParams.set('ref', ref);
        payment = {
          ref, checkoutId: id, paymentId: id, site, state: 'open', amount, currency, refunded: 0, disputed: false,
          paidAt: null, paymentRef: null, createdAt: Date.now(), url: url.href, description, locale, returnUrl, cancelUrl
        };
        payments.set(ref, payment);
      }
      return { ref: payment.ref, url: payment.url };
    },

    async fetch(/** @type {string} */ ref) {
      called('fetch');
      return snapshot(get(ref));
    },

    /** @param {{ headers: Headers, rawBody: Uint8Array }} webhook */
    async readWebhook({ headers, rawBody }) {
      called('readWebhook');
      const given = Buffer.from(headers.get(SIGNATURE) ?? '');
      const expected = Buffer.from(sign(secret, rawBody));
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new WebhookRefused();
      const { ref, paymentId, site } = JSON.parse(new TextDecoder().decode(rawBody));
      return { refs: [{ ref, paymentId, site }] };
    },

    /** @param {{ from: Date, to: Date }} period */
    async *list({ from, to }) {
      called('list');
      for (const payment of [...payments.values()]) {
        if (payment.createdAt >= from.getTime() && payment.createdAt < to.getTime()) yield snapshot(payment);
      }
    },

    /**
     * The checkout page, for GET and POST: `({ request }) => gateway.handleCheckout(request)`.
     * @param {Request} request
     */
    async handleCheckout(request) {
      const payment = payments.get(new URL(request.url).searchParams.get('ref') ?? '');
      if (!payment) return new Response('There is no such test payment.', { status: 404 });
      if (request.method !== 'POST') return checkoutPage(payment);

      const action = (await request.formData()).get('action');
      if (payment.state === 'open' && action === 'pay') control.pay(payment.ref);
      if (payment.state === 'open' && action === 'fail') control.fail(payment.ref);
      const location = action === 'cancel' ? payment.cancelUrl : payment.returnUrl;
      return new Response(null, { status: 303, headers: { location } });
    },

    control
  };
}

/** @param {any} payment */
function checkoutPage({ amount, currency, description, locale }) {
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Test payment</title>
<body style="font-family: system-ui; max-width: 24rem; margin: 4rem auto; padding: 0 1rem">
<h1>Test payment</h1>
<p>No money is taken.</p>
<p><bdi>${escapeHtml(description)}</bdi></p>
<p><strong><bdi>${escapeHtml(formatAmount(amount, currency, locale))}</bdi></strong></p>
<form method="post">
<button name="action" value="pay">Pay</button>
<button name="action" value="fail">Fail</button>
<button name="action" value="cancel">Cancel</button>
</form>
</body>
</html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
