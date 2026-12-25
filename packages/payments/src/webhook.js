import { logger } from 'gluon-cms';
import { describeError, isGluonError } from './errors.js';
import { WebhookRefused } from './gateways/http.js';
import { findPayment, gatewayKey, inTurn, refuseInsideTurn } from './store.js';
import { sync } from './sync.js';

const MAX_BODY = 1024 * 1024;

const reply = (/** @type {number} */ status, /** @type {string} */ text) => new Response(text, { status });

/**
 * Answer a gateway's webhook. It only says which payments to look at: `sync` asks the gateway
 * what happened to them.
 * @param {import('./store.js').Ctx} ctx
 * @param {any} event  of the endpoint, with the gateway's name in `params.gateway`
 * @returns {Promise<Response>}
 *   200 once everything is saved, so that a gateway that repeats its webhooks does so until then
 */
export async function webhook(ctx, event) {
  refuseInsideTurn(ctx.cms, 'webhook');
  const { params, request } = event;
  const gateway = ctx.gateways.get(params.gateway);
  if (!gateway) return reply(404, 'There is no such gateway.');

  let rawBody;
  try {
    rawBody = await readBody(request);
  } catch (err) {
    // The server can have a limit of its own (BODY_SIZE_LIMIT with adapter-node).
    if (/** @type {any} */ (err)?.status !== 413) return reply(400, 'The body could not be read.');
  }
  if (!rawBody) return reply(413, 'The body is too large.');

  let refs;
  try {
    ({ refs } = await gateway.readWebhook({ headers: request.headers, rawBody }));
  } catch (err) {
    if (err instanceof WebhookRefused) {
      logger.warn(`Gluon payments: a webhook for "${gateway.name}" was refused: ${err.message}`);
      return reply(400, 'The webhook was refused.');
    }
    // The message is left out, because it can quote the body (JSON.parse does).
    logger.error(`Gluon payments: a webhook for "${gateway.name}" could not be read (${/** @type {any} */ (err)?.name}).`);
    return reply(500, 'The webhook could not be read.');
  }

  let failed = false;
  const seen = new Set();
  for (const { ref, paymentRef, paymentId, site } of refs) {
    const key = ref ?? paymentRef;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    let id = null;
    try {
      const payment =
        (await (ref ? findPayment(ctx, 'gatewayKey', gatewayKey(gateway, ref)) : findByPaymentRef(ctx, gateway, key))) ??
        (paymentId ? await findByID(ctx, gateway, paymentId) : null);
      id = payment?.id ?? null;
      if (id) await sync(ctx, id, 'webhook');
      // Sites can share a gateway account, so those of others arrive here too.
      else if (site === ctx.options.site) await recordUnknown(ctx, gateway, key);
    } catch (err) {
      failed = true;
      logger.error(`Gluon payments: a webhook from "${gateway.name}" about payment ${id ?? '(unknown)'} failed: ${describeError(err)}`);
    }
  }
  return failed ? reply(500, 'Not saved. Send it again.') : reply(200, 'OK');
}

/**
 * The body as bytes, or null if it is over the limit.
 * @param {Request} request
 * @returns {Promise<Uint8Array | null>}
 */
async function readBody(request) {
  if (Number(request.headers.get('content-length')) > MAX_BODY) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  // Each chunk is copied and let go: kept ones cost far more memory than their bytes when they are
  // small, and nobody has checked yet who sends them.
  let buffer = new Uint8Array(16 * 1024);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return buffer.slice(0, size);
    const end = size + value.byteLength;
    if (end > MAX_BODY) {
      reader.cancel().catch(() => {});
      return null;
    }
    if (end > buffer.length) {
      const larger = new Uint8Array(Math.min(MAX_BODY, Math.max(end, buffer.length * 2)));
      larger.set(buffer.subarray(0, size));
      buffer = larger;
    }
    buffer.set(value, size);
    size = end;
  }
}

/**
 * @param {import('./store.js').Ctx} ctx @param {import('./gateways/http.js').Gateway} gateway @param {string} paymentRef
 * @returns {Promise<Record<string, any> | undefined>}
 */
async function findByPaymentRef({ cms }, { name, mode }, paymentRef) {
  const where = { paymentRef: { equals: paymentRef }, gateway: { equals: name }, mode: { equals: mode } };
  const { docs } = await inTurn(cms, () => cms.find({ collection: 'payments', where, limit: 1, depth: 0, overrideAccess: true }));
  return docs[0];
}

/**
 * A payment by Gluon's id, if it has a checkout at this gateway. Only a way to find it: what
 * happened to it is what the gateway says about that checkout.
 * @param {import('./store.js').Ctx} ctx @param {import('./gateways/http.js').Gateway} gateway @param {string} id
 * @returns {Promise<Record<string, any> | null>}
 */
async function findByID({ cms }, { name, mode }, id) {
  const entity = cms.model.collections.get('payments');
  const [payment] = await inTurn(cms, () => cms.adapter.findByIDs({ entity, ids: [String(id)] }));
  return payment?.gatewayRef && payment.gateway === name && payment.mode === mode ? payment : null;
}

/**
 * A genuine webhook about a payment of this site that is not in Gluon: noted for staff, once.
 * @param {import('./store.js').Ctx} ctx @param {import('./gateways/http.js').Gateway} gateway
 * @param {string} ref  the reference that the webhook gave
 */
async function recordUnknown({ cms, now }, gateway, ref) {
  const data = {
    at: now(),
    source: 'webhook',
    change: 'unknown payment',
    gateway: gateway.name,
    gatewayRef: ref,
    dedupeKey: `unknown:${gatewayKey(gateway, ref)}`
  };
  try {
    await inTurn(cms, () => cms.create({ collection: 'payment-events', data, depth: 0, overrideAccess: true }));
  } catch (err) {
    if (isGluonError(err) && /** @type {any} */ (err).errors?.[0]?.path === 'dedupeKey') return; // noted before
    throw err;
  }
}
