import { describe, test, expect, afterEach, vi } from 'vitest';
import { setLogOutput } from 'gluon-cms';
import { GatewayError } from '../src/index.js';
import { PaymentsError, describeError, isTimeout } from '../src/errors.js';
import { deliver, makeEvent, makePayments, startPayment } from './helpers.js';

const PAYER = /mariam|haddad|example\.com/i;

describe('describeError', () => {
  test('gives name, code and stack frames, without the message', () => {
    const err = Object.assign(new TypeError('no account for mariam@example.com'), { code: 'E_ACCOUNT' });
    const text = describeError(err);
    expect(text).toMatch(/^TypeError \(E_ACCOUNT\)\n\s+at .*errors\.test\.js:\d+/);
    expect(text).not.toMatch(PAYER);
  });

  test('gives the frames of errors whose name was set later, that have a code or no message, or that a builtin threw', () => {
    class StockError extends Error {
      constructor(message) {
        super(message);
        this.name = 'StockError';
      }
    }
    const thrown = (fn) => {
      try {
        fn();
      } catch (err) {
        return err;
      }
    };
    const errors = [new StockError('no'), new Error(''), new Error('two\nlines'), ];
    for (const err of errors) expect(describeError(err)).toContain('errors.test.js');
    for (const err of [thrown(() => JSON.parse('{')), thrown(() => new URL('x'))]) {
      // Bun's frames of builtins, such as "at parse (unknown)", have no place, so they could as well be a message.
      if (process.versions.bun) expect(describeError(err)).toMatch(/^\w*Error( \(\w+\))?$/);
      else expect(describeError(err)).toContain('errors.test.js');
    }
  });

  test('gives no frames when the message was shortened after the stack was made', () => {
    for (const [before, after] of [
      ['no\n    at Mariam (h.js:1:1)', 'no'],
      ['no\n    at Mariam (<anonymous>)', 'no'],
      ['no\n    at Mariam', 'no'],
      ['Haddad: no\n    at Mariam (h.js:1:1)', 'no'],
      ['no\nmore\n    at Mariam (h.js:1:1)', 'no']
    ]) {
      const err = new Error(before);
      void err.stack;
      err.message = after;
      expect(describeError(err)).toBe('Error');
    }
  });

  test.each([
    ['several lines, one like a frame', () => new Error('no\n    at Mariam (haddad.js:1:1)\nmariam@example.com')],
    ['a cause', () => new Error('x', { cause: new RangeError('Mariam\nHaddad', { cause: new Error('mariam@example.com') }) })],
    ['a message changed later', () => Object.assign(new Error('a\n    at Mariam (haddad.js:1:1)'), { message: 'b' })],
    ['a message emptied later', () => Object.assign(new Error('a\n    at Mariam (haddad.js:1:1)'), { message: '' })],
    ['a name and code with data', () => Object.assign(new Error('x'), { name: 'for mariam@example.com', code: 'mariam@example.com' })],
    ['a text instead of an error', () => 'mariam@example.com'],
    ['an object instead of an error', () => ({ message: 'mariam@example.com', stack: 'Mariam' })],
    ['nothing', () => undefined]
  ])('leaks nothing from %s', (_, make) => {
    expect(describeError(make())).not.toMatch(PAYER);
  });

  test('names the cause, and does not follow a circle for ever', () => {
    const cause = Object.assign(new RangeError('x'), { code: '23505' });
    expect(describeError(new Error('y', { cause }))).toMatch(/Error\n[^]*caused by RangeError \(23505\)/);
    cause.cause = cause;
    expect(describeError(cause).length).toBeLessThan(20_000);
  });

  test('keeps the messages of a gateway and of this package', () => {
    expect(describeError(new GatewayError('stripe answered with status 401.'))).toContain('status 401');
    expect(describeError(new PaymentsError('changed', 'Payment 1 was being changed.'))).toContain('Payment 1 was being changed.');
  });
});

describe('isTimeout', () => {
  const error = (over, message = 'x') => Object.assign(new Error(message), over);
  test.each([
    [error({ name: 'TimeoutError' })],
    [error({ code: 'ETIMEDOUT' })],
    [error({ code: 'ESOCKETTIMEDOUT' })],
    [error({ code: 'UND_ERR_CONNECT_TIMEOUT' })],
    [error({ code: 'UND_ERR_HEADERS_TIMEOUT' })],
    [error({ code: 'ESOCKET' }, 'connect ETIMEDOUT 192.0.2.1:465')],
    [error({ code: 'ESOCKET', cause: error({ code: 'ETIMEDOUT' }) })],
    [error({ cause: error({ code: 'UND_ERR_BODY_TIMEOUT' }) }, 'fetch failed')]
  ])('%o is one', (err) => expect(isTimeout(err)).toBe(true));
  test.each([[error({ code: 'ESOCKET' }, 'certificate has expired')], [error({ code: 'ECONNREFUSED' })], [error({ code: 'UND_ERR_SOCKET' })], ['ETIMEDOUT'], [null]])(
    '%o is none',
    (err) => expect(isTimeout(err)).toBe(false)
  );
});

describe("an error of the site's onPaid", () => {
  /** @type {any} */
  let site;
  afterEach(async () => {
    await site?.cms.close();
    setLogOutput(null);
  });

  test.each([
    ['an Error', () => Object.assign(new TypeError('Mariam Haddad\nmariam@example.com'), { code: 'E_STOCK' })],
    ['a GatewayError', () => new GatewayError('Mariam Haddad', { retryable: true })],
    ['a cause', () => new Error('failed', { cause: new GatewayError('mariam@example.com') })]
  ])('%s is logged without its message by the check, the webhook and the return', async (_, make) => {
    const lines = [];
    const write = (...args) => void lines.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(' '));
    setLogOutput({ info: write, warn: write, error: write });
    site = await makePayments({
      onPaid: () => {
        throw make();
      }
    });
    const { ref, returnUrl } = await startPayment(site);
    site.control.pay(ref);
    expect((await deliver(site, site.control.webhookFor(ref))).status).toBe(500);
    await site.pay.fromReturn(makeEvent({ url: returnUrl }));
    site.ctx.now = () => new Date(Date.now() + 180_000);
    expect((await site.pay.runOnce()).errors).toBe(1);
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toContain('Error');
      expect(line).toContain('errors.test.js');
      expect(line).not.toMatch(PAYER);
    }
  });
});
