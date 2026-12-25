import { vi } from 'vitest';
import { definePayments, testGateway } from '../src/index.js';
import { makeCMS } from '../../gluon-cms/test/fixtures.js';

const HOUR = 3_600_000;

/**
 * A CMS with payments and one test gateway, on an empty test database.
 * @param {Record<string, any>} [over]  options for definePayments
 * @param {Record<string, any>} [config]  more of the CMS config; its collections are added
 * @param {typeof makeCMS} [make]  makes the CMS
 */
export async function makePayments(over = {}, { collections = [], ...config } = {}, make = makeCMS) {
  const gateway = testGateway();
  const payments = definePayments({ gateways: () => [gateway], currencies: { AED: {} }, ...over });
  const cms = await make({ collections: [...payments.collections, ...collections], ...config });
  const pay = payments.connect(cms, { worker: false });
  return { cms, payments, pay, ctx: pay.ctx, gateway, control: gateway.control };
}

/** What SvelteKit gives a page or an endpoint. `sent` holds the headers set so far. */
export function makeEvent({ url = 'https://example.com/donate', address = '192.0.2.1', params = {}, request } = {}) {
  /** @type {Record<string, string>} */
  const sent = {};
  return {
    url: new URL(url),
    params,
    request,
    sent,
    getClientAddress: () => address,
    setHeaders(headers) {
      for (const [key, value] of Object.entries(headers)) {
        if (key.toLowerCase() in sent) throw new Error(`"${key}" header is already set`);
        sent[key.toLowerCase()] = value;
      }
    }
  };
}

/** The input of `pay.start` for a donation of 250 AED. */
export const donation = (over = {}) => ({
  amount: 25000,
  currency: 'AED',
  purpose: 'donation',
  description: 'Donation',
  payer: { name: 'Mariam Haddad', email: 'mariam@example.com' },
  locale: 'en',
  returnPath: '/donate/thanks',
  event: makeEvent(),
  ...over
});

/** Start a payment. Also gives its reference at the gateway and the address the payer returns to. */
export async function startPayment({ pay, cms, gateway }, over) {
  const createCheckout = gateway.createCheckout;
  let returnUrl;
  gateway.createCheckout = (checkout) => {
    ({ returnUrl } = checkout);
    return createCheckout(checkout);
  };
  try {
    const { paymentId: id, redirectTo } = await pay.start(donation(over));
    return { id, redirectTo, returnUrl, ref: (await stored(cms, id)).gatewayRef };
  } finally {
    gateway.createCheckout = createCheckout;
  }
}

/** Deliver a webhook request to the site. */
export const deliver = ({ pay }, request, gateway = 'test') => pay.webhook(makeEvent({ params: { gateway }, request }));

/** A payment as `start` leaves it: saved, with its checkout made at the gateway. */
export async function pendingPayment({ cms, ctx, gateway }, over = {}) {
  const expiresAt = new Date(Date.now() + HOUR).toISOString();
  const data = {
    status: 'pending',
    amount: 25000,
    currency: 'AED',
    purpose: 'donation',
    payerName: 'Mariam Haddad',
    payerEmail: 'mariam@example.com',
    locale: 'en',
    site: ctx.options.site,
    gateway: gateway.name,
    mode: gateway.mode,
    returnTokenHash: 'token-hash',
    expiresAt,
    nextCheckAt: new Date().toISOString(),
    ...over
  };
  const { id } = await cms.create({ collection: 'payments', data, overrideAccess: true });
  const { ref } = await gateway.createCheckout({
    id,
    site: data.site,
    amount: data.amount,
    currency: data.currency,
    purpose: data.purpose,
    description: 'Donation',
    payer: { name: data.payerName, email: data.payerEmail },
    locale: data.locale,
    returnUrl: 'https://example.com/thanks',
    cancelUrl: 'https://example.com/donate',
    expiresAt
  });
  await cms.update({
    collection: 'payments',
    id,
    data: { gatewayRef: ref, gatewayKey: `${data.gateway}:${data.mode}:${ref}` },
    overrideAccess: true
  });
  return { id, ref };
}

/** The payment as stored, hidden fields included. */
export async function stored(cms, id) {
  const [doc] = await cms.adapter.findByIDs({ entity: cms.model.collections.get('payments'), ids: [id] });
  return doc;
}

/** What was recorded about a payment, oldest first. */
export async function eventsOf(cms, id) {
  const { docs } = await cms.find({
    collection: 'payment-events',
    where: { payment: { equals: id } },
    sort: 'createdAt',
    depth: 0,
    limit: 0,
    overrideAccess: true
  });
  return docs;
}

/**
 * Run `call` with a gateway method that never answers, and let 30 seconds pass on the clock.
 * Gives the error, and whether the call had ended a millisecond before that.
 */
export async function hang(gateway, method, call) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let settledBefore = false;
    const asked = new Promise((resolve) => {
      gateway[method] = () => {
        resolve();
        return new Promise(() => {});
      };
    });
    const result = call().then(() => null, (err) => err);
    result.then(() => (settledBefore = true));
    await asked;
    await vi.advanceTimersByTimeAsync(29_999);
    const before = settledBefore;
    await vi.advanceTimersByTimeAsync(1);
    return { error: await result, settledBefore: before };
  } finally {
    vi.useRealTimers();
  }
}
