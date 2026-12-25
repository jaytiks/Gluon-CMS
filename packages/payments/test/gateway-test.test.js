import { createServer } from 'node:http';
import { describe, it, test, expect } from 'vitest';
import { GatewayError, WebhookRefused, gatewayFetch, testGateway } from '../src/index.js';
import { testGatewayContract } from '../src/testing.js';

testGatewayContract({ describe, it, expect }, async () => {
  const gateway = testGateway();
  return {
    gateway,
    pay: gateway.control.pay,
    refund: gateway.control.refund,
    fail: gateway.control.fail,
    expire: gateway.control.expire,
    async webhookFor(ref, secret) {
      const request = gateway.control.webhookFor(ref, secret);
      return { headers: request.headers, rawBody: new Uint8Array(await request.arrayBuffer()) };
    }
  };
});

/** The names of the contract's tests that a gateway fails. */
async function failures(change) {
  const tests = [];
  const collect = { describe: (_name, fn) => fn(), it: (name, fn) => tests.push({ name, fn }), expect };
  testGatewayContract(collect, async () => {
    const gateway = testGateway();
    const { pay, refund, fail, expire, webhookFor } = gateway.control;
    const setup = {
      gateway,
      pay,
      refund,
      fail,
      expire,
      async webhookFor(ref, secret) {
        const request = webhookFor(ref, secret);
        return { headers: request.headers, rawBody: new Uint8Array(await request.arrayBuffer()) };
      }
    };
    change(setup);
    return setup;
  });
  const failed = [];
  for (const { name, fn } of tests) await fn().catch(() => failed.push(name));
  return failed;
}

describe('the contract suite', () => {
  test('passes a good gateway, also one that cannot fail or expire a payment', async () => {
    expect(await failures(() => {})).toEqual([]);
    expect(await failures((s) => (delete s.fail, delete s.expire))).toEqual([]);
  });

  test('a list may give snapshots without a paymentId between the payments', async () => {
    const between = (s) => {
      const { list } = s.gateway;
      s.gateway.list = async function* (period) {
        yield { ref: '', paymentId: null };
        yield* list(period);
      };
    };
    expect(await failures(between)).toEqual([]);
  });

  test('a gateway that cannot repeat createCheckout must say so', async () => {
    const once = (s) => {
      const { createCheckout } = s.gateway;
      let n = 0;
      s.gateway.createCheckout = (checkout) => createCheckout({ ...checkout, id: n++ ? `${checkout.id}-${n}` : checkout.id });
    };
    const name = 'makes one checkout when createCheckout is repeated with the same id';
    expect(await failures(once)).toEqual([name]);
    expect(await failures((s) => (once(s), (s.repeatable = true)))).toEqual([name]);
    expect(await failures((s) => (once(s), (s.repeatable = false)))).toEqual([]);
  });

  test('finds a paid payment without a paymentRef, also if it is not repeatable', async () => {
    const without = (s) => {
      const { fetch } = s.gateway;
      s.repeatable = false;
      s.gateway.fetch = async (ref) => ({ ...(await fetch(ref)), paymentRef: null });
    };
    expect(await failures(without)).toContain('reports a paid payment, then its refund');
  });

  test('finds a gateway that reports failed or expired payments as open', async () => {
    const asOpen = (s) => {
      const { fetch } = s.gateway;
      s.gateway.fetch = async (ref) => {
        const snapshot = await fetch(ref);
        return snapshot.state === 'paid' ? snapshot : { ...snapshot, state: 'open' };
      };
    };
    expect(await failures(asOpen)).toEqual(['reports a failed payment', 'reports an expired payment']);
  });

  test('finds a webhook that names another payment, or the wrong site', async () => {
    const reads = (refs) => (s) => void (s.gateway.readWebhook = async () => ({ refs }));
    const name = 'reads the payment from a genuine webhook';
    for (const refs of [[], ['x'], [{ ref: 'x' }], [{ paymentRef: 'x' }]]) expect(await failures(reads(refs))).toContain(name);
    const wrongSite = (s) => {
      const { readWebhook } = s.gateway;
      s.gateway.readWebhook = async (webhook) => ({ refs: (await readWebhook(webhook)).refs.map((r) => ({ ...r, site: 'other' })) });
    };
    expect(await failures(wrongSite)).toEqual([name]);
    const byPayment = (s) => {
      const { readWebhook, fetch } = s.gateway;
      s.gateway.readWebhook = async (webhook) => ({ refs: [{ paymentRef: (await fetch((await readWebhook(webhook)).refs[0].ref)).paymentRef }] });
    };
    expect(await failures(byPayment)).toEqual([]);
  });

  test('finds a paid payment without a whole refunded amount or a clear dispute', async () => {
    for (const over of [{ refunded: undefined }, { refunded: null }, { refunded: 0.5 }, { disputed: undefined }, { disputed: 0 }]) {
      const change = (s) => {
        const { fetch } = s.gateway;
        s.gateway.fetch = async (ref) => {
          const snapshot = await fetch(ref);
          return snapshot.state === 'paid' ? { ...snapshot, ...over } : snapshot;
        };
      };
      expect(await failures(change)).toEqual(['reports a paid payment, then its refund']);
    }
  });

  test('finds a list that ignores the period', async () => {
    const all = (s) => {
      const { list } = s.gateway;
      s.gateway.list = () => list({ from: new Date(0), to: new Date(8.64e15) });
    };
    expect(await failures(all)).toEqual(['lists only the payments of the period, if it can list']);
  });
});

const checkout = (over = {}) => ({
  id: 'p1',
  site: 'default',
  amount: 25000,
  currency: 'AED',
  description: '<b>Gift</b>',
  locale: 'en',
  returnUrl: 'https://example.com/thanks?payment=abc',
  cancelUrl: 'https://example.com/donate',
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  ...over
});

describe('the test gateway', () => {
  test('is only for tests', () => {
    expect(testGateway()).toMatchObject({ name: 'test', mode: 'test', testOnly: true });
  });

  test('two gateways do not accept each other’s webhooks unless they share a secret', async () => {
    const read = async (from, to) => {
      const { ref } = await from.createCheckout(checkout());
      const request = from.control.webhookFor(ref);
      return to.readWebhook({ headers: request.headers, rawBody: new Uint8Array(await request.arrayBuffer()) });
    };
    await expect(read(testGateway(), testGateway())).rejects.toThrow(WebhookRefused);
    expect((await read(testGateway({ secret: 's' }), testGateway({ secret: 's' }))).refs).toHaveLength(1);
  });

  test('control sets each state, and failNext fails one call', async () => {
    const gateway = testGateway();
    const { control } = gateway;
    const { ref } = await gateway.createCheckout(checkout());
    control.fail(ref);
    expect((await gateway.fetch(ref)).state).toBe('failed');
    control.expire(ref);
    expect((await gateway.fetch(ref)).state).toBe('expired');
    control.pay(ref, { amount: 1 });
    control.dispute(ref);
    expect(await gateway.fetch(ref)).toMatchObject({ state: 'paid', amount: 1, disputed: true });

    control.failNext('fetch');
    await expect(gateway.fetch(ref)).rejects.toMatchObject({ retryable: true, notFound: false });
    await expect(gateway.fetch(ref)).resolves.toBeTruthy();
    expect(control.calls).toEqual({ createCheckout: 1, fetch: 5, readWebhook: 0, list: 0 });
    expect(() => control.pay('nope')).toThrow('nope');
  });

  test('the checkout page pays, fails or cancels, then sends the payer back', async () => {
    const gateway = testGateway();
    const post = (url, action) =>
      gateway.handleCheckout(new Request(url, { method: 'POST', body: new URLSearchParams({ action }) }));
    for (const [action, state, to] of [
      ['pay', 'paid', 'https://example.com/thanks?payment=abc'],
      ['fail', 'failed', 'https://example.com/thanks?payment=abc'],
      ['cancel', 'open', 'https://example.com/donate']
    ]) {
      const { ref, url } = await gateway.createCheckout(checkout({ id: action }));
      expect(new URL(url)).toMatchObject({ origin: 'https://example.com', pathname: '/payments/test' });
      const page = await gateway.handleCheckout(new Request(url));
      const html = await page.text();
      expect(html).toContain('250.00');
      expect(html).toContain('&lt;b&gt;Gift');
      expect(html).not.toContain('<b>Gift');
      const response = await post(url, action);
      expect([response.status, response.headers.get('location')]).toEqual([303, to]);
      expect((await gateway.fetch(ref)).state).toBe(state);
      // A second answer does not change a finished payment.
      if (state !== 'open') await post(url, 'pay');
      expect((await gateway.fetch(ref)).state).toBe(state);
    }
    expect((await gateway.handleCheckout(new Request('https://example.com/payments/test?ref=nope'))).status).toBe(404);
  });
});

describe('gatewayFetch', () => {
  const url = 'https://gateway.test/v1?secret=sk_abc';
  const call = (respond, more) => gatewayFetch(url, { headers: { authorization: 'Bearer sk_abc' } }, { name: 'acme', fetch: respond, ...more });
  const fails = (respond, more) => call(respond, more).then(() => null, (err) => err);

  test('returns the JSON', async () => {
    expect(await call(async () => Response.json({ a: 1 }))).toEqual({ a: 1 });
  });

  test.each([
    ['400 with an explanation', async () => Response.json({ error: 'body-text' }, { status: 400 }), false, false, { explain: () => ' (c1)' }, /status 400 \(c1\)/],
    ['404', async () => Response.json({ error: 'body-text' }, { status: 404 }), false, true],
    ['400', async () => Response.json({ error: 'body-text' }, { status: 400 }), false, false],
    ['409', async () => Response.json({ error: 'body-text' }, { status: 409 }), true, false],
    ['429', async () => new Response('body-text', { status: 429 }), true, false],
    ['HTML error', async () => new Response('<h1>body-text</h1>', { status: 502 }), true, false],
    ['HTML with status 200', async () => new Response('<h1>body-text</h1>'), true, false],
    ['no connection', async () => Promise.reject(new TypeError('sk_abc body-text')), true, false]
  ])('%s is a GatewayError without the key or the body', async (_name, respond, retryable, notFound, more = {}, message = /acme/) => {
    const err = await fails(respond, more);
    expect(err.message).toMatch(message);
    expect(err).toBeInstanceOf(GatewayError);
    expect(err).toMatchObject({ retryable, notFound });
    expect(err.message).toContain('acme');
    expect(err.message + err.stack + String(err.cause)).not.toMatch(/sk_abc|body-text/);
  });

  test('times out, also while the body is being sent', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/body') res.write('{');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)));
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    try {
      for (const path of ['/', '/body']) {
        const err = await gatewayFetch(`http://127.0.0.1:${port}${path}`, {}, { name: 'acme', timeout: 50 }).catch((e) => e);
        expect(err).toBeInstanceOf(GatewayError);
        expect(err).toMatchObject({ retryable: true, notFound: false });
        expect(err.message).toContain('in time');
      }
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
