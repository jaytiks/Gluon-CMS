import { createHash } from 'node:crypto';
import { describe, test, expect, afterEach, vi } from 'vitest';
import { GluonError, ValidationError, setLogOutput } from 'gluon-cms';
import { GatewayError } from '../src/index.js';
import { donation, eventsOf, hang, makeEvent, makePayments, startPayment, stored } from './helpers.js';

const MINUTE = 60_000;

/** @type {any} */
let site;
afterEach(async () => {
  setLogOutput(null);
  await site?.cms.close();
  site = null;
});

const setup = async (over, config) => (site = await makePayments(over, config));
const all = async () => (await site.cms.find({ collection: 'payments', overrideAccess: true, limit: 0 })).docs;
const later = (ms) => (site.ctx.now = () => new Date(Date.now() + ms));

/** Everything logged, as text. */
function captureLog() {
  const lines = [];
  const write = (...args) => void lines.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(' '));
  setLogOutput({ info: write, warn: write, error: write });
  return lines;
}

describe('start', () => {
  test('saves the payment, makes the checkout and gives its address', async () => {
    const { cms, gateway } = await setup();
    const createCheckout = vi.spyOn(gateway, 'createCheckout');
    const before = Date.now();
    const { paymentId, redirectTo } = await site.pay.start(donation({ metadata: { campaign: 'winter' } }));

    const checkout = createCheckout.mock.calls[0][0];
    const returnUrl = new URL(checkout.returnUrl);
    const token = returnUrl.searchParams.get('payment');
    expect(returnUrl.origin + returnUrl.pathname).toBe('https://example.com/donate/thanks');
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(checkout).toMatchObject({
      id: paymentId, site: 'default', amount: 25000, currency: 'AED', purpose: 'donation', description: 'Donation',
      payer: { name: 'Mariam Haddad', email: 'mariam@example.com' }, locale: 'en', cancelUrl: checkout.returnUrl
    });

    const doc = await stored(cms, paymentId);
    expect(redirectTo).toContain(doc.gatewayRef);
    expect(doc).toMatchObject({
      status: 'pending', amountText: '250.00 AED', metadata: '{"campaign":"winter"}', gateway: 'test', mode: 'test',
      gatewayKey: `test:test:${doc.gatewayRef}`, returnTokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt: checkout.expiresAt, revision: 1, receiptNumber: null
    });
    expect(JSON.stringify(doc)).not.toContain(token);
    expect(Date.parse(doc.expiresAt) - before).toBeGreaterThanOrEqual(60 * MINUTE);
    expect(Date.parse(doc.nextCheckAt) - Date.parse(doc.createdAt)).toBe(2 * MINUTE);
  });

  test('the payment is stored before the gateway is asked, and no turn is held meanwhile', async () => {
    const { cms, gateway } = await setup();
    const { createCheckout } = gateway;
    let during;
    gateway.createCheckout = async (checkout) => {
      during = await stored(cms, checkout.id);
      // Would wait for ever if a turn were held.
      await startAnother();
      return createCheckout(checkout);
    };
    const startAnother = async () => {
      gateway.createCheckout = createCheckout;
      await site.pay.start(donation());
    };
    await site.pay.start(donation());
    expect(during).toMatchObject({ status: 'created', gatewayRef: null });
    expect(Date.parse(during.nextCheckAt)).toBeGreaterThan(Date.now() + 59 * MINUTE);
  });

  test('the return address is on serverURL, then ORIGIN, then the origin of the request', async () => {
    await setup({}, { serverURL: 'https://site.example/' });
    site.cms.env.ORIGIN = 'https://origin.example';
    expect((await startPayment(site)).returnUrl).toMatch(/^https:\/\/site\.example\/donate\/thanks\?payment=/);
    await site.cms.close();
    await setup();
    site.cms.env.ORIGIN = 'https://origin.example';
    expect((await startPayment(site)).returnUrl).toMatch(/^https:\/\/origin\.example\/donate\/thanks\?payment=/);
  });

  test.each([
    '//evil.example', '/\\evil.example', '/\t/evil.example', '/\n\\evil.example', 'https://evil.example', '\\\\evil.example',
    'donate', '', undefined
  ])('refuses the return path %j', async (returnPath) => {
    await setup();
    await expect(site.pay.start(donation({ returnPath }))).rejects.toMatchObject({ errors: [{ path: 'returnPath' }] });
    expect(await all()).toEqual([]);
  });

  test.each(['/%5Cevil.example', '/%2F%2Fevil.example', '/.//evil.example', '/@evil.example', '/ar/donate?a=1#top'])(
    'the return path %j stays on the site',
    async (returnPath) => {
      await setup();
      const url = new URL((await startPayment(site, { returnPath })).returnUrl);
      expect(url.origin).toBe('https://example.com');
      expect(url.searchParams.get('payment')).toHaveLength(43);
    }
  );

  test.each([
    [{ amount: 0 }, 'amount'],
    [{ amount: '25000' }, 'amount'],
    [{ currency: 'USD' }, 'currency'],
    [{ payer: undefined }, 'payer.email'],
    [{ payer: { email: 'mariam' } }, 'payer.email'],
    [{ payer: { name: 7, email: 'mariam@example.com' } }, 'payer.name'],
    [{ purpose: '' }, 'purpose'],
    [{ description: 7 }, 'description'],
    [{ locale: 'not a locale' }, 'locale'],
    [{ metadata: 'text' }, 'metadata'],
    [{ metadata: { n: 1n } }, 'metadata'],
    [{ metadata: { note: 'x'.repeat(4096) } }, 'metadata'],
    // Fewer than 4096 characters, and more than 4096 bytes.
    [{ metadata: { note: 'م'.repeat(2100) } }, 'metadata'],
    [{ gateway: 'nope' }, 'gateway'],
    [{ payer: { name: 'x'.repeat(201), email: 'mariam@example.com' } }, 'payer.name'],
    [{ purpose: 'x'.repeat(201) }, 'purpose'],
    [{ description: 'x'.repeat(1001) }, 'description'],
    [{ locale: 'x'.repeat(100) }, 'locale'],
    [{ returnPath: `/${'x'.repeat(2048)}` }, 'returnPath']
  ])('refuses %o', async (over, path) => {
    await setup();
    const error = await site.pay.start(donation(over)).catch((err) => err);
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.errors[0].path).toBe(path);
    expect(await all()).toEqual([]);
    expect(site.control.calls.createCheckout).toBe(0);
  });

  test('refuses an amount that the gateway cannot take, before anything is stored', async () => {
    const { gateway } = await setup();
    gateway.checkAmount = vi.fn((amount) => (amount % 10 ? 'The last digit must be 0.' : null));
    await expect(site.pay.start(donation({ amount: 1005 }))).rejects.toMatchObject({ errors: [{ path: 'amount', message: 'The last digit must be 0.' }] });
    expect(gateway.checkAmount).toHaveBeenCalledWith(1005, 'AED');
    expect(await all()).toEqual([]);
    await site.pay.start(donation({ amount: 1000 }));
    expect(await all()).toHaveLength(1);
  });

  test('a long hostile email address is refused for its length, before any pattern runs', async () => {
    await setup();
    // The pattern takes quadratic time on this, and would answer "Enter a valid email address."
    const email = `a@${'.'.repeat(20_000)}@`;
    await expect(site.pay.start(donation({ payer: { email } }))).rejects.toMatchObject({
      errors: [{ path: 'payer.email', message: 'Must be at most 254 characters.' }]
    });
  });

  test('uses the first gateway that takes the currency, or the one named if it takes it', async () => {
    const make = (name, currency) => ({
      name, mode: 'test', supports: (c) => c === currency,
      createCheckout: async ({ id }) => ({ ref: `${name}-${id}`, url: `https://${name}.example/` })
    });
    await setup({ gateways: () => [make('a', 'USD'), make('b', 'AED'), { ...make('c', 'AED') }], currencies: { AED: {}, USD: {}, EUR: {} } });
    const start = async (over) => (await site.pay.start(donation(over))).redirectTo;
    expect(await start({})).toBe('https://b.example/');
    expect(await start({ gateway: 'c' })).toBe('https://c.example/');
    await expect(start({ gateway: 'a' })).rejects.toMatchObject({ errors: [{ path: 'gateway' }] });
    await expect(start({ currency: 'EUR' })).rejects.toMatchObject({ errors: [{ path: 'currency' }] });
  });

  test('the eleventh start from one address is refused, and other addresses are not', async () => {
    await setup();
    for (let i = 0; i < 10; i++) await site.pay.start(donation());
    const error = await site.pay.start(donation()).catch((err) => err);
    expect(error).toBeInstanceOf(GluonError);
    expect(error).toMatchObject({ status: 429, message: 'Too many attempts. Wait a while and try again.' });
    expect(await all()).toHaveLength(10);
    await site.pay.start(donation({ event: makeEvent({ address: '192.0.2.2' }) }));
  });

  test('a network may start five times as many, so changing addresses in an IPv6 /64 does not help', async () => {
    await setup({ limits: { max: 2 } });
    const from = (address) => site.pay.start(donation({ event: makeEvent({ address }) }));
    for (let i = 1; i <= 10; i++) await from(`2001:db8:1:2::${i}`);
    await expect(from('2001:db8:1:2:ffff::1')).rejects.toMatchObject({ status: 429 });
    await from('2001:db8:1:3::1');
  });

  test('perNetwork changes that limit, for IPv4 too', async () => {
    await setup({ limits: { max: 2, perNetwork: 1 } });
    const from = (address) => site.pay.start(donation({ event: makeEvent({ address }) }));
    await from('192.0.2.1');
    await from('192.0.2.2');
    await expect(from('192.0.2.3')).rejects.toMatchObject({ status: 429 });
    await from('198.51.100.1');
  });

  test('the limits option and a store in the database', async () => {
    await setup({ limits: { max: 2, window: 60 } }, { rateLimit: { store: 'database' } });
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => site.pay.start(donation())));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter((r) => r.status === 'rejected').map((r) => /** @type {any} */ (r).reason.status)).toEqual([429, 429]);
  });

  test('visitors without a known address share one limit', async () => {
    await setup();
    const hit = vi.spyOn(site.cms.rateLimiter.store, 'hit');
    const event = { ...makeEvent(), getClientAddress: () => { throw new Error('not here'); } };
    await site.pay.start(donation({ event }));
    expect(hit).toHaveBeenCalledWith('payments:start:unknown', 600);
  });

  test('a gateway failure leaves `created`, which runOnce expires after an hour', async () => {
    const { cms, control, pay } = await setup();
    const lines = captureLog();
    control.failNext('createCheckout');
    await expect(pay.start(donation())).rejects.toMatchObject({ name: 'GluonError', status: 502 });
    const [{ id }] = await all();
    expect(await stored(cms, id)).toMatchObject({ status: 'created', gatewayRef: null });
    expect(lines.join('\n')).toContain('test was told to fail');

    later(59 * MINUTE);
    expect(await pay.runOnce()).toEqual({ checked: 0, receipts: 0, errors: 0, receiptsFailed: 0 });
    later(61 * MINUTE);
    expect(await pay.runOnce()).toEqual({ checked: 1, receipts: 0, errors: 0, receiptsFailed: 0 });
    expect(await stored(cms, id)).toMatchObject({ status: 'expired', nextCheckAt: null });
    expect(await eventsOf(cms, id)).toMatchObject([{ source: 'check', change: 'status: created → expired' }]);
    expect(control.calls.fetch).toBe(0);
  });

  test('an adapter that never answers is given up after 30 seconds', async () => {
    await setup();
    const lines = captureLog();
    const { error, settledBefore } = await hang(site.gateway, 'createCheckout', () => site.pay.start(donation()));
    expect(settledBefore).toBe(false);
    expect(error).toMatchObject({ name: 'GluonError', status: 502 });
    expect(lines.join('\n')).toContain('test did not answer in time');
    expect((await all())[0].status).toBe('created');
  });

  test('a fault that quotes the checkout is not logged or passed on', async () => {
    await setup();
    const lines = captureLog();
    site.gateway.createCheckout = async (checkout) => {
      throw new TypeError(JSON.stringify(checkout));
    };
    const error = await site.pay.start(donation()).catch((err) => err);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('TypeError');
    for (const text of [...lines, error.message, String(error.cause)]) expect(text).not.toMatch(/thanks|mariam|haddad/i);
  });

  test.each([null, {}, { ref: 'r' }, { url: 'https://x.example' }])('a gateway that answers %j has not answered', async (answer) => {
    await setup();
    captureLog();
    site.gateway.createCheckout = async () => answer;
    await expect(site.pay.start(donation())).rejects.toMatchObject({ status: 502 });
    expect((await all())[0].status).toBe('created');
  });

  test.each([
    ['fails', () => vi.spyOn(site.cms.adapter, 'updateIf').mockRejectedValueOnce(new Error('disk is full'))],
    ['loses to another', () => vi.spyOn(site.cms.adapter, 'updateIf').mockResolvedValueOnce(false)]
  ])('saving the checkout %s: the payment and the gateway are logged', async (_, breakSave) => {
    await setup();
    const lines = captureLog();
    breakSave();
    await expect(site.pay.start(donation())).rejects.toMatchObject({ status: 502 });
    const [{ id }] = await all();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(id);
    expect(lines[0]).toContain('test');
    expect(lines[0]).not.toMatch(/thanks|mariam|haddad|example\.com/i);
  });

  test('two submissions, one paid: one receipt, the other expires', async () => {
    const { cms, control, pay } = await setup();
    const [a, b] = [await startPayment(site), await startPayment(site)];
    control.pay(a.ref);
    control.expire(b.ref);
    later(3 * MINUTE);
    expect(await pay.runOnce()).toMatchObject({ checked: 2, errors: 0 });
    expect(await stored(cms, a.id)).toMatchObject({ status: 'paid', receiptStatus: 'pending', receiptNumber: expect.any(String) });
    expect(await stored(cms, b.id)).toMatchObject({ status: 'expired', receiptStatus: 'none', receiptNumber: null });
  });

  test('is refused inside onPaid, as are the other methods', async () => {
    const errors = [];
    const onPaid = async () => {
      const calls = [
        () => site.pay.start(donation()),
        () => site.pay.runOnce(),
        () => site.pay.fromReturn(makeEvent()),
        () => site.pay.webhook(makeEvent({ params: { gateway: 'test' } }))
      ];
      for (const call of calls) errors.push(await call().catch((err) => err.message));
    };
    await setup({ onPaid });
    const { id, ref } = await startPayment(site);
    site.control.pay(ref);
    expect((await site.pay.sync(id)).payment.status).toBe('paid');
    expect(errors).toHaveLength(4);
    for (const message of errors) expect(message).toContain('inside onPaid');
    expect(await all()).toHaveLength(1);
  }, 5000);
});

describe('fromReturn', () => {
  const back = (returnUrl) => {
    const event = makeEvent({ url: returnUrl });
    return site.pay.fromReturn(event).then((result) => ({ result, sent: event.sent }));
  };

  test('asks the gateway and gives exactly five keys', async () => {
    await setup();
    const { id, ref, returnUrl } = await startPayment(site);
    site.control.pay(ref);
    const { result, sent } = await back(returnUrl);
    expect(Object.keys(result).sort()).toEqual(['amount', 'amountText', 'currency', 'receiptNumber', 'status']);
    const { receiptNumber } = await stored(site.cms, id);
    expect(result).toMatchObject({ status: 'paid', amount: 25000, currency: 'AED', receiptNumber });
    expect(receiptNumber).toBeTruthy();
    expect(result.amountText).toMatch(/^AED\s250\.00$/);
    expect(sent).toEqual({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    expect(await eventsOf(site.cms, id)).toMatchObject([{ source: 'return' }]);
  });

  test('an amount in the return address is ignored', async () => {
    await setup();
    const { ref, returnUrl } = await startPayment(site, { returnPath: '/donate/thanks?amount=1&status=paid' });
    expect((await back(`${returnUrl}&amount=2&currency=USD`)).result).toMatchObject({ status: 'pending', amount: 25000, currency: 'AED' });
    expect((await site.gateway.fetch(ref)).amount).toBe(25000);
  });

  test('a wrong token gives null, and still the headers', async () => {
    await setup();
    const { id } = await startPayment(site);
    const { returnTokenHash } = await stored(site.cms, id);
    for (const query of ['', '?payment=', `?payment=${'A'.repeat(43)}`, `?payment=${returnTokenHash}`, `?payment=${id}`]) {
      const { result, sent } = await back(`https://example.com/donate/thanks${query}`);
      expect(result).toBeNull();
      expect(sent['cache-control']).toBe('no-store');
    }
    expect(site.control.calls.fetch).toBe(0);
  });

  test('asks only while the payment is open, and not twice within 5 seconds', async () => {
    const { control } = await setup();
    const { ref, returnUrl } = await startPayment(site);
    await back(returnUrl);
    await back(returnUrl);
    expect(control.calls.fetch).toBe(1);
    later(6000);
    control.pay(ref);
    expect((await back(returnUrl)).result.status).toBe('paid');
    later(60_000);
    await back(returnUrl);
    expect(control.calls.fetch).toBe(2);
  });

  test('if the gateway fails, gives what is stored', async () => {
    const { control } = await setup();
    const lines = captureLog();
    const { id, returnUrl } = await startPayment(site);
    control.failNext('fetch', new GatewayError('test answered with status 502.'));
    expect((await back(returnUrl)).result).toMatchObject({ status: 'pending', receiptNumber: null });
    expect(lines.join('\n')).toContain(id);
    expect(lines.join('\n')).not.toContain(new URL(returnUrl).searchParams.get('payment'));
  });

  test('simultaneous returns share one lookup', async () => {
    const { control, gateway } = await setup();
    const { ref, returnUrl } = await startPayment(site);
    control.pay(ref);
    const fetch = vi.spyOn(gateway, 'fetch');
    const results = await Promise.all(Array.from({ length: 20 }, () => back(returnUrl)));
    expect(results.map(({ result }) => result.status)).toEqual(Array(20).fill('paid'));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('two payments do not share a lookup', async () => {
    const { control } = await setup();
    const [a, b] = [await startPayment(site), await startPayment(site)];
    control.pay(a.ref);
    const results = await Promise.all([a, b].map(({ returnUrl }) => back(returnUrl)));
    expect(results.map(({ result }) => result.status)).toEqual(['paid', 'pending']);
  });

  test('a gateway that fails is asked again only after 5 seconds', async () => {
    const { control, ctx } = await setup();
    const lines = captureLog();
    const { ref, returnUrl } = await startPayment(site);
    control.pay(ref);
    const time = Date.now();
    ctx.now = () => new Date(time);
    control.failNext('fetch');
    const results = await Promise.all([1, 2, 3].map(() => back(returnUrl)));
    ctx.now = () => new Date(time + 4999);
    results.push(await back(returnUrl));
    expect(results.map(({ result }) => result.status)).toEqual(Array(4).fill('pending'));
    expect(control.calls.fetch).toBe(1);
    expect(lines).toHaveLength(1);
    ctx.now = () => new Date(time + 5000);
    expect((await back(returnUrl)).result.status).toBe('paid');
    expect(control.calls.fetch).toBe(2);
  });

  test("keeps a header the page has set, and sets the other", async () => {
    await setup();
    const { returnUrl } = await startPayment(site);
    const event = makeEvent({ url: returnUrl });
    event.setHeaders({ 'cache-control': 'private' });
    expect(await site.pay.fromReturn(event)).toMatchObject({ status: 'pending' });
    expect(event.sent).toEqual({ 'cache-control': 'private', 'referrer-policy': 'no-referrer' });
  });
});
