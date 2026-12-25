import { createHash, randomBytes } from 'node:crypto';
import { GluonError, ValidationError, logger, networkOf } from 'gluon-cms';
import { amountText, checkAmount, formatAmount } from './currency.js';
import { describeError, isGluonError } from './errors.js';
import { GatewayError, askAdapter, notTaken } from './gateways/http.js';
import { CHECKOUT_MS, nextCheckAt } from './state.js';
import { findPayment, gatewayKey, inTurn, loadPayment, refuseInsideTurn, savePayment } from './store.js';
import { sync } from './sync.js';

/** Starting a payment, and the payer's return. */

/** Bytes, not characters: Arabic letters take two each. */
const MAX_METADATA = 4096;
/**
 * The longest texts `start` takes, in characters. Visitors can write some of them, so they are
 * checked before any pattern runs: EMAIL takes quadratic time on hostile input.
 */
const MAX_LENGTH = { email: 254, name: 200, purpose: 200, description: 1000, locale: 35, returnPath: 2048 };
/** A payment looked up this recently is not looked up again when the payer reloads the page. */
const FRESH_MS = 5000;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const hashToken = (/** @type {string} */ token) => createHash('sha256').update(token).digest('hex');

/**
 * @typedef {Object} StartInput
 * @property {number} amount  in minor units, from the server's own validated input
 * @property {string} currency
 * @property {string} purpose
 * @property {string} [description]
 * @property {Record<string, any>} [metadata]  the site's own, at most 4 KB as JSON
 * @property {{ name?: string, email: string }} payer
 * @property {string} [locale]
 * @property {string} returnPath  a path on this site
 * @property {string} [gateway]  by default the first that takes the currency
 * @property {any} event  the SvelteKit request event
 */

/**
 * Start a payment: save it, make its checkout, and give the address to send the payer to.
 * @param {import('./store.js').Ctx} ctx
 * @param {StartInput} input
 * @returns {Promise<{ paymentId: string, redirectTo: string }>}
 */
export async function start(ctx, input) {
  const { cms, options } = ctx;
  refuseInsideTurn(cms, 'start');
  const { gateway, returnUrl, fields } = checkInput(ctx, input);
  await countAttempt(ctx, input.event);

  const token = randomBytes(32).toString('base64url');
  returnUrl.searchParams.set('payment', token);
  const now = ctx.now();
  const expiresAt = new Date(now.getTime() + CHECKOUT_MS).toISOString();
  const data = {
    ...fields,
    status: 'created',
    amountText: amountText(fields.amount, fields.currency),
    site: options.site,
    gateway: gateway.name,
    mode: gateway.mode,
    returnTokenHash: hashToken(token),
    expiresAt,
    nextCheckAt: nextCheckAt({ status: 'created', createdAt: now.toISOString() }, now)
  };
  const payment = await inTurn(cms, () => cms.create({ collection: 'payments', data, depth: 0, overrideAccess: true })).catch((err) => {
    if (isGluonError(err)) throw err;
    // A database error can quote the values, and with them the payer's name and email.
    throw new GluonError(`The payment could not be saved (${err?.cause?.code ?? err?.code ?? err?.name}).`, 500);
  });

  const { ref, url } = await makeCheckout(gateway, {
    id: payment.id,
    site: options.site,
    amount: fields.amount,
    currency: fields.currency,
    purpose: fields.purpose,
    description: fields.description ?? undefined,
    payer: { name: fields.payerName ?? undefined, email: fields.payerEmail },
    locale: fields.locale,
    returnUrl: returnUrl.href,
    cancelUrl: returnUrl.href,
    expiresAt
  });

  // The payer never gets the address of a checkout that was not saved, so it cannot be paid.
  const notSaved = (/** @type {string} */ reason) => {
    logger.error(`Gluon payments: payment ${payment.id} has a checkout at "${gateway.name}" that could not be saved: ${reason}`);
    return notStarted();
  };
  const values = { status: 'pending', gatewayRef: ref, gatewayKey: gatewayKey(gateway, ref) };
  const saved = await savePayment(
    ctx,
    payment,
    { ...values, nextCheckAt: nextCheckAt({ ...payment, ...values }, ctx.now()) },
    { source: 'check' }
  ).catch((err) => {
    throw notSaved(err?.cause?.code ?? err?.code ?? err?.name);
  });
  if (!saved) throw notSaved('somebody else changed it');
  return { paymentId: payment.id, redirectTo: url };
}

const notStarted = () => new GluonError('The payment could not be started. Try again.', 502);

/** @param {import('./gateways/http.js').Gateway} gateway @param {import('./gateways/http.js').Checkout} checkout */
async function makeCheckout(gateway, checkout) {
  try {
    const made = await askAdapter(gateway, () => gateway.createCheckout(checkout));
    if (!made?.ref || !made.url) throw new GatewayError(`${gateway.name} gave no checkout.`, { retryable: true });
    return made;
  } catch (err) {
    // Only a GatewayError's message is known to be free of the return address and the payer.
    const reason = err instanceof GatewayError ? err.message : `a fault in the adapter (${/** @type {any} */ (err)?.name})`;
    logger.error(`Gluon payments: no checkout for payment ${checkout.id} at "${gateway.name}": ${reason}`);
    throw notStarted();
  }
}

/** @param {import('./store.js').Ctx} ctx @param {any} event */
async function countAttempt({ cms, options }, event) {
  const { max, window, perNetwork } = options.limits;
  const address = cms.clientAddress(event);
  // A visitor usually controls a whole IPv6 /64, and could use a new address for each start.
  const network = networkOf(address);
  const hit = async () => {
    const { store } = cms.rateLimiter;
    const fromAddress = await store.hit(`payments:start:${address ?? 'unknown'}`, window);
    const fromNetwork = network ? await store.hit(`payments:start:net:${network}`, window) : 0;
    return fromAddress <= max && fromNetwork <= max * perNetwork;
  };
  // Counters in Gluon's own database are writes like any other. Another store can be on the network.
  const allowed = await (cms.config.rateLimit.store === 'database' ? inTurn(cms, hit) : hit());
  if (!allowed) throw new GluonError('Too many attempts. Wait a while and try again.', 429);
}

/** @returns {never} */
function refuse(/** @type {string} */ path, /** @type {string} */ message) {
  throw new ValidationError([{ path, message }]);
}

/**
 * Refuse anything but a text of at most `max` characters, or nothing.
 * @param {string} path @param {unknown} value @param {number} max
 */
function checkText(path, value, max) {
  if (value == null) return;
  if (typeof value !== 'string') refuse(path, 'Must be text.');
  if (/** @type {string} */ (value).length > max) refuse(path, `Must be at most ${max} characters.`);
}

/** @param {import('./store.js').Ctx} ctx @param {StartInput} input */
function checkInput({ cms, options, gateways }, input) {
  const { amount, currency, purpose, description, metadata, payer, returnPath, event } = input;
  checkAmount(amount, currency, options.currencies);

  checkText('purpose', purpose, MAX_LENGTH.purpose);
  checkText('description', description, MAX_LENGTH.description);
  checkText('payer.email', payer?.email, MAX_LENGTH.email);
  checkText('payer.name', payer?.name, MAX_LENGTH.name);
  checkText('locale', input.locale, MAX_LENGTH.locale);
  checkText('returnPath', returnPath, MAX_LENGTH.returnPath);

  if (!purpose?.trim()) refuse('purpose', 'Say what the payment is for.');
  const email = payer?.email?.trim() ?? '';
  if (!EMAIL.test(email)) refuse('payer.email', 'Enter a valid email address.');

  const locale = input.locale ?? cms.config.localization?.defaultLocale ?? 'en';
  try {
    new Intl.Locale(locale);
  } catch {
    refuse('locale', 'Must be a language code, such as "en" or "ar-AE".');
  }

  const gateway = chooseGateway(gateways, currency, input.gateway);
  const problem = gateway.checkAmount?.(amount, currency);
  if (problem) refuse('amount', problem);

  return {
    gateway,
    returnUrl: resolveReturn(cms, returnPath, event),
    fields: {
      amount,
      currency,
      purpose,
      description: description ?? null,
      metadata: metadataText(metadata),
      payerName: payer.name?.trim() || null,
      payerEmail: email,
      locale
    }
  };
}

/** @param {unknown} metadata */
function metadataText(metadata) {
  if (metadata == null) return null;
  if (typeof metadata !== 'object' || Array.isArray(metadata)) refuse('metadata', 'Must be an object.');
  let text = '';
  try {
    text = JSON.stringify(metadata);
  } catch {
    refuse('metadata', 'Must be plain data that JSON can hold.');
  }
  if (Buffer.byteLength(text) > MAX_METADATA) refuse('metadata', `Must be at most ${MAX_METADATA} bytes as JSON.`);
  return text;
}

/**
 * @param {import('./store.js').Ctx['gateways']} gateways
 * @param {string} currency
 * @param {string} [name]
 */
function chooseGateway(gateways, currency, name) {
  if (name === undefined) {
    const first = [...gateways.values()].find((g) => g.supports(currency));
    return first ?? refuse('currency', `No payment gateway takes ${currency}. ${notTaken(gateways.values(), currency)}`.trim());
  }
  const gateway = gateways.get(name) ?? refuse('gateway', 'There is no such payment gateway.');
  return gateway.supports(currency) ? gateway : refuse('gateway', notTaken([gateway], currency));
}

/**
 * The return path as an address on this site.
 * @param {any} cms @param {unknown} path @param {any} event
 */
function resolveReturn(cms, path, event) {
  const { origin } = new URL(cms.config.serverURL || cms.env.ORIGIN || event.url.origin);
  // Browsers read "/\" as "//", which begins another site's address. URL drops tabs and line
  // breaks, so the origin is compared too.
  if (typeof path === 'string' && /^\/(?![/\\])/.test(path) && URL.canParse(path, origin)) {
    const url = new URL(path, origin);
    if (url.origin === origin) return url;
  }
  return refuse('returnPath', 'Must be a path on this site, such as "/donate/thanks".');
}

/** The lookups `lookUp` has going on in this process, and when it last asked about a payment. */
const lookups = new WeakMap();

/**
 * Ask the gateway about a payment whose payer is back, and give the payment as stored after that.
 * Returns at the same time share one lookup. After an answer or a failure the gateway is left
 * alone for a while, since a token can be used any number of times.
 * @param {import('./store.js').Ctx} ctx @param {string} id
 * @returns {Promise<Record<string, any>>}
 */
function lookUp(ctx, id) {
  if (!lookups.has(ctx.cms)) lookups.set(ctx.cms, { running: new Map(), asked: new Map() });
  /** @type {{ running: Map<string, Promise<Record<string, any>>>, asked: Map<string, number> }} */
  const { running, asked } = lookups.get(ctx.cms);
  const going = running.get(id);
  if (going) return going;

  const time = ctx.now().getTime();
  // The oldest come first.
  for (const [key, at] of asked) {
    if (time - at < FRESH_MS) break;
    asked.delete(key);
  }
  if (asked.has(id)) return loadPayment(ctx, id);

  const lookup = (async () => {
    try {
      return (await sync(ctx, id, 'return')).payment;
    } catch (err) {
      logger.error(`Gluon payments: payment ${id} could not be checked when the payer returned: ${describeError(err)}`);
      return await loadPayment(ctx, id);
    } finally {
      running.delete(id);
      asked.set(id, ctx.now().getTime());
    }
  })();
  running.set(id, lookup);
  return lookup;
}

/**
 * The payment the payer comes back from, by the token in the address, or null. If it is still
 * open, the gateway is asked once, so that most payers see the result at once.
 * @param {import('./store.js').Ctx} ctx
 * @param {any} event  of the return page
 * @returns {Promise<{ status: string, amount: number, amountText: string, currency: string, receiptNumber: string | null } | null>}
 */
export async function fromReturn(ctx, event) {
  refuseInsideTurn(ctx.cms, 'fromReturn');
  for (const [name, value] of [['cache-control', 'no-store'], ['referrer-policy', 'no-referrer']]) {
    try {
      event.setHeaders({ [name]: value });
    } catch {
      // The page has set this header itself, and keeps it.
    }
  }

  const token = event.url.searchParams.get('payment');
  if (!token || !TOKEN.test(token)) return null;
  let payment = await findPayment(ctx, 'returnTokenHash', hashToken(token));
  if (!payment) return null;

  const fresh = payment.checkedAt && ctx.now().getTime() - Date.parse(payment.checkedAt) < FRESH_MS;
  if (payment.status === 'pending' && !fresh) payment = await lookUp(ctx, payment.id);
  const { status, amount, currency, locale, receiptNumber } = payment;
  return { status, amount, amountText: formatAmount(amount, currency, locale ?? undefined), currency, receiptNumber: receiptNumber ?? null };
}
