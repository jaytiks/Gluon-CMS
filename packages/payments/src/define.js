import { ConfigError, logger } from 'gluon-cms';
import { paymentCollections } from './collections.js';
import { MAX_AMOUNT, isCurrency } from './currency.js';
import { notTaken } from './gateways/http.js';
import { checkReceiptDelivery } from './receipts.js';
import { fromReturn, start } from './start.js';
import { sync } from './sync.js';
import { webhook } from './webhook.js';
import { createWorker } from './worker.js';

const OPTION_KEYS = ['gateways', 'currencies', 'site', 'receipts', 'access', 'onPaid', 'worker', 'limits'];
const MODES = ['live', 'test'];
/** Payments started from one address: `max` in `window` seconds. From one network: `perNetwork` times as many. */
const DEFAULT_LIMITS = { max: 10, window: 600, perNetwork: 5 };

/**
 * What a site calls.
 * @typedef {Object} Pay
 * @property {(input: import('./start.js').StartInput) => Promise<{ paymentId: string, redirectTo: string }>} start
 *   start a payment: send the payer to `redirectTo`
 * @property {(event: any) => ReturnType<typeof fromReturn>} fromReturn  for the page the payer comes back to
 * @property {(event: any) => Promise<Response>} webhook  for the endpoint `…/webhook/[gateway]`
 * @property {(paymentId: string) => ReturnType<typeof sync>} sync  look one payment up at its gateway now
 * @property {(options?: { limit?: number }) => Promise<import('./worker.js').RunResult>} runOnce  one background check
 * @property {() => Promise<void>} close  stop the background check; call it before `cms.close()`
 */

/** Default read access to payments: users with the `admin` role. */
const isAdminRole = ({ user }) =>
  Boolean(Array.isArray(user?.roles) ? user.roles.includes('admin') : user?.roles === 'admin');

const isObject = (/** @type {unknown} */ v) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Report keys of `input` that are not options. */
function unknownKeys(input, keys, where, problems) {
  for (const key of Object.keys(input)) if (!keys.includes(key)) problems.push(`${where}: unknown option "${key}".`);
}

/**
 * Set up payments, when cms.config.js loads. No environment is known yet, so secrets are read
 * later: `gateways` is called by `connect`.
 *
 *   export const payments = definePayments({
 *     gateways: ({ env }) => [stripe({ secretKey: env.STRIPE_SECRET_KEY, … })],
 *     currencies: { AED: { min: 1000, max: 5_000_000 } },   // minor units
 *     site: 'example',                                      // when sites share a gateway account
 *     receipts: {
 *       organization: { en: 'Example Aid' },                // by language
 *       timeZone: 'Asia/Dubai',                             // of the date; default: 'UTC'
 *       // Instead of the built-in text. It must handle `payment.mode === 'test'` itself: the
 *       // built-in text then says that no money was taken, and this one replaces all of it.
 *       generateEmail: ({ payment, organization, locale }) => ({ subject, text, html })
 *     },
 *     access: { read: isFinance },                          // default: the admin role
 *     onPaid: async ({ payment, req }) => {},
 *     worker: true,                                         // the background check
 *     limits: { max: 10, window: 600, perNetwork: 5 }       // starts per visitor address, and per network
 *   });
 *
 * Add `payments.collections` to the config's collections.
 * @param {Record<string, any>} input
 */
export function definePayments(input) {
  const options = checkOptions(input);
  return {
    collections: paymentCollections(options.access),
    options,
    /**
     * Read the secrets, make the gateways and start the background check, once the CMS exists.
     * @param {any} cms
     * @param {{ building?: boolean, worker?: boolean }} [extra]
     *   building: SvelteKit is building, without secrets; worker: false for no background check
     * @returns {Pay & { options: typeof options, gateways: Map<string, any>, ctx: import('./store.js').Ctx }}
     */
    connect(cms, { building = false, worker = true } = {}) {
      const gateways = building ? new Map() : makeGateways(options, cms.env);
      /** @type {import('./store.js').Ctx} */
      const ctx = { cms, options, gateways, now: () => new Date() };
      const { runOnce, startTimer, close } = createWorker(ctx);
      if (!building) checkReceiptDelivery(cms, options);
      if (options.worker && worker && !building) startTimer();
      return {
        options,
        gateways,
        ctx,
        start: (input) => start(ctx, input),
        fromReturn: (event) => fromReturn(ctx, event),
        webhook: (event) => webhook(ctx, event),
        sync: (paymentId) => sync(ctx, paymentId, 'check'),
        runOnce,
        close
      };
    }
  };
}

/** An IANA name. Intl also takes offsets such as "+04:00". @param {unknown} name */
function isTimeZone(name) {
  if (typeof name !== 'string' || !/^[A-Za-z]/.test(name)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}

function checkOptions(input) {
  if (!isObject(input)) throw new ConfigError(['payments: must be an object.']);
  /** @type {string[]} */
  const problems = [];
  unknownKeys(input, OPTION_KEYS, 'payments', problems);

  const { gateways, currencies, site = 'default', receipts, access, onPaid, worker = true, limits } = input;
  if (typeof gateways !== 'function') problems.push('payments.gateways: must be a function ({ env }) => [gateway].');

  if (!isObject(currencies) || Object.keys(currencies).length === 0) {
    problems.push('payments.currencies: must name at least one currency, e.g. { AED: { min: 1000 } }.');
  } else {
    for (const [code, range] of Object.entries(currencies)) {
      const where = `payments.currencies.${code}`;
      if (!isCurrency(code)) problems.push(`${where}: must be a three-letter ISO 4217 code in capitals, with at most 3 decimals.`);
      if (!isObject(range)) {
        problems.push(`${where}: must be { min, max } in minor units, or {}.`);
        continue;
      }
      unknownKeys(range, ['min', 'max'], where, problems);
      for (const key of ['min', 'max']) {
        const v = range[key];
        if (v !== undefined && (!Number.isInteger(v) || v < 1 || v > MAX_AMOUNT)) {
          problems.push(`${where}.${key}: must be a whole number from 1 to ${MAX_AMOUNT}.`);
        }
      }
      if (range.min > range.max) problems.push(`${where}: min is more than max.`);
    }
  }

  if (typeof site !== 'string' || !site.trim()) problems.push('payments.site: must be a name.');
  if (receipts !== undefined) {
    if (!isObject(receipts)) problems.push('payments.receipts: must be an object.');
    else {
      unknownKeys(receipts, ['organization', 'generateEmail', 'timeZone'], 'payments.receipts', problems);
      if (receipts.generateEmail !== undefined && typeof receipts.generateEmail !== 'function') {
        problems.push('payments.receipts.generateEmail: must be a function.');
      }
      const { organization, timeZone } = receipts;
      if (organization !== undefined && !isObject(organization)) {
        problems.push("payments.receipts.organization: must be names by language, e.g. { en: 'Example Aid' }.");
      }
      for (const [locale, name] of Object.entries(isObject(organization) ? organization : {})) {
        if (typeof name !== 'string' || !name.trim()) problems.push(`payments.receipts.organization.${locale}: must be a name.`);
      }
      if (timeZone !== undefined && !isTimeZone(timeZone)) {
        problems.push('payments.receipts.timeZone: must be an IANA time zone, such as "Asia/Dubai".');
      }
    }
  }
  if (access !== undefined) {
    if (!isObject(access)) problems.push('payments.access: must be { read: ({ user }) => boolean }.');
    else {
      unknownKeys(access, ['read'], 'payments.access', problems);
      if (access.read !== undefined && typeof access.read !== 'function') {
        problems.push('payments.access.read: must be a function.');
      }
    }
  }
  if (onPaid !== undefined && typeof onPaid !== 'function') problems.push('payments.onPaid: must be a function.');
  if (typeof worker !== 'boolean') problems.push('payments.worker: must be true or false.');
  if (limits !== undefined) {
    if (!isObject(limits)) problems.push('payments.limits: must be { max, window, perNetwork }.');
    else {
      unknownKeys(limits, ['max', 'window', 'perNetwork'], 'payments.limits', problems);
      for (const key of ['max', 'window', 'perNetwork']) {
        const v = limits[key];
        if (v !== undefined && (!Number.isInteger(v) || v < 1)) {
          problems.push(`payments.limits.${key}: must be a whole number of at least 1.`);
        }
      }
    }
  }

  if (problems.length) throw new ConfigError(problems);
  return {
    gateways,
    currencies,
    site,
    receipts: {
      organization: receipts?.organization ?? {},
      generateEmail: receipts?.generateEmail ?? null,
      timeZone: receipts?.timeZone ?? 'UTC'
    },
    access: { read: access?.read ?? isAdminRole },
    onPaid: onPaid ?? null,
    worker,
    limits: {
      max: limits?.max ?? DEFAULT_LIMITS.max,
      window: limits?.window ?? DEFAULT_LIMITS.window,
      perNetwork: limits?.perNetwork ?? DEFAULT_LIMITS.perNetwork
    }
  };
}

/**
 * The site's gateways by name. In production there must be one, and none that only tests.
 * @param {ReturnType<typeof checkOptions>} options
 * @param {Record<string, string | undefined>} env
 */
function makeGateways(options, env) {
  const production = env.NODE_ENV === 'production';
  const list = options.gateways({ env });
  if (!Array.isArray(list)) throw new ConfigError(['payments.gateways: must return an array of gateways.']);

  /** @type {Map<string, any>} */
  const gateways = new Map();
  for (const gateway of list) {
    // The name is part of the webhook address and of `gatewayKey`, where ":" separates the parts.
    if (!isObject(gateway) || typeof gateway.name !== 'string' || !/^[a-z0-9-]+$/.test(gateway.name) || !MODES.includes(gateway.mode)) {
      throw new ConfigError(['payments.gateways: each needs a name (lowercase letters, digits, hyphens) and a mode, "live" or "test".']);
    }
    if (gateways.has(gateway.name)) throw new ConfigError([`payments.gateways: "${gateway.name}" is used more than once.`]);
    gateways.set(gateway.name, gateway);
  }

  for (const currency of gateways.size ? Object.keys(options.currencies) : []) {
    if ([...gateways.values()].some((g) => g.supports?.(currency) !== false)) continue;
    logger.warn(`Gluon payments: WARNING: No payment gateway takes ${currency}. ${notTaken(gateways.values(), currency)}`);
  }

  if (!production) return gateways;
  if (!gateways.size) throw new ConfigError(['payments.gateways: there is no gateway to take payments with.']);
  for (const { name, mode, testOnly } of gateways.values()) {
    if (!testOnly) {
      if (mode === 'test') {
        logger.warn(
          `Gluon payments: WARNING: The gateway "${name}" is in test mode in production. ` +
            'No money is taken, but payers are thanked. A live site needs its live key.'
        );
      }
      continue;
    }
    if (env.GLUON_ALLOW_TEST_PAYMENTS !== 'true') {
      throw new ConfigError([`payments.gateways: "${name}" is only for tests and takes no money, so production refuses it.`]);
    }
    logger.warn(
      `Gluon payments: WARNING: GLUON_ALLOW_TEST_PAYMENTS is on, so the test-only gateway "${name}" runs in production. ` +
        'No money is taken. Never set this on a live site.'
    );
  }
  return gateways;
}
