import { describe, test, expect, afterEach, vi } from 'vitest';
import { setLogOutput } from 'gluon-cms';
import { GatewayError, definePayments, testGateway } from '../src/index.js';
import { reconcile, resolveReview } from '../src/reconcile.js';
import { inTurn } from '../src/store.js';
import { eventsOf, makePayments, pendingPayment, stored } from './helpers.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** @type {any} */
let site;
/** Everything logged, as text. @type {string[]} */
let lines;
afterEach(async () => {
  await site?.cms.close();
  setLogOutput(null);
  site = null;
});

async function setup(over, config) {
  lines = [];
  const write = (...args) => void lines.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(' '));
  setLogOutput({ info: write, warn: write, error: write });
  return (site = await makePayments(over, config));
}
const period = () => ({ from: new Date(Date.now() - DAY), to: new Date(Date.now() + DAY) });
const run = (over) => reconcile(site.ctx, { ...period(), ...over });
const types = ({ differences }) => differences.map((d) => d.type);
const runs = async () =>
  (await site.cms.find({ collection: 'payment-reconciliations', sort: 'startedAt', depth: 0, limit: 0, overrideAccess: true })).docs;
/** Change a payment directly. */
const change = async (id, values) => {
  const { revision } = await stored(site.cms, id);
  const entity = site.cms.model.collections.get('payments');
  expect(await site.cms.adapter.updateIf({ entity, id, expect: { revision }, values })).toBeTruthy();
};
/** A payment that is paid in Gluon and at the gateway. */
async function paidPayment(over) {
  const made = await pendingPayment(site, over);
  site.control.pay(made.ref);
  await site.pay.sync(made.id);
  return made;
}
/** One gateway payment as `list` gives it. */
const listed = (over = {}) => ({
  ref: 'r1', paymentId: 'gone', site: 'default', state: 'paid', amount: 25000, currency: 'AED',
  refunded: 0, disputed: false, paidAt: null, paymentRef: null, ...over
});
/** Make the gateway's `list` give these. */
const lists = (snapshots, gateway = site.gateway) => {
  gateway.list = vi.fn(async function* () {
    yield* snapshots;
  });
};

describe('what is compared', () => {
  test('nothing to report', async () => {
    await setup();
    await paidPayment();
    await pendingPayment(site);
    expect(await run()).toEqual({
      id: expect.any(String), checked: 2, checkedWith: { test: 2 }, repaired: 0, needsReview: 0, uncompared: 0, differences: [], unchecked: []
    });
  });

  test('a missed payment is repaired, with its receipt', async () => {
    const send = vi.fn(async () => {});
    const { cms, control } = await setup({}, { email: { send, from: 'aid@example.com' } });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    const result = await run();
    expect(result).toMatchObject({ checked: 1, repaired: 1, needsReview: 0 });
    expect(result.differences).toEqual([{ type: 'repaired-paid', paymentId: id, ref, gateway: 'test', detail: expect.any(String) }]);
    await cms.settle();
    expect(await stored(cms, id)).toMatchObject({ status: 'paid', receiptStatus: 'sent' });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await eventsOf(cms, id)).map((e) => e.source)).toEqual(['reconciliation']);
  });

  test('a missed refund and a missed dispute are repaired, and count as one payment', async () => {
    const { cms, control } = await setup();
    const { id, ref } = await paidPayment();
    control.refund(ref, 500);
    control.dispute(ref);
    const result = await run();
    expect(types(result)).toEqual(['repaired-refund', 'repaired-dispute']);
    expect(result).toMatchObject({ checked: 1, repaired: 1, needsReview: 0 });
    expect(await stored(cms, id)).toMatchObject({ refundedAmount: 500, disputed: true });
  });

  test('a second run finds nothing to repair', async () => {
    const { control } = await setup();
    const { ref } = await pendingPayment(site);
    control.pay(ref, { refunded: 500, disputed: true });
    expect(types(await run())).toEqual(['repaired-paid', 'repaired-refund', 'repaired-dispute']);
    expect(await run()).toMatchObject({ checked: 1, repaired: 0, differences: [] });
  });

  test.each([
    ['amount', 'amount-mismatch', { amount: 1 }],
    ['currency', 'currency-mismatch', { currency: 'USD' }],
    ['not-found-at-gateway', 'id-mismatch', { paymentId: 'other' }]
  ])('%s: a difference (%s) needs review, in every run until it is resolved', async (type, reason, over) => {
    const { cms, ctx, control } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref, over);
    for (let i = 0; i < 2; i++) {
      const result = await run();
      expect(result).toMatchObject({ checked: 1, repaired: 0, needsReview: 1 });
      expect(result.differences.filter((d) => d.paymentId === id)).toEqual([
        { type, reason, paymentId: id, ref, gateway: 'test', detail: expect.any(String) }
      ]);
    }
    expect(await stored(cms, id)).toMatchObject({ status: 'pending', needsReview: true, reviewReason: reason });
    expect(await resolveReview(ctx, id, reason)).toEqual({ resolved: true, reason });
    const after = await run();
    expect(after.needsReview).toBe(0);
    expect(after.differences.filter((d) => d.paymentId === id)).toEqual([]);
  });

  test('paid in Gluon, not paid or not found at the gateway: needs review, never undone', async () => {
    const { cms, gateway, control } = await setup();
    const [a, b] = [await paidPayment(), await paidPayment()];
    control.pay(a.ref, { state: 'open' });
    const { fetch } = gateway;
    gateway.fetch = async (ref) => {
      if (ref === b.ref) throw new GatewayError('no such payment', { notFound: true });
      return fetch(ref);
    };
    const result = await run();
    expect(result.differences.map(({ type, paymentId }) => [type, paymentId]).sort()).toEqual(
      [['not-found-at-gateway', b.id], ['not-paid-at-gateway', a.id]]
    );
    expect(result.needsReview).toBe(2);
    for (const { id } of [a, b]) expect((await stored(cms, id)).status).toBe('paid');
  });

  test('another reason than the resolved one is reported', async () => {
    const { ctx, control } = await setup();
    const { id, ref } = await paidPayment();
    control.pay(ref, { state: 'open' });
    await run();
    await resolveReview(ctx, id, 'not-paid-at-gateway');
    control.pay(ref, { currency: 'USD' });
    expect(types(await run())).toEqual(['currency']);
    // Nor does the first come back once the second is resolved.
    await resolveReview(ctx, id, 'currency-mismatch');
    control.pay(ref, { currency: 'AED' });
    expect(await run()).toMatchObject({ needsReview: 0, differences: [] });
  });

  test('a payment flagged earlier is counted, also when the gateway does not answer', async () => {
    const { control } = await setup();
    const { id } = await pendingPayment(site, { needsReview: true, reviewReason: 'still-open' });
    expect(await run()).toMatchObject({ needsReview: 1, differences: [{ type: 'not-paid-at-gateway', paymentId: id }] });
    control.failNext('fetch');
    const result = await run();
    expect(result.needsReview).toBe(1);
    expect(types(result).sort()).toEqual(['gateway-error', 'not-paid-at-gateway']);
  });

  test('a payment without a reference is not looked up', async () => {
    const { cms, control } = await setup();
    await cms.create({
      collection: 'payments', overrideAccess: true,
      data: { status: 'created', amount: 1, currency: 'AED', site: 'default', gateway: 'test', mode: 'test' }
    });
    expect(await run()).toMatchObject({ checked: 0, differences: [] });
    expect(control.calls.fetch).toBe(0);
  });

  test('only payments made in the period, from `from` until `to`', async () => {
    const { cms } = await setup();
    const from = new Date('2026-03-01T00:00:00Z');
    const to = new Date('2026-03-02T00:00:00Z');
    const made = {};
    for (const at of ['2026-02-28T23:59:59.999Z', '2026-03-01T00:00:00.000Z', '2026-03-01T23:59:59.999Z', '2026-03-02T00:00:00.000Z']) {
      const { id } = await pendingPayment(site);
      await change(id, { createdAt: at });
      made[at] = id;
    }
    expect((await run({ from, to })).checked).toBe(2);
    const checked = [];
    for (const [at, id] of Object.entries(made)) if ((await stored(cms, id)).checkedAt) checked.push(at);
    expect(checked).toEqual(['2026-03-01T00:00:00.000Z', '2026-03-01T23:59:59.999Z']);
    const [row] = await runs();
    expect([row.from, row.to].map((d) => new Date(d).toISOString())).toEqual([from.toISOString(), to.toISOString()]);
  });

  test('250 payments are all checked, also while new ones arrive', async () => {
    const { cms, gateway } = await setup();
    const ids = [];
    for (let i = 0; i < 250; i++) ids.push((await pendingPayment(site)).id);
    const { fetch } = gateway;
    const asked = [];
    gateway.fetch = async (ref) => {
      asked.push(ref);
      if (asked.length % 50 === 0) await inTurn(cms, () => pendingPayment(site));
      return fetch(ref);
    };
    const { checked, differences } = await run();
    expect(differences).toEqual([]);
    expect(new Set(asked).size).toBe(asked.length);
    expect(checked).toBe(asked.length);
    for (const id of ids) expect((await stored(cms, id)).checkedAt).toBeTruthy();
  }, 60_000);

  test('old payments of another gateway or mode are named with their count, not compared', async () => {
    const { cms, gateway } = await setup();
    for (let i = 0; i < 2; i++) await pendingPayment(site, { needsReview: true, reviewReason: 'amount-mismatch' });
    await pendingPayment(site, { gateway: 'old', mode: 'live' });
    const flagged = await pendingPayment(site, { gateway: 'old', mode: 'live', needsReview: true, reviewReason: 'still-open' });
    const live = { ...gateway, mode: 'live', testOnly: false, fetch: vi.fn(), list: undefined };
    const { ctx } = definePayments({ gateways: () => [live], currencies: { AED: {} } }).connect(cms, { worker: false });
    const result = await reconcile(ctx, period());
    // Those of the test gateway are left out, since the site no longer has one.
    expect(result).toMatchObject({ checked: 0, needsReview: 1, uncompared: 2 });
    expect(result.differences).toMatchObject([{ type: 'not-paid-at-gateway', reason: 'still-open', paymentId: flagged.id, gateway: 'old' }]);
    expect(result.unchecked).toEqual([
      'old (live): 2 payments, because the site has no gateway "old"',
      'test (test): 2 payments, because the gateway "test" is now in live mode',
      'test'
    ]);
    expect(live.fetch).not.toHaveBeenCalled();
  });

  test('a payment of a removed gateway that never got a checkout is not counted as left out, but its flag is', async () => {
    await setup();
    const { id } = await pendingPayment(site, { gateway: 'old', mode: 'live' });
    await change(id, { status: 'expired', gatewayRef: null, gatewayKey: null });
    expect(await run()).toMatchObject({ needsReview: 0, uncompared: 0, differences: [], unchecked: [] });
    await change(id, { needsReview: true, reviewReason: 'still-open' });
    expect(await run()).toMatchObject({ needsReview: 1, uncompared: 0, differences: [{ paymentId: id }] });
  });

  test('a flagged test payment of a removed gateway counts while the site has a test gateway', async () => {
    await setup();
    const { id } = await pendingPayment(site, { gateway: 'old', needsReview: true, reviewReason: 'still-open' });
    expect(await run()).toMatchObject({ needsReview: 1, uncompared: 0, differences: [{ paymentId: id }] });
  });
});

describe('payments flagged for review outside the period', () => {
  const flagged = { needsReview: true, reviewReason: 'amount-mismatch' };
  const old = async (over, at = '2026-01-01T00:00:00.000Z') => {
    const made = await pendingPayment(site, over);
    await change(made.id, { createdAt: at });
    return made;
  };

  test('are reported, made before it or after it, and not looked up', async () => {
    const { control } = await setup();
    const before = await old(flagged);
    const after = await old(flagged, new Date(Date.now() + 9 * DAY).toISOString());
    const inside = await pendingPayment(site, flagged);
    await old({});
    const result = await run();
    expect(result).toMatchObject({ checked: 1, needsReview: 3 });
    expect(result.differences.map((d) => d.paymentId).sort()).toEqual([before.id, after.id, inside.id].sort());
    expect(result.differences.every((d) => d.reason === 'amount-mismatch')).toBe(true);
    expect(control.calls.fetch).toBe(1);
  });

  test('are all reported, once each, when there are more than one page', async () => {
    await setup();
    const ids = [];
    for (let i = 0; i < 205; i++) ids.push((await old(flagged)).id);
    const { needsReview, differences } = await run();
    expect(needsReview).toBe(205);
    expect(differences.map((d) => d.paymentId).sort()).toEqual(ids.sort());
  }, 60_000);

  test('are reported once when the list has them too', async () => {
    const { control } = await setup();
    const { id, ref } = await old(flagged);
    control.pay(ref, { amount: 1 });
    lists([listed({ paymentId: id, ref, amount: 1 })]);
    const result = await run();
    expect(result.needsReview).toBe(1);
    expect(types(result)).toEqual(['amount']);
  });

  test('of a removed gateway are reported, but not old tests of a site that is live now', async () => {
    const { cms, gateway } = await setup();
    await old(flagged);
    const { id } = await old({ ...flagged, gateway: 'old', mode: 'live' });
    const live = { ...gateway, mode: 'live', testOnly: false };
    const { ctx } = definePayments({ gateways: () => [live], currencies: { AED: {} } }).connect(cms, { worker: false });
    expect(await reconcile(ctx, period())).toMatchObject({ needsReview: 1, uncompared: 0, differences: [{ paymentId: id }] });
  });
});

describe("the gateway's list", () => {
  test('gets the period; a payment made here that Gluon does not have is reported once', async () => {
    await setup();
    lists([listed(), listed(), listed({ ref: 'r2', state: 'open' })]);
    const { from, to } = period();
    const result = await run({ from, to });
    expect(site.gateway.list).toHaveBeenCalledWith({ from, to });
    expect(result.differences).toEqual([
      { type: 'unknown-here', paymentId: 'gone', ref: 'r1', gateway: 'test', detail: expect.stringContaining('250.00') },
      { type: 'unknown-here', paymentId: 'gone', ref: 'r2', gateway: 'test', detail: expect.stringContaining('open') }
    ]);
    expect(result).toMatchObject({ checked: 0, repaired: 0, needsReview: 0 });
    expect((await site.cms.count({ collection: 'payments', overrideAccess: true })).totalDocs).toBe(0);
  });

  test('payments of another site or without an id are ignored', async () => {
    await setup();
    lists([listed({ site: 'other' }), listed({ site: null }), listed({ paymentId: null })]);
    expect((await run()).differences).toEqual([]);
  });

  test('a payment made before midnight here and after it at the gateway is known', async () => {
    await setup();
    const { id, ref } = await paidPayment();
    lists([listed({ paymentId: id, ref })]);
    const from = new Date(Date.now() + HOUR);
    expect(await run({ from })).toMatchObject({ checked: 0, differences: [] });
  });

  test('a payment listed as paid that is not paid here is synced, also outside the period', async () => {
    const { cms, control } = await setup();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    lists([listed({ paymentId: id, ref }), listed({ paymentId: id, ref })]);
    const from = new Date(Date.now() + HOUR);
    const result = await run({ from });
    expect(result).toMatchObject({ checked: 1, repaired: 1, needsReview: 0 });
    expect(result.differences).toMatchObject([{ type: 'repaired-paid', paymentId: id }]);
    expect((await stored(cms, id)).status).toBe('paid');
  });

  test('a payment paid while the run goes on is repaired, and counts once', async () => {
    const { control } = await setup();
    const { id, ref } = await pendingPayment(site);
    site.gateway.list = async function* () {
      control.pay(ref);
      yield listed({ paymentId: id, ref });
    };
    expect(await run()).toMatchObject({ checked: 1, repaired: 1, differences: [{ type: 'repaired-paid' }] });
  });

  test('what the first part of the run reported is not reported again', async () => {
    const { control } = await setup();
    const [a, b] = [await pendingPayment(site), await pendingPayment(site)];
    control.pay(a.ref, { amount: 1 });
    control.pay(b.ref);
    const { fetch } = site.gateway;
    site.gateway.fetch = async (ref) => {
      if (ref === b.ref) throw new GatewayError('test did not answer in time.', { retryable: true });
      return fetch(ref);
    };
    const result = await run();
    expect(result).toMatchObject({ checked: 1, needsReview: 1 });
    expect(types(result).sort()).toEqual(['amount', 'gateway-error']);
  });

  test('paid at the gateway, but its reference was never saved here', async () => {
    const { cms } = await setup();
    const make = (status) => cms.create({
      collection: 'payments', overrideAccess: true,
      data: { status, amount: 25000, currency: 'AED', site: 'default', gateway: 'test', mode: 'test' }
    });
    const [paid, open] = [await make('expired'), await make('created')];
    lists([listed({ paymentId: paid.id }), listed({ paymentId: open.id, ref: 'r2', state: 'open' })]);
    const { differences } = await run();
    expect(differences).toEqual([{ type: 'unknown-here', paymentId: paid.id, ref: 'r1', gateway: 'test', detail: expect.any(String) }]);
    expect((await stored(cms, paid.id)).status).toBe('expired');
  });

  test('a second paid checkout of a known payment is reported', async () => {
    await setup();
    const { id, ref } = await paidPayment();
    lists([listed({ paymentId: id, ref }), listed({ paymentId: id, ref: 'second' })]);
    expect((await run()).differences).toMatchObject([{ type: 'unknown-here', paymentId: id, ref: 'second' }]);
  });

  test('a long list is read in parts', async () => {
    const { cms } = await setup();
    const { findByIDs } = cms.adapter;
    let most = 0;
    vi.spyOn(cms.adapter, 'findByIDs').mockImplementation((args) => {
      most = Math.max(most, args.ids.length);
      return findByIDs(args);
    });
    let given = 0;
    site.gateway.list = async function* () {
      for (; given < 250; given++) yield listed({ paymentId: `gone-${given}`, ref: `r${given}` });
    };
    expect((await run()).differences).toHaveLength(250);
    expect(most).toBeLessThanOrEqual(100);
  });

  test('a gateway without `list` is named', async () => {
    const { gateway } = await setup();
    delete gateway.list;
    await paidPayment();
    expect(await run()).toMatchObject({ checked: 1, unchecked: ['test'], differences: [] });
  });
});

describe('errors', () => {
  test('one gateway error does not stop the others', async () => {
    const other = { ...testGateway(), name: 'other' };
    const first = testGateway();
    await setup({ gateways: () => [first, other] });
    const a = await pendingPayment({ ...site, gateway: first });
    const b = await pendingPayment({ ...site, gateway: other });
    other.control.pay(b.ref);
    first.fetch = async () => {
      throw new GatewayError('test answered with status 401.');
    };
    first.list = async function* () {
      yield listed();
      throw new GatewayError('test answered with status 401.');
    };
    lists([listed({ ref: 'r9' })], other);
    const { checked, differences } = await run();
    expect(checked).toBe(1);
    const got = differences.map(({ type, gateway, paymentId }) => `${type} ${gateway} ${paymentId ?? ''}`).sort();
    expect(got).toEqual([
      'gateway-error test ', `gateway-error test ${a.id}`, `repaired-paid other ${b.id}`, 'unknown-here other gone', 'unknown-here test gone'
    ]);
    // Staff need the reason, such as a wrong key.
    expect(lines.join()).toContain('401');
  });

  test('error text that can hold payer data is neither stored nor returned nor logged', async () => {
    const { gateway } = await setup();
    await pendingPayment(site);
    gateway.fetch = gateway.list = () => {
      throw new TypeError('mariam@example.com has no card');
    };
    const { differences } = await run();
    expect(types({ differences })).toEqual(['gateway-error', 'gateway-error']);
    const [row] = await runs();
    expect(JSON.parse(row.differences)).toEqual(differences);
    expect(JSON.stringify([differences, row, lines])).not.toMatch(/mariam|haddad/i);
    expect(lines.join()).toContain('TypeError');
  });

  test('a run that the database ends is recorded too', async () => {
    const { cms } = await setup();
    const { find } = cms;
    vi.spyOn(cms, 'find').mockRejectedValueOnce(new Error('connection lost'));
    const result = await run();
    cms.find = find;
    expect(result.differences).toEqual([{ type: 'gateway-error', gateway: null, detail: expect.any(String) }]);
    expect(await runs()).toHaveLength(1);
  });

  test('the counts so far are kept when a later page cannot be loaded', async () => {
    const { cms } = await setup();
    await pendingPayment(site, { gateway: 'old', mode: 'live' });
    for (let i = 0; i < 100; i++) await pendingPayment(site);
    const { find } = cms;
    let pages = 0;
    vi.spyOn(cms, 'find').mockImplementation((args) => {
      if (args.collection === 'payments' && ++pages === 2) throw new Error('connection lost');
      return find(args);
    });
    const result = await run();
    expect(result).toMatchObject({ checked: 99, uncompared: 1 });
    expect(result.unchecked).toHaveLength(1);
    expect(types(result)).toEqual(['gateway-error']);
  });

  test('the findings are given when the run cannot be saved', async () => {
    const { cms, control } = await setup();
    const { ref } = await pendingPayment(site);
    control.pay(ref);
    const { create } = cms;
    vi.spyOn(cms, 'create').mockImplementation((args) => {
      if (args.collection === 'payment-reconciliations') throw Object.assign(new Error('mariam'), { code: 'SQLITE_FULL' });
      return create(args);
    });
    const result = await run();
    expect(result).toMatchObject({ id: null, saveError: expect.stringContaining('SQLITE_FULL'), repaired: 1, differences: [{ type: 'repaired-paid' }] });
    expect(result.saveError).not.toContain('mariam');
  });

  test("an error of Gluon's own says what happened, and one of onPaid whose it is", async () => {
    const { cms, control } = await setup({
      onPaid: () => {
        throw new GatewayError('mariam@example.com');
      }
    });
    const { ref } = await pendingPayment(site);
    control.pay(ref);
    const [paid] = (await run()).differences;
    expect(paid.detail).toContain('onPaid');
    expect(paid.detail).toContain('log');
    expect(lines.join()).toContain('reconcile.test.js');
    expect(lines.join() + paid.detail).not.toContain('mariam');

    control.pay(ref, { state: 'failed' });
    vi.spyOn(cms.adapter, 'updateIf').mockResolvedValue(false);
    const [busy] = (await run()).differences;
    expect(busy.detail).toContain('being changed by others');
    expect(lines.at(-1)).toContain('being changed by others');
  });

  test('for a thrown value that is not an error, the detail does not point to the log', async () => {
    await setup();
    site.gateway.list = () => {
      throw 'mariam@example.com';
    };
    const [{ type, detail }] = (await run()).differences;
    expect(type).toBe('gateway-error');
    expect(detail).toContain('not an error');
    expect(detail).not.toMatch(/log|mariam/i);
  });

  test('a list that never answers ends after 30 seconds', async () => {
    const { gateway } = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let ask;
      const asked = new Promise((resolve) => (ask = resolve));
      gateway.list = async function* () {
        ask();
        await new Promise(() => {});
      };
      const result = run();
      await asked;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(types(await result)).toEqual(['gateway-error']);
    } finally {
      vi.useRealTimers();
    }
  });
});

test('each run is recorded, without payer data', async () => {
  const { control } = await setup();
  const { ref } = await pendingPayment(site);
  control.pay(ref);
  const results = [await run(), await run()];
  const rows = await runs();
  expect(rows.map((r) => r.id)).toEqual(results.map((r) => r.id));
  for (const [i, row] of rows.entries()) {
    const { checked, repaired, needsReview, differences, unchecked } = /** @type {any} */ (results[i]);
    expect(row).toMatchObject({ checked, repaired, needsReview });
    expect(JSON.parse(row.differences)).toEqual(differences);
    expect(JSON.parse(row.unchecked)).toEqual(unchecked);
    expect(Date.parse(row.finishedAt)).toBeGreaterThanOrEqual(Date.parse(row.startedAt));
  }
  expect(JSON.stringify(rows)).not.toMatch(/mariam|haddad/i);
});

describe('resolveReview', () => {
  test('moves the reason, and records it', async () => {
    const audited = [];
    const { cms, ctx } = await setup({}, { audit: { sinks: [(event) => void audited.push(event)] } });
    const { id } = await pendingPayment(site, { needsReview: true, reviewReason: 'amount-mismatch' });
    expect(await resolveReview(ctx, id, 'amount-mismatch')).toEqual({ resolved: true, reason: 'amount-mismatch' });
    expect(await stored(cms, id)).toMatchObject({ status: 'pending', needsReview: false, reviewReason: null, reviewResolved: 'amount-mismatch' });
    expect((await eventsOf(cms, id)).map((e) => e.change)).toEqual(['review resolved: amount-mismatch']);
    expect(audited.filter((e) => e.type === 'payment.resolved')).toMatchObject([
      { target: { collection: 'payments', id }, details: { reason: 'amount-mismatch' } }
    ]);
    expect(await resolveReview(ctx, id, 'amount-mismatch')).toEqual({ resolved: false, reason: null });
    await expect(resolveReview(ctx, 'nope', 'amount-mismatch')).rejects.toThrow('not found');
  });

  test('another reason than the one named changes nothing', async () => {
    const { cms, ctx } = await setup();
    const { id } = await pendingPayment(site, { needsReview: true, reviewReason: 'amount-mismatch' });
    const before = await stored(cms, id);
    expect(await resolveReview(ctx, id, 'still-open')).toEqual({ resolved: false, reason: 'amount-mismatch' });
    expect(await stored(cms, id)).toEqual(before);
  });

  test.each([
    ['nothing is resolved if the reason is another one now', 'currency-mismatch', false],
    ['it is repeated if the reason is still the same', 'amount-mismatch', true]
  ])('a save that loses to another change: %s', async (_, reason, resolved) => {
    const { cms, ctx } = await setup();
    const { id } = await pendingPayment(site, { needsReview: true, reviewReason: 'amount-mismatch' });
    const { transaction } = cms;
    vi.spyOn(cms, 'transaction').mockImplementationOnce(async (fn) => {
      const { revision } = await stored(cms, id);
      await change(id, { revision: revision + 1, reviewReason: reason });
      return transaction(fn);
    });
    expect(await resolveReview(ctx, id, 'amount-mismatch')).toEqual({ resolved, reason });
    expect(await stored(cms, id)).toMatchObject(
      resolved
        ? { needsReview: false, reviewReason: null, reviewResolved: reason }
        : { needsReview: true, reviewReason: reason, reviewResolved: null }
    );
  });
});
