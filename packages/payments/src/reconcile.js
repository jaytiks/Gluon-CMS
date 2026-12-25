import { logger } from 'gluon-cms';
import { amountText } from './currency.js';
import { PaymentsError, describeError, isFromSite, reasonOf } from './errors.js';
import { GatewayError, askAdapter } from './gateways/http.js';
import { withResolved } from './state.js';
import { inTurn, loadPayment, savePayment } from './store.js';
import { sync } from './sync.js';

/**
 * Reconciliation: compare the payments of a period with the gateways' own records. It repairs
 * only through `sync`, and tells staff about the rest.
 */

const PAGE = 100;
/** Checks at a time, so that one slow answer does not hold up all the others. */
const PARALLEL = 5;
/** Each lost save means that somebody else's succeeded. */
const MAX_SAVES = 5;

/**
 * @typedef {Object} Difference
 * @property {'repaired-paid' | 'repaired-refund' | 'repaired-dispute' | 'amount' | 'currency' | 'not-paid-at-gateway' |
 *   'not-found-at-gateway' | 'unknown-here' | 'gateway-error'} type
 * @property {string} [reason]  why the payment is flagged for review: what `resolveReview` needs
 * @property {string} [paymentId]
 * @property {string} [ref]
 * @property {string | null} gateway  null: the run itself failed, not a gateway
 * @property {string} detail  for staff, never with payer data
 */

const REPAIRED = /** @type {const} */ ({
  paid: ['repaired-paid', 'Paid at the gateway, and now in Gluon.'],
  refund: ['repaired-refund', 'The refunded amount was corrected.'],
  dispute: ['repaired-dispute', 'The payment is disputed, which is now recorded.']
});

/** What each reason for review is reported as. */
const REVIEW = /** @type {const} */ ({
  'amount-mismatch': ['amount', 'Paid at the gateway, but not the amount in Gluon.'],
  'currency-mismatch': ['currency', 'The gateway has another currency.'],
  'not-paid-at-gateway': ['not-paid-at-gateway', 'Paid in Gluon, but not at the gateway.'],
  'not-found-at-gateway': ['not-found-at-gateway', 'Paid in Gluon, but the gateway does not know it.'],
  'id-mismatch': ['not-found-at-gateway', 'The gateway has another payment under this reference.'],
  'still-open': ['not-paid-at-gateway', 'Still open after the last check.']
});

/**
 * Compare the payments made from `from` until `to` (which is not part of the period), and name
 * those of other days that are flagged for review. Nothing that fails stops the rest, and every
 * run is recorded.
 * @param {import('./store.js').Ctx} ctx
 * @param {{ from: Date, to: Date }} period
 * @returns {Promise<{ id: string | null, checked: number, repaired: number, needsReview: number, uncompared: number,
 *   checkedWith: Record<string, number>, differences: Difference[], unchecked: string[], saveError?: string }>}
 *   id: null if the run could not be recorded, and `saveError` says why, without payer data; checked, repaired:
 *   payments; checkedWith: the payments checked, by gateway; needsReview: payments that a person
 *   must look at, also when they were flagged earlier; uncompared: live payments with a checkout, of a gateway or a mode that the site does not have;
 *   unchecked: gateways without `list`, by name, and with their count all payments not compared
 */
export async function reconcile(ctx, { from, to }) {
  const { cms, gateways } = ctx;
  const startedAt = ctx.now();
  const result = {
    checked: 0,
    repaired: 0,
    needsReview: 0,
    uncompared: 0,
    checkedWith: /** @type {Record<string, number>} */ (Object.fromEntries([...gateways.keys()].map((name) => [name, 0]))),
    differences: /** @type {Difference[]} */ ([]),
    unchecked: /** @type {string[]} */ ([])
  };

  /** @type {Seen} */
  const seen = new Map();
  try {
    await checkPayments(ctx, { from, to }, result, seen);
  } catch (err) {
    result.differences.push(failure(err, null));
  }
  for (const gateway of gateways.values()) {
    if (!gateway.list) {
      result.unchecked.push(gateway.name);
      continue;
    }
    try {
      await checkList(ctx, gateway, { from, to }, result, seen);
    } catch (err) {
      result.differences.push(failure(err, gateway.name));
    }
  }
  try {
    // After the lists, which can repair such a payment.
    await reportOtherDays(ctx, { from, to }, result, seen);
  } catch (err) {
    result.differences.push(failure(err, null));
  }

  const { differences, unchecked, checked, repaired, needsReview } = result;
  const data = {
    from, to, startedAt, finishedAt: ctx.now(), checked, repaired, needsReview,
    differences: JSON.stringify(differences), unchecked: JSON.stringify(unchecked)
  };
  try {
    const { id } = await inTurn(cms, () => cms.create({ collection: 'payment-reconciliations', data, depth: 0, overrideAccess: true }));
    return { id, ...result };
  } catch (err) {
    // What was found must still reach somebody, so the caller reports both.
    return { id: null, ...result, saveError: describeError(err) };
  }
}

/** @typedef {Omit<Awaited<ReturnType<typeof reconcile>>, 'id' | 'saveError'>} Result */

/**
 * The payments looked up that are still not paid, and whether something was reported about them.
 * Only these can come up again in a gateway's list. Those looked up because of a list are here too.
 * @typedef {Map<string, boolean>} Seen
 */

/**
 * The payments that match, in parts. By id, not by page number, so that a payment made during the
 * run does not move the others.
 * @param {import('./store.js').Ctx} ctx @param {Record<string, any>} where
 * @returns {AsyncGenerator<Record<string, any>[]>}
 */
async function* pagesOf({ cms }, where) {
  for (let last = ''; ; ) {
    const { docs } = await inTurn(cms, () =>
      cms.find({ collection: 'payments', where: { ...where, id: { greater_than: last } }, sort: 'id', limit: PAGE, depth: 0, overrideAccess: true })
    );
    yield docs;
    if (docs.length < PAGE) return;
    last = docs[docs.length - 1].id;
  }
}

/**
 * Whether a flag of a payment in this mode concerns anybody: old tests of a site that is live now do not.
 * @param {import('./store.js').Ctx} ctx @param {string} mode
 */
const isOfInterest = ({ gateways }, mode) => mode !== 'test' || [...gateways.values()].some((gateway) => gateway.mode === 'test');

/**
 * Report the flagged payments made outside the period: most flags are raised days or months after
 * a payment was made.
 * @param {import('./store.js').Ctx} ctx @param {{ from: Date, to: Date }} period @param {Result} result @param {Seen} seen
 */
async function reportOtherDays(ctx, { from, to }, result, seen) {
  const where = { needsReview: { equals: true }, or: [{ createdAt: { less_than: from } }, { createdAt: { greater_than_equal: to } }] };
  for await (const payments of pagesOf(ctx, where)) {
    for (const payment of payments) {
      // What a gateway's list had is reported already.
      if (!seen.has(payment.id) && isOfInterest(ctx, payment.mode)) reportFlag(payment, result, result.differences);
    }
  }
}

/**
 * Bring every payment of the period in line with its gateway.
 * @param {import('./store.js').Ctx} ctx @param {{ from: Date, to: Date }} period @param {Result} result @param {Seen} seen
 */
async function checkPayments(ctx, { from, to }, result, seen) {
  const { gateways } = ctx;
  /** Payments that no gateway of the site can look up, by gateway and mode. @type {Map<string, { count: number, why: string }>} */
  const left = new Map();
  const leaveOut = (/** @type {Record<string, any>} */ payment, /** @type {Difference[]} */ differences) => {
    const { gateway, mode, gatewayRef } = payment;
    // Without a reference there is no checkout to compare.
    if (gatewayRef) {
      const name = `${gateway} (${mode})`;
      const why = gateways.has(gateway)
        ? `the gateway "${gateway}" is now in ${gateways.get(gateway).mode} mode`
        : `the site has no gateway "${gateway}"`;
      left.set(name, { count: (left.get(name)?.count ?? 0) + 1, why });
      if (mode !== 'test') result.uncompared++;
    }
    if (isOfInterest(ctx, mode)) reportFlag(payment, result, differences);
  };
  try {
    await eachPage();
  } finally {
    // Also after an error, so that nothing found before it is lost.
    for (const [name, { count, why }] of [...left].sort()) {
      result.unchecked.push(`${name}: ${count} payment${count === 1 ? '' : 's'}, because ${why}`);
    }
  }

  async function eachPage() {
    for await (const docs of pagesOf(ctx, { createdAt: { greater_than_equal: from, less_than: to } })) {
      /** @type {Difference[][]} */
      const found = docs.map(() => []);
      let i = 0;
      const next = async () => {
        while (i < docs.length) {
          const n = i++;
          const payment = docs[n];
          if (gateways.get(payment.gateway)?.mode === payment.mode) await checkPayment(ctx, payment, result, found[n], seen);
          else leaveOut(payment, found[n]);
        }
      };
      await Promise.all(Array.from({ length: PARALLEL }, next));
      for (const differences of found) result.differences.push(...differences);
    }
  }
}

/**
 * Check one payment. Never throws.
 * @param {import('./store.js').Ctx} ctx
 * @param {Record<string, any>} payment
 * @param {Result} result  its counts are updated
 * @param {Difference[]} differences  receives what is found
 * @param {Seen} seen
 */
async function checkPayment(ctx, payment, result, differences, seen) {
  const { id, gateway, gatewayRef: ref } = payment;
  const before = differences.length;
  let now = payment;
  // Without a reference there is no checkout to look up.
  if (ref) {
    try {
      const synced = await sync(ctx, id, 'reconciliation');
      now = synced.payment;
      if (!seen.has(id)) {
        result.checked++;
        result.checkedWith[gateway]++;
      }
      if (synced.repaired.length) result.repaired++;
      for (const what of synced.repaired) {
        const [type, detail] = REPAIRED[/** @type {keyof typeof REPAIRED} */ (what)];
        differences.push({ type, ...about(payment), gateway, detail });
      }
    } catch (err) {
      differences.push(failure(err, gateway, payment));
      // A failed lookup can flag the payment too.
      now = await loadPayment(ctx, id).catch(() => payment);
    }
  }
  reportFlag(now, result, differences);
  if (ref && now.status !== 'paid') seen.set(id, differences.length > before);
}

/** The payment a difference is about. @param {Record<string, any>} payment */
const about = ({ id, gatewayRef }) => ({ paymentId: id, ...(gatewayRef ? { ref: gatewayRef } : {}) });

/**
 * Count and report a payment that is flagged and not resolved.
 * @param {Record<string, any>} payment @param {Result} result @param {Difference[]} differences
 */
function reportFlag(payment, result, differences) {
  const { needsReview, reviewReason: reason, gateway, amount, currency } = payment;
  if (!needsReview) return;
  result.needsReview++;
  const known = REVIEW[/** @type {keyof typeof REVIEW} */ (reason)];
  if (!known) return;
  const [type, detail] = known;
  differences.push({ type, reason, ...about(payment), gateway, detail: `${detail} In Gluon: ${amountText(amount, currency)}.` });
}

/**
 * Look for payments that the gateway has and Gluon does not.
 * @param {import('./store.js').Ctx} ctx
 * @param {import('./gateways/http.js').Gateway} gateway
 * @param {{ from: Date, to: Date }} period
 * @param {Result} result
 * @param {Seen} seen
 */
async function checkList(ctx, gateway, period, result, seen) {
  /** The references reported, since a list may repeat itself. */
  const reported = new Set();
  /** @type {import('./state.js').Snapshot[]} */
  let part = [];
  const compare = async () => {
    const snapshots = part;
    part = [];
    if (!snapshots.length) return;
    // In the whole database: around midnight the two sides can have different dates.
    const ids = [...new Set(snapshots.map((s) => String(s.paymentId)))];
    const { cms } = ctx;
    const entity = cms.model.collections.get('payments');
    const known = new Map();
    for (const p of await inTurn(cms, () => cms.adapter.findByIDs({ entity, ids }))) known.set(p.id, p);

    for (const { ref, paymentId, state, amount, currency } of snapshots) {
      const payment = known.get(String(paymentId));
      if (payment) {
        const same = payment.gateway === gateway.name && payment.mode === gateway.mode && payment.gatewayRef === ref;
        // An unpaid checkout whose reference was not saved is nothing: nobody got its address.
        if (state !== 'paid') continue;
        if (same) {
          // Paid during the run, or made outside the period.
          const missed = payment.status !== 'paid' && !seen.get(payment.id);
          if (missed) {
            await checkPayment(ctx, payment, result, result.differences, seen);
            // The list may repeat itself.
            seen.set(payment.id, true);
          }
          continue;
        }
      }
      if (reported.has(ref)) continue;
      reported.add(ref);
      const what = payment ? 'Gluon has this payment, but not this checkout of it.' : 'Made by this site, but not in Gluon.';
      const detail = `${what} At the gateway: ${state}, ${amountText(amount, currency)}.`;
      result.differences.push({ type: 'unknown-here', paymentId: String(paymentId), ref, gateway: gateway.name, detail });
    }
  };

  try {
    for await (const snapshot of listOf(gateway, period)) {
      if (!snapshot.paymentId || snapshot.site !== ctx.options.site) continue;
      if (part.push(snapshot) >= PAGE) await compare();
    }
  } finally {
    // What came before an error counts too.
    await compare();
  }
}

/**
 * The gateway's list, given up when the next payment takes too long.
 * @param {import('./gateways/http.js').Gateway} gateway @param {{ from: Date, to: Date }} period
 * @returns {AsyncGenerator<import('./state.js').Snapshot>}
 */
async function* listOf(gateway, period) {
  const payments = gateway.list(period)[Symbol.asyncIterator]();
  let ended = false;
  try {
    for (;;) {
      const { done, value } = await askAdapter(gateway, () => payments.next());
      ended = Boolean(done);
      if (ended) return;
      yield value;
    }
  } finally {
    // Not waited for: a list that hangs does not end either.
    if (!ended) void Promise.resolve(payments.return?.()).catch(() => {});
  }
}

/**
 * An error as a difference. Only fixed text is stored, since an adapter or `onPaid` can put
 * anything in a message; the log of the run says more.
 * @param {any} err
 * @param {string | null} gateway
 * @param {Record<string, any>} [payment]
 * @returns {Difference}
 */
function failure(err, gateway, payment) {
  const where = payment ? `of payment ${payment.id}` : gateway ? `of the list of "${gateway}"` : 'of the payments';
  logger.error(`Gluon payments: the reconciliation ${where} failed: ${describeError(err)}`);

  let detail = `The check failed (${reasonOf(err)}). The log says where.`;
  if (!(err instanceof Error)) detail = 'The check failed with something that is not an error, so where is not known.';
  else if (err instanceof PaymentsError) detail = err.message;
  else if (isFromSite(err)) detail = "The site's onPaid failed, so nothing was saved. The log says where.";
  else if (err instanceof GatewayError) {
    if (err.notFound) detail = 'The gateway does not know this payment.';
    else if (err.retryable) detail = 'The gateway gave no answer. The log says more.';
    else detail = 'The gateway gave no usable answer. The log says why.';
  }
  return { type: 'gateway-error', ...(payment ? about(payment) : {}), gateway, detail };
}

/**
 * A person has dealt with a payment that needed review: the same reason is not raised again.
 * Nothing changes if the payment is flagged for another reason, which nobody has looked at.
 * @param {import('./store.js').Ctx} ctx
 * @param {string} paymentId
 * @param {string} reason  the one the person has dealt with
 * @returns {Promise<{ resolved: boolean, reason: string | null }>}
 *   reason: the one resolved, or why the payment needs review now, or null if it does not
 */
export async function resolveReview(ctx, paymentId, reason) {
  for (let i = 0; i < MAX_SAVES; i++) {
    const payment = await loadPayment(ctx, paymentId);
    const current = payment.needsReview ? payment.reviewReason ?? null : null;
    if (current === null || current !== reason) return { resolved: false, reason: current };
    const values = { needsReview: false, reviewReason: null, reviewResolved: withResolved(payment, reason) };
    const saved = await savePayment(ctx, payment, values, { source: 'reconciliation', events: [`review resolved: ${reason}`] });
    if (!saved) continue;
    ctx.cms.audit.record({
      type: 'payment.resolved',
      overrideAccess: true,
      target: { collection: 'payments', id: paymentId },
      details: { gatewayRef: saved.gatewayRef, reason }
    });
    return { resolved: true, reason };
  }
  throw new PaymentsError('changed-by-others', `Payment ${paymentId} was being changed by others, so it was not saved.`);
}
