import { describe, test, expect } from 'vitest';
import { nextCheckAt, nextState, withResolved } from '../src/state.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const created = Date.parse('2026-03-01T10:00:00.000Z');
const at = (ms) => new Date(created + ms);
const now = at(3 * MINUTE);

const payment = (over = {}) => ({
  id: 'p1',
  site: 'default',
  status: 'pending',
  amount: 25000,
  currency: 'AED',
  refundedAmount: 0,
  disputed: false,
  needsReview: false,
  reviewReason: null,
  paymentRef: null,
  createdAt: at(0).toISOString(),
  expiresAt: at(HOUR).toISOString(),
  paidAt: null,
  ...over
});

const snapshot = (over = {}) => ({
  ref: 'r1',
  paymentId: 'p1',
  site: 'default',
  state: 'open',
  amount: 25000,
  currency: 'AED',
  refunded: 0,
  disputed: false,
  paidAt: null,
  paymentRef: null,
  ...over
});

const paid = (over) => snapshot({ state: 'paid', paidAt: at(MINUTE).toISOString(), ...over });
const apply = (p, s, when = now) => {
  const result = nextState(p, s, when);
  return { ...result, payment: { ...p, ...result.changes } };
};

describe('the state table', () => {
  test('paid, same amount and currency', () => {
    for (const status of ['created', 'pending']) {
      const r = apply(payment({ status }), paid({ paymentRef: 'ch_1' }));
      expect(r.changes).toEqual({ status: 'paid', paymentRef: 'ch_1' });
      expect(r.becamePaid).toBe(true);
      expect(r.events).toEqual([`status: ${status} → paid`]);
    }
  });

  test('paid from expired and from failed', () => {
    for (const status of ['expired', 'failed']) {
      const r = apply(payment({ status }), paid());
      expect(r.changes).toEqual({ status: 'paid' });
      expect(r.becamePaid).toBe(true);
    }
  });

  test('paid, different amount or currency', () => {
    for (const [over, reason] of [
      [{ amount: 100 }, 'amount-mismatch'],
      [{ currency: 'USD' }, 'currency-mismatch'],
      [{ amount: 100, currency: 'USD' }, 'currency-mismatch']
    ]) {
      for (const status of ['pending', 'failed', 'paid']) {
        const r = apply(payment({ status }), paid(over));
        expect(r.changes).toEqual({ needsReview: true, reviewReason: reason });
        expect(r.becamePaid).toBe(false);
        expect(r.events).toEqual([`needs review: ${reason}`]);
      }
    }
  });

  test('failed or expired, unless already paid', () => {
    for (const state of ['failed', 'expired']) {
      for (const status of ['created', 'pending', 'failed', 'expired'].filter((s) => s !== state)) {
        const r = apply(payment({ status }), snapshot({ state }));
        expect(r.changes).toEqual({ status: state });
        expect(r.becamePaid).toBe(false);
      }
    }
  });

  test('paid before, and now something else', () => {
    for (const state of ['open', 'failed', 'expired']) {
      const r = apply(payment({ status: 'paid' }), snapshot({ state }));
      expect(r.changes).toEqual({ needsReview: true, reviewReason: 'not-paid-at-gateway' });
      expect(r.becamePaid).toBe(false);
    }
  });

  test('refunded amount changed', () => {
    const r = apply(payment({ status: 'paid' }), paid({ refunded: 500 }));
    expect(r.changes).toEqual({ refundedAmount: 500 });
    expect(r.events).toEqual(['refunded: 0 → 500']);
  });

  test('a refund that shrinks is recorded', () => {
    const r = apply(payment({ status: 'paid', refundedAmount: 500 }), paid({ refunded: 0 }));
    expect(r.changes).toEqual({ refundedAmount: 0 });
    expect(r.events).toEqual(['refunded: 500 → 0']);
  });

  test('disputed', () => {
    const r = apply(payment({ status: 'paid' }), paid({ disputed: true }));
    expect(r.changes).toEqual({ disputed: true });
    expect(r.events).toEqual(['disputed']);
    expect(r.payment.status).toBe('paid');
  });

  test('open changes nothing', () => {
    expect(apply(payment(), snapshot()).changes).toEqual({});
  });
});

describe('beside the table', () => {
  test('same snapshot twice changes nothing', () => {
    for (const s of [
      paid({ paymentRef: 'ch_1', refunded: 500, disputed: true }),
      paid({ amount: 1 }),
      snapshot({ state: 'failed' }),
      snapshot({ paymentId: 'other' })
    ]) {
      const first = apply(payment(), s);
      const second = nextState(first.payment, s, now);
      expect(second).toEqual({ changes: {}, becamePaid: false, events: [] });
    }
  });

  test('a snapshot for another paymentId is id-mismatch and never paid', () => {
    for (const over of [{ paymentId: 'other' }, { paymentId: null }, { site: 'another-shop' }, { site: undefined }]) {
      const r = apply(payment(), paid({ ...over, refunded: 10, disputed: true, paymentRef: 'ch_1' }));
      expect(r.changes).toEqual({ needsReview: true, reviewReason: 'id-mismatch' });
      expect(r.becamePaid).toBe(false);
    }
  });

  test('a payment still open after the daily checks needs review', () => {
    const last = 2 * HOUR + 14 * DAY;
    expect(nextState(payment(), snapshot(), at(last - 1)).changes).toEqual({});
    expect(nextState(payment(), snapshot(), at(last)).changes).toEqual({ needsReview: true, reviewReason: 'still-open' });
    // An earlier reason for review is kept.
    const flagged = payment({ needsReview: true, reviewReason: 'amount-mismatch' });
    expect(nextState(flagged, snapshot(), at(last)).changes).toEqual({});
  });
});

describe('flags for staff', () => {
  const flagged = (reason, over) => payment({ needsReview: true, reviewReason: reason, ...over });

  test('still-open clears itself on a final state', () => {
    for (const [s, status] of [[paid(), 'paid'], [snapshot({ state: 'failed' }), 'failed'], [snapshot({ state: 'expired' }), 'expired']]) {
      const r = apply(flagged('still-open'), s);
      expect(r.changes).toEqual({ status, needsReview: false, reviewReason: null });
      expect(r.events).toEqual([`status: pending → ${status}`, 'review cleared: still-open']);
    }
    expect(apply(flagged('still-open'), snapshot()).changes).toEqual({});
  });

  test('other reasons stay, and a new reason replaces still-open', () => {
    expect(apply(flagged('amount-mismatch'), paid()).changes).toEqual({ status: 'paid' });
    expect(apply(flagged('still-open'), paid({ amount: 1 })).changes).toEqual({ reviewReason: 'amount-mismatch' });
  });

  test('a resolved reason is not raised again, but a different one is', () => {
    const resolved = payment({ reviewResolved: 'amount-mismatch' });
    const same = nextState(resolved, paid({ amount: 1 }), now);
    expect(same).toEqual({ changes: {}, becamePaid: false, events: [] });
    expect(apply(resolved, paid({ currency: 'USD' })).changes).toEqual({ needsReview: true, reviewReason: 'currency-mismatch' });
    // A resolved currency does not hide what comes after it.
    const usd = payment({ status: 'paid', reviewResolved: 'currency-mismatch' });
    expect(apply(usd, snapshot({ currency: 'USD' })).changes).toEqual({ needsReview: true, reviewReason: 'not-paid-at-gateway' });
    // The id check has its own way out of the function.
    expect(apply(payment({ reviewResolved: 'id-mismatch' }), paid({ paymentId: 'other' })).changes).toEqual({});
  });

  test('two resolved reasons do not alternate', () => {
    const both = payment({ reviewResolved: withResolved(payment({ reviewResolved: 'amount-mismatch' }), 'currency-mismatch') });
    for (let i = 0; i < 2; i++) {
      expect(apply(both, paid({ amount: 1 })).changes).toEqual({});
      expect(apply(both, paid({ currency: 'USD' })).changes).toEqual({});
    }
    expect(apply(both, paid({ paymentId: 'other' })).changes).toEqual({ needsReview: true, reviewReason: 'id-mismatch' });
    expect(withResolved(both, 'amount-mismatch')).toBe(both.reviewResolved);
    expect(withResolved(payment(), 'still-open')).toBe('still-open');
  });

  test('a refund in another currency is flagged, not recorded', () => {
    for (const state of ['paid', 'open', 'failed']) {
      const r = apply(payment({ status: 'paid' }), snapshot({ state, currency: 'USD', refunded: 500 }));
      expect(r.changes).toEqual({ needsReview: true, reviewReason: 'currency-mismatch' });
      expect(nextState(r.payment, snapshot({ state, currency: 'USD', refunded: 500 }), now).changes).toEqual({});
    }
  });
});

describe('nextCheckAt', () => {
  const next = (p, ms) => nextCheckAt(p, at(ms));
  const iso = (ms) => at(ms).toISOString();

  test.each([
    [0, 2 * MINUTE],
    [2 * MINUTE - 1, 2 * MINUTE],
    [2 * MINUTE, 5 * MINUTE],
    [5 * MINUTE, 15 * MINUTE],
    [15 * MINUTE, 60 * MINUTE],
    // hourly until an hour after expiresAt
    [60 * MINUTE, 2 * HOUR],
    // then daily for 14 days
    [2 * HOUR, 2 * HOUR + DAY],
    [2 * HOUR + DAY, 2 * HOUR + 2 * DAY],
    [2 * HOUR + 13 * DAY, 2 * HOUR + 14 * DAY]
  ])('open, at %i ms', (when, expected) => {
    expect(next(payment(), when)).toBe(iso(expected));
  });

  test('open: nothing after the fourteenth day', () => {
    expect(next(payment(), 2 * HOUR + 14 * DAY)).toBeNull();
  });

  test('a longer checkout is checked hourly to its end', () => {
    const p = payment({ expiresAt: at(3.5 * HOUR).toISOString() });
    expect(next(p, HOUR)).toBe(iso(2 * HOUR));
    expect(next(p, 4 * HOUR)).toBe(iso(4.5 * HOUR));
    expect(next(p, 4.5 * HOUR)).toBe(iso(4.5 * HOUR + DAY));
  });

  test('paid: after 1, 7, 30, 90 and 180 days', () => {
    const paidAt = HOUR / 2;
    const p = payment({ status: 'paid', paidAt: iso(paidAt) });
    const days = [1, 7, 30, 90, 180];
    let when = paidAt;
    for (const d of days) {
      expect(next(p, when)).toBe(iso(paidAt + d * DAY));
      expect(next(p, paidAt + d * DAY - 1)).toBe(iso(paidAt + d * DAY));
      when = paidAt + d * DAY;
    }
    expect(next(p, when)).toBeNull();
  });

  test('created: due when it expires, an hour after it was made', () => {
    expect(next(payment({ status: 'created' }), 0)).toBe(iso(HOUR));
    expect(next(payment({ status: 'created' }), 2 * HOUR)).toBe(iso(HOUR));
  });

  test('failed and expired are not checked again', () => {
    for (const status of ['failed', 'expired']) expect(next(payment({ status }), 0)).toBeNull();
  });
});
