import { describe, test, expect, afterEach, vi } from 'vitest';
import { setLogOutput } from 'gluon-cms';
import { definePayments, testGateway } from '../src/index.js';
import { makePayments, pendingPayment, startPayment, stored } from './helpers.js';

const MINUTE = 60_000;

/** @type {any} */
let site;
/** @type {any[]} */
let connected = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(connected.map((pay) => pay.close()));
  connected = [];
  setLogOutput(null);
  await site?.cms.close();
  site = null;
});

const setup = async (over) => (site = await makePayments(over));
const connect = (extra) => {
  const pay = site.payments.connect(site.cms, extra);
  connected.push(pay);
  return pay;
};
const at = (ms) => () => new Date(Date.now() + ms);
/** Hold the gateway's answers until `release` is called. */
function holdFetch({ gateway }) {
  const { fetch } = gateway;
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const asked = new Promise((resolve) => {
    gateway.fetch = async (ref) => {
      resolve();
      await held;
      return fetch(ref);
    };
  });
  return { asked, release };
}

describe('runOnce', () => {
  test('two workers at once fetch each payment once', async () => {
    const { cms, control } = await setup();
    const payments = [];
    for (let i = 0; i < 6; i++) payments.push(await startPayment(site));
    for (const { ref } of payments) control.pay(ref);
    const workers = [connect({ worker: false }), connect({ worker: false })];
    for (const pay of workers) pay.ctx.now = at(3 * MINUTE);
    const results = await Promise.all(workers.map((pay) => pay.runOnce()));
    expect(control.calls.fetch).toBe(6);
    expect(results[0].checked + results[1].checked).toBe(6);
    expect(results[0].errors + results[1].errors).toBe(0);
    for (const { id } of payments) expect((await stored(cms, id)).status).toBe('paid');
  });

  test('a payment claimed by another worker while this one reads it is left to that one', async () => {
    const { cms, control, ctx, pay } = await setup();
    const { id } = await startPayment(site);
    ctx.now = at(3 * MINUTE);
    // The database finds the ids of due payments first, and then reads the payments.
    vi.spyOn(cms, 'find').mockImplementationOnce(async () => {
      const { revision } = await stored(cms, id);
      const values = { revision: revision + 1, nextCheckAt: at(5 * MINUTE)().toISOString() };
      await cms.adapter.updateIf({ entity: cms.model.collections.get('payments'), id, expect: { revision }, values });
      return { docs: [await stored(cms, id)] };
    });
    expect(await pay.runOnce()).toEqual({ checked: 0, receipts: 0, errors: 0, receiptsFailed: 0 });
    expect(control.calls.fetch).toBe(0);
  });

  test('a lost webhook is repaired', async () => {
    const { cms, control, ctx, pay } = await setup();
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    expect((await pay.runOnce()).checked).toBe(0);
    ctx.now = at(3 * MINUTE);
    expect(await pay.runOnce()).toEqual({ checked: 1, receipts: 0, errors: 0, receiptsFailed: 0 });
    expect((await stored(cms, id)).status).toBe('paid');
    expect((await pay.runOnce()).checked).toBe(0);
  });

  test('old test payments are left alone after switching to live', async () => {
    const { cms, control, gateway } = await setup();
    const old = [];
    for (let i = 0; i < 3; i++) old.push((await pendingPayment(site, { nextCheckAt: new Date(Date.now() - MINUTE).toISOString() })).id);
    const before = await Promise.all(old.map((id) => stored(cms, id)));
    const live = { ...gateway, mode: 'live', testOnly: false };
    const pay = definePayments({ gateways: () => [live], currencies: { AED: {} } }).connect(cms, { worker: false });
    pay.ctx.now = at(3 * MINUTE);
    const { id } = await pendingPayment({ cms, ctx: pay.ctx, gateway: live });
    // They do not use up the limit either.
    expect(await pay.runOnce({ limit: 1 })).toMatchObject({ checked: 1, errors: 0 });
    expect(control.calls.fetch).toBe(1);
    expect((await stored(cms, id)).checkedAt).toBeTruthy();
    expect(await Promise.all(old.map((o) => stored(cms, o)))).toEqual(before);
  });

  test('takes at most `limit`, the longest due first', async () => {
    const { cms, pay } = await setup();
    const due = (minutes) => pendingPayment(site, { nextCheckAt: new Date(Date.now() - minutes * MINUTE).toISOString() });
    const [b, a] = [await due(1), await due(2)];
    expect((await pay.runOnce({ limit: 1 })).checked).toBe(1);
    expect((await stored(cms, a.id)).checkedAt).toBeTruthy();
    expect((await stored(cms, b.id)).checkedAt).toBeNull();
  });

  test('onPaid that throws is counted, logged and tried again two minutes later', async () => {
    const error = vi.fn();
    setLogOutput({ info: error, warn: error, error });
    const onPaid = vi.fn().mockRejectedValueOnce(new Error('no stock'));
    const { cms, control, ctx, pay } = await setup({ onPaid });
    const [a, b] = [await startPayment(site), await startPayment(site)];
    for (const { ref } of [a, b]) control.pay(ref);
    const time = Date.now() + 3 * MINUTE;
    ctx.now = () => new Date(time);
    expect(await pay.runOnce()).toEqual({ checked: 2, receipts: 0, errors: 1, receiptsFailed: 0 });
    const failed = (await Promise.all([a, b].map(({ id }) => stored(cms, id)))).filter((p) => p.status === 'pending');
    expect(failed).toHaveLength(1);
    expect(Date.parse(failed[0].nextCheckAt)).toBe(time + 2 * MINUTE);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0][0]).toContain(failed[0].id);

    expect((await pay.runOnce()).checked).toBe(0);
    ctx.now = () => new Date(time + 2 * MINUTE);
    expect(await pay.runOnce()).toMatchObject({ checked: 1, errors: 0 });
    expect((await stored(cms, failed[0].id)).status).toBe('paid');
  });

  test('runs do not overlap: a second call gets the result of the first', async () => {
    const { control, ctx, pay } = await setup();
    await startPayment(site);
    ctx.now = at(3 * MINUTE);
    const { asked, release } = holdFetch(site);
    const first = pay.runOnce();
    await asked;
    const second = pay.runOnce();
    release();
    expect(await second).toBe(await first);
    expect(control.calls.fetch).toBe(1);
  });
});

describe('the timer', () => {
  const fake = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

  test('checks every minute until close', async () => {
    const { cms, control } = await setup();
    const { id, ref } = await startPayment(site);
    control.pay(ref);
    fake();
    const pay = connect();
    pay.ctx.now = at(3 * MINUTE);
    vi.advanceTimersByTime(59_000);
    expect(control.calls.fetch).toBe(0);
    vi.advanceTimersByTime(1000);
    await cms.settle();
    expect((await stored(cms, id)).status).toBe('paid');
    await pay.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('is off while building, with worker: false, and when connect says so', async () => {
    await setup();
    fake();
    connect({ building: true });
    connect({ worker: false });
    definePayments({ gateways: () => [testGateway()], currencies: { AED: {} }, worker: false }).connect(site.cms);
    expect(vi.getTimerCount()).toBe(0);
    connect();
    expect(vi.getTimerCount()).toBe(1);
  });

  test('does not keep the process alive', async () => {
    await setup();
    const set = vi.spyOn(globalThis, 'setInterval');
    connect();
    expect(set.mock.results[0].value.hasRef()).toBe(false);
    set.mockRestore();
  });

  test('a run that fails is logged and nothing else', async () => {
    const error = vi.fn();
    setLogOutput({ info: error, warn: error, error });
    const { cms } = await setup();
    fake();
    connect();
    const find = vi.spyOn(cms, 'find').mockRejectedValue(new Error('database is gone'));
    vi.advanceTimersByTime(MINUTE);
    await cms.settle();
    find.mockRestore();
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('closing', () => {
  test('pay.close waits for the run in progress, which starts no more checks', async () => {
    const { control, ctx, pay } = await setup();
    for (let i = 0; i < 9; i++) await pendingPayment(site);
    ctx.now = at(3 * MINUTE);
    const { asked, release } = holdFetch(site);
    const run = pay.runOnce();
    await asked;
    let closed = false;
    const closing = pay.close().then(() => (closed = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    release();
    await closing;
    const { checked, errors } = await run;
    expect(errors).toBe(0);
    expect(checked).toBeLessThan(9);
    expect(control.calls.fetch).toBe(checked);
    await expect(pay.runOnce()).rejects.toThrow('closed');
  });

  test('a CMS closed during a run waits for it, without unhandled rejections', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { cms, ctx, pay } = await setup();
      await startPayment(site);
      ctx.now = at(3 * MINUTE);
      const { asked, release } = holdFetch(site);
      const run = pay.runOnce();
      await asked;
      const closing = cms.close();
      release();
      await closing;
      site = null;
      expect(await run).toMatchObject({ checked: 1, errors: 0 });
      // After closing, a run fails, but only for its caller.
      await pay.runOnce().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
