import { createHmac } from 'node:crypto';
import { describe, it, test, expect, afterEach, vi } from 'vitest';
import { ConfigError, setLogOutput } from 'gluon-cms';
import { GatewayError, WebhookRefused } from '../src/index.js';
import { stripe } from '../src/gateways/stripe.js';
import { reconcile } from '../src/reconcile.js';
import { CHECKOUT_MS } from '../src/state.js';
import { testGatewayContract } from '../src/testing.js';
import { fakeStripe } from './fake-stripe.js';
import { deliver, donation, eventsOf, makePayments, stored } from './helpers.js';

const MINUTE = 60_000;

/** The adapter with a fake Stripe behind it. */
function setup({ key, secret, ...over } = /** @type {any} */ ({})) {
  const fake = fakeStripe({ key, secret });
  return { fake, control: fake.control, gateway: stripe({ secretKey: fake.key, webhookSecret: fake.secret, fetch: fake.fetch, ...over }) };
}
const checkout = (over = {}) => ({
  id: 'p1', site: 'default', amount: 25000, currency: 'AED', purpose: 'donation', description: 'Gift & more',
  payer: { name: 'Mariam Haddad', email: 'mariam@example.com' }, locale: 'ar-AE',
  returnUrl: 'https://example.com/thanks?payment=abc', cancelUrl: 'https://example.com/donate',
  expiresAt: new Date(Date.now() + CHECKOUT_MS).toISOString(), ...over
});
const errorOf = (promise) => promise.then(() => null, (err) => err);

afterEach(() => {
  vi.useRealTimers();
  setLogOutput(null);
});

testGatewayContract({ describe, it, expect }, async () => {
  const { fake, control, gateway } = setup();
  return {
    gateway,
    pay: control.pay,
    refund: control.refund,
    fail: control.fail,
    expire: control.expire,
    webhookFor: (ref, signedWith) => fake.webhook(fake.sessionEvent(ref), { signedWith })
  };
});

describe('the options', () => {
  test.each([['sk_test_a', 'test'], ['rk_test_a', 'test'], ['sk_live_a', 'live'], ['rk_live_a', 'live']])('%s is %s', (secretKey, mode) => {
    expect(stripe({ secretKey, webhookSecret: 'whsec_fake' })).toMatchObject({ name: 'stripe', mode });
  });

  test.each([undefined, '', 'pk_test_hidden', 'sk_hidden', 'sk_test_', 'sk_test_hidden\n', 'sk_org_live_hidden', 7])('refuses the key %j without showing it', (secretKey) => {
    const make = () => stripe(/** @type {any} */ ({ secretKey, webhookSecret: 'whsec_fake' }));
    expect(make).toThrow(ConfigError);
    expect(make).toThrow(/secretKey/);
    expect(make).not.toThrow(/hidden/);
  });

  test.each([undefined, '', '  ', [[]], [['whsec_hidden', '']], 7])('refuses the webhook secret %j without showing it', (webhookSecret) => {
    const make = () => stripe(/** @type {any} */ ({ secretKey: 'sk_test_fake', webhookSecret }));
    expect(make).toThrow(ConfigError);
    expect(make).toThrow(/webhookSecret/);
    expect(make).not.toThrow(/hidden/);
  });
});

describe('createCheckout', () => {
  test('sends exactly these fields', async () => {
    const { fake, gateway } = setup();
    const input = checkout();
    const made = await gateway.createCheckout(input);
    expect(made).toEqual({ ref: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/1' });
    const [{ method, url, headers, form }] = fake.requests;
    expect([method, url.href]).toEqual(['POST', 'https://api.stripe.com/v1/checkout/sessions']);
    expect(Object.fromEntries(headers)).toEqual({
      authorization: 'Bearer sk_test_fake',
      'content-type': 'application/x-www-form-urlencoded',
      'idempotency-key': 'gluon-p1',
      'stripe-version': '2026-12-16.endive'
    });
    expect(form).toEqual({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'aed',
      'line_items[0][price_data][unit_amount]': '25000',
      'line_items[0][price_data][product_data][name]': 'Gift & more',
      client_reference_id: 'p1',
      customer_email: 'mariam@example.com',
      success_url: 'https://example.com/thanks?payment=abc',
      cancel_url: 'https://example.com/donate',
      expires_at: String(Math.floor(Date.parse(input.expiresAt) / 1000)),
      locale: 'ar',
      submit_type: 'donate',
      'adaptive_pricing[enabled]': 'false',
      'metadata[gluon_payment]': 'p1',
      'metadata[gluon_site]': 'default',
      'payment_intent_data[metadata][gluon_payment]': 'p1',
      'payment_intent_data[metadata][gluon_site]': 'default'
    });
  });

  test('shortens a long description to 250 whole characters', async () => {
    const { fake, gateway } = setup();
    const name = async (description) => {
      await gateway.createCheckout(checkout({ id: `p${fake.requests.length}`, description }));
      return fake.requests.at(-1).form['line_items[0][price_data][product_data][name]'];
    };
    expect(await name('x'.repeat(250))).toBe('x'.repeat(250));
    expect(await name('x'.repeat(251))).toBe(`${'x'.repeat(249)}…`);
    expect(await name('😀'.repeat(250))).toBe('😀'.repeat(250));
    expect(await name(`x${'😀'.repeat(250)}`)).toBe(`x${'😀'.repeat(248)}…`);
  });

  test('without a description, a payer or a donation', async () => {
    const { fake, gateway } = setup();
    await gateway.createCheckout(checkout({ purpose: 'ticket', description: undefined, payer: undefined }));
    const [{ form }] = fake.requests;
    expect(form['line_items[0][price_data][product_data][name]']).toBe('ticket');
    expect(form).not.toHaveProperty('submit_type');
    expect(form).not.toHaveProperty('customer_email');
  });

  test('a later retry sends the same fields', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { fake, gateway } = setup();
    const input = checkout();
    const first = await gateway.createCheckout(input);
    vi.setSystemTime(Date.now() + 5 * MINUTE);
    expect(await gateway.createCheckout(input)).toEqual(first);
    expect(fake.requests[1].form).toEqual(fake.requests[0].form);
    expect(fake.sessions).toHaveLength(1);
  });

  test("the time a checkout lasts is inside Stripe's limits, also when the clocks differ by a minute", () => {
    expect(CHECKOUT_MS - MINUTE).toBeGreaterThan(30 * MINUTE);
    expect(CHECKOUT_MS + MINUTE).toBeLessThan(24 * 60 * MINUTE);
  });

  test.each([
    ['en', 'en'], ['en-GB', 'en-GB'], ['en-gb', 'en-GB'], ['en-AE', 'en'], ['ar', 'ar'], ['pt-BR', 'pt-BR'], ['zh-TW', 'zh-TW'],
    ['ur', 'auto'], ['ur-PK', 'auto'], ['not a locale', 'auto'], [undefined, 'auto']
  ])('the locale %s is sent as %s', async (locale, sent) => {
    const { fake, gateway } = setup();
    await gateway.createCheckout(checkout({ locale }));
    expect(fake.requests[0].form.locale).toBe(sent);
  });

  test('takes the address of an own checkout domain, but only an https one', async () => {
    const { control, gateway } = setup();
    control.answerNext(() => Response.json({ id: 'cs_1', url: 'https://pay.example.org/c/pay/1' }));
    expect(await gateway.createCheckout(checkout())).toEqual({ ref: 'cs_1', url: 'https://pay.example.org/c/pay/1' });
    for (const url of ['http://checkout.stripe.com/1', 'javascript:alert(1)', 'pay', null, undefined]) {
      control.answerNext(() => Response.json({ id: 'cs_1', url }));
      expect(await errorOf(gateway.createCheckout(checkout()))).toBeInstanceOf(GatewayError);
    }
  });
});

describe('amounts', () => {
  test.each([
    ['AED', 25000, 25000], ['JPY', 500, 500],
    // Zero decimals in ISO 4217, two at Stripe.
    ['ISK', 500, 50000], ['UGX', 500, 50000],
    // Two decimals in ISO 4217, none at Stripe.
    ['MGA', 500000, 5000]
  ])('%s %i is %i at Stripe, there and back', async (currency, amount, atStripe) => {
    const { fake, control, gateway } = setup();
    expect(gateway.supports(currency)).toBe(true);
    expect(gateway.checkAmount(amount, currency)).toBe(null);
    const { ref } = await gateway.createCheckout(checkout({ amount, currency }));
    expect(fake.requests[0].form['line_items[0][price_data][unit_amount]']).toBe(String(atStripe));
    control.pay(ref);
    control.refund(ref, atStripe);
    expect(await gateway.fetch(ref)).toMatchObject({ amount, currency, refunded: amount });
  });

  test.each([['MGA', 1050, '1.00 MGA']])('refuses %s %i', async (currency, amount, step) => {
    const { fake, gateway } = setup();
    expect(gateway.checkAmount(amount, currency)).toContain(step);
    expect(await errorOf(gateway.createCheckout(checkout({ amount, currency })))).toMatchObject({ name: 'GatewayError', retryable: false });
    expect(fake.requests).toEqual([]);
  });

  test('takes only currencies that Stripe takes', () => {
    const { gateway } = setup();
    for (const currency of ['IRR', 'aed', '']) expect(gateway.supports(currency)).toBe(false);
  });

  test('takes no currency with three decimals, and says why', () => {
    const { gateway } = setup();
    for (const currency of ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']) {
      expect(gateway.supports(currency)).toBe(false);
      expect(gateway.whyNot(currency)).toContain('three decimals');
    }
    expect(gateway.whyNot('IRR')).toBe(null);
  });

  test.each([['ISK', 50050], ['UGX', 1], ['AED', 1.5], ['AED', -1]])('a refund of %s %d at Stripe is an error, not dropped', async (currency, refunded) => {
    const { control, gateway } = setup();
    const { ref } = await gateway.createCheckout(checkout({ amount: 1000, currency }));
    control.pay(ref);
    control.refund(ref, refunded);
    expect(await errorOf(gateway.fetch(ref))).toBeInstanceOf(GatewayError);
  });

  test("come from the session's own fields, never from our metadata", async () => {
    const { control, gateway } = setup();
    const { ref } = await gateway.createCheckout(checkout());
    control.pay(ref);
    Object.assign(control.get(ref), { amount_total: 1, currency: 'usd' });
    Object.assign(control.get(ref).metadata, { amount: '25000', currency: 'aed' });
    expect(await gateway.fetch(ref)).toMatchObject({ amount: 1, currency: 'USD' });
  });
});

describe('fetch', () => {
  test('asks for the payment and its charge in one request', async () => {
    const { fake, control, gateway } = setup();
    const { ref } = await gateway.createCheckout(checkout());
    control.pay(ref);
    const snapshot = await gateway.fetch(ref);
    const { method, url, headers } = fake.requests[1];
    expect([method, decodeURIComponent(url.href)]).toEqual([
      'GET', 'https://api.stripe.com/v1/checkout/sessions/cs_test_1?expand[]=payment_intent.latest_charge'
    ]);
    expect(headers.get('stripe-version')).toBe('2026-12-16.endive');
    expect(headers.has('idempotency-key')).toBe(false);
    const { created } = control.get(ref).payment_intent.latest_charge;
    expect(snapshot).toEqual({
      ref, paymentId: 'p1', site: 'default', state: 'paid', amount: 25000, currency: 'AED', refunded: 0, disputed: false,
      paidAt: new Date(created * 1000).toISOString(), paymentRef: 'pi_cs_test_1'
    });
  });

  test.each([
    ['open', 'unpaid', null, 'open'],
    // A card was declined, and the payer can try another.
    ['open', 'unpaid', 'requires_payment_method', 'open'],
    ['complete', 'paid', 'succeeded', 'paid'],
    ['complete', 'unpaid', 'processing', 'open'],
    ['complete', 'unpaid', 'requires_payment_method', 'failed'],
    ['complete', 'no_payment_required', null, 'open'],
    ['expired', 'unpaid', null, 'expired'],
    ['expired', 'unpaid', 'requires_payment_method', 'expired'],
    ['something new', 'something new', 'something new', 'open']
  ])('status %s, payment_status %s, payment intent %s: %s', async (status, payment_status, intent, state) => {
    const { control, gateway } = setup();
    const { ref } = await gateway.createCheckout(checkout());
    if (intent) control.pay(ref);
    Object.assign(control.get(ref), { status, payment_status });
    if (intent) control.get(ref).payment_intent.status = intent;
    const snapshot = await gateway.fetch(ref);
    expect(snapshot.state).toBe(state);
    expect(snapshot.paidAt === null).toBe(state !== 'paid');
  });

  const unreadable = [
    ['the payment intent is only an id', (s) => (s.payment_intent = 'pi_1')],
    ['there is no payment intent', (s) => (s.payment_intent = null)],
    ['the charge is only an id', (s) => (s.payment_intent.latest_charge = 'ch_1')],
    ['there is no charge', (s) => (s.payment_intent.latest_charge = null)],
    ['the refunded amount is missing', (s) => delete s.payment_intent.latest_charge.amount_refunded],
    ['the dispute is missing', (s) => delete s.payment_intent.latest_charge.disputed]
  ];
  test.each(unreadable)('a paid session is an error, not "nothing refunded", when %s', async (_, change) => {
    const { fake, control, gateway } = setup();
    const { ref } = await gateway.createCheckout(checkout());
    control.pay(ref);
    const session = structuredClone(control.get(ref));
    change(session);
    control.answerNext(() => Response.json(session));
    const err = await errorOf(gateway.fetch(ref));
    expect(err).toBeInstanceOf(GatewayError);
    expect(err).toMatchObject({ retryable: true, notFound: false });
    expect(err.message).toMatch(/restricted key.*charges.*payment intents/i);
    expect(err.message).not.toContain(fake.key);
  });

  test('reports a dispute, and a refund that shrinks', async () => {
    const { control, gateway } = setup();
    const { ref } = await gateway.createCheckout(checkout());
    control.pay(ref);
    control.dispute(ref);
    control.refund(ref, 500);
    expect(await gateway.fetch(ref)).toMatchObject({ state: 'paid', disputed: true, refunded: 500 });
    control.refund(ref, 0);
    expect((await gateway.fetch(ref)).refunded).toBe(0);
  });
});

describe('errors', () => {
  const answer = (status, error) => () => Response.json({ error }, { status });
  test.each([
    [400, { type: 'invalid_request_error', code: 'amount_too_small' }, false, false, 'stripe answered with status 400 (invalid_request_error, amount_too_small).'],
    [402, { type: 'card_error', code: 7 }, false, false, 'stripe answered with status 402 (card_error).'],
    [400, { type: 'mariam@example.com', code: 'a b' }, false, false, 'stripe answered with status 400.'],
    [401, { type: 'invalid_request_error' }, false, false, 'stripe answered with status 401 (invalid_request_error): it refused the key.'],
    [403, { type: 'invalid_request_error' }, false, false, 'stripe answered with status 403 (invalid_request_error): it refused the key.'],
    [404, { type: 'invalid_request_error', code: 'resource_missing' }, false, true, 'stripe answered with status 404 (invalid_request_error, resource_missing).'],
    [429, { type: 'invalid_request_error', code: 'rate_limit' }, true, false, 'stripe answered with status 429 (invalid_request_error, rate_limit).'],
    [500, undefined, true, false, 'stripe answered with status 500.']
  ])('status %i with %j', async (status, error, retryable, notFound, message) => {
    const { control, gateway } = setup();
    control.answerNext(answer(status, error && { ...error, message: 'mariam@example.com sk_test_fake' }));
    const err = await errorOf(gateway.fetch('cs_1'));
    expect(err).toBeInstanceOf(GatewayError);
    expect(err).toMatchObject({ retryable, notFound, message });
    expect(err.stack + String(err.cause)).not.toMatch(/mariam|sk_test/);
  });

  test('a refused key is not shown', async () => {
    const { gateway } = setup({ secretKey: 'sk_test_other' });
    const err = await errorOf(gateway.createCheckout(checkout()));
    expect(err.message).toContain('refused the key');
    expect(err.message + err.stack).not.toContain('sk_test');
  });

  test('an error page instead of JSON', async () => {
    const { control, gateway } = setup();
    control.answerNext(() => new Response('<h1>mariam</h1>', { status: 503 }));
    expect(await errorOf(gateway.fetch('cs_1'))).toMatchObject({ retryable: true, message: 'stripe answered with status 503.' });
  });
});

describe('readWebhook', () => {
  const body = JSON.stringify({ livemode: false, type: 'checkout.session.completed', data: { object: { id: 'cs_1', metadata: { gluon_payment: 'p1', gluon_site: 'a' } } } });
  const rawBody = new TextEncoder().encode(body);
  const hmac = (secret, t, text = body) => createHmac('sha256', secret).update(`${t}.${text}`).digest('hex');
  const now = () => Math.floor(Date.now() / 1000);
  const read = (header, { gateway = setup().gateway, bytes = rawBody } = {}) =>
    gateway.readWebhook({ headers: new Headers(header === undefined ? {} : { 'stripe-signature': header }), rawBody: bytes });
  const refused = async (...args) => expect(await errorOf(read(...args))).toBeInstanceOf(WebhookRefused);

  test('accepts HMAC-SHA256 of `<t>.<body>`, also beside entries it does not know', async () => {
    const t = now();
    const refs = { refs: [{ ref: 'cs_1', paymentId: 'p1', site: 'a' }] };
    expect(await read(`t=${t},v1=${hmac('whsec_fake', t)}`)).toEqual(refs);
    expect(await read(`v0=ab,payload=x,v1=${'0'.repeat(64)},v1=${hmac('whsec_fake', t)},secret=whsec_*,t=${t}`)).toEqual(refs);
  });

  test('refuses anything else', async () => {
    const t = now();
    const good = hmac('whsec_fake', t);
    await refused(undefined);
    for (const header of ['', 't=,v1=', `t=${t}`, `v1=${good}`, `t=${t},v0=${good}`, `t=${t},v1=${good.slice(1)}`, `t=${t},v1=${hmac('', t)}`, `t=${t + 1},v1=${good}`, `t=x,v1=${hmac('whsec_fake', 'x')}`]) {
      await refused(header);
    }
    const changed = rawBody.slice();
    changed[5] ^= 1;
    await refused(`t=${t},v1=${good}`, { bytes: changed });
  });

  test('refuses a signature more than 300 seconds from now', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const [age, ok] of [[300, true], [301, false], [-300, true], [-301, false]]) {
      const t = now() - Number(age);
      const header = `t=${t},v1=${hmac('whsec_fake', t)}`;
      if (ok) expect((await read(header)).refs).toHaveLength(1);
      else await refused(header);
    }
  });

  test('accepts each of several secrets', async () => {
    const { gateway } = setup({ webhookSecret: ['whsec_new', 'whsec_old'] });
    const t = now();
    for (const secret of ['whsec_new', 'whsec_old']) expect((await read(`t=${t},v1=${hmac(secret, t)}`, { gateway })).refs).toHaveLength(1);
    await refused(`t=${t},v1=${hmac('whsec_other', t)}`, { gateway });
  });

  const metadata = { gluon_payment: 'p1', gluon_site: 'a' };
  test.each([
    ['checkout.session.expired', { id: 'cs_1', metadata }, [{ ref: 'cs_1', paymentId: 'p1', site: 'a' }]],
    ['checkout.session.async_payment_failed', { id: 'cs_1', metadata: { gluon_payment: 'p1' } }, [{ ref: 'cs_1', paymentId: 'p1' }]],
    ['checkout.session.completed', { id: 'cs_1', metadata: {} }, []],
    ['checkout.session.completed', { id: 'cs_1', metadata: null }, []],
    // A charge has a copy of the payment intent's metadata, refunds and disputes have none.
    ['charge.refunded', { id: 'ch_1', payment_intent: 'pi_1', metadata }, [{ paymentRef: 'pi_1', paymentId: 'p1', site: 'a' }]],
    ['charge.refunded', { id: 'ch_1', payment_intent: null, metadata: {} }, []],
    ['refund.updated', { id: 're_1', payment_intent: 'pi_1', metadata: {} }, [{ paymentRef: 'pi_1' }]],
    ['refund.failed', { id: 're_1', payment_intent: { id: 'pi_1' }, metadata: null }, [{ paymentRef: 'pi_1' }]],
    ['charge.dispute.created', { id: 'dp_1', payment_intent: 'pi_1', metadata: {} }, [{ paymentRef: 'pi_1' }]],
    ['charge.succeeded', { id: 'ch_1', payment_intent: 'pi_1', metadata }, []],
    ['customer.created', { id: 'cus_1' }, []]
  ])('%s of %j', async (type, object, refs) => {
    const { fake, gateway } = setup();
    expect(await gateway.readWebhook(fake.webhook({ type, data: { object } }))).toEqual({ refs });
  });

  test('gives nothing for an event of the other mode, or one without data', async () => {
    const { fake, gateway } = setup();
    const event = { type: 'checkout.session.completed', data: { object: { id: 'cs_1', metadata } } };
    expect(await gateway.readWebhook(fake.webhook({ ...event, livemode: true }))).toEqual({ refs: [] });
    expect(await gateway.readWebhook(fake.webhook({ ...event, livemode: undefined }))).toEqual({ refs: [] });
    expect(await gateway.readWebhook(fake.webhook({ type: 'charge.refunded' }))).toEqual({ refs: [] });
    const live = setup({ key: 'rk_live_fake' });
    expect((await live.gateway.readWebhook(live.fake.webhook(event))).refs).toHaveLength(1);
    expect((await live.gateway.readWebhook(live.fake.webhook({ ...event, livemode: false }))).refs).toEqual([]);
  });
});

describe('list', () => {
  const collect = async (list) => {
    const out = [];
    for await (const snapshot of list) out.push(snapshot);
    return out;
  };

  test('reads three pages, and leaves out sessions that Gluon did not make', async () => {
    const { fake, control, gateway } = setup();
    for (let i = 0; i < 250; i++) await gateway.createCheckout(checkout({ id: `p${i}` }));
    control.get('cs_test_7').metadata = {};
    control.pay('cs_test_1');
    control.refund('cs_test_1', 500);
    fake.requests.length = 0;
    const found = await collect(gateway.list({ from: new Date(Date.now() - MINUTE), to: new Date(Date.now() + MINUTE) }));
    expect(new Set(found.map((s) => s.ref)).size).toBe(249);
    expect(found).toHaveLength(249);
    expect(found.at(-1)).toMatchObject({ ref: 'cs_test_1', paymentId: 'p0', state: 'paid', refunded: 500 });
    expect(fake.requests.map(({ url }) => url.searchParams.get('starting_after'))).toEqual([null, 'cs_test_151', 'cs_test_51']);
    for (const { url } of fake.requests) {
      expect(url.searchParams.get('limit')).toBe('100');
      expect(url.searchParams.getAll('expand[]')).toEqual(['data.payment_intent.latest_charge']);
    }
  });

  test('one session that cannot be read does not hide the others, and is an error at the end', async () => {
    const { control, gateway } = setup();
    for (const id of ['p1', 'p2', 'p3']) control.pay((await gateway.createCheckout(checkout({ id }))).ref);
    control.get('cs_test_2').payment_intent.latest_charge = null;
    const refs = [];
    const read = async () => {
      for await (const { ref } of gateway.list({ from: new Date(Date.now() - MINUTE), to: new Date(Date.now() + MINUTE) })) refs.push(ref);
    };
    expect(await errorOf(read())).toBeInstanceOf(GatewayError);
    expect(refs).toEqual(['cs_test_3', 'cs_test_1']);
  });

  test.each([
    ['last of a page', 'cs_test_51'],
    ['first of a page', 'cs_test_50']
  ])('a session that cannot be read, %s, hides no others', async (_, id) => {
    const { fake, control, gateway } = setup();
    for (let i = 0; i < 150; i++) await gateway.createCheckout(checkout({ id: `p${i}` }));
    control.pay(id);
    control.get(id).payment_intent.latest_charge = null;
    fake.requests.length = 0;
    const refs = [];
    const read = async () => {
      for await (const { ref } of gateway.list({ from: new Date(Date.now() - MINUTE), to: new Date(Date.now() + MINUTE) })) refs.push(ref);
    };
    expect(await errorOf(read())).toBeInstanceOf(GatewayError);
    expect(new Set(refs).size).toBe(149);
    expect(refs).toHaveLength(149);
    expect(refs).not.toContain(id);
    expect(fake.requests.map(({ url }) => url.searchParams.get('starting_after'))).toEqual([null, 'cs_test_51']);
  });

  test.each([[{}], [{ data: null }], [{ data: {} }], [null]])('the answer %j is an error, not an empty list', async (answer) => {
    const { control, gateway } = setup();
    control.answerNext(() => Response.json(answer));
    expect(await errorOf(collect(gateway.list({ from: new Date(0), to: new Date() })))).toBeInstanceOf(GatewayError);
  });

  test('from `from` until `to`, which is not part of the period', async () => {
    const { control, gateway } = setup();
    const { ref } = await gateway.createCheckout(checkout());
    const time = 1_798_000_000;
    control.get(ref).created = time;
    const found = async (from, to) => (await collect(gateway.list({ from: new Date(time * 1000 + from), to: new Date(time * 1000 + to) }))).length;
    expect(await found(0, 1000)).toBe(1);
    expect(await found(0, 1)).toBe(1);
    expect(await found(-1000, 0)).toBe(0);
    expect(await found(1, 1000)).toBe(0);
  });
});

describe('on a site', () => {
  /** @type {any} */
  let site;
  /** @type {string[]} */
  let lines;
  afterEach(async () => {
    await site?.cms.close();
    site = null;
  });
  async function onSite(currencies = { AED: {}, KWD: {} }) {
    lines = [];
    const write = (...args) => void lines.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(' '));
    setLogOutput({ info: write, warn: write, error: write });
    const { fake, control, gateway } = setup();
    site = { ...(await makePayments({ gateways: () => [gateway], currencies })), fake, control, gateway };
    return site;
  }
  const all = async () => (await site.cms.find({ collection: 'payments', overrideAccess: true, limit: 0 })).docs;
  const send = (event) => {
    const { headers, rawBody } = site.fake.webhook(event);
    return deliver(site, new Request('https://example.com/', { method: 'POST', headers, body: rawBody }), 'stripe');
  };

  test.each([
    ['of others', {}, []],
    ['that cannot be read', { metadata: { gluon_payment: 'p', gluon_site: 'default' }, payment_status: 'paid' }, ['gateway-error']]
  ])('reconcile reads to the end of many slow pages of sessions %s', async (_, session, errors) => {
    const PAGES = 12;
    let page = 0;
    const own = { id: 'cs_own', metadata: { gluon_payment: 'gone', gluon_site: 'default' }, status: 'open', payment_status: 'unpaid', amount_total: 25000, currency: 'aed' };
    // Every answer takes 10 seconds, and `reconcile` waits at most 30 for the next payment.
    const fetch = async () => {
      page++;
      await vi.advanceTimersByTimeAsync(10_000);
      const data = Array.from({ length: 3 }, (_, i) => ({ id: `cs_${page}_${i}`, ...session }));
      return Response.json({ has_more: page < PAGES, data: page < PAGES ? data : [...data, own] });
    };
    setLogOutput({ info() {}, warn() {}, error() {} });
    site = await makePayments({ gateways: () => [stripe({ secretKey: 'sk_test_x', webhookSecret: 'whsec_x', fetch })] });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { differences } = await reconcile(site.ctx, { from: new Date(Date.now() - 60 * MINUTE), to: new Date() });
      expect(page).toBe(PAGES);
      expect(differences.map((d) => d.type)).toEqual(['unknown-here', ...errors]);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a donation is paid, then refunded, by webhooks', async () => {
    const { cms, control, fake, pay } = await onSite();
    const { paymentId, redirectTo } = await pay.start(donation());
    expect(redirectTo).toBe('https://checkout.stripe.com/c/pay/1');
    const { gatewayRef } = await stored(cms, paymentId);
    control.pay(gatewayRef);
    expect((await send(fake.sessionEvent(gatewayRef))).status).toBe(200);
    expect(await stored(cms, paymentId)).toMatchObject({ status: 'paid', mode: 'test', paymentRef: `pi_${gatewayRef}` });
    control.refund(gatewayRef, 500);
    expect((await send({ type: 'refund.created', data: { object: { id: 're_1', payment_intent: `pi_${gatewayRef}`, metadata: {} } } })).status).toBe(200);
    expect((await stored(cms, paymentId)).refundedAmount).toBe(500);
    expect((await eventsOf(cms, paymentId)).map((e) => e.source)).toEqual(['webhook', 'webhook']);
  });

  test('KWD is named with the reason, when the site starts and when a payment does', async () => {
    await onSite();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/stripe does not take KWD: .*three decimals/);
    const err = await errorOf(site.pay.start(donation({ amount: 1000, currency: 'KWD' })));
    expect(err.errors).toMatchObject([{ path: 'currency', message: expect.stringMatching(/stripe does not take KWD: .*three decimals/) }]);
    const named = await errorOf(site.pay.start(donation({ amount: 1000, currency: 'KWD', gateway: 'stripe' })));
    expect(named.errors).toMatchObject([{ path: 'gateway', message: err.errors[0].message.replace(/^No payment gateway takes KWD\. /, '') }]);
    expect(await all()).toEqual([]);
    expect(site.fake.requests).toEqual([]);
  });

  test('a refund is found by the payment id when the payment reference is not known here yet', async () => {
    const { cms, control, pay } = await onSite({ AED: {} });
    const { paymentId } = await pay.start(donation());
    const { gatewayRef } = await stored(cms, paymentId);
    control.pay(gatewayRef);
    control.refund(gatewayRef, 500);
    const { id, payment_intent, latest_charge, metadata } = { ...control.get(gatewayRef).payment_intent, payment_intent: `pi_${gatewayRef}` };
    expect(id).toBe(payment_intent);
    expect((await send({ type: 'charge.refunded', data: { object: { ...latest_charge, payment_intent, metadata } } })).status).toBe(200);
    expect(await stored(cms, paymentId)).toMatchObject({ status: 'paid', refundedAmount: 500 });
    expect((await eventsOf(cms, paymentId)).map((e) => e.change)).not.toContain('unknown payment');
  });

  test("an amount below Stripe's minimum: a general message, and the code in the log", async () => {
    await onSite({ AED: {} });
    const err = await errorOf(site.pay.start(donation({ amount: 100 })));
    expect(err.message).toBe('The payment could not be started. Try again.');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('invalid_request_error, amount_too_small');
    expect(lines[0]).not.toMatch(/Too small|mariam|sk_test/);
  });
});
