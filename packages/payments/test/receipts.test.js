import { describe, test, expect, afterEach, vi } from 'vitest';
import { setLogOutput } from 'gluon-cms';
import { definePayments } from '../src/index.js';
import { queueReceipt, receiptEmail, sendDueReceipts } from '../src/receipts.js';
import { savePayment } from '../src/store.js';
import { sync } from '../src/sync.js';
import { makePayments, pendingPayment, stored } from './helpers.js';

const MINUTE = 60_000;
const NUMBER = 'R-2026-7K3M9QXD';
const TEST_EN = 'TEST: no money was taken.';
const TEST_AR = 'تجربة: لم يُسحب أي مبلغ.';

const paid = (over = {}) => ({
  id: 'p1', status: 'paid', mode: 'live', amount: 25000, currency: 'AED', purpose: 'donation',
  payerName: 'Mariam Haddad', payerEmail: 'mariam@example.com', locale: 'en', receiptNumber: NUMBER,
  paidAt: '2026-12-22T21:30:00.000Z', gatewayRef: 'cs_1', paymentRef: 'pay_1', ...over
});
const email = (over = {}, more = {}) => receiptEmail({ payment: paid(over), organization: 'Example Aid', locale: 'en', ...more });

describe('receiptEmail', () => {
  test('both languages contain organization, number, date, amount, purpose and payment reference', () => {
    const en = email();
    expect(en.subject).toBe(`Your receipt ${NUMBER} from Example Aid`);
    const ar = email({}, { locale: 'ar', organization: 'العون' });
    expect(ar.subject).toBe(`إيصالك ${NUMBER} من العون`);
    for (const body of [en.text, en.html]) {
      for (const part of ['Example Aid', NUMBER, 'December 22, 2026', 'UTC', '250.00', 'AED', 'donation', 'pay_1', 'Mariam Haddad']) {
        expect(body).toContain(part);
      }
      expect(body).toContain('This is a receipt for your payment, not a tax invoice.');
    }
    for (const body of [ar.text, ar.html]) {
      expect(body).toMatch(/22 ديسمبر،? 2026/); // Bun writes the comma
      for (const part of ['العون', NUMBER, 'UTC', '250.00', 'AED', 'donation', 'pay_1', 'Mariam Haddad']) {
        expect(body).toContain(part);
      }
      expect(body).toContain('هذا إيصال بدفعتك وليس فاتورة ضريبية.');
    }
    expect(ar.html).toContain('dir="rtl"');
    expect(en.html).not.toContain('rtl');
    for (const { html } of [en, ar]) for (const part of [NUMBER, 'mariam@example.com', 'pay_1']) expect(html).toContain(`<bdi>${part}</bdi>`);
  });

  test('a name with <script> and line breaks is escaped, and the subject has no line breaks', () => {
    const { subject, text, html } = email(
      { payerName: '<script>alert(1)</script>\r\nAmount: 9', purpose: 'a "b" & <i>' },
      { organization: 'Aid\r\nBcc: x@example.com\u2028<b>' }
    );
    expect(subject).toBe(`Your receipt ${NUMBER} from Aid Bcc: x@example.com <b>`);
    expect(html).not.toMatch(/<script|<i>|<b>/);
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; Amount: 9');
    expect(html).toContain('a &quot;b&quot; &amp; &lt;i&gt;');
    expect(text).not.toMatch(/^Amount: 9/m);
  });

  test('says the description, which is in the payer’s language, or else the purpose', () => {
    const of = (over, locale) => email(over, { locale }).text;
    expect(of({ description: 'Gift for the well' }, 'en')).toContain('Purpose: Gift for the well\n');
    expect(of({ description: 'تبرع لحفر بئر' }, 'ar')).toContain('الغرض: تبرع لحفر بئر\n');
    for (const description of [null, undefined, '', ' \n ']) {
      expect(of({ description }, 'en')).toContain('Purpose: donation\n');
      expect(of({ description }, 'ar')).toContain('الغرض: donation\n');
    }
    expect(email({ description: '<b>Gift</b>' }).html).toContain('&lt;b&gt;Gift&lt;/b&gt;');
  });

  test('a payer without a name', () => {
    for (const locale of ['en', 'ar']) {
      const { text, html } = email({ payerName: null }, { locale });
      for (const body of [text, html]) {
        expect(body).toContain('mariam@example.com');
        expect(body).not.toMatch(/null|undefined/);
      }
    }
  });

  test('regional Arabic is Arabic; an unknown or malformed locale is English', () => {
    for (const locale of ['ar-AE', 'ar-SA', 'AR']) expect(email({}, { locale })).toEqual(email({}, { locale: 'ar' }));
    for (const locale of ['fr', 'xx', 'en_US', 'not a locale', '', null, undefined]) expect(email({}, { locale })).toEqual(email());
  });

  test('the date is that of the time zone, which is named', () => {
    const { text } = email({}, { timeZone: 'Asia/Dubai' });
    expect(text).toContain('December 23, 2026');
    expect(text).toContain('Asia/Dubai');
    expect(email({}, { timeZone: 'Asia/Dubai', locale: 'ar' }).text).toMatch(/23 ديسمبر،? 2026/);
  });

  test('a test payment says so in the subject and the text', () => {
    for (const [locale, words] of [['en', TEST_EN], ['ar', TEST_AR]]) {
      const test = email({ mode: 'test' }, { locale });
      for (const part of [test.subject, test.text, test.html]) expect(part).toContain(words);
      expect(Object.values(email({}, { locale })).join()).not.toContain(words);
    }
  });

  test('the currency is always named, and without an organization its name is left out', () => {
    expect(email({ currency: 'USD' }).text).toContain('$250.00 (USD)');
    const { subject, text } = email({}, { organization: null });
    expect(subject).toBe(`Your receipt ${NUMBER}`);
    expect(text).not.toMatch(/null|Organization/);
  });
});

/** @type {any} */
let site;
afterEach(async () => {
  vi.useRealTimers();
  setLogOutput(null);
  await site?.cms.close();
  site = null;
});

/** Everything logged, as text. */
function captureLog() {
  const lines = [];
  const write = (...args) => void lines.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(' '));
  setLogOutput({ info: write, warn: write, error: write });
  return lines;
}

/** A site whose `send` only keeps what it is given, on a clock that stands still. */
async function setup({ receipts, send = vi.fn(async () => {}), ...over } = {}, config = {}) {
  site = await makePayments(
    { receipts: { organization: { en: 'Example Aid', ar: 'العون' }, ...receipts }, ...over },
    { email: { send, from: 'aid@example.com' }, ...config }
  );
  const clock = { time: Date.now() };
  site.ctx.now = () => new Date(clock.time);
  return Object.assign(site, { send, clock });
}

/** A paid payment whose receipt has not been tried. */
async function queued(over = {}) {
  const { id } = await pendingPayment(site, {
    status: 'paid', nextCheckAt: null, paidAt: site.ctx.now().toISOString(), paymentRef: 'pay_1',
    receiptNumber: NUMBER, receiptStatus: 'pending', receiptNextAt: site.ctx.now().toISOString(), ...over
  });
  return id;
}
const receiptOf = async (id) => {
  const { status, receiptStatus, receiptAttempts, receiptNextAt } = await stored(site.cms, id);
  return { status, receiptStatus, receiptAttempts, receiptNextAt };
};
const iso = (ms) => new Date(ms).toISOString();

describe('sending', () => {
  test('a payment that becomes paid gets its receipt at once, after the transaction', async () => {
    const order = [];
    const { ctx, cms, control, send } = await setup({
      onPaid: () => void order.push('onPaid'),
      send: vi.fn(async () => {
        // Would wait for ever if a turn were held.
        order.push((await stored(cms, id)).status);
      })
    });
    const { id, ref } = await pendingPayment(site, { locale: 'ar-AE' });
    control.pay(ref);
    await sync(ctx, id, 'webhook');
    await cms.settle();
    expect(order).toEqual(['onPaid', 'paid']);
    expect(send).toHaveBeenCalledTimes(1);
    const { receiptNumber } = await stored(cms, id);
    const message = send.mock.calls[0][0];
    expect(message).toMatchObject({ to: 'mariam@example.com', from: 'aid@example.com' });
    expect(message.subject).toBe(`${TEST_AR} إيصالك ${receiptNumber} من العون`);
    expect(await receiptOf(id)).toEqual({ status: 'paid', receiptStatus: 'sent', receiptAttempts: 1, receiptNextAt: null });
    await sync(ctx, id, 'check');
    await cms.settle();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('retries after 1, 5, 30 and 120 minutes, then failed', async () => {
    const { ctx, clock, send } = await setup({ send: vi.fn().mockRejectedValue(new Error('refused')) });
    captureLog();
    const id = await queued();
    const minutes = [1, 5, 30, 120];
    for (const [i, wait] of minutes.entries()) {
      expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 1 });
      const next = clock.time + wait * MINUTE;
      expect(await receiptOf(id)).toEqual({ status: 'paid', receiptStatus: 'pending', receiptAttempts: i + 1, receiptNextAt: iso(next) });
      clock.time = next - 1;
      expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 0 });
      clock.time = next;
    }
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 1 });
    expect(await receiptOf(id)).toEqual({ status: 'paid', receiptStatus: 'failed', receiptAttempts: 5, receiptNextAt: null });
    clock.time += 1000 * MINUTE;
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 0 });
    expect(send).toHaveBeenCalledTimes(5);
  });

  test('two senders send one email', async () => {
    const { ctx, cms, payments, send } = await setup();
    await queued();
    const other = payments.connect(cms, { worker: false }).ctx;
    other.now = ctx.now;
    const results = await Promise.all([ctx, other, ctx, other].map((c) => sendDueReceipts(c)));
    expect(send).toHaveBeenCalledTimes(1);
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(results.every((r) => r.failed === 0)).toBe(true);
  });

  test('a crash while sending is retried with the same number', async () => {
    const { ctx, clock, send } = await setup();
    const id = await queued({ receiptStatus: 'sending', receiptAttempts: 1, receiptNextAt: iso(clock.time + 10 * MINUTE) });
    clock.time += 10 * MINUTE - 1;
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 0 });
    clock.time += 1;
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 1, failed: 0 });
    expect(send.mock.calls[0][0].subject).toContain(NUMBER);
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'sent', receiptAttempts: 2 });
  });

  test('while an email is sent it is claimed for 10 minutes', async () => {
    let during;
    const { ctx, clock } = await setup({ send: async () => void (during = await receiptOf(id)) });
    const id = await queued();
    await sendDueReceipts(ctx);
    expect(during).toMatchObject({ receiptStatus: 'sending', receiptAttempts: 1, receiptNextAt: iso(clock.time + 10 * MINUTE) });
  });

  test('a crash during the fifth attempt ends in failed', async () => {
    const { ctx, clock, send } = await setup();
    const lines = captureLog();
    const id = await queued({ receiptStatus: 'sending', receiptAttempts: 5, receiptNextAt: iso(clock.time) });
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 1 });
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'failed', receiptAttempts: 5, receiptNextAt: null });
    expect(send).not.toHaveBeenCalled();
    expect(lines.join()).toContain(id);
  });

  test.each([
    ['sent', () => {}, { receiptStatus: 'sent', receiptNextAt: null }],
    ['the next try', () => { throw new Error('refused'); }, { receiptStatus: 'pending' }]
  ])('a sync during the email does not lose the result: %s', async (_, outcome, expected) => {
    const { ctx, cms, control } = await setup({
      send: async () => {
        control.refund(ref, 500);
        await sync(ctx, id, 'webhook');
        outcome();
      }
    });
    captureLog();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    await sync(ctx, id, 'webhook');
    await cms.settle();
    expect(await stored(cms, id)).toMatchObject({ refundedAmount: 500, receiptAttempts: 1, ...expected });
  });

  test('a save lost right at the claim and at the result is repeated', async () => {
    const { ctx, cms, send } = await setup();
    const id = await queued();
    const { updateIf } = cms.adapter;
    let changes = 0;
    // Before each of the first saves of a receipt, somebody else changes the payment.
    const spy = vi.spyOn(cms.adapter, 'updateIf').mockImplementation(async (args) => {
      if ('receiptStatus' in args.values && changes < 6) {
        changes++;
        const revision = args.expect.revision;
        await updateIf({ ...args, expect: { revision }, values: { revision: revision + 1 } });
      }
      return updateIf(args);
    });
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 1, failed: 0 });
    spy.mockRestore();
    expect(changes).toBe(6);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'sent', receiptAttempts: 1 });
  });

  test('a sender whose claim has passed to another does not save its result', async () => {
    const { ctx, cms, clock } = await setup({
      send: async () => {
        const taken = { receiptAttempts: 2, receiptNextAt: iso(clock.time + 20 * MINUTE) };
        await savePayment(ctx, await stored(cms, id), taken, { source: 'check' });
        throw new Error('refused');
      }
    });
    captureLog();
    const id = await queued();
    await sendDueReceipts(ctx);
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'sending', receiptAttempts: 2 });
  });

  test('an email that takes 60 seconds has failed', async () => {
    let started;
    const asked = new Promise((resolve) => (started = resolve));
    const { ctx } = await setup({ send: () => (started(), new Promise(() => {})) });
    const lines = captureLog();
    const id = await queued();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = sendDueReceipts(ctx);
    await asked;
    await vi.advanceTimersByTimeAsync(59_999);
    expect((await receiptOf(id)).receiptStatus).toBe('sending');
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toMatchObject({ sent: 0, failed: 1 });
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'pending', receiptAttempts: 1 });
    expect(lines.join()).toContain('TimeoutError');
  });

  test.each(['email.send', 'generateEmail'])('after %s times out no more are started, and the rest stay pending', async (what) => {
    let started = 0;
    let all;
    const asked = new Promise((resolve) => (all = resolve));
    const hang = () => {
      if (++started === 5) all();
      return new Promise(() => {});
    };
    const { ctx } = await setup(what === 'email.send' ? { send: hang } : { receipts: { generateEmail: hang } });
    captureLog();
    const ids = [];
    for (let i = 0; i < 9; i++) ids.push(await queued({ receiptNumber: `R-2026-AAAAAAA${i}` }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const run = sendDueReceipts(ctx);
    await asked;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await run).toMatchObject({ sent: 0, failed: 5 });
    expect(started).toBe(5);
    const receipts = await Promise.all(ids.map(receiptOf));
    expect(receipts.every((r) => r.receiptStatus === 'pending')).toBe(true);
    expect(receipts.filter((r) => r.receiptAttempts === 0)).toHaveLength(4);
  });

  test('a timeout that a mail library reports stops the run too', async () => {
    const send = vi.fn(async () => {
      throw Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' });
    });
    const { ctx } = await setup({ send });
    captureLog();
    for (let i = 0; i < 9; i++) await queued({ receiptNumber: `R-2026-AAAAAAA${i}` });
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 5 });
    expect(send).toHaveBeenCalledTimes(5);
  });

  test('60 seconds after its first receipt a run starts no more, whatever the errors are', async () => {
    const send = vi.fn(async () => {
      clock.time += 6_000;
      throw new Error('451 try later');
    });
    const { ctx, clock } = await setup({ send });
    captureLog();
    for (let i = 0; i < 20; i++) await queued({ receiptNumber: `R-2026-AAAAAA${i + 10}` });
    const { failed } = await sendDueReceipts(ctx);
    expect(failed).toBe(send.mock.calls.length);
    expect(failed).toBeGreaterThanOrEqual(10);
    expect(failed).toBeLessThanOrEqual(14);
  });

  test('the background check counts only receipts that have finally failed', async () => {
    const { pay, clock } = await setup({ send: vi.fn().mockRejectedValue(new Error('refused')) });
    captureLog();
    await queued();
    await queued({ receiptNumber: 'R-2026-BBBBBBBB', receiptAttempts: 4 });
    await queued({ receiptNumber: 'R-2026-CCCCCCCC', receiptStatus: 'sending', receiptAttempts: 5, receiptNextAt: iso(clock.time) });
    expect(await pay.runOnce()).toEqual({ checked: 0, receipts: 0, errors: 0, receiptsFailed: 2 });
  });

  /** The first `times` saves of the status `sent` fail. */
  function failSent({ cms }, times) {
    const { updateIf } = cms.adapter;
    let tries = 0;
    vi.spyOn(cms.adapter, 'updateIf').mockImplementation(async (args) => {
      if (args.values.receiptStatus === 'sent' && ++tries <= times) throw new Error('database is locked');
      return updateIf(args);
    });
    return () => tries;
  }

  test('a sent email whose save fails is saved again, so that no second one is sent', async () => {
    const { ctx, clock, send } = await setup();
    const lines = captureLog();
    const id = await queued();
    const tries = failSent(site, 3);
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 1, failed: 0 });
    expect(tries()).toBe(4);
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'sent', receiptAttempts: 1, receiptNextAt: null });
    clock.time += 10 * MINUTE;
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(lines).toEqual([]);
  });

  test('after three more tries it says that the email may be sent again', async () => {
    const { ctx } = await setup();
    const lines = captureLog();
    const id = await queued();
    const tries = failSent(site, Infinity);
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 1, failed: 0 });
    expect(tries()).toBe(4);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('may be sent again');
    expect((await receiptOf(id)).receiptStatus).toBe('sending');
  });

  test('receipts that are sent, failed, not due or of an unpaid payment are left alone', async () => {
    const { ctx, clock, send } = await setup();
    const past = iso(clock.time - MINUTE);
    const others = [
      { receiptStatus: 'sent', receiptNextAt: past },
      { receiptStatus: 'failed', receiptNextAt: past },
      { receiptStatus: 'none', receiptNextAt: past },
      { receiptNextAt: iso(clock.time + 1) },
      { receiptStatus: 'sending', receiptNextAt: iso(clock.time + 1) },
      { status: 'pending', receiptNextAt: past }
    ];
    for (const over of others) await queued({ receiptNumber: null, ...over });
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 0 });
    expect(send).not.toHaveBeenCalled();
  });

  test('takes at most `limit`, the longest due first, and one failure does not stop the others', async () => {
    const send = vi.fn(async ({ subject }) => {
      if (subject.includes('BBBB')) throw new Error('refused');
    });
    const { ctx, clock } = await setup({ send });
    captureLog();
    const due = (letter, minutes) => queued({ receiptNumber: `R-2026-${letter.repeat(8)}`, receiptNextAt: iso(clock.time - minutes * MINUTE) });
    const c = await due('C', 1);
    await due('A', 3);
    await due('B', 2);
    expect(await sendDueReceipts(ctx, { limit: 2 })).toMatchObject({ sent: 1, failed: 1 });
    expect((await receiptOf(c)).receiptAttempts).toBe(0);
  });

  test("a failed email never changes the payment's status, and its message is not logged", async () => {
    const { ctx, cms, control } = await setup({
      send: async ({ to }) => {
        throw Object.assign(new TypeError(`550 no such user ${to}`), { recipient: to });
      }
    });
    const lines = captureLog();
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    expect((await sync(ctx, id, 'webhook')).payment.status).toBe('paid');
    await cms.settle();
    expect(await receiptOf(id)).toMatchObject({ status: 'paid', receiptStatus: 'pending', receiptAttempts: 1 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(id);
    expect(lines[0]).toContain('TypeError');
    expect(lines[0]).not.toMatch(/mariam|haddad|550/i);
  });

  test('a thrown value that is no error is not logged either', async () => {
    const { ctx } = await setup({ send: () => Promise.reject('mariam@example.com refused') });
    const lines = captureLog();
    await queued();
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 1 });
    expect(lines.join()).not.toContain('mariam');
  });
});

describe('no config.email', () => {
  test('stays pending and production start warns', async () => {
    const { ctx, cms, control, payments, pay } = await setup({}, { email: undefined });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    await sync(ctx, id, 'webhook');
    await cms.settle();
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 0 });
    expect((await pay.runOnce()).receipts).toBe(0);
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'pending', receiptAttempts: 0 });

    const lines = captureLog();
    payments.connect(cms, { worker: false });
    expect(lines).toEqual([]);
    const live = definePayments({
      gateways: () => [{ name: 'fake', mode: 'live' }], currencies: { AED: {} }, receipts: { organization: { en: 'Example Aid' } }
    });
    const production = (config, extra) => live.connect({ env: { NODE_ENV: 'production' }, config }, { worker: false, ...extra });
    production({ email: null }, { building: true });
    production({ email: { send() {} } });
    expect(lines).toEqual([]);
    production({ email: null });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('config.email');
  });
});

test.each([[undefined], [{ timeZone: 'Asia/Dubai' }], [{ organization: {} }]])('production start warns that receipts %j name no organization', (receipts) => {
  const lines = captureLog();
  const payments = definePayments({ gateways: () => [{ name: 'fake', mode: 'live' }], currencies: { AED: {} }, receipts });
  const connect = (env, extra) => payments.connect({ env, config: { email: { send() {} } } }, { worker: false, ...extra });
  connect({});
  connect({ NODE_ENV: 'production' }, { building: true });
  expect(lines).toEqual([]);
  connect({ NODE_ENV: 'production' });
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('receipts.organization');
});

describe('generateEmail', () => {
  test('replaces the text', async () => {
    const generateEmail = vi.fn(async ({ payment, organization, locale }) => ({
      subject: `${locale} ${payment.receiptNumber}`, text: `Merci, ${organization}`, to: 'other@example.com'
    }));
    const { ctx, send } = await setup({ receipts: { generateEmail, organization: { en: 'Example Aid', fr: 'Aide' } } });
    await queued({ locale: 'fr-CA' });
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 1, failed: 0 });
    expect(send).toHaveBeenCalledWith({
      to: 'mariam@example.com', from: 'aid@example.com', subject: `fr-CA ${NUMBER}`, text: 'Merci, Aide', html: undefined
    });
    const [args] = generateEmail.mock.calls[0];
    expect(Object.keys(args).sort()).toEqual(['locale', 'organization', 'payment']);
    for (const hidden of ['returnTokenHash', 'gatewayKey', 'reviewResolved']) expect(args.payment).not.toHaveProperty(hidden);
  });

  test.each([
    ['nothing', () => undefined],
    ['no subject', () => ({ text: 'x' })],
    ['a subject with a line break', () => ({ subject: 'a\nBcc: b', text: 'x' })],
    ['neither text nor html', () => ({ subject: 'a' })],
    ['text that is no string', () => ({ subject: 'a', text: 5, html: '<p>x</p>' })],
    ['an error', () => { throw new Error('mariam'); }]
  ])('%s is a failed attempt', async (_, generateEmail) => {
    const { ctx, send } = await setup({ receipts: { generateEmail } });
    const lines = captureLog();
    const id = await queued();
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'pending', receiptAttempts: 1 });
    expect(lines.join()).not.toContain('mariam');
  });
});

describe('queueReceipt', () => {
  test('refuses an unpaid payment', async () => {
    const { ctx } = await setup();
    const { id } = await pendingPayment(site);
    await expect(queueReceipt(ctx, id)).rejects.toThrow('not paid');
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'none', receiptNextAt: null });
    await expect(queueReceipt(ctx, 'nope')).rejects.toThrow('not found');
  });

  test.each(['sent', 'failed'])('sends a receipt that is %s again, with the same number and new attempts', async (receiptStatus) => {
    const { ctx, clock, send } = await setup();
    const id = await queued({ receiptStatus, receiptAttempts: 5, receiptNextAt: null });
    await queueReceipt(ctx, id);
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'pending', receiptAttempts: 0, receiptNextAt: iso(clock.time) });
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 1, failed: 0 });
    expect(send.mock.calls[0][0].subject).toContain(NUMBER);
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'sent', receiptAttempts: 1 });
  });

  test('is refused while the receipt is being sent, until the claim has passed', async () => {
    const { ctx, clock } = await setup();
    const id = await queued({ receiptStatus: 'sending', receiptAttempts: 3, receiptNextAt: iso(clock.time + 1) });
    await expect(queueReceipt(ctx, id)).rejects.toThrow('being sent');
    expect((await receiptOf(id)).receiptAttempts).toBe(3);
    clock.time += 1;
    await queueReceipt(ctx, id);
    expect(await receiptOf(id)).toMatchObject({ receiptStatus: 'pending', receiptAttempts: 0 });
  });

  test('is refused inside onPaid', async () => {
    let message;
    const { ctx, control } = await setup({
      onPaid: async ({ payment }) => void (message = await queueReceipt(ctx, payment.id).catch((err) => err.message))
    });
    const { id, ref } = await pendingPayment(site);
    control.pay(ref);
    await sync(ctx, id, 'webhook');
    expect(message).toContain('inside onPaid');
  }, 5000);
});

describe('the background check', () => {
  test('sends due receipts and counts them, with those of payments it finds paid', async () => {
    const { ctx, control, pay, clock, send } = await setup();
    await queued();
    const { ref } = await pendingPayment(site);
    control.pay(ref);
    clock.time = Date.now() + 3 * MINUTE;
    expect(await pay.runOnce()).toEqual({ checked: 1, receipts: 2, errors: 0, receiptsFailed: 0 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(await sendDueReceipts(ctx)).toMatchObject({ sent: 0, failed: 0 });
  });

  test('close waits for the emails being sent, and no more are started', async () => {
    let release;
    const held = new Promise((resolve) => (release = resolve));
    let started;
    const asked = new Promise((resolve) => (started = resolve));
    const { pay, send } = await setup({ send: vi.fn(() => (started(), held)) });
    for (let i = 0; i < 9; i++) await queued({ receiptNumber: `R-2026-AAAAAAA${i}` });
    const run = pay.runOnce();
    await asked;
    const closing = pay.close();
    release();
    await closing;
    const { receipts } = await run;
    expect(receipts).toBe(send.mock.calls.length);
    expect(receipts).toBeLessThan(9);
  });
});
