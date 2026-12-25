import { describe, test, expect, afterEach, beforeEach, vi } from 'vitest';
import { ConfigError, Forbidden, setLogOutput } from 'gluon-cms';
import { definePayments } from '../src/index.js';
import { admin, editor, makeCMS } from '../../gluon-cms/test/fixtures.js';

/** @type {any} */
let cms;
afterEach(async () => {
  await cms?.close();
  cms = null;
  setLogOutput(null);
});

const gateway = (over = {}) => ({ name: 'fake', mode: 'live', ...over });
const options = (over = {}) => ({
  gateways: () => [gateway()],
  currencies: { AED: { min: 1000, max: 5_000_000 } },
  ...over
});

const data = { status: 'pending', amount: 25000, currency: 'AED', returnTokenHash: 'secret-hash' };

async function site(over) {
  const payments = definePayments(options(over));
  cms = await makeCMS({ collections: payments.collections });
  return payments;
}

describe('definePayments', () => {
  test('does not call gateways when the config is loaded', () => {
    const gateways = vi.fn(() => []);
    definePayments(options({ gateways }));
    expect(gateways).not.toHaveBeenCalled();
  });

  test('fills in defaults', () => {
    const { options: o } = definePayments(options());
    expect(o.site).toBe('default');
    expect(o.worker).toBe(true);
    expect(o.limits).toEqual({ max: 10, window: 600, perNetwork: 5 });
    expect(o.receipts).toEqual({ organization: {}, generateEmail: null, timeZone: 'UTC' });
    expect(o.access.read({ user: admin })).toBe(true);
    expect(o.access.read({ user: editor })).toBe(false);
  });

  test('a limit that is undefined gets the default', () => {
    for (const limits of [{ max: undefined }, { perNetwork: undefined }, { window: undefined }]) {
      expect(definePayments(options({ limits })).options.limits).toEqual({ max: 10, window: 600, perNetwork: 5 });
    }
    expect(definePayments(options({ limits: { max: 3, window: undefined } })).options.limits).toEqual({ max: 3, window: 600, perNetwork: 5 });
  });

  test.each([
    [{ currency: {} }, 'unknown option "currency"'],
    [{ gateways: [gateway()] }, 'payments.gateways'],
    [{ currencies: {} }, 'payments.currencies'],
    [{ currencies: { aed: {} } }, 'payments.currencies'],
    [{ currencies: { ZZZ: {} } }, 'payments.currencies.ZZZ'],
    [{ currencies: { CLF: {} } }, 'payments.currencies.CLF'],
    [{ currencies: { UYW: {} } }, 'payments.currencies.UYW'],
    [{ currencies: { AED: { minimum: 1 } } }, 'unknown option "minimum"'],
    [{ currencies: { AED: { min: 0 } } }, 'payments.currencies.AED.min'],
    [{ currencies: { AED: { min: 10, max: 5 } } }, 'payments.currencies.AED'],
    [{ site: '' }, 'payments.site'],
    [{ receipts: { organisation: 'x' } }, 'unknown option "organisation"'],
    [{ receipts: { organization: 'Example Aid' } }, 'payments.receipts.organization'],
    [{ receipts: { organization: { en: ' ' } } }, 'payments.receipts.organization.en'],
    [{ receipts: { timeZone: 'Dubai' } }, 'payments.receipts.timeZone'],
    [{ receipts: { timeZone: '+04:00' } }, 'payments.receipts.timeZone'],
    [{ receipts: { timeZone: 4 } }, 'payments.receipts.timeZone'],
    [{ access: { write: () => true } }, 'unknown option "write"'],
    [{ onPaid: true }, 'payments.onPaid'],
    [{ worker: 'no' }, 'payments.worker'],
    [{ limits: { max: 0 } }, 'payments.limits'],
    [{ limits: { perNetwork: 0 } }, 'payments.limits.perNetwork'],
    [{ limits: { perAddress: 1 } }, 'unknown option "perAddress"']
  ])('refuses %j', (over, message) => {
    expect(() => definePayments(options(over))).toThrow(ConfigError);
    expect(() => definePayments(options(over))).toThrow(message);
  });

  test('accepts the currencies whose minor unit is not a hundredth', () => {
    const codes = 'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF BHD IQD JOD KWD LYD OMR TND'.split(' ');
    expect(() => definePayments(options({ currencies: Object.fromEntries(codes.map((c) => [c, {}])) }))).not.toThrow();
  });

  test('three collections that never rebuild the site and are read only in the admin', () => {
    const { collections } = definePayments(options());
    expect(collections.map((c) => c.slug)).toEqual(['payments', 'payment-events', 'payment-reconciliations']);
    for (const c of collections) {
      expect(c.rebuild).toBe(false);
      expect(c.admin.group).toEqual({ en: 'Payments', ar: 'المدفوعات' });
      for (const f of c.fields) {
        expect(f.admin.readOnly, f.name).toBe(true);
        expect(f.label.en && f.label.ar, f.name).toBeTruthy();
      }
    }
  });
});

describe('the payments collections', () => {
  test('a signed-in admin cannot create, update or delete', async () => {
    await site();
    for (const collection of ['payments', 'payment-events', 'payment-reconciliations']) {
      const doc = await cms.create({ collection, data: collection === 'payments' ? data : {}, overrideAccess: true });
      const as = { collection, user: admin, overrideAccess: false };
      await expect(cms.create({ ...as, data })).rejects.toThrow(Forbidden);
      await expect(cms.update({ ...as, id: doc.id, data: { at: null } })).rejects.toThrow(Forbidden);
      await expect(cms.delete({ ...as, id: doc.id })).rejects.toThrow(Forbidden);
    }
  });

  test('reads need access.read', async () => {
    await site({ access: { read: ({ user }) => Boolean(user?.roles?.includes('finance')) } });
    await cms.create({ collection: 'payments', data, overrideAccess: true });
    const find = (user) => cms.find({ collection: 'payments', user, overrideAccess: false });
    await expect(find(admin)).rejects.toThrow(Forbidden);
    await expect(find(null)).rejects.toThrow();
    expect((await find({ id: 'f', roles: ['finance'] })).totalDocs).toBe(1);
  });

  test('returnTokenHash and the other keys are never returned', async () => {
    await site();
    const doc = await cms.create({ collection: 'payments', data: { ...data, gatewayKey: 'fake:live:r1', reviewResolved: 'still-open' }, overrideAccess: true });
    const read = await cms.findByID({ collection: 'payments', id: doc.id, user: admin, overrideAccess: false });
    for (const d of [doc, read]) {
      expect(d).not.toHaveProperty('returnTokenHash');
      expect(d).not.toHaveProperty('gatewayKey');
      expect(d).not.toHaveProperty('reviewResolved');
    }
    expect(read).toMatchObject({ refundedAmount: 0, disputed: false, needsReview: false, receiptStatus: 'none', receiptAttempts: 0, revision: 0 });
  });

  test('one gateway payment is stored once', async () => {
    await site();
    const create = (over) => cms.create({ collection: 'payments', data: { ...data, ...over }, overrideAccess: true });
    await create({ gatewayKey: 'fake:live:r1' });
    await create({});
    await create({});
    await expect(create({ gatewayKey: 'fake:live:r1' })).rejects.toThrow();
  });
});

describe('connect', () => {
  const connect = (over, env = {}, extra) => definePayments(options(over)).connect({ env }, extra);
  const production = { NODE_ENV: 'production' };
  // Production start warns that this bare CMS has no email.
  beforeEach(() => void setLogOutput({ info() {}, warn() {}, error() {} }));

  test('returns the options and the gateways by name, with the environment given to the factory', () => {
    const gateways = vi.fn(({ env }) => [gateway({ name: env.NAME })]);
    const pay = connect({ gateways }, { NAME: 'abc' });
    expect([...pay.gateways.keys()]).toEqual(['abc']);
    expect(pay.options.site).toBe('default');
  });

  test('ctx is what every module receives', () => {
    const payments = definePayments(options());
    const site = { env: {} };
    const pay = payments.connect(site);
    expect(pay.ctx.cms).toBe(site);
    expect(pay.ctx.options).toBe(payments.options);
    expect(pay.ctx.gateways).toBe(pay.gateways);
    expect(pay.ctx.now()).toBeInstanceOf(Date);
  });

  test('refuses a bad gateway list', () => {
    for (const list of [null, [{}], [{ mode: 'live' }], [gateway({ mode: 'sandbox' })], [gateway({ name: 'a:b' })], [gateway(), gateway()]]) {
      expect(() => connect({ gateways: () => list })).toThrow(ConfigError);
    }
  });

  test('production needs a gateway', () => {
    expect(() => connect({ gateways: () => [] }, production)).toThrow(/no gateway/);
    expect(() => connect({ gateways: () => [] })).not.toThrow();
  });

  test('warns of a currency that no gateway takes, with the reasons', () => {
    const warn = vi.fn();
    setLogOutput({ info() {}, warn, error() {} });
    const only = (name, currency, more) => gateway({ name, supports: (c) => c === currency, ...more });
    const currencies = { AED: {}, USD: {}, EUR: {} };
    const gateways = () => [only('a', 'AED', { whyNot: () => 'it is closed.' }), only('b', 'USD')];
    connect({ gateways, currencies });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('No payment gateway takes EUR. a does not take EUR: it is closed. b does not take EUR.'));
    connect({ gateways: () => [], currencies });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test('production refuses a test-only gateway, whatever its name', () => {
    const gateways = () => [gateway({ testOnly: true })];
    expect(() => connect({ gateways }, production)).toThrow(/test/);
    expect(() => connect({ gateways }, { ...production, GLUON_ALLOW_TEST_PAYMENTS: '1' })).toThrow(ConfigError);
    expect(() => connect({ gateways: () => [gateway({ name: 'test' })] }, production)).not.toThrow();
    expect(() => connect({ gateways })).not.toThrow();
  });

  test('GLUON_ALLOW_TEST_PAYMENTS=true allows it, with a warning', () => {
    const warn = vi.fn();
    setLogOutput({ info: warn, warn, error: warn });
    connect({ gateways: () => [gateway({ testOnly: true })] }, { ...production, GLUON_ALLOW_TEST_PAYMENTS: 'true' });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('GLUON_ALLOW_TEST_PAYMENTS'));
  });

  test('production warns of a gateway in test mode, since no money is taken', () => {
    const warn = vi.fn();
    setLogOutput({ info() {}, warn, error() {} });
    const about = () => warn.mock.calls.flat().filter((line) => String(line).includes('test mode'));
    connect({ gateways: () => [gateway({ name: 'acme', mode: 'test' })] });
    connect({ gateways: () => [gateway({ name: 'acme', mode: 'live' })] }, production);
    expect(about()).toEqual([]);
    connect({ gateways: () => [gateway({ name: 'acme', mode: 'test' })] }, production);
    expect(about()).toEqual([expect.stringMatching(/WARNING: .*"acme".*No money is taken/)]);
  });

  test('while building, gateways are not created, so no secret is needed', () => {
    const gateways = vi.fn(() => {
      throw new Error('no secret');
    });
    expect(() => connect({ gateways }, production, { building: true })).not.toThrow();
    expect(gateways).not.toHaveBeenCalled();
    expect(() => connect({ gateways }, production)).toThrow('no secret');
  });
});
