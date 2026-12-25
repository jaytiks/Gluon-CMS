import { AsyncLocalStorage } from 'node:async_hooks';
import { NotFound, logger } from 'gluon-cms';
import { PaymentsError, markFromSite } from './errors.js';

/** Reads of payments, and writes that succeed only if nobody else wrote first. */

/**
 * What every module receives, made by `connect`.
 * @typedef {Object} Ctx
 * @property {any} cms
 * @property {Record<string, any>} options  the checked options of definePayments
 * @property {Map<string, import('./gateways/http.js').Gateway>} gateways  by name
 * @property {() => Date} now
 */

const entityOf = (/** @type {any} */ cms) => cms.model.collections.get('payments');

/** The end of each CMS's queue on SQLite, and the turn the current code was started in. */
const queues = new WeakMap();
/** @type {AsyncLocalStorage<{ cms: any, active: boolean }>} */
const turnOf = new AsyncLocalStorage();

/**
 * Whether the current code is part of a turn that is still going on, such as `onPaid`. Work that
 * a turn started and did not wait for stops being part of it when the turn ends.
 * @param {any} cms
 */
export function insideTurn(cms) {
  const turn = turnOf.getStore();
  return Boolean(turn?.active && turn.cms === cms);
}

/**
 * Refuse a public method inside `onPaid`: what it saves would need a transaction of its own while
 * that one is open, and it would keep that one open while it waits for a gateway.
 * @param {any} cms @param {string} method
 */
export function refuseInsideTurn(cms, method) {
  if (!insideTurn(cms)) return;
  throw new PaymentsError('inside-on-paid', `pay.${method} cannot be called inside onPaid, whose transaction is still open. Do it after onPaid.`);
}

/**
 * Run `fn` as one turn of payment work. On SQLite, which has one writer, it first waits for the
 * turns before it: a second transaction in the same process fails, and with a file it first stops
 * the whole process for `busyTimeout`. On Postgres turns run side by side. Inside a turn, `fn`
 * runs at once as part of it, because waiting for that turn to end would never end. `fn` must not
 * wait for the network.
 * @template T
 * @param {any} cms
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function inTurn(cms, fn) {
  await cms.ready();
  if (insideTurn(cms)) return fn();
  const turn = { cms, active: true };
  const run = () =>
    turnOf.run(turn, async () => {
      try {
        return await fn();
      } finally {
        turn.active = false;
      }
    });
  if (cms.adapter.dialect !== 'sqlite') return run();
  const result = (queues.get(cms) ?? Promise.resolve()).then(run);
  queues.set(cms, result.catch(() => {}));
  return result;
}

/**
 * A payment as stored, hidden fields included.
 * @param {Ctx} ctx @param {string} id
 * @returns {Promise<Record<string, any>>}
 */
export async function loadPayment({ cms }, id) {
  const [payment] = await inTurn(cms, () => cms.adapter.findByIDs({ entity: entityOf(cms), ids: [id] }));
  if (!payment) throw new NotFound(`Payment "${id}" was not found.`);
  return payment;
}

/**
 * What identifies one gateway payment, stored as `gatewayKey`.
 * @param {{ name: string, mode: string }} gateway @param {string} ref
 */
export const gatewayKey = ({ name, mode }, ref) => `${name}:${mode}:${ref}`;

/**
 * The payment with this value in a field, hidden fields included, or null. The Local API refuses
 * to search hidden fields.
 * @param {Ctx} ctx
 * @param {'returnTokenHash' | 'gatewayKey'} field
 * @param {string} value
 * @returns {Promise<Record<string, any> | null>}
 */
export async function findPayment({ cms }, field, value) {
  const entity = entityOf(cms);
  const { table, column } = entity.locations.get(field);
  const where = { type: 'cond', target: { kind: 'column', table, column, valueType: 'scalar' }, op: 'equals', value };
  const { docs } = await inTurn(cms, () => cms.adapter.find({ entity, where, limit: 1, countTotal: false }));
  return docs[0] ?? null;
}

/**
 * The payment without its hidden fields, for the site's own code.
 * @param {Ctx} ctx @param {Record<string, any>} payment
 */
export function withoutHidden({ cms }, payment) {
  const out = { ...payment };
  for (const f of entityOf(cms).config.fields) if (f.hidden) delete out[f.name];
  return out;
}

/** When an `onPaid` that has not ended is logged. */
const SLOW_MS = 30_000;

/** Thrown inside the transaction, to undo it. */
class NotSaved extends Error {}

/**
 * Save changes to a payment, with its events and `also`, all or nothing. Resolves to the saved
 * payment, or to null if somebody else changed it since it was read, or its new receipt number
 * is taken: read it again and repeat.
 * @param {Ctx} ctx
 * @param {Record<string, any>} payment  as read
 * @param {Record<string, any>} values  never undefined ones; `revision` is added here
 * @param {{ source: string, events?: string[], also?: (args: { payment: Record<string, any>, req: any }) => any }} more
 * @returns {Promise<Record<string, any> | null>}
 */
export async function savePayment(ctx, payment, values, { source, events = [], also }) {
  const { cms } = ctx;
  const revision = payment.revision ?? 0;
  const next = { ...values, revision: revision + 1 };
  const saved = { ...payment, ...next };
  try {
    await inTurn(cms, () =>
      cms.transaction(async (/** @type {{ req: any }} */ { req }) => {
        const args = { entity: entityOf(cms), id: payment.id, expect: { revision: payment.revision }, values: next };
        const won = await cms.adapter.updateIf({ ...args, tx: req.transaction }).catch((/** @type {any} */ err) => {
          // The receipt number is the only unique value among them.
          if (err?.gluonCode === 'unique' && values.receiptNumber) return false;
          throw err;
        });
        if (!won) throw new NotSaved();
        const { id, gateway, gatewayRef } = payment;
        for (const change of events) {
          const data = { payment: id, at: ctx.now(), source, change, gateway, gatewayRef };
          await cms.create({ collection: 'payment-events', data, depth: 0, overrideAccess: true, req });
        }
        if (!also) return;
        // Only a message, not a limit: what `onPaid` still wrote after one would be outside the transaction.
        const slow = setTimeout(
          () => logger.error(`Gluon payments: onPaid for payment ${id} has not ended after 30 seconds. Until it does, its transaction stays open and other payments can be held up.`),
          SLOW_MS
        );
        slow.unref();
        try {
          await also({ payment: withoutHidden(ctx, saved), req });
        } catch (err) {
          markFromSite(err);
          throw err;
        } finally {
          clearTimeout(slow);
        }
        // After a failed statement Postgres undoes the whole transaction, and COMMIT does not say
        // so. If `also` caught that error, only another statement can tell.
        await cms.adapter.run('select 1', req.transaction).catch((/** @type {unknown} */ cause) => {
          throw new PaymentsError('on-paid-ignored-error', 'onPaid ignored a database error, so nothing was saved. Let the error through.', { cause });
        });
      })
    );
  } catch (err) {
    if (err instanceof NotSaved) return null;
    throw err;
  }
  return saved;
}
