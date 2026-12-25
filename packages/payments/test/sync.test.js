import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test, expect, afterEach, vi } from 'vitest';
import { setLogOutput } from 'gluon-cms';
import { GatewayError, gatewayFetch } from '../src/index.js';
import { receiptNumber } from '../src/receipts.js';
import { sync } from '../src/sync.js';
import { anyone, testAdapter } from '../../gluon-cms/test/fixtures.js';
import { eventsOf, hang, makePayments, pendingPayment, stored } from './helpers.js';

vi.mock('../src/receipts.js', async (original) => {
  const real = /** @type {any} */ (await original());
  return { ...real, receiptNumber: vi.fn(real.receiptNumber) };
});

const DAY = 86_400_000;
const DB = process.env.GLUON_TEST_DB ?? 'sqlite';
const NUMBER = /^R-\d{4}-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/;

/** @type {any} */
let site;
afterEach(async () => {
  setLogOutput(null);
  await site?.cms.close();
  site = null;
  vi.mocked(receiptNumber).mockClear();
});

const setup = async (over, config) => (site = await makePayments(over, config));
const without = (doc, ...names) => Object.fromEntries(Object.entries(doc).filter(([k]) => !names.includes(k)));
const donations = { slug: 'donations', access: { read: anyone }, fields: [{ name: 'note', type: 'text' }] };
const thank = ({ req }) => req.cms.create({ collection: 'donations', data: { note: 'thanks' }, req, overrideAccess: true });
const countOf = async (collection) => (await site.cms.count({ collection, overrideAccess: true })).totalDocs;

describe('sync', () => {
  test('a paid payment gets its number, its queued receipt, one event and onPaid', async () => {
    const onPaid = vi.fn();
    const { ctx, cms, control } = await setup({ onPaid });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);

    const result = await sync(ctx, id, 'webhook');
    expect(result).toMatchObject({ changed: true, repaired: ['paid'], payment: { id, status: 'paid', revision: 1 } });
    const doc = await stored(cms, id);
    expect(doc).toMatchObject({ status: 'paid', receiptStatus: 'pending', revision: 1, payerName: 'Mariam Haddad' });
    expect(doc.receiptNumber).toMatch(NUMBER);
    expect(doc.paidAt).toBe((await site.gateway.fetch(ref)).paidAt);
    expect(doc.receiptNextAt).toBeTruthy();
    expect(doc.checkedAt).toBeTruthy();
    expect(Date.parse(doc.nextCheckAt) - Date.parse(doc.paidAt)).toBe(DAY);
    expect(await eventsOf(cms, id)).toMatchObject([{ source: 'webhook', change: 'status: pending → paid' }]);

    expect(onPaid).toHaveBeenCalledTimes(1);
    const { payment } = onPaid.mock.calls[0][0];
    expect(payment).toMatchObject({ id, status: 'paid', receiptNumber: doc.receiptNumber });
    for (const p of [payment, result.payment]) expect(p).not.toHaveProperty('returnTokenHash');

    // Again: nothing new, but the check is noted.
    const again = await sync(ctx, id, 'check');
    expect(again).toMatchObject({ changed: false, repaired: [], payment: { status: 'paid' } });
    expect(onPaid).toHaveBeenCalledTimes(1);
    expect(await eventsOf(cms, id)).toHaveLength(1);
  });

  async function twenty(config) {
    const onPaid = vi.fn(thank);
    const { ctx, cms, control } = await setup({ onPaid }, { collections: [donations], ...config });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    const results = await Promise.all(Array.from({ length: 20 }, () => sync(ctx, id, 'webhook')));
    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(onPaid).toHaveBeenCalledTimes(1);
    expect(await countOf('donations')).toBe(1);
    expect(await eventsOf(cms, id)).toHaveLength(1);
    const { receiptNumber: number } = await stored(cms, id);
    expect(number).toMatch(NUMBER);
    expect(new Set(results.map((r) => r.payment.receiptNumber))).toEqual(new Set([number]));
  }

  test('twenty syncs at once give one receipt number and one onPaid', () => twenty());

  test.runIf(DB === 'sqlite')('the same with a SQLite file', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gluon-payments-'));
    try {
      await twenty({ db: testAdapter({ url: `file:${path.join(dir, 'test.db')}` }) });
      await site.cms.close();
      site = null;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('twenty syncs of an unchanged payment ask the gateway once each', async () => {
    const { ctx, cms, control } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    await sync(ctx, id, 'webhook');
    control.calls.fetch = 0;
    const results = await Promise.all(Array.from({ length: 20 }, () => sync(ctx, id, 'check')));
    expect(results.every((r) => !r.changed && r.payment.status === 'paid')).toBe(true);
    expect(control.calls.fetch).toBe(20);
    expect(await eventsOf(cms, id)).toHaveLength(1);
  });

  test('payments synced at the same time do not wait for one gateway', async () => {
    const { ctx, control, gateway } = await setup();
    const slow = await pendingPayment(site);
    const fast = await pendingPayment(site);
    control.pay(fast.ref);
    const { fetch } = gateway;
    let release;
    const held = new Promise((resolve) => (release = resolve));
    gateway.fetch = async (ref) => {
      if (ref === slow.ref) await held;
      return fetch(ref);
    };
    const first = sync(ctx, slow.id, 'check');
    expect((await sync(ctx, fast.id, 'check')).payment.status).toBe('paid');
    release();
    expect((await first).payment.status).toBe('pending');
  });

  test('onPaid that throws saves nothing, and the next sync succeeds', async () => {
    const onPaid = vi.fn().mockRejectedValueOnce(new Error('no stock'));
    const { ctx, cms, control } = await setup({ onPaid });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    const before = await stored(cms, id);
    await expect(sync(ctx, id, 'webhook')).rejects.toThrow('no stock');
    expect(await stored(cms, id)).toEqual(before);
    expect(await eventsOf(cms, id)).toEqual([]);

    expect((await sync(ctx, id, 'check')).payment.status).toBe('paid');
    expect(onPaid).toHaveBeenCalledTimes(2);
  });

  test.each(['fail', 'expire'])('after "%s", a payment that is paid after all is tried again when onPaid throws', async (end) => {
    const onPaid = vi.fn().mockRejectedValueOnce(new Error('no stock'));
    const { ctx, pay, cms, control } = await setup({ onPaid });
    const { id, ref } = await pendingPayment(site);
    control[end](ref);
    await sync(ctx, id, 'check');
    const ended = await stored(cms, id);
    expect(ended.nextCheckAt).toBeNull();
    control.pay(ref);
    await expect(sync(ctx, id, 'webhook')).rejects.toThrow('no stock');
    expect(await stored(cms, id)).toMatchObject({ status: ended.status, revision: ended.revision + 1, nextCheckAt: expect.any(String) });

    // A gateway that does not answer does not end it either.
    control.failNext('fetch');
    expect(await pay.runOnce()).toMatchObject({ checked: 1, errors: 1 });
    ctx.now = () => new Date(Date.now() + DAY / 12);
    expect(await pay.runOnce()).toMatchObject({ checked: 1, errors: 0 });
    expect((await stored(cms, id)).status).toBe('paid');
    expect(onPaid).toHaveBeenCalledTimes(2);
  });

  test('the retry does not overwrite what somebody else saved while onPaid ran', async () => {
    const { ctx, cms, control } = await setup({
      onPaid: () => {
        throw new Error('no stock');
      }
    });
    const { id, ref } = await pendingPayment(site);
    control.fail(ref);
    await sync(ctx, id, 'check');
    control.pay(ref);
    const { transaction } = cms;
    vi.spyOn(cms, 'transaction').mockImplementationOnce(async (fn) => {
      await transaction(fn).catch(() => {});
      const { revision } = await stored(cms, id);
      const entity = cms.model.collections.get('payments');
      await cms.adapter.updateIf({ entity, id, expect: { revision }, values: { revision: revision + 1 } });
      throw new Error('no stock');
    });
    await expect(sync(ctx, id, 'webhook')).rejects.toThrow('no stock');
    expect(await stored(cms, id)).toMatchObject({ status: 'failed', nextCheckAt: null, revision: 2 });
  });

  test('onPaid that has not ended after 30 seconds is logged, once per call', async () => {
    const error = vi.fn();
    setLogOutput({ info() {}, warn() {}, error });
    const timer = vi.spyOn(globalThis, 'setTimeout');
    let hasRef;
    const { ctx, control } = await setup({ onPaid: () => void (hasRef = timer.mock.results.at(-1).value.hasRef()) });
    const quick = await pendingPayment(site);
    control.pay(quick.ref);
    await sync(ctx, quick.id, 'webhook');
    timer.mockRestore();
    expect(hasRef).toBe(false);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const before = [];
      ctx.options.onPaid = async () => {
        await vi.advanceTimersByTimeAsync(29_999);
        before.push(error.mock.calls.length);
        await vi.advanceTimersByTimeAsync(100_000);
      };
      const { id, ref } = await pendingPayment(site);
      control.pay(ref);
      expect((await sync(ctx, id, 'webhook')).payment.status).toBe('paid');
      expect(before).toEqual([0]);
      expect(error.mock.calls).toEqual([[expect.stringMatching(new RegExp(`onPaid.*${id}.*30 seconds`))]]);
      // Its timer is cleared, also after an error.
      ctx.options.onPaid = () => {
        throw new Error('no stock');
      };
      const other = await pendingPayment(site);
      control.pay(other.ref);
      await expect(sync(ctx, other.id, 'webhook')).rejects.toThrow('no stock');
      await vi.advanceTimersByTimeAsync(100_000);
      expect(error).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('writes made in onPaid with req roll back too', async () => {
    let fail = true;
    const onPaid = async (args) => {
      await thank(args);
      if (fail) throw new Error('later step failed');
    };
    const { ctx, control } = await setup({ onPaid }, { collections: [donations] });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    await expect(sync(ctx, id, 'webhook')).rejects.toThrow('later step failed');
    expect(await countOf('donations')).toBe(0);
    fail = false;
    await sync(ctx, id, 'webhook');
    expect(await countOf('donations')).toBe(1);
  });

  // Only a real server shows this: it ends an aborted transaction without an error.
  test.runIf(DB === 'postgres')('onPaid that hides a database error saves nothing, and says so', async () => {
    const onPaid = vi.fn(async ({ req }) => {
      if (onPaid.mock.calls.length > 1) return;
      await req.cms.adapter.run('select 1/0', req.transaction).catch(() => {});
    });
    const { ctx, cms, control } = await setup({ onPaid });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    await expect(sync(ctx, id, 'webhook')).rejects.toThrow('onPaid');
    expect(await stored(cms, id)).toMatchObject({ status: 'pending', revision: 0, receiptNumber: null });
    expect(await eventsOf(cms, id)).toEqual([]);
    expect((await sync(ctx, id, 'check')).payment.status).toBe('paid');
    expect((await stored(cms, id)).status).toBe('paid');
  });

  test('sync inside onPaid is refused at once, for the same payment and for another', async () => {
    let inner;
    const onPaid = ({ payment }) => sync(ctx, inner ?? payment.id, 'check');
    const { ctx, cms, control } = await setup({ onPaid });
    const { id, ref } = await pendingPayment(site);
    const other = await pendingPayment(site);
    control.pay(ref);
    for (inner of [undefined, other.id]) {
      await expect(sync(ctx, id, 'webhook')).rejects.toThrow('inside onPaid');
      expect((await stored(cms, id)).status).toBe('pending');
    }
    expect(control.calls.fetch).toBe(2);
  }, 5000);

  test('work that onPaid leaves running waits its turn like any other', async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    let others = [];
    const later = [];
    const onPaid = () => {
      if (!later.length) for (const p of others) later.push(gate.then(() => sync(ctx, p.id, 'check')));
    };
    const { ctx, control } = await setup({ onPaid });
    const { id, ref } = await pendingPayment(site);
    others = [await pendingPayment(site), await pendingPayment(site), await pendingPayment(site)];
    for (const r of [ref, ...others.map((p) => p.ref)]) control.pay(r);
    await sync(ctx, id, 'webhook');
    release();
    const results = await Promise.all(later);
    expect(results.map((r) => r.payment.status)).toEqual(['paid', 'paid', 'paid']);
  });

  test('a save made during the lookup is not overwritten: the gateway is asked again', async () => {
    const { ctx, cms, control, gateway } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    await sync(ctx, id, 'webhook');
    const old = await gateway.fetch(ref);
    control.refund(ref, 500);
    const { fetch } = gateway;
    // This caller gets an answer from before the refund, while another one saves the refund.
    gateway.fetch = async () => {
      gateway.fetch = fetch;
      await sync(ctx, id, 'webhook');
      return old;
    };
    await sync(ctx, id, 'check');
    expect(await stored(cms, id)).toMatchObject({ refundedAmount: 500, revision: 3 });
    expect((await eventsOf(cms, id)).map((e) => e.change)).toEqual(['status: pending → paid', 'refunded: 0 → 500']);
  });

  test('gives up after five lost saves', async () => {
    const { ctx, cms, control, gateway } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    const { fetch } = gateway;
    const entity = cms.model.collections.get('payments');
    gateway.fetch = async (r) => {
      const { revision } = await stored(cms, id);
      await cms.adapter.updateIf({ entity, id, expect: { revision }, values: { revision: revision + 1 } });
      return fetch(r);
    };
    await expect(sync(ctx, id, 'webhook')).rejects.toThrow(id);
    expect(control.calls.fetch).toBe(5);
    expect((await stored(cms, id)).status).toBe('pending');
    // With nothing to save but the time of the check, losing is not an error.
    gateway.fetch = fetch;
    await sync(ctx, id, 'webhook');
    gateway.fetch = async (r) => {
      const { revision } = await stored(cms, id);
      await cms.adapter.updateIf({ entity, id, expect: { revision }, values: { revision: revision + 1 } });
      return fetch(r);
    };
    expect(await sync(ctx, id, 'check')).toMatchObject({ changed: false, payment: { status: 'paid' } });
  });

  test('a receipt number already used: another is tried', async () => {
    const { ctx, cms, control } = await setup();
    vi.mocked(receiptNumber).mockReturnValueOnce('R-2026-AAAAAAAA').mockReturnValueOnce('R-2026-AAAAAAAA');
    const a = await pendingPayment(site);
    const b = await pendingPayment(site);
    for (const p of [a, b]) {
      control.pay(p.ref);
      await sync(ctx, p.id, 'webhook');
    }
    expect((await stored(cms, a.id)).receiptNumber).toBe('R-2026-AAAAAAAA');
    const second = (await stored(cms, b.id)).receiptNumber;
    expect(second).toMatch(NUMBER);
    expect(second).not.toBe('R-2026-AAAAAAAA');
  });

  test('amount mismatch is never paid', async () => {
    const onPaid = vi.fn();
    const { ctx, cms, control } = await setup({ onPaid });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref, { amount: 100 });
    for (const source of ['webhook', 'check']) await sync(ctx, id, source);
    expect(await stored(cms, id)).toMatchObject({
      status: 'pending', needsReview: true, reviewReason: 'amount-mismatch', receiptNumber: null, paidAt: null, receiptStatus: 'none'
    });
    expect(onPaid).not.toHaveBeenCalled();
  });

  test('refunds and disputes are recorded and named as repaired', async () => {
    const { ctx, cms, control } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    control.refund(ref, 500);
    control.dispute(ref);
    expect((await sync(ctx, id, 'reconciliation')).repaired).toEqual(['paid', 'refund', 'dispute']);
    control.refund(ref, 0);
    expect((await sync(ctx, id, 'reconciliation')).repaired).toEqual(['refund']);
    expect(await stored(cms, id)).toMatchObject({ refundedAmount: 0, disputed: true });
  });
});

describe('payments that are not looked up', () => {
  test('a payment in another mode is not looked up', async () => {
    const { ctx, cms, control } = await setup();
    const { id } = await pendingPayment(site, { mode: 'live' });
    const before = await stored(cms, id);
    expect(await sync(ctx, id, 'check')).toMatchObject({ changed: false, repaired: [], payment: { id } });
    expect(control.calls.fetch).toBe(0);
    expect(await stored(cms, id)).toEqual(before);
  });

  test('nor one whose gateway is gone, or that has no checkout yet', async () => {
    const { ctx, cms, control } = await setup();
    const gone = await pendingPayment(site, { gateway: 'old' });
    const none = await cms.create({
      collection: 'payments',
      data: { status: 'created', amount: 1, currency: 'AED', gateway: 'test', mode: 'test' },
      overrideAccess: true
    });
    for (const { id } of [gone, none]) expect((await sync(ctx, id, 'check')).changed).toBe(false);
    expect(control.calls.fetch).toBe(0);
    await expect(sync(ctx, 'nope', 'check')).rejects.toThrow('not found');
  });
});

describe('when the lookup fails', () => {
  const never = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

  test('HTML error, 429 and timeout leave the payment unchanged and rescheduled', async () => {
    const { ctx, cms, gateway } = await setup();
    for (const respond of [
      async () => new Response('<h1>Bad gateway</h1>', { status: 502 }),
      async () => new Response('', { status: 429 }),
      never
    ]) {
      const { id } = await pendingPayment(site);
      const before = await stored(cms, id);
      gateway.fetch = () => gatewayFetch('https://gateway.test', {}, { name: 'test', timeout: 20, fetch: respond });
      await expect(sync(ctx, id, 'check')).rejects.toMatchObject({ name: 'GatewayError', retryable: true });
      const after = await stored(cms, id);
      const moves = ['nextCheckAt', 'revision', 'updatedAt'];
      expect(without(after, ...moves)).toEqual(without(before, ...moves));
      expect(Date.parse(after.nextCheckAt)).toBe(Date.parse(before.createdAt) + 120_000);
      expect(await eventsOf(cms, id)).toEqual([]);
    }
  });

  test('an adapter that never answers is given up after 30 seconds', async () => {
    const { ctx, cms, gateway } = await setup();
    const { id } = await pendingPayment(site);
    const { error, settledBefore } = await hang(gateway, 'fetch', () => sync(ctx, id, 'check'));
    expect(settledBefore).toBe(false);
    expect(error).toMatchObject({ name: 'GatewayError', retryable: true });
    expect(await stored(cms, id)).toMatchObject({ status: 'pending', checkedAt: null, revision: 1 });
  });

  test('a fault in an adapter is rescheduled too, so it is not repeated every minute', async () => {
    const { ctx, cms, control } = await setup();
    const { id } = await pendingPayment(site);
    control.failNext('fetch', new TypeError('x is undefined'));
    await expect(sync(ctx, id, 'check')).rejects.toThrow('x is undefined');
    expect(Date.parse((await stored(cms, id)).nextCheckAt)).toBeGreaterThan(Date.now());
  });

  test.each([null, undefined])('an adapter that answers %s has not answered', async (answer) => {
    const { ctx, cms, gateway } = await setup();
    const { id } = await pendingPayment(site);
    gateway.fetch = async () => answer;
    await expect(sync(ctx, id, 'check')).rejects.toBeInstanceOf(GatewayError);
    const doc = await stored(cms, id);
    expect(doc.checkedAt).toBeNull();
    expect(Date.parse(doc.nextCheckAt)).toBeGreaterThan(Date.now());
  });

  test('a failed check of a paid payment is repeated a day later, then the plan goes on', async () => {
    const { ctx, cms, control } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    const { paidAt } = (await sync(ctx, id, 'check')).payment;
    const day = (n) => new Date(Date.parse(paidAt) + n * DAY);
    const nextAfter = async (n, fails) => {
      if (fails) control.failNext('fetch');
      const run = sync({ ...ctx, now: () => day(n) }, id, 'check');
      if (fails) await expect(run).rejects.toBeInstanceOf(GatewayError);
      else await run;
      return (await stored(cms, id)).nextCheckAt;
    };
    expect(await nextAfter(30, true)).toBe(day(31).toISOString());
    expect(await nextAfter(31, false)).toBe(day(90).toISOString());
    expect(await nextAfter(180, true)).toBe(day(181).toISOString());
    expect(await nextAfter(181, false)).toBeNull();
    expect(await stored(cms, id)).toMatchObject({ status: 'paid', needsReview: false });
  });

  test('after the last check an open payment needs review, so none is left unwatched', async () => {
    const { ctx, cms, control } = await setup();
    const late = { ...ctx, now: () => new Date(Date.now() + 15 * DAY) };
    const { id } = await pendingPayment(site);
    control.failNext('fetch');
    await expect(sync(late, id, 'check')).rejects.toMatchObject({ name: 'GatewayError' });
    expect(await stored(cms, id)).toMatchObject({ status: 'pending', nextCheckAt: null, needsReview: true, reviewReason: 'still-open' });
    expect(await eventsOf(cms, id)).toMatchObject([{ change: 'needs review: still-open' }]);

    // An earlier reason says more, and is kept.
    const flagged = await pendingPayment(site, { needsReview: true, reviewReason: 'amount-mismatch' });
    control.failNext('fetch');
    await expect(sync(late, flagged.id, 'check')).rejects.toThrow();
    expect((await stored(cms, flagged.id)).reviewReason).toBe('amount-mismatch');
  });

  test('a paid payment the gateway does not know needs review', async () => {
    const { ctx, cms, control } = await setup();
    const { id, ref } = await pendingPayment(site);
    const missing = () => control.failNext('fetch', Object.assign(new Error('gone'), { notFound: true }));
    missing();
    await expect(sync(ctx, id, 'check')).rejects.toThrow('gone');
    expect((await stored(cms, id)).needsReview).toBe(false);

    control.pay(ref);
    await sync(ctx, id, 'check');
    missing();
    expect(await sync(ctx, id, 'check')).toMatchObject({
      changed: true, repaired: [], payment: { status: 'paid', needsReview: true, reviewReason: 'not-found-at-gateway' }
    });
    missing();
    expect((await sync(ctx, id, 'check')).changed).toBe(false);
  });
});

test('the audit log names a payment also when its long reference is redacted', async () => {
  const audit = [];
  const { ctx, cms, control, gateway } = await setup({}, { audit: { sinks: [(event) => void audit.push(event)] } });
  const { id, ref } = await pendingPayment(site);
  const { fetch } = gateway;
  control.pay(ref, { paymentRef: 'pi_3QK2mzLkdIwHu7ix0aB1cD2e' });
  gateway.fetch = () => fetch(ref);
  await cms.update({
    collection: 'payments', id, overrideAccess: true,
    data: { gatewayRef: 'cs_live_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0u1V2w3X4y5Z6a7B8c9' }
  });
  await sync(ctx, id, 'webhook');
  const [paid] = audit.filter((e) => e.type === 'payment.paid');
  expect(paid.details).toMatchObject({ gatewayRef: '[REDACTED]', paymentRef: 'pi_3QK2mzLkdIwHu7ix0aB1cD2e' });
});

test('a flag is logged when it is raised or its reason changes, not at every check', async () => {
  const warn = vi.fn();
  setLogOutput({ info() {}, warn, error() {} });
  const { ctx, control } = await setup();
  const { id, ref } = await pendingPayment(site);
  const flags = () => warn.mock.calls.flat().filter((line) => String(line).includes('needs review'));
  control.pay(ref, { amount: 1 });
  for (let i = 0; i < 3; i++) await sync(ctx, id, 'check');
  expect(flags()).toEqual([expect.stringContaining(`payment ${id} needs review: amount-mismatch`)]);
  control.pay(ref, { currency: 'USD' });
  for (let i = 0; i < 2; i++) await sync(ctx, id, 'check');
  expect(flags()).toHaveLength(2);
  expect(flags()[1]).toContain('currency-mismatch');

  const open = await pendingPayment(site);
  control.failNext('fetch');
  await expect(sync({ ...ctx, now: () => new Date(Date.now() + 15 * DAY) }, open.id, 'check')).rejects.toThrow();
  expect(flags()[2]).toContain(`payment ${open.id} needs review: still-open`);
  expect(JSON.stringify(warn.mock.calls)).not.toMatch(/mariam|haddad/i);
});

test('payer name and email are not in events, audit or logs', async () => {
  const lines = [];
  const write = (...args) => void lines.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(' '));
  setLogOutput({ info: write, warn: write, error: write });
  const audit = [];
  const onPaid = vi.fn().mockRejectedValueOnce(new Error('no stock'));
  const { ctx, cms, control } = await setup({ onPaid }, { audit: { sinks: [(event) => void audit.push(event)] } });
  const { id, ref } = await pendingPayment(site);
  audit.length = 0;

  control.failNext('fetch');
  await sync(ctx, id, 'check').catch(write);
  control.pay(ref);
  await sync(ctx, id, 'check').catch(write);
  await sync(ctx, id, 'webhook');
  control.refund(ref, 500);
  control.dispute(ref);
  await sync(ctx, id, 'webhook');
  control.pay(ref, { amount: 7 });
  await sync(ctx, id, 'check');
  await cms.settle();

  const own = audit.filter((e) => e.type.startsWith('payment.'));
  expect(own.map((e) => e.type)).toEqual(['payment.paid', 'payment.refunded', 'payment.disputed', 'payment.review']);
  for (const e of own) {
    expect(e.target).toMatchObject({ collection: 'payments', id });
    expect(e.actor.type).toBe('system');
    expect(Object.keys(e.details).sort()).toEqual(['amount', 'currency', 'gatewayRef', 'paymentRef']);
  }
  expect(own[1].details).toMatchObject({ amount: 500, currency: 'AED' });

  const events = await eventsOf(cms, id);
  expect(events.length).toBe(4);
  expect(JSON.stringify([events, audit, lines])).not.toMatch(/Mariam|Haddad|mariam/i);
});
