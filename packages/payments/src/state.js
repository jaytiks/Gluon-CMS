/**
 * What happens to a payment next. Pure functions: the caller reads the gateway, saves the changes
 * and records the events.
 */

/**
 * One gateway payment in Gluon's words.
 * @typedef {Object} Snapshot
 * @property {string} ref
 * @property {string | null} paymentId  Gluon's id, read back from the gateway
 * @property {string | null} site  the site name, read back from the gateway
 * @property {'open' | 'paid' | 'failed' | 'expired'} state
 * @property {number} amount
 * @property {string} currency
 * @property {number} refunded
 * @property {boolean} disputed
 * @property {string | null} paidAt
 * @property {string | null} paymentRef
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long a checkout lasts. */
export const CHECKOUT_MS = HOUR;

const FIRST_CHECKS = [2 * MINUTE, 5 * MINUTE, 15 * MINUTE, 60 * MINUTE];
const DAILY_CHECKS = 14;
const PAID_CHECKS = [1, 7, 30, 90, 180];

/** When the hourly checks of an open payment end: an hour after its checkout expires. */
function hourlyEnd(payment) {
  const expires = payment.expiresAt ? Date.parse(payment.expiresAt) : Date.parse(payment.createdAt) + CHECKOUT_MS;
  return expires + HOUR;
}

/** The reasons for review that a person has dealt with. @param {Record<string, any>} payment @returns {string[]} */
const resolvedReasons = ({ reviewResolved }) => (reviewResolved ? reviewResolved.split(',') : []);

/**
 * The value of `reviewResolved` once a person has dealt with this reason too.
 * @param {Record<string, any>} payment @param {string} reason
 */
export const withResolved = (payment, reason) => [...new Set([...resolvedReasons(payment), reason])].join(',');

/**
 * Flag a payment for staff, unless it already has this reason or a person has resolved it.
 * @param {Record<string, any>} payment
 * @param {string} reason
 * @returns {{ changes: Record<string, any>, events: string[] }}
 */
export function reviewChange(payment, reason) {
  if (resolvedReasons(payment).includes(reason) || (payment.needsReview && payment.reviewReason === reason)) {
    return { changes: {}, events: [] };
  }
  return {
    changes: { ...(payment.needsReview ? {} : { needsReview: true }), reviewReason: reason },
    events: [`needs review: ${reason}`]
  };
}

/**
 * Apply the gateway's current answer to a payment.
 * @param {Record<string, any>} payment  as stored
 * @param {Snapshot} snapshot
 * @param {Date} now
 * @returns {{ changes: Record<string, any>, becamePaid: boolean, events: string[] }}
 *   changes: only the fields that differ; events: one line for each, without payer data
 */
export function nextState(payment, snapshot, now) {
  /** @type {Record<string, any>} */
  const changes = {};
  /** @type {string[]} */
  const events = [];
  let becamePaid = false;

  const review = (/** @type {string} */ reason) => {
    const flagged = reviewChange(payment, reason);
    Object.assign(changes, flagged.changes);
    events.push(...flagged.events);
  };
  const setStatus = (/** @type {string} */ status) => {
    if (payment.status === status) return;
    changes.status = status;
    events.push(`status: ${payment.status} → ${status}`);
  };

  // An answer about some other payment changes nothing but the flag.
  if (snapshot.paymentId !== payment.id || snapshot.site !== payment.site) {
    review('id-mismatch');
    return { changes, becamePaid, events };
  }

  // One reason at a time, and this one comes first until a person has resolved it.
  const sameCurrency = snapshot.currency === payment.currency;
  if (!sameCurrency) review('currency-mismatch');
  const mayReview = sameCurrency || resolvedReasons(payment).includes('currency-mismatch');

  if (snapshot.state === 'paid') {
    if (!sameCurrency) {
      // Flagged above.
    } else if (snapshot.amount !== payment.amount) {
      review('amount-mismatch');
    } else {
      becamePaid = payment.status !== 'paid';
      setStatus('paid');
    }
  } else if (payment.status === 'paid') {
    if (mayReview) review('not-paid-at-gateway');
  } else if (snapshot.state === 'failed' || snapshot.state === 'expired') {
    setStatus(snapshot.state);
  } else if (snapshot.state === 'open' && (payment.status === 'created' || payment.status === 'pending')) {
    // Still open after the last daily check. An earlier reason for review says more than this one.
    if (mayReview && !payment.needsReview && now.getTime() >= hourlyEnd(payment) + DAILY_CHECKS * DAY) review('still-open');
  }

  // A final answer ends the wait. Other reasons stay until a person has dealt with them.
  if (snapshot.state !== 'open' && payment.needsReview && payment.reviewReason === 'still-open' && !changes.reviewReason) {
    changes.needsReview = false;
    changes.reviewReason = null;
    events.push('review cleared: still-open');
  }

  // In another currency the number would be misread.
  const refunded = payment.refundedAmount ?? 0;
  if (sameCurrency && Number.isInteger(snapshot.refunded) && snapshot.refunded !== refunded) {
    changes.refundedAmount = snapshot.refunded;
    events.push(`refunded: ${refunded} → ${snapshot.refunded}`);
  }
  if (snapshot.disputed && !payment.disputed) {
    changes.disputed = true;
    events.push('disputed');
  }
  if (snapshot.paymentRef && snapshot.paymentRef !== payment.paymentRef) changes.paymentRef = snapshot.paymentRef;

  return { changes, becamePaid, events };
}

/**
 * When the background check should look at the payment again, or null for never.
 *
 * Open: 2, 5, 15 and 60 minutes after it was made, then hourly until an hour after `expiresAt`,
 * then daily for 14 days. Paid: 1, 7, 30, 90 and 180 days after. `created` (no checkout): once,
 * when it is due to expire.
 * @param {Record<string, any>} payment
 * @param {Date} now
 * @returns {string | null}
 */
export function nextCheckAt(payment, now) {
  const time = now.getTime();
  const made = Date.parse(payment.createdAt);
  const iso = (/** @type {number | undefined} */ ms) => (ms === undefined ? null : new Date(ms).toISOString());

  if (payment.status === 'created') return iso(made + CHECKOUT_MS);
  if (payment.status === 'paid') {
    const paid = Date.parse(payment.paidAt ?? payment.createdAt);
    return iso(PAID_CHECKS.map((days) => paid + days * DAY).find((t) => t > time));
  }
  if (payment.status !== 'pending') return null;

  const end = hourlyEnd(payment);
  const first = FIRST_CHECKS.map((ms) => made + ms).find((t) => t > time && t < end);
  if (first !== undefined) return iso(first);
  if (time < end) {
    // The next whole hour after the first hour, and always once more at the end.
    const hours = Math.max(2, Math.floor((time - made) / HOUR) + 1);
    return iso(Math.min(made + hours * HOUR, end));
  }
  const days = Math.floor((time - end) / DAY) + 1;
  return days <= DAILY_CHECKS ? iso(end + days * DAY) : null;
}

/**
 * The next check after one that got no answer. A paid payment is checked again a day later, since
 * its next planned check can be months away, or never. A failed or expired one has a check only if
 * it was paid after all and that could not be saved: it is repeated an hour later. A check that
 * succeeds returns to the plan.
 * @param {Record<string, any>} payment
 * @param {Date} now
 * @returns {string | null}
 */
export function nextCheckAfterFailure(payment, now) {
  const { status } = payment;
  if (status === 'paid') return new Date(now.getTime() + DAY).toISOString();
  if ((status === 'failed' || status === 'expired') && payment.nextCheckAt) return new Date(now.getTime() + HOUR).toISOString();
  return nextCheckAt(payment, now);
}
