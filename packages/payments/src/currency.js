import { ValidationError } from 'gluon-cms';

/** The largest amount: Postgres `integer` columns are 32-bit. */
export const MAX_AMOUNT = 2_147_483_647;

/** ISO 4217 currencies whose minor unit is not a hundredth. */
const ZERO_DECIMALS = new Set('BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF'.split(' '));
const THREE_DECIMALS = new Set('BHD IQD JOD KWD LYD OMR TND'.split(' '));

/** Their minor unit has four decimals, which no amount here can have. */
const FOUR_DECIMALS = new Set(['CLF', 'UYW']);

/**
 * Whether payments can be taken in it: an ISO 4217 code with 0, 2 or 3 decimals.
 * @param {string} code
 */
export function isCurrency(code) {
  return Intl.supportedValuesOf('currency').includes(code) && !FOUR_DECIMALS.has(code);
}

/**
 * How many decimals the currency's minor unit has.
 * @param {string} currency  ISO 4217 code
 * @returns {0 | 2 | 3}
 */
export function decimalsOf(currency) {
  if (ZERO_DECIMALS.has(currency)) return 0;
  return THREE_DECIMALS.has(currency) ? 3 : 2;
}

/**
 * An amount for a payer to read. Arabic uses Latin digits.
 * @param {number} amount  in minor units
 * @param {string} currency
 * @param {string} [locale]
 */
export function formatAmount(amount, currency, locale = 'en') {
  const decimals = decimalsOf(currency);
  const arabic = locale === 'ar' || locale.startsWith('ar-');
  // The decimals are set here: Intl's own differ for some currencies (IQD, for one).
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    ...(arabic ? { numberingSystem: 'latn' } : {}),
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  }).format(amount / 10 ** decimals);
}

/**
 * The same in one plain form, such as `250.00 AED`, for staff.
 * @param {number} amount  in minor units
 * @param {string} currency
 */
export function amountText(amount, currency) {
  const decimals = decimalsOf(currency);
  return `${(amount / 10 ** decimals).toFixed(decimals)} ${currency}`;
}

/**
 * Refuse an amount the site does not take.
 * @param {unknown} amount  in minor units
 * @param {unknown} currency
 * @param {Record<string, { min?: number, max?: number }>} currencies  the configured ones
 */
export function checkAmount(amount, currency, currencies) {
  const refuse = (/** @type {string} */ path, /** @type {string} */ message) => {
    throw new ValidationError([{ path, message }]);
  };
  if (typeof currency !== 'string' || !Object.hasOwn(currencies, currency)) {
    refuse('currency', 'This currency is not accepted.');
  }
  const code = /** @type {string} */ (currency);
  const { min = 1, max = MAX_AMOUNT } = currencies[code];
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) {
    refuse('amount', `Must be a whole number of minor units from 1 to ${MAX_AMOUNT}.`);
  }
  const value = /** @type {number} */ (amount);
  if (value < min) refuse('amount', `Must be at least ${amountText(min, code)}.`);
  if (value > max) refuse('amount', `Must be at most ${amountText(max, code)}.`);
}
