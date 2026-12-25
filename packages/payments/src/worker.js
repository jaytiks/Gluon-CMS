import { logger } from 'gluon-cms';
import { describeError } from './errors.js';
import { sendDueReceipts } from './receipts.js';
import { inTurn, refuseInsideTurn, savePayment } from './store.js';
import { sync } from './sync.js';

const EVERY_MS = 60_000;
/** How long a claimed payment is left to the worker that claimed it. */
const CLAIM_MS = 2 * 60_000;
/** Checks at a time, so that one slow gateway does not hold up all the others. */
const PARALLEL = 5;

/** @typedef {{ checked: number, receipts: number, errors: number, receiptsFailed: number }} RunResult */

/**
 * The background check of one site. Any number of servers can run it at once.
 * @param {import('./store.js').Ctx} ctx
 */
export function createWorker(ctx) {
  const { cms } = ctx;
  /** @type {Promise<RunResult> | null} */
  let running = null;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let timer;
  let closed = false;

  /** @param {number} limit @returns {Promise<RunResult>} */
  async function run(limit) {
    const result = { checked: 0, receipts: 0, errors: 0, receiptsFailed: 0 };
    const due = await duePayments(ctx, limit);
    /**
     * The receipts of payments this run finds paid, which are sent at once.
     * @type {ReturnType<typeof import('./receipts.js').sendReceipt>[]}
     */
    const first = [];
    const next = async () => {
      while (due.length && !closed) await check(ctx, due.shift(), result, first);
    };
    await Promise.all(Array.from({ length: PARALLEL }, next));
    const { sent, final } = await sendDueReceipts(ctx, { limit, stopped: () => closed });
    // A first try is never the last, so none of these has finally failed.
    result.receipts = sent + (await Promise.all(first)).filter((outcome) => outcome?.sent).length;
    result.receiptsFailed = final;
    return result;
  }

  /**
   * Check the payments that are due and send the receipts that are due, at most `limit` of each.
   * Runs do not overlap: a call during a run gets that run's result.
   * @param {{ limit?: number }} [options]
   * @returns {Promise<RunResult>}
   *   checked: payments this run took; errors: those among them that failed, which are logged;
   *   receipts: those sent; receiptsFailed: those not tried again
   */
  async function runOnce({ limit = 50 } = {}) {
    refuseInsideTurn(cms, 'runOnce');
    if (closed) throw new Error('Payments are closed, so nothing was checked.');
    if (!running) {
      running = run(limit).finally(() => (running = null));
      // Closing the CMS waits for this, so the database is not closed during a run.
      cms.background(running.catch(() => {}));
    }
    return running;
  }

  return {
    runOnce,
    startTimer() {
      timer = setInterval(() => {
        if (running) return;
        runOnce().catch((err) => logger.error(`Gluon payments: the background check failed: ${describeError(err)}`));
      }, EVERY_MS);
      timer.unref();
    },
    /** Stop the timer and wait for the run in progress, which takes no more payments. */
    async close() {
      closed = true;
      clearInterval(timer);
      await running?.catch(() => {});
    }
  };
}

/**
 * Payments whose check is due, the longest due first. Those of a gateway or a mode the site no
 * longer uses cannot be looked up: they are left as they are.
 * @param {import('./store.js').Ctx} ctx @param {number} limit
 * @returns {Promise<Record<string, any>[]>}
 */
async function duePayments({ cms, gateways, now }, limit) {
  if (!gateways.size) return [];
  const time = now();
  const where = {
    nextCheckAt: { less_than_equal: time },
    or: [...gateways.values()].map(({ name, mode }) => ({ gateway: { equals: name }, mode: { equals: mode } }))
  };
  const { docs } = await inTurn(cms, () =>
    cms.find({ collection: 'payments', where, sort: 'nextCheckAt', limit, depth: 0, overrideAccess: true })
  );
  // The database finds the ids first and then reads the payments. One that another server claimed
  // in between comes with its new `revision`, so claiming it again would succeed.
  return docs.filter((/** @type {any} */ p) => p.nextCheckAt && Date.parse(p.nextCheckAt) <= time.getTime());
}

/**
 * Claim one payment and check it. If another server was first, there is nothing to do.
 * @param {import('./store.js').Ctx} ctx @param {any} payment @param {RunResult} result
 * @param {ReturnType<typeof import('./receipts.js').sendReceipt>[]} first  receives the sending of the payment's receipt
 */
async function check(ctx, payment, result, first) {
  try {
    if (payment.status === 'created') {
      // Its checkout was never made, or nobody got its address: there is nothing to look up.
      const events = ['status: created → expired'];
      const expired = await savePayment(ctx, payment, { status: 'expired', nextCheckAt: null }, { source: 'check', events });
      if (expired) result.checked++;
      return;
    }
    const until = new Date(ctx.now().getTime() + CLAIM_MS).toISOString();
    const claimed = await savePayment(ctx, payment, { nextCheckAt: until }, { source: 'check' });
    if (!claimed) return;
    result.checked++;
    await sync(ctx, payment.id, 'check', { onReceipt: (sending) => void first.push(sending) });
  } catch (err) {
    result.errors++;
    logger.error(`Gluon payments: the check of payment ${payment.id} failed: ${describeError(err)}`);
  }
}
