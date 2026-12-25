import { describe, test, expect, afterEach, vi } from 'vitest';
import { setLogOutput } from 'gluon-cms';
import { deliver, eventsOf, makePayments, pendingPayment, startPayment, stored } from './helpers.js';

const MINUTE = 60_000;
const MB = 1024 * 1024;

/** @type {any} */
let site;
/** @type {string[]} */
let lines;
afterEach(async () => {
  setLogOutput(null);
  await site?.cms.close();
  site = null;
});

async function setup(over, config) {
  lines = [];
  const write = (...args) => void lines.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(' '));
  setLogOutput({ info: write, warn: write, error: write });
  return (site = await makePayments(over, config));
}
const allEvents = async () =>
  (await site.cms.find({ collection: 'payment-events', overrideAccess: true, depth: 0, limit: 0 })).docs;
const post = (body, headers = {}) =>
  new Request('https://example.com/payments/webhook/test', /** @type {any} */ ({ method: 'POST', body, headers, duplex: 'half' }));

describe('webhook', () => {
  test('twenty copies at once', async () => {
    const onPaid = vi.fn();
    const { cms, control } = await setup({ onPaid });
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    const replies = await Promise.all(Array.from({ length: 20 }, () => deliver(site, control.webhookFor(ref))));
    expect(replies.map((r) => r.status)).toEqual(Array(20).fill(200));
    expect(onPaid).toHaveBeenCalledTimes(1);
    expect(await stored(cms, id)).toMatchObject({ status: 'paid', receiptNumber: expect.any(String) });
    expect(await eventsOf(cms, id)).toMatchObject([{ source: 'webhook', change: 'status: pending → paid' }]);
  });

  test('refund before paid', async () => {
    const { cms, control } = await setup();
    const { id, ref } = await startPayment(site);
    control.refund(ref, 500);
    expect((await deliver(site, control.webhookFor(ref))).status).toBe(200);
    expect(await stored(cms, id)).toMatchObject({ status: 'pending', refundedAmount: 500, receiptNumber: null });
    control.pay(ref);
    expect((await deliver(site, control.webhookFor(ref))).status).toBe(200);
    expect(await stored(cms, id)).toMatchObject({ status: 'paid', refundedAmount: 500, receiptNumber: expect.any(String) });
    expect((await eventsOf(cms, id)).map((e) => e.change)).toEqual(['refunded: 0 → 500', 'status: pending → paid']);
  });

  test('forged', async () => {
    const { cms, control } = await setup();
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    const reply = await deliver(site, control.webhookFor(ref, 'wrong secret'));
    expect(reply.status).toBe(400);
    expect(control.calls.fetch).toBe(0);
    expect((await stored(cms, id)).status).toBe('pending');
    expect(await allEvents()).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('test');
    expect(lines[0]).toContain('not genuine');
    expect(lines[0]).not.toContain(ref);
  });

  test('unknown payment, twice', async () => {
    const { control, gateway } = await setup();
    const { ref } = await gateway.createCheckout({ id: 'other', site: 'default', amount: 1, currency: 'AED', returnUrl: 'https://example.com/' });
    const replies = await Promise.all([1, 2, 3].map(() => deliver(site, control.webhookFor(ref))));
    replies.push(await deliver(site, control.webhookFor(ref)));
    expect(replies.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const events = await allEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ payment: null, source: 'webhook', gateway: 'test', gatewayRef: ref });
    expect(control.calls.fetch).toBe(0);
  });

  test('an unknown payment of another site, or of no named site, is not noted', async () => {
    const { control, gateway } = await setup();
    const { ref } = await gateway.createCheckout({ id: 'other', site: 'other', amount: 1, currency: 'AED', returnUrl: 'https://example.com/' });
    expect((await deliver(site, control.webhookFor(ref))).status).toBe(200);
    gateway.readWebhook = async () => ({ refs: [{ ref: 'r1' }, { paymentRef: 'p1' }] });
    expect((await deliver(site, post('x'))).status).toBe(200);
    expect(await allEvents()).toEqual([]);
    expect(lines).toEqual([]);
  });

  test('a known payment is looked up whatever the webhook says of its site', async () => {
    const { cms, control, gateway } = await setup();
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    gateway.readWebhook = async () => ({ refs: [{ ref, site: 'other' }] });
    expect((await deliver(site, post('x'))).status).toBe(200);
    expect((await stored(cms, id)).status).toBe('paid');
  });

  test('a payment is found by its payment reference, at the same gateway and in the same mode', async () => {
    const { cms, control, gateway } = await setup();
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    await site.pay.sync(id);
    const { paymentRef } = await stored(cms, id);
    control.refund(ref, 500);
    gateway.readWebhook = async () => ({ refs: [{ paymentRef }, { paymentRef }] });
    const { calls } = control;
    const before = calls.fetch;
    expect((await deliver(site, post('x'))).status).toBe(200);
    expect(calls.fetch).toBe(before + 1);
    expect((await stored(cms, id)).refundedAmount).toBe(500);

    gateway.readWebhook = async () => ({ refs: [{ paymentRef, site: 'default' }] });
    gateway.mode = 'live';
    expect((await deliver(site, post('x'))).status).toBe(200);
    expect(calls.fetch).toBe(before + 1);
    expect((await allEvents()).filter((e) => e.change === 'unknown payment')).toMatchObject([{ gatewayRef: paymentRef }]);
  });

  test('an unknown reference with the id of a payment here: that payment is looked up, unless it is not at this gateway', async () => {
    const { cms, control, gateway } = await setup();
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    gateway.readWebhook = async () => ({ refs: [{ paymentRef: 'new', paymentId: id, site: 'default' }] });
    expect((await deliver(site, post('x'))).status).toBe(200);
    expect((await stored(cms, id)).status).toBe('paid');
    const unknown = async () => (await allEvents()).filter((e) => e.change === 'unknown payment').map((e) => e.gatewayRef).sort();
    expect(await unknown()).toEqual([]);

    const { fetch: before } = control.calls;
    const other = await pendingPayment(site, { gateway: 'old', returnTokenHash: 'h1' });
    const live = await pendingPayment(site, { mode: 'live', returnTokenHash: 'h2' });
    const bare = await cms.create({ collection: 'payments', data: { status: 'created', amount: 1, currency: 'AED', gateway: 'test', mode: 'test' }, overrideAccess: true });
    const refs = [other.id, live.id, bare.id, 'nobody'].map((paymentId, i) => ({ paymentRef: `r${i}`, paymentId, site: 'default' }));
    gateway.readWebhook = async () => ({ refs });
    expect((await deliver(site, post('x'))).status).toBe(200);
    expect(await unknown()).toEqual(['r0', 'r1', 'r2', 'r3']);
    expect(control.calls.fetch).toBe(before);
  });

  test('lookup fails: 500, and a later runOnce repairs it', async () => {
    const { cms, control, ctx, pay } = await setup();
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    control.failNext('fetch');
    expect((await deliver(site, control.webhookFor(ref))).status).toBe(500);
    expect((await stored(cms, id)).status).toBe('pending');
    expect(lines.join('\n')).toContain(id);
    ctx.now = () => new Date(Date.now() + 3 * MINUTE);
    expect(await pay.runOnce()).toEqual({ checked: 1, receipts: 0, errors: 0, receiptsFailed: 0 });
    expect((await stored(cms, id)).status).toBe('paid');
  });

  test('onPaid throws: 500, and the copy the gateway sends later succeeds', async () => {
    const onPaid = vi.fn().mockRejectedValueOnce(new Error('no stock'));
    const { cms, control } = await setup({ onPaid });
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    expect((await deliver(site, control.webhookFor(ref))).status).toBe(500);
    expect((await stored(cms, id)).status).toBe('pending');
    expect((await deliver(site, control.webhookFor(ref))).status).toBe(200);
    expect((await stored(cms, id)).status).toBe('paid');
  });

  test('one failing payment does not stop the others in the same webhook', async () => {
    const { cms, control, gateway } = await setup();
    const [a, b] = [await startPayment(site), await startPayment(site)];
    for (const { ref } of [a, b]) control.pay(ref);
    gateway.readWebhook = async () => ({ refs: [{ ref: a.ref }, { ref: b.ref }, { ref: b.ref }] });
    control.failNext('fetch');
    expect((await deliver(site, post('x'))).status).toBe(500);
    expect((await stored(cms, a.id)).status).toBe('pending');
    expect((await stored(cms, b.id)).status).toBe('paid');
    expect(control.calls.fetch).toBe(2);
  });

  test('unknown gateway', async () => {
    const { control } = await setup();
    expect((await deliver(site, control.webhookFor('x'), 'nope')).status).toBe(404);
    expect(control.calls.readWebhook).toBe(0);
  });

  test('body over 1 MB', async () => {
    const { gateway } = await setup();
    const readWebhook = vi.spyOn(gateway, 'readWebhook').mockResolvedValue({ refs: [] });
    expect((await deliver(site, post(new Uint8Array(MB)))).status).toBe(200);
    expect(readWebhook.mock.calls[0][0].rawBody).toHaveLength(MB);
    expect((await deliver(site, post(new Uint8Array(MB + 1)))).status).toBe(413);
    expect((await deliver(site, post('x', { 'content-length': String(MB + 1) }))).status).toBe(413);

    // Without a length and without an end: reading stops at the limit.
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(MB / 4));
      },
      cancel: () => void (cancelled = true)
    });
    expect((await deliver(site, post(endless))).status).toBe(413);
    expect(pulled).toBeLessThan(10);
    expect(cancelled).toBe(true);
    expect(readWebhook).toHaveBeenCalledTimes(1);
  });

  test('many one-byte chunks are copied, not kept', async () => {
    const { gateway } = await setup();
    const readWebhook = vi.spyOn(gateway, 'readWebhook').mockResolvedValue({ refs: [] });
    const length = 40_000;
    // One object for every chunk, so a chunk that is kept shows the last byte instead of its own.
    const chunk = new Uint8Array(1);
    let sent = 0;
    const body = new ReadableStream(
      {
        pull(controller) {
          if (sent === length) return controller.close();
          chunk[0] = sent++ % 251;
          controller.enqueue(chunk);
        }
      },
      { highWaterMark: 0 }
    );
    expect((await deliver(site, post(body))).status).toBe(200);
    const { rawBody } = readWebhook.mock.calls[0][0];
    expect(Buffer.compare(rawBody, Uint8Array.from({ length }, (_, i) => i % 251))).toBe(0);
    // An adapter that uses `buffer` gets the body and nothing else.
    expect(rawBody.buffer.byteLength).toBe(length);
  });

  test('a body that cannot be read: 413 if the server found it too large, else 400', async () => {
    await setup();
    const broken = (error) => post(new ReadableStream({ pull: (controller) => controller.error(error) }));
    expect((await deliver(site, broken(Object.assign(new Error('too large'), { status: 413 })))).status).toBe(413);
    expect((await deliver(site, broken(new Error('aborted')))).status).toBe(400);
  });

  test('form-encoded body reaches the adapter as bytes', async () => {
    const { gateway } = await setup();
    const readWebhook = vi.spyOn(gateway, 'readWebhook').mockResolvedValue({ refs: [] });
    const reply = await deliver(site, post('a=1&b=%D9%85+x', { 'content-type': 'application/x-www-form-urlencoded' }));
    expect(reply.status).toBe(200);
    const { headers, rawBody } = readWebhook.mock.calls[0][0];
    expect(rawBody).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(rawBody)).toBe('a=1&b=%D9%85+x');
    expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded');
  });

  test('a fault in the adapter: 500, and the body is not in the log', async () => {
    const { gateway } = await setup();
    gateway.readWebhook = async ({ rawBody }) => JSON.parse(new TextDecoder().decode(rawBody));
    expect((await deliver(site, post('Mariam Haddad'))).status).toBe(500);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('SyntaxError');
    expect(lines[0]).not.toContain('Mariam');
  });
});
