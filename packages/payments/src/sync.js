import { logger } from 'gluon-cms';
import { PaymentsError } from './errors.js';
import { GatewayError, askAdapter } from './gateways/http.js';
import { receiptNumber, sendReceipt } from './receipts.js';
import { nextCheckAfterFailure, nextCheckAt, nextState, reviewChange } from './state.js';
import { insideTurn, loadPayment, savePayment, withoutHidden } from './store.js';

const ATTEMPTS = 5;

/**
 * Bring a payment in line with its gateway. This is the only way a payment changes once it has a
 * checkout: a webhook, the payer's return, the background check and reconciliation all call it.
 *
 * Any number may run at once. The payment is read before the gateway is asked, and saved only if
 * it is still as it was read. Otherwise it is read again, and if the answer would still change
 * it, the gateway is asked again too, so an older answer never replaces a newer one.
 *
 * A payment that becomes paid gets its receipt at once, in the background.
 *
 * If the gateway gives no answer, only the time of the next check changes, and its error is thrown.
 *
 * @param {import('./store.js').Ctx} ctx
 * @param {string} paymentId
 * @param {'webhook' | 'return' | 'check' | 'reconciliation'} source
 * @param {{ onReceipt?: (sending: ReturnType<typeof sendReceipt>) => void }} [options]
 *   onReceipt: receives the first try to send the receipt, if there is one
 * @returns {Promise<{ payment: Record<string, any>, changed: boolean, repaired: string[] }>}
 *   repaired: what Gluon did not know yet: 'paid', 'refund', 'dispute'
 */
export async function sync(ctx, paymentId, source, { onReceipt } = {}) {
  if (insideTurn(ctx.cms)) {
    throw new PaymentsError('inside-on-paid', 'A payment cannot be synced inside onPaid, whose transaction is still open. Do it after onPaid.');
  }
  /** What the last answer means for a payment, or null before the first. @type {Judge | null} */
  let judge = null;
  for (let attempt = 1; ; attempt++) {
    const payment = await loadPayment(ctx, paymentId);
    // Somebody else saved first. If they saved what this answer says, there is nothing left to do.
    if (judge && !hasChanges(judge(payment, ctx.now()))) return unchanged(ctx, payment);
    if (attempt > ATTEMPTS) {
      throw new PaymentsError('changed-by-others', `Payment ${paymentId} was being changed by others, so it was not saved.`);
    }

    const gateway = ctx.gateways.get(payment.gateway);
    if (!gateway || gateway.mode !== payment.mode || !payment.gatewayRef) return unchanged(ctx, payment);

    let snapshot = null;
    let error = null;
    try {
      snapshot = await askAdapter(gateway, () => gateway.fetch(payment.gatewayRef));
      if (!snapshot) throw new GatewayError(`${gateway.name} gave no answer about the payment.`, { retryable: true });
    } catch (err) {
      error = err ?? new GatewayError(`${gateway.name} failed.`);
    }
    const now = ctx.now();
    if (error && !(error.notFound && payment.status === 'paid')) {
      const { changes, events } = afterFailure(payment, now);
      const values = { ...changes, nextCheckAt: nextCheckAfterFailure(payment, now) };
      const saved = await savePayment(ctx, payment, values, { source, events });
      if (saved) audit(ctx, saved, { changes, becamePaid: false });
      // If somebody else saved first, they have set the next check too.
      throw error;
    }

    // The gateway answered, if only that it does not know a payment that was paid.
    judge = snapshot
      ? (p, at) => nextState(p, snapshot, at)
      : (p) => ({ ...reviewChange(p, 'not-found-at-gateway'), becamePaid: false });
    const next = judge(payment, now);
    /** @type {Record<string, any>} */
    const values = { ...next.changes, checkedAt: now.toISOString() };
    if (next.becamePaid) {
      const paidAt = Date.parse(snapshot?.paidAt ?? '');
      values.paidAt = (Number.isNaN(paidAt) ? now : new Date(paidAt)).toISOString();
      values.receiptNumber = receiptNumber(new Date(values.paidAt).getUTCFullYear());
      values.receiptStatus = 'pending';
      values.receiptNextAt = now.toISOString();
    }
    values.nextCheckAt = nextCheckAt({ ...payment, ...values }, now);

    const also = next.becamePaid ? ctx.options.onPaid : null;
    const saved = await savePayment(ctx, payment, values, { source, events: next.events, also }).catch(async (err) => {
      // A payment that had failed or expired has no next check, so nothing would try this again.
      if (next.becamePaid && !payment.nextCheckAt) {
        await savePayment(ctx, payment, { nextCheckAt: now.toISOString() }, { source }).catch(() => {});
      }
      throw err;
    });
    if (saved) {
      audit(ctx, saved, next);
      if (next.becamePaid) {
        const sending = sendReceipt(ctx, paymentId);
        ctx.cms.background(sending);
        onReceipt?.(sending);
      }
      return { payment: withoutHidden(ctx, saved), changed: hasChanges(next), repaired: repairs(next) };
    }
  }
}

/** @typedef {(payment: Record<string, any>, now: Date) => ReturnType<typeof nextState>} Judge */

/** @param {{ changes: Record<string, any> }} next */
const hasChanges = ({ changes }) => Object.keys(changes).length > 0;

/** @param {import('./store.js').Ctx} ctx @param {Record<string, any>} payment */
const unchanged = (ctx, payment) => ({ payment: withoutHidden(ctx, payment), changed: false, repaired: [] });

/**
 * What a failed lookup changes, beside the next check.
 * @param {Record<string, any>} payment @param {Date} now
 */
function afterFailure(payment, now) {
  // That was the last check, so without a flag nobody would look at this payment again.
  const last = payment.status === 'pending' && nextCheckAt(payment, now) === null;
  return last && !payment.needsReview ? reviewChange(payment, 'still-open') : { changes: {}, events: [] };
}

/** @param {{ changes: Record<string, any>, becamePaid: boolean }} next */
function repairs({ changes, becamePaid }) {
  const out = [];
  if (becamePaid) out.push('paid');
  if ('refundedAmount' in changes) out.push('refund');
  if (changes.disputed) out.push('dispute');
  return out;
}

/**
 * Record the change in the audit log: ids, amount and currency only. A new flag is logged too.
 * @param {import('./store.js').Ctx} ctx
 * @param {Record<string, any>} payment  as saved
 * @param {{ changes: Record<string, any>, becamePaid: boolean }} next
 */
function audit({ cms }, { id, gatewayRef, paymentRef, amount, currency }, { changes, becamePaid }) {
  const record = (/** @type {string} */ type, /** @type {number} */ value) =>
    cms.audit.record({
      type,
      overrideAccess: true,
      target: { collection: 'payments', id },
      // Both, because a long reference (Stripe's `cs_live_…`) looks like a secret and is redacted.
      details: { gatewayRef, paymentRef, amount: value, currency }
    });
  if (becamePaid) record('payment.paid', amount);
  if ('refundedAmount' in changes) record('payment.refunded', changes.refundedAmount);
  if (changes.disputed) record('payment.disputed', amount);
  if (changes.reviewReason) {
    record('payment.review', amount);
    logger.warn(`Gluon payments: payment ${id} needs review: ${changes.reviewReason}`);
  }
}
